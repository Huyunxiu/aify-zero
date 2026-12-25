import { existsSync, realpathSync } from "node:fs";
import path from "node:path";

import { workspace_trust_table } from "@workspace/db";
import type { Database } from "@workspace/db";
import { workspaceTrustReviewSummarySchema } from "@workspace/shared/plugin";
import type {
  WorkspaceTrustReviewSummary,
  WorkspaceTrustState,
} from "@workspace/shared/plugin";
import { eq } from "drizzle-orm";

/** Canonicalize a Project `primaryDir` so symlinks and trailing slashes share one trust row. */
export function canonicalizePrimaryDir(primaryDir: string): string {
  const resolved = path.resolve(primaryDir);
  if (existsSync(resolved)) {
    try {
      return realpathSync(resolved);
    } catch {
      return resolved;
    }
  }
  return resolved;
}

export interface WorkspaceTrustRecord {
  readonly primaryDir: string;
  readonly state: WorkspaceTrustState;
  readonly fingerprint: string | null;
  readonly reviewedSummary: WorkspaceTrustReviewSummary | null;
  readonly updatedAt: number;
}

/** SQLite repository for `workspace_trust`. */
export function createWorkspaceTrustRepository(db: Database) {
  return {
    async findByPrimaryDir(
      primaryDir: string
    ): Promise<WorkspaceTrustRecord | null> {
      const canonicalDir = canonicalizePrimaryDir(primaryDir);
      const [row] = await db
        .select()
        .from(workspace_trust_table)
        .where(eq(workspace_trust_table.primaryDir, canonicalDir))
        .limit(1);
      if (!row) {
        return null;
      }
      const parsedSummary = workspaceTrustReviewSummarySchema.safeParse(
        row.reviewedSummaryJson
      );
      return {
        primaryDir: row.primaryDir,
        state: row.state,
        fingerprint: row.fingerprint ?? null,
        reviewedSummary: parsedSummary.success ? parsedSummary.data : null,
        updatedAt: row.updatedAt.getTime(),
      };
    },

    async upsert(input: {
      readonly primaryDir: string;
      readonly state: WorkspaceTrustState;
      readonly fingerprint: string | null;
      readonly reviewedSummary: WorkspaceTrustReviewSummary | null;
    }): Promise<WorkspaceTrustRecord> {
      const canonicalDir = canonicalizePrimaryDir(input.primaryDir);
      const now = new Date();
      await db
        .insert(workspace_trust_table)
        .values({
          primaryDir: canonicalDir,
          state: input.state,
          fingerprint: input.fingerprint,
          reviewedSummaryJson: input.reviewedSummary,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: workspace_trust_table.primaryDir,
          set: {
            state: input.state,
            fingerprint: input.fingerprint,
            reviewedSummaryJson: input.reviewedSummary,
            updatedAt: now,
          },
        });
      return {
        primaryDir: canonicalDir,
        state: input.state,
        fingerprint: input.fingerprint,
        reviewedSummary: input.reviewedSummary,
        updatedAt: now.getTime(),
      };
    },

    async deleteByPrimaryDir(primaryDir: string): Promise<boolean> {
      const canonicalDir = canonicalizePrimaryDir(primaryDir);
      const deleted = await db
        .delete(workspace_trust_table)
        .where(eq(workspace_trust_table.primaryDir, canonicalDir))
        .returning({ primaryDir: workspace_trust_table.primaryDir });
      return deleted.length > 0;
    },
  };
}

export type WorkspaceTrustRepository = ReturnType<
  typeof createWorkspaceTrustRepository
>;
