import { KubaiFolderIcon } from "@workspace/ui/blocks/folder-icon";
import type { ProjectSummary } from "@workspace/ui/blocks/projects/project-dialog";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Select,
  SelectContent,
  SelectEmpty,
  SelectInput,
  SelectItem,
  SelectTransparentTrigger,
} from "../../components/select";
import { SelectScrollArea } from "../../components/select-scroll-area";
import { cn } from "../../lib/utils";
import { ComposerButton } from "../composer";

/**
 * The item the picker uses: a project identity and its directory.
 * The directory is searchable, but stays hidden.
 */
type ProjectOption = {
  id: string;
  name: string;
  dir: string;
};

/** The "no project" row. A session without a project runs in the default dir. */
const NO_PROJECT_ID = "__none__";

export type ProjectSelectProps = {
  projects: ProjectSummary[];
  projectId: string | undefined;
  onProjectChange: (projectId: string | undefined) => void;
  /**
   * A session keeps the project it was created in: the row is written once,
   * and every later turn has to run in the same directories. A started session
   * can still open and search the list, but cannot change the value.
   */
  locked?: boolean;
  /** The label of the row that means "the Bot decides". */
  noneLabel?: string;
  /** The id of the trigger, for a caller that addresses it. */
  triggerId?: string;
};

/**
 * Composer-level project picker.
 *
 * The project is optional — a session with none runs in the default project —
 * so the list starts with a "no project" row rather than forcing a choice. The
 * input inside the popup filters on both the name and the primary directory.
 */
export function ProjectSelect({
  projects,
  projectId,
  onProjectChange,
  locked = false,
  noneLabel,
  triggerId,
}: ProjectSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const noProject = useMemo<ProjectOption>(
    () => ({
      id: NO_PROJECT_ID,
      name: noneLabel ?? t("projects.none"),
      dir: "",
    }),
    [noneLabel, t]
  );

  const items = useMemo<ProjectOption[]>(
    () => [
      noProject,
      ...projects.map((project) => ({
        id: project.id,
        name: project.name,
        dir: project.primaryDir,
      })),
    ],
    [noProject, projects]
  );

  const itemById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items]
  );

  const selectItems = useMemo(
    () =>
      items.map((item) => ({
        disabled: locked,
        keywords: item.dir ? [item.dir] : undefined,
        label: item.name,
        value: item.id,
      })),
    [items, locked]
  );

  const value =
    items.find((item) => item.id === (projectId ?? NO_PROJECT_ID)) ?? noProject;
  const isNone = value.id === NO_PROJECT_ID;

  return (
    <Select
      filter={(item, needle) => {
        const q = needle.trim().toLowerCase();
        if (q.length === 0) {
          return true;
        }
        const option =
          typeof item.value === "string" ? itemById.get(item.value) : undefined;
        return option
          ? option.name.toLowerCase().includes(q) ||
              option.dir.toLowerCase().includes(q)
          : false;
      }}
      items={selectItems}
      onOpenChange={setOpen}
      onValueChange={(nextId) => {
        if (!locked && typeof nextId === "string") {
          onProjectChange(nextId === NO_PROJECT_ID ? undefined : nextId);
        }
      }}
      open={open}
      value={value.id}
    >
      <SelectTransparentTrigger
        id={triggerId}
        render={
          <ComposerButton
            className={cn(
              "max-w-44",
              isNone && "text-muted-foreground",
              locked && "opacity-60"
            )}
            title={locked ? t("projects.locked") : undefined}
          />
        }
      >
        <KubaiFolderIcon open={open} size={16} />
        <span className="min-w-0 truncate">{value.name}</span>
      </SelectTransparentTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className="flex w-72 flex-col overflow-hidden"
      >
        {locked ? (
          <p className="-mx-1.5 -mt-1.5 mb-1.5 border-b px-3 py-2 text-muted-foreground text-xs">
            {t("projects.locked")}
          </p>
        ) : null}
        <SelectInput
          aria-label={t("projects.search")}
          placeholder={t("projects.search")}
        />
        <SelectEmpty>{t("projects.noResults")}</SelectEmpty>
        <SelectScrollArea>
          {items.map((item) => (
            <SelectItem
              disabled={locked}
              key={item.id}
              label={item.name}
              value={item.id}
            >
              <span
                className={cn(
                  "truncate",
                  item.id === NO_PROJECT_ID && "text-muted-foreground"
                )}
              >
                {item.name}
              </span>
            </SelectItem>
          ))}
        </SelectScrollArea>
      </SelectContent>
    </Select>
  );
}
