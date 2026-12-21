CREATE TABLE `memory_dream_run` (
	`id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`trigger` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`session_ids` text DEFAULT '[]' NOT NULL,
	`changed_files` text DEFAULT '[]' NOT NULL,
	`model_provider_id` text,
	`model_id` text,
	`usage` text,
	`summary` text,
	`error` text,
	`started_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_memory_dream_run_scope_started` ON `memory_dream_run` (`scope`,`scope_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_memory_dream_run_started` ON `memory_dream_run` (`started_at`);--> statement-breakpoint
CREATE TABLE `session_memory_state` (
	`session_id` text PRIMARY KEY NOT NULL,
	`snapshot_text` text,
	`snapshot_breakdown` text,
	`snapshot_prefix_digest` text,
	`snapshot_frozen_at` integer,
	`snapshot_last_used_at` integer,
	`dreamed_until_turn_seq` integer DEFAULT 0 NOT NULL,
	`memory_enabled` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
DROP TABLE `bot_memory_consolidation`;