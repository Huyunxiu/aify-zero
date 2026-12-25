CREATE TABLE `plugin_config` (
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`canonical_id` text NOT NULL,
	`key` text NOT NULL,
	`value_json` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`scope`, `scope_id`, `canonical_id`, `key`)
);
--> statement-breakpoint
CREATE INDEX `idx_plugin_config_scope` ON `plugin_config` (`scope`,`scope_id`);--> statement-breakpoint
CREATE INDEX `idx_plugin_config_canonical` ON `plugin_config` (`canonical_id`);--> statement-breakpoint
CREATE TABLE `plugin_managed_secret` (
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`canonical_id` text NOT NULL,
	`key` text NOT NULL,
	`mode` text NOT NULL,
	`ciphertext_blob` blob,
	`iv_blob` blob,
	`auth_tag_blob` blob,
	`env_var_name` text,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`scope`, `scope_id`, `canonical_id`, `key`)
);
--> statement-breakpoint
CREATE INDEX `idx_plugin_managed_secret_scope` ON `plugin_managed_secret` (`scope`,`scope_id`);--> statement-breakpoint
CREATE INDEX `idx_plugin_managed_secret_canonical` ON `plugin_managed_secret` (`canonical_id`);--> statement-breakpoint
CREATE TABLE `plugin_url_secret_ack` (
	`scope` text NOT NULL,
	`scope_id` text NOT NULL,
	`canonical_id` text NOT NULL,
	`url_fingerprint` text NOT NULL,
	`confirmed_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`scope`, `scope_id`, `canonical_id`)
);
--> statement-breakpoint
CREATE INDEX `idx_plugin_url_secret_ack_scope` ON `plugin_url_secret_ack` (`scope`,`scope_id`);--> statement-breakpoint
CREATE INDEX `idx_plugin_url_secret_ack_canonical` ON `plugin_url_secret_ack` (`canonical_id`);--> statement-breakpoint
CREATE TABLE `workspace_trust` (
	`primary_dir` text PRIMARY KEY NOT NULL,
	`state` text DEFAULT 'untrusted' NOT NULL,
	`fingerprint` text,
	`reviewed_summary_json` text,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_workspace_trust_state` ON `workspace_trust` (`state`);--> statement-breakpoint
ALTER TABLE `bot` ADD `plugins_json` text DEFAULT '{"mode":"selected","installIds":[],"disabledInstallIds":[]}' NOT NULL;--> statement-breakpoint
UPDATE `bot` SET `plugins_json` = '{"mode":"all","installIds":[],"disabledInstallIds":[]}' WHERE `id` = 'default';--> statement-breakpoint
ALTER TABLE `project` ADD `plugins_json` text DEFAULT '{"installIds":[],"disabledInstallIds":[]}' NOT NULL;