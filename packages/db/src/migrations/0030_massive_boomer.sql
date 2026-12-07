CREATE TABLE `bot_memory_consolidation` (
	`id` text PRIMARY KEY NOT NULL,
	`bot_id` text NOT NULL,
	`trigger` text DEFAULT 'manual' NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`watermark_before` integer,
	`watermark_after` integer,
	`changed_files` text DEFAULT '[]' NOT NULL,
	`summary` text,
	`usage` text,
	`error` text,
	`started_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE INDEX `idx_bot_memory_consolidation_bot_started` ON `bot_memory_consolidation` (`bot_id`,`started_at`);--> statement-breakpoint
CREATE VIRTUAL TABLE `transcript_fts` USING fts5(
	`content`,
	`session_id` UNINDEXED,
	`turn_id` UNINDEXED,
	`bot_id` UNINDEXED,
	`role` UNINDEXED,
	`settled_at` UNINDEXED,
	tokenize = 'trigram'
);
