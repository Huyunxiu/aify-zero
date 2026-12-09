CREATE TABLE `automation` (
	`id` text(36) PRIMARY KEY NOT NULL,
	`name` text,
	`prompt` text NOT NULL,
	`bot_id` text DEFAULT 'default' NOT NULL,
	`project_id` text,
	`model` text,
	`model_effort` text,
	`approval_policy` text DEFAULT 'edit' NOT NULL,
	`output_mode` text DEFAULT 'merged' NOT NULL,
	`recurrence` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`due_at` integer NOT NULL,
	`merged_session_id` text,
	`source_session_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_automation_due` ON `automation` (`enabled`,`due_at`);--> statement-breakpoint
CREATE INDEX `idx_automation_bot` ON `automation` (`bot_id`);--> statement-breakpoint
ALTER TABLE `session` ADD `automation_id` text;--> statement-breakpoint
CREATE INDEX `idx_session_automation_updated` ON `session` (`automation_id`,`updated_at`);--> statement-breakpoint
ALTER TABLE `timer` DROP COLUMN `recurrence`;