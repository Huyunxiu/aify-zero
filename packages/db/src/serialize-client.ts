import type {
  Client,
  InArgs,
  InStatement,
  ResultSet,
  Transaction,
  TransactionMode,
} from "@libsql/client";

/**
 * 一把先进先出的互斥锁。
 *
 * 等锁而不是失败：本地 SQLite 的 `busy_timeout` 默认是 0，争用会立刻变成
 * `SQLITE_BUSY`，而这里的调用者只是要写同一行数据，等一下就好。
 */
class Mutex {
  #tail: Promise<void> = Promise.resolve();

  /** 取锁；返回释放函数。 */
  async acquire(): Promise<() => void> {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.#tail;
    this.#tail = previous.then(() => held);

    await previous;
    return release;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await work();
    } finally {
      release();
    }
  }
}

/** A statement that only reads. The queue lets it through. */
const READ_STATEMENT = /^\s*select\b/iu;

/**
 * True when the statement cannot write.
 *
 * The test is a prefix, so it is deliberately narrow: `with` may end in an
 * `insert`, and a write that ran next to a transaction would fail with
 * `SQLITE_BUSY`. A read this misses only waits its turn.
 */
const isReadStatement = (statement: InStatement | string): boolean =>
  READ_STATEMENT.test(
    typeof statement === "string" ? statement : statement.sql
  );

export interface SerializeClientOptions {
  /**
   * Let a read run while a transaction holds the queue.
   *
   * Only a file database may do this. A second connection to `:memory:` is a
   * different, empty database, so a read there has to wait for the queue.
   */
  readonly concurrentReads?: boolean;
}

/**
 * Keep one writer at a time, and let reads pass while a transaction writes.
 *
 * `transaction()` gives the open transaction its own connection, and opens another
 * one for the statements that follow. Two connections that write the same file at
 * the same time get `SQLITE_BUSY` at once, because a local database starts with
 * `busy_timeout` at zero. This process writes steps while it streams, answers UI
 * polls, and registers sub-sessions, so that collision is common.
 *
 * So a write waits for the queue. A read does not: with WAL it sees the last commit
 * on its own connection and never blocks. `concurrentReads` turns that off for a
 * database whose second connection would be a different database.
 *
 * Cross-process contention is out of scope: one server process owns one file.
 *
 * @param client - The client to wrap.
 * @param options - Whether reads may bypass the queue.
 */
export function serializeClient(
  client: Client,
  options: SerializeClientOptions = {}
): Client {
  const mutex = new Mutex();
  const concurrentReads = options.concurrentReads === true;

  const execute = (
    statement: InStatement | string,
    args?: InArgs
  ): Promise<ResultSet> => {
    const run = (): Promise<ResultSet> =>
      typeof statement === "string"
        ? client.execute(statement, args)
        : client.execute(statement);

    return concurrentReads && isReadStatement(statement)
      ? run()
      : mutex.run(run);
  };
  const batch: Client["batch"] = (statements, mode) =>
    mutex.run(() => client.batch(statements, mode));
  const executeMultiple: Client["executeMultiple"] = (sql) =>
    mutex.run(() => client.executeMultiple(sql));
  const migrate: Client["migrate"] = (statements) =>
    mutex.run(() => client.migrate(statements));

  return new Proxy(client, {
    get(target, property, receiver) {
      switch (property) {
        case "execute": {
          return execute;
        }
        case "batch": {
          return batch;
        }
        case "executeMultiple": {
          return executeMultiple;
        }
        case "migrate": {
          return migrate;
        }
        case "transaction": {
          return (mode?: TransactionMode) =>
            openTransaction(target, mutex, mode);
        }
        default: {
          const value: unknown = Reflect.get(target, property, receiver);
          return typeof value === "function"
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        }
      }
    },
  });
}

/**
 * 开一个事务，并在它结束时放锁。
 *
 * drizzle 在 `commit()` 或 `rollback()` 之后不再调用 `close()`（见
 * drizzle-orm/libsql 的 session），而 libsql 的 `close()` 只回滚、不关连接。
 * 这里两件事都做：先确保事务内的锁被释放，再放行排队的语句；`commit()` 自身
 * 抛错时也一样，否则一条卡住的事务会让整个进程再也写不进去。
 */
async function openTransaction(
  client: Client,
  mutex: Mutex,
  mode?: TransactionMode
): Promise<Transaction> {
  const release = await mutex.acquire();

  let inner: Transaction;
  try {
    inner = await client.transaction(mode);
  } catch (error) {
    release();
    throw error;
  }

  let released = false;
  const finish = (): void => {
    if (released) {
      return;
    }
    released = true;
    try {
      // 事务仍在进行时回滚，别把连接和它的锁留给下一条语句。
      inner.close();
    } finally {
      release();
    }
  };

  return new Proxy(inner, {
    get(target, property, receiver) {
      switch (property) {
        case "commit":
        case "rollback":
        case "close": {
          const end = Reflect.get(target, property, target) as (
            ...args: unknown[]
          ) => Promise<void> | void;
          return async (...args: unknown[]) => {
            try {
              return await end.apply(target, args);
            } finally {
              finish();
            }
          };
        }
        default: {
          const value: unknown = Reflect.get(target, property, receiver);
          return typeof value === "function"
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        }
      }
    },
  });
}
