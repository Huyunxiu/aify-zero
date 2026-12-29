import { BotAvatar } from "@workspace/ui/blocks/bots/bot-avatar";
import { BotIcon } from "@workspace/ui/icons";

import { Avatar, AvatarFallback } from "../../components/avatar";

/**
 * The user's face: one letter.
 *
 * It stays a plain letter while a Bot turns its `botId` into a face, so a reader's own
 * turn never reads as a Bot turn.
 */
export const UserAvatar = () => (
  <Avatar className="mt-0.5" size="sm">
    <AvatarFallback aria-label="User">U</AvatarFallback>
  </Avatar>
);

/**
 * The least a face needs: which Bot, its name, and the file name of its image.
 *
 * The transcript draws a Bot's face, not its settings; a session read and a
 * Delegated Bot's record can both answer with this and nothing else.
 */
export type BotIdentity = {
  readonly id: string;
  readonly name: string;
  readonly avatarPath: string | null;
  /** A value that changes when the Bot does, so a replaced image is fetched again. */
  readonly updatedAt?: number;
};

/**
 * The assistant's face is the face of the Bot that said it.
 *
 * Until the Bot query answers, the row keeps a neutral glyph instead of dropping the
 * slot: a missing avatar would shift every line of the transcript by its width.
 */
export const AssistantAvatar = ({
  bot,
}: {
  readonly bot: BotIdentity | null | undefined;
}) => {
  if (!bot) {
    return (
      <Avatar className="mt-0.5" size="sm">
        <AvatarFallback aria-label="Assistant">
          <BotIcon />
        </AvatarFallback>
      </Avatar>
    );
  }

  return (
    <BotAvatar
      avatarPath={bot.avatarPath}
      botId={bot.id}
      className="mt-0.5"
      name={bot.name}
      size="sm"
      version={bot.updatedAt}
    />
  );
};
