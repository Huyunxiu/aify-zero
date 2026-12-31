import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import {
  isValidMcpServerName,
  mcpAuthType,
  mcpExposureType,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import { Textarea } from "@workspace/ui/components/textarea";
import { PlugZap } from "@workspace/ui/icons";
import type { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

export type McpServerRow = NonNullable<
  Awaited<ReturnType<typeof client.setting.get>>["mcpServers"]
>[number];

export type McpTestResult = {
  ok: boolean;
  toolCount: number;
  error?: string;
};

type TransportType = "stdio" | "http" | "sse";
type AuthType = "none" | "headers" | "oauth";

function toAuthType(value: string): AuthType {
  if (value === "headers" || value === "oauth") {
    return value;
  }
  return "none";
}

function toTransportType(value: string): TransportType {
  if (value === "http" || value === "sse") {
    return value;
  }
  return "stdio";
}

type McpFormValues = {
  name: string;
  enabled: boolean;
  autoApprove: boolean;
  searchOnDemand: boolean;
  transportType: TransportType;
  command: string;
  args: string;
  env: string;
  cwd: string;
  url: string;
  headers: string;
  authType: AuthType;
};

const EMPTY_FORM: McpFormValues = {
  name: "",
  enabled: true,
  autoApprove: false,
  searchOnDemand: true,
  transportType: "stdio",
  command: "",
  args: "",
  env: "",
  cwd: "",
  url: "",
  headers: "",
  authType: "none",
};

function parsePairs(text: string): Record<string, string> {
  const pairs: Record<string, string> = {};

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }

    const at = line.indexOf("=");
    if (at <= 0) {
      continue;
    }

    pairs[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }

  return pairs;
}

function formatPairs(pairs: Record<string, string> | undefined): string {
  return Object.entries(pairs ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

function toServer(values: McpFormValues, id: string): McpServerRow {
  const base = {
    id,
    name: values.name.trim(),
    enabled: values.enabled,
    autoApprove: values.autoApprove,
    exposure: values.searchOnDemand
      ? ("deferred" as const)
      : ("direct" as const),
  };

  if (values.transportType === "stdio") {
    return {
      ...base,
      transport: {
        type: "stdio",
        command: values.command.trim(),
        args: values.args
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
        env: parsePairs(values.env),
        ...(values.cwd.trim() === "" ? {} : { cwd: values.cwd.trim() }),
      },
    };
  }

  return {
    ...base,
    auth: { type: values.authType },
    transport: {
      type: values.transportType,
      url: values.url.trim(),
      headers: values.authType === "headers" ? parsePairs(values.headers) : {},
    },
  };
}

function toForm(server: McpServerRow): McpFormValues {
  const shared = {
    name: server.name,
    enabled: server.enabled ?? true,
    autoApprove: server.autoApprove ?? false,
    searchOnDemand: mcpExposureType(server) === "deferred",
  };

  if (server.transport.type === "stdio") {
    return {
      ...EMPTY_FORM,
      ...shared,
      transportType: "stdio",
      command: server.transport.command,
      args: (server.transport.args ?? []).join("\n"),
      env: formatPairs(server.transport.env),
      cwd: server.transport.cwd ?? "",
    };
  }

  return {
    ...EMPTY_FORM,
    ...shared,
    transportType: server.transport.type,
    url: server.transport.url,
    headers: formatPairs(server.transport.headers),
    authType: mcpAuthType(server),
  };
}

export type McpServerDialogProps = {
  open: boolean;
  editingServer: McpServerRow | null;
  servers: readonly McpServerRow[];
  takenNames?: readonly string[];
  cwdPlaceholder?: string;
  onOpenChange: (open: boolean) => void;
  onSaveServers: (nextServers: McpServerRow[]) => Promise<void>;
  onTestServer: (server: McpServerRow) => Promise<McpTestResult>;
};

/** Controlled add/edit dialog for an MCP server. */
export function McpServerDialog({
  open,
  editingServer,
  servers,
  takenNames = [],
  cwdPlaceholder,
  onOpenChange,
  onSaveServers,
  onTestServer,
}: McpServerDialogProps) {
  const { t } = useTranslation();
  const formId = useId();
  const transportItems = useMemo(
    () => [
      { value: "stdio", label: t("settings.mcp.transports.stdio") },
      { value: "http", label: t("settings.mcp.transports.http") },
      { value: "sse", label: t("settings.mcp.transports.sse") },
    ],
    [t]
  );
  const authItems = useMemo(
    () => [
      { value: "none", label: t("settings.mcp.auth.none") },
      { value: "headers", label: t("settings.mcp.auth.headers") },
      { value: "oauth", label: t("settings.mcp.auth.oauth") },
    ],
    [t]
  );
  const editingId = editingServer?.id ?? null;
  const [saveError, setSaveError] = useState<string | undefined>();
  const [testResult, setTestResult] = useState<McpTestResult | undefined>();

  const testMutation = useMutation({
    mutationFn: onTestServer,
    onSuccess: (result) => {
      setTestResult(result);
    },
  });

  const form = useForm({
    defaultValues: editingServer ? toForm(editingServer) : EMPTY_FORM,
    onSubmit: async ({ value }) => {
      const id = editingServer?.id ?? crypto.randomUUID();
      const server = toServer(value, id);

      const next = editingServer
        ? servers.map((row) => (row.id === editingServer.id ? server : row))
        : [...servers, server];

      setSaveError(undefined);
      try {
        await onSaveServers(next);
        onOpenChange(false);
      } catch (error) {
        setSaveError(getErrorMessage(error));
      }
    },
  });

  const runTest = async () => {
    const value = form.state.values;
    await testMutation.mutateAsync(toServer(value, editingId ?? "test"));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setTestResult(undefined);
          setSaveError(undefined);
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent size="medium">
        <DialogHeader>
          <DialogTitle>
            {editingId
              ? t("settings.mcp.editTitle")
              : t("settings.mcp.createTitle")}
          </DialogTitle>
          <DialogDescription>
            {editingId
              ? t("settings.mcp.editDescription")
              : t("settings.mcp.createDescription")}
          </DialogDescription>
        </DialogHeader>

        <div className="scroll-fade no-scrollbar -mx-4 max-h-[50vh] overflow-y-auto px-4">
          <form
            id={formId}
            onSubmit={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void form.handleSubmit();
            }}
          >
            <FieldGroup>
              <form.Field
                name="name"
                validators={{
                  onChange: ({ value }) => {
                    if (!value) {
                      return t("settings.mcp.nameRequired");
                    }
                    if (!isValidMcpServerName(value)) {
                      return t("settings.mcp.nameInvalid");
                    }
                    const taken =
                      servers.some(
                        (row) => row.name === value && row.id !== editingId
                      ) || takenNames.includes(value);
                    return taken ? t("settings.mcp.nameTaken") : undefined;
                  },
                }}
              >
                {(field) => {
                  const isInvalid =
                    field.state.meta.isTouched && !field.state.meta.isValid;
                  const errors = field.state.meta.errors.map((message) => ({
                    message,
                  }));
                  return (
                    <Field data-invalid={isInvalid}>
                      <FieldLabel htmlFor={field.name}>
                        {t("settings.mcp.name")}
                      </FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        value={field.state.value}
                        aria-invalid={isInvalid}
                        placeholder={t("settings.mcp.namePlaceholder")}
                        onBlur={field.handleBlur}
                        onChange={(e) => {
                          field.handleChange(e.target.value.toLowerCase());
                        }}
                      />
                      <FieldDescription>
                        {t("settings.mcp.nameHint")}
                      </FieldDescription>
                      {isInvalid && <FieldError errors={errors} />}
                    </Field>
                  );
                }}
              </form.Field>

              <form.Field name="transportType">
                {(field) => (
                  <Field>
                    <FieldLabel htmlFor={field.name}>
                      {t("settings.mcp.transport")}
                    </FieldLabel>
                    <Select
                      items={transportItems}
                      value={field.state.value}
                      onValueChange={(value) => {
                        field.handleChange(toTransportType(value ?? "stdio"));
                      }}
                    >
                      <SelectTrigger id={field.name}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="stdio">
                          {t("settings.mcp.transports.stdio")}
                        </SelectItem>
                        <SelectItem value="http">
                          {t("settings.mcp.transports.http")}
                        </SelectItem>
                        <SelectItem value="sse">
                          {t("settings.mcp.transports.sse")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </form.Field>

              <form.Subscribe selector={(state) => state.values.transportType}>
                {(transportType) =>
                  transportType === "stdio" ? (
                    <>
                      <form.Field
                        name="command"
                        validators={{
                          onChange: ({ value }) =>
                            value
                              ? undefined
                              : t("settings.mcp.commandRequired"),
                        }}
                      >
                        {(field) => {
                          const isInvalid =
                            field.state.meta.isTouched &&
                            !field.state.meta.isValid;
                          const errors = field.state.meta.errors.map(
                            (message) => ({ message })
                          );
                          return (
                            <Field data-invalid={isInvalid}>
                              <FieldLabel htmlFor={field.name}>
                                {t("settings.mcp.command")}
                              </FieldLabel>
                              <Input
                                id={field.name}
                                name={field.name}
                                value={field.state.value}
                                aria-invalid={isInvalid}
                                placeholder={t(
                                  "settings.mcp.commandPlaceholder"
                                )}
                                onBlur={field.handleBlur}
                                onChange={(e) => {
                                  field.handleChange(e.target.value);
                                }}
                              />
                              {isInvalid && <FieldError errors={errors} />}
                            </Field>
                          );
                        }}
                      </form.Field>

                      <form.Field name="args">
                        {(field) => (
                          <Field>
                            <FieldLabel htmlFor={field.name}>
                              {t("settings.mcp.args")}
                            </FieldLabel>
                            <Textarea
                              id={field.name}
                              name={field.name}
                              value={field.state.value}
                              placeholder={t("settings.mcp.argsPlaceholder")}
                              onBlur={field.handleBlur}
                              onChange={(e) => {
                                field.handleChange(e.target.value);
                              }}
                            />
                          </Field>
                        )}
                      </form.Field>

                      <form.Field name="env">
                        {(field) => (
                          <Field>
                            <FieldLabel htmlFor={field.name}>
                              {t("settings.mcp.env")}
                            </FieldLabel>
                            <Textarea
                              id={field.name}
                              name={field.name}
                              value={field.state.value}
                              placeholder={t("settings.mcp.envPlaceholder")}
                              onBlur={field.handleBlur}
                              onChange={(e) => {
                                field.handleChange(e.target.value);
                              }}
                            />
                            <FieldDescription>
                              {t("settings.mcp.envHint")}
                            </FieldDescription>
                          </Field>
                        )}
                      </form.Field>

                      <form.Field name="cwd">
                        {(field) => (
                          <Field>
                            <FieldLabel htmlFor={field.name}>
                              {t("settings.mcp.cwd")}
                            </FieldLabel>
                            <Input
                              id={field.name}
                              name={field.name}
                              value={field.state.value}
                              placeholder={
                                cwdPlaceholder ??
                                t("settings.mcp.cwdPlaceholder")
                              }
                              onBlur={field.handleBlur}
                              onChange={(e) => {
                                field.handleChange(e.target.value);
                              }}
                            />
                          </Field>
                        )}
                      </form.Field>
                    </>
                  ) : (
                    <>
                      <form.Field
                        name="url"
                        validators={{
                          onChange: ({ value }) =>
                            value ? undefined : t("settings.mcp.urlRequired"),
                        }}
                      >
                        {(field) => {
                          const isInvalid =
                            field.state.meta.isTouched &&
                            !field.state.meta.isValid;
                          const errors = field.state.meta.errors.map(
                            (message) => ({ message })
                          );
                          return (
                            <Field data-invalid={isInvalid}>
                              <FieldLabel htmlFor={field.name}>
                                {t("settings.mcp.url")}
                              </FieldLabel>
                              <Input
                                id={field.name}
                                name={field.name}
                                value={field.state.value}
                                aria-invalid={isInvalid}
                                placeholder={t("settings.mcp.urlPlaceholder")}
                                onBlur={field.handleBlur}
                                onChange={(e) => {
                                  field.handleChange(e.target.value);
                                }}
                              />
                              {isInvalid && <FieldError errors={errors} />}
                            </Field>
                          );
                        }}
                      </form.Field>

                      <form.Field name="authType">
                        {(field) => (
                          <Field>
                            <FieldLabel htmlFor={field.name}>
                              {t("settings.mcp.auth.type")}
                            </FieldLabel>
                            <Select
                              items={authItems}
                              value={field.state.value}
                              onValueChange={(value) => {
                                field.handleChange(toAuthType(value ?? "none"));
                              }}
                            >
                              <SelectTrigger id={field.name}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="none">
                                  {t("settings.mcp.auth.none")}
                                </SelectItem>
                                <SelectItem value="headers">
                                  {t("settings.mcp.auth.headers")}
                                </SelectItem>
                                <SelectItem value="oauth">
                                  {t("settings.mcp.auth.oauth")}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                            <FieldDescription>
                              {field.state.value === "oauth"
                                ? t("settings.mcp.auth.oauthHint")
                                : field.state.value === "headers"
                                  ? t("settings.mcp.headersHint")
                                  : t("settings.mcp.auth.noneHint")}
                            </FieldDescription>
                          </Field>
                        )}
                      </form.Field>

                      <form.Subscribe
                        selector={(state) => state.values.authType}
                      >
                        {(authType) =>
                          authType === "headers" ? (
                            <form.Field name="headers">
                              {(field) => (
                                <Field>
                                  <FieldLabel htmlFor={field.name}>
                                    {t("settings.mcp.headers")}
                                  </FieldLabel>
                                  <Textarea
                                    id={field.name}
                                    name={field.name}
                                    value={field.state.value}
                                    placeholder={t(
                                      "settings.mcp.headersPlaceholder"
                                    )}
                                    onBlur={field.handleBlur}
                                    onChange={(e) => {
                                      field.handleChange(e.target.value);
                                    }}
                                  />
                                </Field>
                              )}
                            </form.Field>
                          ) : null
                        }
                      </form.Subscribe>
                    </>
                  )
                }
              </form.Subscribe>

              <form.Field name="enabled">
                {(field) => (
                  <Field orientation="horizontal">
                    <Switch
                      id={field.name}
                      checked={field.state.value}
                      onCheckedChange={(checked) => {
                        field.handleChange(checked);
                      }}
                    />
                    <FieldLabel htmlFor={field.name}>
                      {t("settings.mcp.enabled")}
                    </FieldLabel>
                  </Field>
                )}
              </form.Field>

              <form.Field name="autoApprove">
                {(field) => (
                  <Field orientation="horizontal">
                    <Switch
                      id={field.name}
                      checked={field.state.value}
                      onCheckedChange={(checked) => {
                        field.handleChange(checked);
                      }}
                    />
                    <div>
                      <FieldLabel htmlFor={field.name}>
                        {t("settings.mcp.autoApprove")}
                      </FieldLabel>
                      <FieldDescription>
                        {t("settings.mcp.autoApproveDescription")}
                      </FieldDescription>
                    </div>
                  </Field>
                )}
              </form.Field>

              <form.Field name="searchOnDemand">
                {(field) => (
                  <Field orientation="horizontal">
                    <Switch
                      id={field.name}
                      checked={field.state.value}
                      onCheckedChange={(checked) => {
                        field.handleChange(checked);
                      }}
                    />
                    <div>
                      <FieldLabel htmlFor={field.name}>
                        {t("settings.mcp.searchOnDemand")}
                      </FieldLabel>
                      <FieldDescription>
                        {t("settings.mcp.searchOnDemandDescription")}
                      </FieldDescription>
                    </div>
                  </Field>
                )}
              </form.Field>
            </FieldGroup>
          </form>
        </div>

        {saveError ? (
          <p className="text-destructive text-xs" role="alert">
            {saveError}
          </p>
        ) : null}

        {testResult ? (
          <p
            className={cn(
              "text-xs",
              testResult.ok ? "text-emerald-600" : "text-destructive"
            )}
          >
            {testResult.ok
              ? t("settings.mcp.testOk", { count: testResult.toolCount })
              : t("settings.mcp.testFailed", {
                  error: testResult.error ?? "",
                })}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={testMutation.isPending}
            onClick={() => {
              void runTest();
            }}
          >
            {testMutation.isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <PlugZap />
            )}
            {t("settings.mcp.test")}
          </Button>
          <DialogClose
            className="min-w-20"
            render={<Button type="button" variant="outline" />}
          >
            {t("settings.mcp.cancel")}
          </DialogClose>
          <form.Subscribe
            selector={(state) => [state.canSubmit, state.isSubmitting] as const}
          >
            {([canSubmit, isSubmitting]) => (
              <Button
                className="min-w-20"
                type="submit"
                form={formId}
                disabled={!canSubmit || isSubmitting}
              >
                {isSubmitting && <Spinner data-icon="inline-start" />}
                {editingId
                  ? t("settings.mcp.update")
                  : t("settings.mcp.create")}
              </Button>
            )}
          </form.Subscribe>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function McpServerDeleteDialog({
  open,
  serverName,
  isSaving,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  readonly serverName: string | undefined;
  readonly isSaving: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useTranslation();

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("settings.mcp.deleteConfirm")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("settings.mcp.deleteDescription", {
              name: serverName ?? "",
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("settings.mcp.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={isSaving}
            loading={isSaving}
            onClick={onConfirm}
            variant="destructive"
          >
            {t("settings.mcp.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
