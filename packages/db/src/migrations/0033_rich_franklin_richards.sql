ALTER TABLE `bot` ADD `allow_rules` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `project` ADD `allow_rules` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `session` ADD `allow_rules` text DEFAULT '[]' NOT NULL;