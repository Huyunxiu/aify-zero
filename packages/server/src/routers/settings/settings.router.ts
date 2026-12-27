import { hasOneKeySource } from "@workspace/shared/provider-key";
import z from "zod";

import { ApiError, ErrorMap } from "../../errors";
import { publicProcedure } from "../../index";
import type { ServerRuntime } from "../../runtime";
import { fetchModelList, ModelListError } from "./model-list";
import { providerKeyEnvSchema } from "./provider-key";
import {
  modelProtocolSchema,
  updateUserSettingsSchema,
} from "./settings.schema";

/** Create user settings procedures bound to one server runtime. */
export function createSettingsRouter(runtime: ServerRuntime) {
  const { settingsService } = runtime;

  const get = publicProcedure.handler(
    async () => await settingsService.getUserSettings()
  );

  const update = publicProcedure
    .input(updateUserSettingsSchema)
    .handler(
      async ({ input }) => await settingsService.updateUserSettings(input)
    );

  /**
   * Read a Provider's model list from draft form fields before saving.
   *
   * The key takes the same two shapes as a provider row, and the row's rule applies here
   * too: one source, inside the namespace.
   */
  const listModels = publicProcedure
    .errors({ MODEL_LIST_FAILED: ErrorMap.MODEL_LIST_FAILED })
    .input(
      z
        .object({
          protocol: modelProtocolSchema,
          baseURL: z.string(),
          apiKey: z.string().optional(),
          apiKeyEnv: providerKeyEnvSchema.optional(),
          headers: z.record(z.string(), z.string()).optional(),
        })
        .refine(
          (input) => hasOneKeySource({ ...input, apiKey: input.apiKey ?? "" }),
          {
            message: "give either apiKey or apiKeyEnv, not both",
            path: ["apiKeyEnv"],
          }
        )
    )
    .handler(async ({ input }) => {
      try {
        return { models: await fetchModelList(input) };
      } catch (error) {
        if (error instanceof ModelListError) {
          // The reason goes into the message as well as the payload: the screen shows
          // the message, and "could not be read" alone tells nobody what to fix.
          throw new ApiError("MODEL_LIST_FAILED", {
            message: `The provider's model list could not be read: ${error.reason}.`,
            data: { reason: error.reason },
          });
        }
        throw error;
      }
    });

  return {
    get,
    update,
    listModels,
  };
}
