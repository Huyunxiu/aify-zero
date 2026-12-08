CREATE TABLE `transcript_turn` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bot_id` text NOT NULL,
	`session_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`role` text NOT NULL,
	`settled_at` integer NOT NULL,
	`text` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_transcript_turn_session_turn` ON `transcript_turn` (`session_id`,`turn_id`);--> statement-breakpoint
CREATE INDEX `idx_transcript_turn_bot_turn` ON `transcript_turn` (`bot_id`,`turn_id`);--> statement-breakpoint
CREATE INDEX `idx_transcript_turn_session_settled` ON `transcript_turn` (`session_id`,`settled_at`);--> statement-breakpoint
CREATE INDEX `idx_transcript_turn_bot_settled` ON `transcript_turn` (`bot_id`,`settled_at`);--> statement-breakpoint
-- The feature is unreleased, so the old index holds no row worth moving: replace
-- it with one over the ordinary table, which stores the words once.
DROP TABLE `transcript_fts`;--> statement-breakpoint
CREATE VIRTUAL TABLE `transcript_fts` USING fts5(
	`text`,
	content = 'transcript_turn',
	content_rowid = 'id',
	tokenize = 'trigram'
);
