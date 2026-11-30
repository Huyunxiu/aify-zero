CREATE TABLE `session_event` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` text NOT NULL,
	`seq` integer NOT NULL,
	`type` text NOT NULL,
	`v` integer NOT NULL,
	`at` integer NOT NULL,
	`turn_id` text,
	`step_id` text,
	`run_id` text,
	`step_seq` integer,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_event_seq` ON `session_event` (`session_id`,`seq`);--> statement-breakpoint
CREATE INDEX `idx_event_page` ON `session_event` (`session_id`,`turn_id`,`step_seq`) WHERE type = 'step.settle';--> statement-breakpoint
ALTER TABLE `turn` ADD `run_id` text;--> statement-breakpoint
ALTER TABLE `turn` ADD `summary` text;