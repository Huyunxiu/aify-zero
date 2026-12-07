ALTER TABLE `bot` ADD `delegation` text DEFAULT '{"mode":"none","botIds":[]}' NOT NULL;--> statement-breakpoint
ALTER TABLE `session` ADD `delegate_bot_id` text;--> statement-breakpoint
CREATE INDEX `idx_session_delegate_bot` ON `session` (`delegate_bot_id`);