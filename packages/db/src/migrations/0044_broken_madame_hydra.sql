PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_outbox_item` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`run_id` text,
	`turn_id` text,
	`kind` text DEFAULT 'done' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`delivered_at` integer,
	`expired_at` integer
);
--> statement-breakpoint
INSERT INTO `__new_outbox_item`(`id`, `session_id`, `turn_id`, `created_at`, `delivered_at`, `expired_at`) SELECT `id`, `session_id`, `turn_id`, `created_at`, `delivered_at`, `expired_at` FROM `outbox_item`;--> statement-breakpoint
DROP TABLE `outbox_item`;--> statement-breakpoint
ALTER TABLE `__new_outbox_item` RENAME TO `outbox_item`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_outbox_session_run` ON `outbox_item` (`session_id`,`run_id`);--> statement-breakpoint
CREATE INDEX `idx_outbox_pending` ON `outbox_item` (`delivered_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_outbox_created` ON `outbox_item` (`created_at`);
