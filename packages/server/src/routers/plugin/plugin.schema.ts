import {
  capabilityScopeSchema,
  configFieldValueSchema,
  OPERATOR_SCOPE_ID,
  registryItemRefSchema,
  requestedPinSchema,
} from "@workspace/shared/plugin";
import z from "zod";

const scopedTargetShape = {
  installId: z.string().trim().min(1).optional(),
  canonicalId: z.string().trim().min(1).optional(),
  scope: capabilityScopeSchema,
  scopeId: z.string().trim().min(1).optional(),
  projectId: z.string().trim().min(1).optional(),
};

function refineScopedTarget(
  data: {
    readonly installId?: string;
    readonly canonicalId?: string;
    readonly scope: "operator" | "bot" | "project";
    readonly scopeId?: string;
    readonly projectId?: string;
  },
  ctx: z.RefinementCtx
): void {
  if (data.installId === undefined && data.canonicalId === undefined) {
    ctx.addIssue({
      code: "custom",
      message: 'Either "installId" or "canonicalId" must be provided.',
      path: ["installId"],
    });
  }
  if (data.scope !== "operator" && !data.scopeId) {
    ctx.addIssue({
      code: "custom",
      message: `Capability Scope "${data.scope}" requires an explicit scopeId.`,
      path: ["scopeId"],
    });
  }
  if (
    data.installId === undefined &&
    data.canonicalId !== undefined &&
    data.projectId === undefined &&
    data.scope !== "project"
  ) {
    ctx.addIssue({
      code: "custom",
      message:
        'Configuring a repo-local Plugin by "canonicalId" requires "projectId" or scope "project".',
      path: ["projectId"],
    });
  }
}

export function resolveEffectiveScopeId(input: {
  readonly scope: "operator" | "bot" | "project";
  readonly scopeId?: string;
}): string {
  return input.scope === "operator" ? OPERATOR_SCOPE_ID : (input.scopeId ?? "");
}

export const linkLocalPluginInputSchema = z.object({
  path: z.string().trim().min(1),
  canonicalId: z.string().trim().min(1).optional(),
});

export const pluginInstallIdInputSchema = z.object({
  installId: z.string().trim().min(1),
});

export const setPluginEnabledInputSchema = z.object({
  installId: z.string().trim().min(1),
  enabled: z.boolean(),
});

export const setPluginRuntimeNameInputSchema = z.object({
  installId: z.string().trim().min(1),
  runtimeName: z.string().trim().min(1).nullable(),
});

export const previewInstallPluginInputSchema = z.object({
  item: registryItemRefSchema,
  pin: requestedPinSchema.optional(),
  runtimeName: z.string().trim().min(1).optional(),
});

export const installPluginInputSchema = z.object({
  item: registryItemRefSchema,
  pin: requestedPinSchema.optional(),
  runtimeName: z.string().trim().min(1).optional(),
  enabled: z.boolean().optional(),
  defaultForAllBots: z.boolean().optional(),
  targetBotIds: z.array(z.string().trim().min(1)).optional(),
});

export const uninstallPluginInputSchema = z.object({
  installId: z.string().trim().min(1),
  cleanupDependencyIds: z.array(z.string().trim().min(1)).optional(),
  deleteData: z.boolean().optional(),
});

export const upgradePluginInputSchema = z.object({
  installId: z.string().trim().min(1),
  pin: requestedPinSchema.optional(),
});

export const rollbackPluginInputSchema = z.object({
  installId: z.string().trim().min(1),
  includeCoordinatedDependencies: z.boolean().optional(),
});

export const setPluginComponentEnabledInputSchema = z.object({
  installId: z.string().trim().min(1),
  componentKey: z.string().trim().min(1),
  enabled: z.boolean(),
  confirmGuardHook: z.boolean().optional(),
});

export const setPluginAllHooksMutedInputSchema = z.object({
  installId: z.string().trim().min(1),
  muted: z.boolean(),
  confirmGuardHook: z.boolean().optional(),
});

export const contextDiagnosticsInputSchema = z.object({
  sessionId: z.string().trim().min(1).optional(),
  botId: z.string().trim().min(1).optional(),
  projectId: z.string().trim().min(1).optional(),
});

export const getPluginConfigInputSchema = z
  .object({
    ...scopedTargetShape,
    botId: z.string().trim().min(1).optional(),
  })
  .superRefine(refineScopedTarget);

export const setPluginConfigInputSchema = z
  .object({
    ...scopedTargetShape,
    key: z.string().trim().min(1),
    value: configFieldValueSchema,
  })
  .superRefine(refineScopedTarget);

export const deletePluginConfigInputSchema = z
  .object({
    ...scopedTargetShape,
    key: z.string().trim().min(1),
  })
  .superRefine(refineScopedTarget);

export const setPluginSecretInputSchema = z
  .discriminatedUnion("mode", [
    z.object({
      ...scopedTargetShape,
      key: z.string().trim().min(1),
      mode: z.literal("encrypted"),
      value: z.string().min(1),
    }),
    z.object({
      ...scopedTargetShape,
      key: z.string().trim().min(1),
      mode: z.literal("env"),
      envVarName: z.string().trim().min(1),
    }),
  ])
  .superRefine(refineScopedTarget);

export const deletePluginSecretInputSchema = z
  .object({
    ...scopedTargetShape,
    key: z.string().trim().min(1),
  })
  .superRefine(refineScopedTarget);

export const confirmUrlSecretInheritanceInputSchema = z
  .object({
    installId: z.string().trim().min(1).optional(),
    canonicalId: z.string().trim().min(1).optional(),
    scope: z.enum(["bot", "project"]),
    scopeId: z.string().trim().min(1),
    projectId: z.string().trim().min(1).optional(),
    urlFingerprint: z.string().trim().min(1),
  })
  .superRefine(refineScopedTarget);
