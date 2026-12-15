CREATE TABLE `artifact_fork_reference` (
	`session_id` text NOT NULL,
	`source_artifact_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	PRIMARY KEY(`session_id`, `source_artifact_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_artifact_fork_reference_artifact` ON `artifact_fork_reference` (`session_id`,`artifact_id`);