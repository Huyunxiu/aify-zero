import {
  blindRelayConfigSchema,
  normalizeHttpOrigin,
} from "@workspace/shared/brain-access";
import z from "zod";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";

const updateNetworkAccessInputSchema = z.object({
  lanAccessEnabled: z.boolean().optional(),
  mdnsEnabled: z.boolean().optional(),
  customPublicOrigin: z.string().trim().nullable().optional(),
  relays: z.array(blindRelayConfigSchema).optional(),
});

/** Create Brain network access procedures bound to one server runtime. */
export function createNetworkRouter(runtime: ServerRuntime) {
  // GET /network/access — read permanent Brain Identity, Access Mode, and Reachable Endpoints
  const getAccess = publicProcedure
    .route({ method: "GET", path: "/network/access" })
    .handler(async () => await runtime.brainAccess.getSnapshot());

  // PUT /network/access — toggle LAN access / mDNS, update custom public origin, or configure relays
  const updateAccess = publicProcedure
    .route({ method: "PUT", path: "/network/access" })
    .errors({ BAD_REQUEST: ErrorMap.BAD_REQUEST })
    .input(updateNetworkAccessInputSchema)
    .handler(async ({ input }) => {
      let normalizedCustomOrigin: string | null | undefined =
        input.customPublicOrigin;
      if (
        typeof normalizedCustomOrigin === "string" &&
        normalizedCustomOrigin.trim().length > 0
      ) {
        try {
          normalizedCustomOrigin = normalizeHttpOrigin(normalizedCustomOrigin);
        } catch (error) {
          throw new ApiError("BAD_REQUEST", {
            message:
              error instanceof Error
                ? error.message
                : "Invalid custom public origin.",
          });
        }
      } else if (normalizedCustomOrigin === "") {
        normalizedCustomOrigin = null;
      }

      return await runtime.brainAccess.updateConfig({
        ...(input.lanAccessEnabled === undefined
          ? {}
          : { lanAccessEnabled: input.lanAccessEnabled }),
        ...(input.mdnsEnabled === undefined
          ? {}
          : { mdnsEnabled: input.mdnsEnabled }),
        ...(normalizedCustomOrigin === undefined
          ? {}
          : { customPublicOrigin: normalizedCustomOrigin }),
        ...(input.relays === undefined ? {} : { relays: input.relays }),
      });
    });

  return {
    getAccess,
    updateAccess,
  };
}
