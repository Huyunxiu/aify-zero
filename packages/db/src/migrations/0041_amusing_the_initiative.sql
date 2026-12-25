CREATE TABLE `allow_rule` (
	`id` text(36) PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`kind` text NOT NULL,
	`rule_key` text NOT NULL,
	`server_identity` text,
	`transport_digest` text,
	`rule_json` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_allow_rule_scope_key` ON `allow_rule` (`scope`,`scope_id`,`rule_key`);--> statement-breakpoint
CREATE INDEX `idx_allow_rule_scope_created` ON `allow_rule` (`scope`,`scope_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_allow_rule_server_identity` ON `allow_rule` (`server_identity`);--> statement-breakpoint
CREATE INDEX `idx_allow_rule_kind_identity` ON `allow_rule` (`kind`,`server_identity`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_mcp_credential` (
	`server_id` text NOT NULL,
	`scope` text DEFAULT 'operator' NOT NULL,
	`scope_id` text DEFAULT 'operator' NOT NULL,
	`resource_key` text DEFAULT '' NOT NULL,
	`kind` text NOT NULL,
	`generation` integer DEFAULT 0 NOT NULL,
	`content` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`server_id`, `scope`, `scope_id`, `resource_key`, `kind`)
);
--> statement-breakpoint
INSERT INTO `__new_mcp_credential`("server_id", "scope", "scope_id", "resource_key", "kind", "generation", "content", "created_at", "updated_at") SELECT "server_id", 'operator', 'operator', '', "kind", "generation", "content", "created_at", "updated_at" FROM `mcp_credential`;--> statement-breakpoint
DROP TABLE `mcp_credential`;--> statement-breakpoint
ALTER TABLE `__new_mcp_credential` RENAME TO `mcp_credential`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_mcp_credential_scope` ON `mcp_credential` (`scope`,`scope_id`);--> statement-breakpoint
ALTER TABLE `bot` DROP COLUMN `allow_rules`;--> statement-breakpoint
ALTER TABLE `project` DROP COLUMN `allow_rules`;--> statement-breakpoint
ALTER TABLE `session` DROP COLUMN `allow_rules`;