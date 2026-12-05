import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { Client } from "@libsql/client";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import LibsqlDatabase from "libsql";

import { applyJournalMode } from "./journal-mode";
import { findMigrationsDirectory } from "./paths";
import * as schema from "./schema";
import { serializeClient } from "./serialize-client";

// Process entrypoints load environment variables before creating a database handle.

/** drizzle 的 migrator 记录已应用迁移的表；基线脚本必须写同一个表。 */
export const MIGRATIONS_TABLE = "__drizzle_migrations";

/** 历史表的建表语句，与 drizzle 的 migrator 写下的完全一致。 */
export const MIGRATIONS_TABLE_DDL = `create table if not exists "${MIGRATIONS_TABLE}" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`;

/** Resolve root data directory: `AIFY_DATA_DIR` override or `~/.aify-zero`. */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AIFY_DATA_DIR?.trim();
  return override !== undefined && override.length > 0
    ? override
    : path.join(homedir(), ".aify-zero");
}

// Ensure the data directory exists on disk.
const ensureDataDir = (dataDir: string): string => {
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true });
  }

  return dataDir;
};

export interface CreateDbOptions {
  /** Explicit database URL; takes precedence over `dataDir` and `env.DATABASE_URL`. */
  readonly url?: string;
  /** Explicit data root; takes precedence over `env.DATABASE_URL` when `url` is omitted. */
  readonly dataDir?: string;
  /** Environment table to inspect when `url` or `dataDir` is omitted. */
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Resolve database URL in priority order: explicit `url`, explicit `dataDir`,
 * `env.DATABASE_URL`, or `<resolveDataDir(env)>/aify-zero.db`.
 */
export function resolveDatabaseUrl(options?: CreateDbOptions): string {
  const explicit = options?.url?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }

  const explicitDataDir = options?.dataDir?.trim();
  if (explicitDataDir !== undefined && explicitDataDir.length > 0) {
    return `file:${path.join(ensureDataDir(explicitDataDir), "aify-zero.db")}`;
  }

  const env = options?.env ?? process.env;
  const url = env.DATABASE_URL;

  if (url !== undefined && url !== "") {
    return url;
  }

  return `file:${path.join(ensureDataDir(resolveDataDir(env)), "aify-zero.db")}`;
}

export function createDb(options: CreateDbOptions = {}) {
  const url = resolveDatabaseUrl(options);
  const isFile = url.startsWith("file:");
  // libsql only creates the database file on first connect; open and close once so
  // drizzle and migrations see an existing file without leaking a connection.
  if (isFile) {
    const bootstrap = new LibsqlDatabase(url);
    bootstrap.close();
  }
  // Serialize local clients so concurrent transactions do not collide with SQLITE_BUSY.
  // Only a file database may hand its reads to a second connection; see
  // `SerializeClientOptions`.
  const raw = createClient({ url });
  const client =
    isFile || url === ":memory:"
      ? serializeClient(raw, { concurrentReads: isFile })
      : raw;

  const instance = drizzle({ client, schema });
  databaseUrls.set(instance, url);
  return instance;
}

export type Database = ReturnType<typeof createDb>;

const databaseUrls = new WeakMap<Database, string>();

/** Close the underlying libsql client for an explicit database handle. */
export function closeDb(db: Database): void {
  db.$client.close();
}

export interface ResolveMigrationsDirectoryOptions {
  /** Explicit migrations directory path. */
  readonly migrationsFolder?: string;
  /** Environment table to inspect when `migrationsFolder` is omitted. */
  readonly env?: NodeJS.ProcessEnv;
}

/** Resolve the migrations directory from explicit options, `AIFY_MIGRATIONS_DIR`, or nearby package layout. */
export function resolveMigrationsDirectory(
  options?: ResolveMigrationsDirectoryOptions
): string {
  const explicit = options?.migrationsFolder?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }

  const env = options?.env ?? process.env;
  const override = env.AIFY_MIGRATIONS_DIR;

  if (override !== undefined && override !== "") {
    return override;
  }

  // Packaged builds place this module under `<out>/assets/`, so search up to 4 levels.
  return (
    findMigrationsDirectory(import.meta.dirname) ??
    path.join(import.meta.dirname, "migrations")
  );
}

/**
 * 把 libsql 的单元格转成指纹里的一段文本。
 *
 * 列可能为 NULL（例如 `dflt_value`），统一记成空串，免得和字符串 "null" 混淆。
 */
const cell = (value: unknown): string => {
  if (value === null || value === undefined) {
    return "";
  }

  return typeof value === "string" ? value : JSON.stringify(value);
};

/** Business table names, excluding SQLite internal tables and migration history. */
export async function listTables(client: Client): Promise<string[]> {
  const result = await client.execute(
    `select name from sqlite_master where type = 'table' and name not like 'sqlite%' and name <> '${MIGRATIONS_TABLE}' order by name`
  );

  return result.rows.map((row) => cell(row.name));
}

/** Count applied migrations; returns 0 when the history table does not exist yet. */
export async function countAppliedMigrations(client: Client): Promise<number> {
  try {
    const result = await client.execute(
      `select count(*) as applied from ${MIGRATIONS_TABLE}`
    );

    return Number(result.rows[0]?.applied ?? 0);
  } catch (error) {
    // 只有「表还不存在」算空历史。锁冲突之类的失败必须抛出去，否则会被当成
    // 「这个库没有迁移历史」，给出错误的修复指令。
    const message = error instanceof Error ? error.message : String(error);

    if (message.includes("no such table")) {
      return 0;
    }

    throw error;
  }
}

/**
 * 结构指纹：每张表记录「列名|类型|非空|默认值|主键」，外加索引清单。
 *
 * 基线要回答的问题是「这个库和迁移文件产出的结构是不是同一个」，所以指纹
 * 按列比对，不比建表语句的文本——`db:push` 与 migrator 写下的 SQL 排版不同，
 * 但结构可以完全一致。
 */
export async function readSchema(client: Client): Promise<Map<string, string>> {
  const fingerprint = new Map<string, string>();

  for (const table of await listTables(client)) {
    const columns = await client.execute(`pragma table_info("${table}")`);

    fingerprint.set(
      table,
      columns.rows
        .map((row) =>
          [row.name, row.type, row.notnull, row.dflt_value, row.pk]
            .map((value) => cell(value))
            .join("|")
        )
        .join(",")
    );
  }

  const indexes = await client.execute(
    "select name, tbl_name from sqlite_master where type = 'index' and name not like 'sqlite%' order by name"
  );

  fingerprint.set(
    "indexes",
    indexes.rows
      .map((row) => `${cell(row.name)}@${cell(row.tbl_name)}`)
      .join(",")
  );

  return fingerprint;
}

/** 给迁移失败补上库地址；跨进程争用要能一眼看出是别人在迁移。 */
const migrationFailure = (error: unknown, url: string): Error => {
  const message = error instanceof Error ? error.message : String(error);

  if (
    message.includes("SQLITE_BUSY") ||
    message.includes("database is locked")
  ) {
    return new Error(
      `Migration for ${url} failed: another process is migrating the same database. Stop it and start again.`,
      { cause: error }
    );
  }

  return new Error(`Migration for ${url} failed: ${message}`, { cause: error });
};

export interface MigrateDbOptions extends ResolveMigrationsDirectoryOptions {
  /** Explicit URL label for diagnostic messages when `db` was opened externally. */
  readonly url?: string;
}

/**
 * Apply pending migrations to the given database handle.
 *
 * Throws immediately if the migrations directory is missing or if the database
 * already has tables without migration history.
 */
export async function migrateDb(
  db: Database,
  options: MigrateDbOptions = {}
): Promise<void> {
  const migrationsFolder = resolveMigrationsDirectory(options);
  const journalPath = path.join(migrationsFolder, "meta", "_journal.json");

  if (!existsSync(journalPath)) {
    throw new Error(
      `Migration files are missing at ${migrationsFolder}. Run \`vp install\`, then start again.`
    );
  }

  const url = options.url ?? databaseUrls.get(db) ?? "unknown";

  // Storage first: a file database serves reads next to a writer only in WAL.
  await applyJournalMode(db.$client);

  // Empty history + existing tables means the DB was created outside migrations (e.g. legacy push);
  // require explicit baseline rather than masking schema drift.
  const [appliedMigrations, tables] = await Promise.all([
    countAppliedMigrations(db.$client),
    listTables(db.$client),
  ]);

  if (appliedMigrations === 0 && tables.length > 0) {
    throw new Error(
      `Database ${url} has tables but no migration history. Run \`vp run db#db:baseline\` from a repository checkout to mark the existing schema as applied, or delete the file and start again to rebuild it.`
    );
  }

  try {
    await migrate(db, { migrationsFolder });
  } catch (error) {
    throw migrationFailure(error, url);
  }
}

export * from "./schema";
