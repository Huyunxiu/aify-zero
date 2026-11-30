/**
 * Asset ownership: who owns an asset, where it lives, and whose metadata follows a write.
 *
 * "Static resource" is a rule here, not a directory: an asset sits in its owner's
 * `assets/` and is deleted with that owner. A new owner kind costs one entry in this
 * table; the byte route does not change.
 */
import { ASSET_OWNER_KINDS } from "@workspace/agent-client";
import type { AssetOwnerKind } from "@workspace/agent-client";

import type { DataPaths } from "../config";
import { recordBotAvatarPath } from "../routers/bot/bot.avatar";
import type { BotRepository } from "../routers/bot/bot.repository";

/** The owner of one request: a kind and an id. */
export interface AssetOwner {
  readonly kind: AssetOwnerKind;
  readonly id: string;
}

/** An id's character set; neither a Bot id nor a session id needs more. */
const OWNER_ID = /^[a-zA-Z0-9_-]+$/u;

function isOwnerKind(value: string): value is AssetOwnerKind {
  return (ASSET_OWNER_KINDS as readonly string[]).includes(value);
}

/** `bot:<id>` or `session:<id>` to an owner; a malformed string is `null`. */
export function parseAssetOwner(raw: string): AssetOwner | null {
  const parts = raw.split(":");
  if (parts.length !== 2) {
    return null;
  }

  const [kind, id] = parts;
  if (kind === undefined || !isOwnerKind(kind)) {
    return null;
  }
  if (id === undefined || !OWNER_ID.test(id)) {
    return null;
  }

  return { kind, id };
}

/** The canonical spelling of an owner, for responses and logs. */
export function assetOwnerKey(owner: AssetOwner): string {
  return `${owner.kind}:${owner.id}`;
}

/** Create asset owner lookup and post-write hooks bound to explicit paths and Bot repository. */
export function createAssetOwners(deps: {
  readonly bots: BotRepository;
  readonly paths: DataPaths;
}) {
  const owners: Record<
    AssetOwnerKind,
    {
      readonly dir: (id: string) => string;
      readonly afterWrite: (
        id: string,
        name: string,
        fileName: string | null
      ) => Promise<void>;
    }
  > = {
    bot: {
      dir: (id) => deps.paths.getBotAssetsDir(id),
      afterWrite: async (id, name, fileName) => {
        if (name === "avatar") {
          await recordBotAvatarPath(deps.bots, id, fileName);
        }
      },
    },
    session: {
      dir: (id) => deps.paths.getSessionAssetsDir(id),
      afterWrite: async () => {
        // A session owns no metadata about its assets: the file tree is the record.
      },
    },
  };

  return {
    assetOwnerDir: (owner: AssetOwner): string =>
      owners[owner.kind].dir(owner.id),
    assetOwnerIsKnown: async (owner: AssetOwner): Promise<boolean> =>
      owner.kind === "bot"
        ? (await deps.bots.findById(owner.id)) !== null
        : true,
    afterAssetWrite: async (
      owner: AssetOwner,
      name: string,
      fileName: string | null
    ): Promise<void> => {
      await owners[owner.kind].afterWrite(owner.id, name, fileName);
    },
  };
}

export type AssetOwners = ReturnType<typeof createAssetOwners>;
