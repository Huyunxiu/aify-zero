import type { Database } from "@workspace/db";

/** The handle that a drizzle transaction callback receives. The step writers need it. */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** A handle that can run a delete. Both `db` and a transaction handle satisfy it. */
export type Deleter = Pick<Transaction, "delete">;

/** A handle that can run a select. Both `db` and a transaction handle satisfy it. */
export type Selector = Pick<Transaction, "select">;
