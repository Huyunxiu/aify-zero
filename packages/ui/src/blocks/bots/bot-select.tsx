import type { BotSummary } from "@workspace/agent-client";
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
import { ComposerButton } from "../composer";
import { BotAvatar } from "./bot-avatar";

export type BotSelectProps = {
  bots: BotSummary[];
  botId: string;
  onBotChange: (botId: string) => void;
  /** The id of the trigger, for a caller that addresses it. */
  triggerId?: string;
};

/**
 * Composer-level Bot picker.
 *
 * The trigger shows the Bot's face and name. The popup filters on both the
 * name and the description, and a pick commits at once.
 */
export function BotSelect({
  bots,
  botId,
  onBotChange,
  triggerId,
}: BotSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const itemById = useMemo(
    () => new Map(bots.map((bot) => [bot.id, bot])),
    [bots]
  );
  const selectItems = useMemo(
    () =>
      bots.map((bot) => ({
        keywords: bot.description === null ? undefined : [bot.description],
        label: bot.name,
        value: bot.id,
      })),
    [bots]
  );
  const value = bots.find((bot) => bot.id === botId) ?? bots[0];

  if (value === undefined) {
    return null;
  }

  return (
    <Select
      filter={(item, needle) => {
        const q = needle.trim().toLowerCase();
        if (q.length === 0) {
          return true;
        }
        const bot =
          typeof item.value === "string" ? itemById.get(item.value) : undefined;
        return bot === undefined
          ? false
          : bot.name.toLowerCase().includes(q) ||
              (bot.description ?? "").toLowerCase().includes(q);
      }}
      items={selectItems}
      onOpenChange={setOpen}
      onValueChange={(nextId) => {
        if (typeof nextId === "string") {
          onBotChange(nextId);
        }
      }}
      open={open}
      value={value.id}
    >
      <SelectTransparentTrigger
        id={triggerId}
        render={<ComposerButton className="max-w-44" />}
      >
        <BotAvatar
          avatarPath={value.avatarPath}
          botId={value.id}
          size="xs"
          version={value.updatedAt}
        />
        <span className="min-w-0 truncate">{value.name}</span>
      </SelectTransparentTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className="flex w-72 flex-col overflow-hidden"
      >
        <SelectInput
          aria-label={t("bots.search")}
          placeholder={t("bots.search")}
        />
        <SelectEmpty>{t("bots.noResults")}</SelectEmpty>
        <SelectScrollArea>
          {bots.map((bot) => (
            <SelectItem key={bot.id} label={bot.name} value={bot.id}>
              <BotAvatar
                avatarPath={bot.avatarPath}
                botId={bot.id}
                size="xs"
                version={bot.updatedAt}
              />
              <span className="truncate">{bot.name}</span>
            </SelectItem>
          ))}
        </SelectScrollArea>
      </SelectContent>
    </Select>
  );
}
