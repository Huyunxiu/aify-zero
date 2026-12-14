CREATE TABLE `artifact_revision` (
	`id` text(36) PRIMARY KEY NOT NULL,
	`artifact_id` text NOT NULL,
	`session_id` text NOT NULL,
	`revision_number` integer NOT NULL,
	`turn_id` text,
	`step_id` text,
	`tool_call_id` text,
	`description` text,
	`entry_path` text,
	`source_path` text,
	`total_bytes` integer NOT NULL,
	`file_count` integer NOT NULL,
	`files` text NOT NULL,
	`blob_owner_session_id` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_artifact_revision_number` ON `artifact_revision` (`artifact_id`,`revision_number`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_artifact_revision_tool_call` ON `artifact_revision` (`session_id`,`tool_call_id`) WHERE tool_call_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_artifact_revision_session` ON `artifact_revision` (`session_id`,`deleted_at`,`created_at`);--> statement-breakpoint
CREATE TABLE `artifact` (
	`id` text(36) PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`bot_id` text DEFAULT 'default' NOT NULL,
	`key` text NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`latest_revision` integer DEFAULT 1 NOT NULL,
	`archived_at` integer,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_artifact_session_key` ON `artifact` (`session_id`,`key`) WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE INDEX `idx_artifact_session_updated` ON `artifact` (`session_id`,`deleted_at`,`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_artifact_bot_updated` ON `artifact` (`bot_id`,`deleted_at`,`updated_at`);