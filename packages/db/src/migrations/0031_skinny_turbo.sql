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
-- The recall index moves to external content. Copy the words and the metadata
-- that the old table held, then index `transcript_turn` instead of storing the
-- text a second time.
INSERT OR IGNORE INTO `transcript_turn` (`bot_id`, `session_id`, `turn_id`, `role`, `settled_at`, `text`)
SELECT `bot_id`, `session_id`, `turn_id`, `role`, `settled_at`, `content` FROM `transcript_fts`;--> statement-breakpoint
DROP TABLE `transcript_fts`;--> statement-breakpoint
CREATE VIRTUAL TABLE `transcript_fts` USING fts5(
	`text`,
	content = 'transcript_turn',
	content_rowid = 'id',
	tokenize = 'trigram'
);--> statement-breakpoint
INSERT INTO `transcript_fts` (`rowid`, `text`) SELECT `id`, `text` FROM `transcript_turn`;
