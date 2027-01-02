CREATE TABLE `computer_pairing_code` (
	`id` text(36) PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`computer_name` text,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`computer_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_computer_pairing_code_hash` ON `computer_pairing_code` (`code_hash`);--> statement-breakpoint
CREATE INDEX `idx_computer_pairing_code_expires` ON `computer_pairing_code` (`expires_at`);--> statement-breakpoint
CREATE TABLE `computer` (
	`id` text(36) PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`transport` text DEFAULT 'ws' NOT NULL,
	`status` text DEFAULT 'offline' NOT NULL,
	`os` text,
	`arch` text,
	`shells` text DEFAULT '[]' NOT NULL,
	`supported_isolation_tiers` text DEFAULT '["direct"]' NOT NULL,
	`default_isolation_tier` text DEFAULT 'direct' NOT NULL,
	`env` text DEFAULT '{}' NOT NULL,
	`token_hash` text,
	`ssh_config` text,
	`mcp_servers` text DEFAULT '[]' NOT NULL,
	`protocol_version` integer,
	`last_seen_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_computer_status` ON `computer` (`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_computer_token_hash` ON `computer` (`token_hash`);--> statement-breakpoint
CREATE TABLE `session_sandbox_handle` (
	`session_id` text PRIMARY KEY NOT NULL,
	`computer_id` text DEFAULT 'local' NOT NULL,
	`isolation_tier` text NOT NULL,
	`adapter_name` text NOT NULL,
	`physical_id` text NOT NULL,
	`image` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_session_sandbox_handle_computer` ON `session_sandbox_handle` (`computer_id`);--> statement-breakpoint
DROP INDEX `idx_project_primary_dir`;--> statement-breakpoint
ALTER TABLE `project` ADD `computer_id` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_project_computer_primary_dir` ON `project` (`computer_id`,`primary_dir`);--> statement-breakpoint
CREATE INDEX `idx_project_computer` ON `project` (`computer_id`);--> statement-breakpoint
ALTER TABLE `allow_rule` ADD `computer_id` text;--> statement-breakpoint
CREATE INDEX `idx_allow_rule_computer` ON `allow_rule` (`computer_id`);--> statement-breakpoint
UPDATE `allow_rule`
SET
	`computer_id` = 'local',
	`rule_json` = json_set(`rule_json`, '$.computerId', 'local'),
	`rule_key` = CASE
		WHEN `kind` = 'command' AND `rule_key` NOT LIKE 'command:local:%' THEN 'command:local:' || substr(`rule_key`, 9)
		WHEN `kind` = 'path' AND `rule_key` NOT LIKE 'path:local:%' THEN 'path:local:' || substr(`rule_key`, 6)
		ELSE `rule_key`
	END
WHERE `scope` = 'bot' AND `kind` IN ('command', 'path') AND `computer_id` IS NULL;--> statement-breakpoint
ALTER TABLE `automation` ADD `computer_id` text;--> statement-breakpoint
CREATE INDEX `idx_automation_computer` ON `automation` (`computer_id`);--> statement-breakpoint
ALTER TABLE `session` ADD `computer_id` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_session_computer` ON `session` (`computer_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_bot` (
	`id` text(36) PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`avatar_path` text,
	`description` text,
	`instructions` text,
	`default_model` text,
	`default_effort` text,
	`default_approval_policy` text DEFAULT 'edit' NOT NULL,
	`tool_groups` text DEFAULT '{"files":true,"shell":true,"web":true,"jobs":true,"timers":true,"subagent":true}' NOT NULL,
	`sandbox` text DEFAULT '{"defaultComputerId":null,"isolationTier":"inherit","isolateHome":false}' NOT NULL,
	`env` text DEFAULT '{}' NOT NULL,
	`skills` text DEFAULT '{"globalMode":"none","globalNames":[]}' NOT NULL,
	`mcp` text DEFAULT '{"globalMode":"selected","globalServerIds":[],"servers":[]}' NOT NULL,
	`plugins_json` text DEFAULT '{"mode":"selected","installIds":[],"disabledInstallIds":[]}' NOT NULL,
	`delegation` text DEFAULT '{"mode":"none","botIds":[]}' NOT NULL,
	`include_global_context` integer DEFAULT false NOT NULL,
	`compaction` text,
	`run_guard` text,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_bot`(
	`id`,
	`name`,
	`avatar_path`,
	`description`,
	`instructions`,
	`default_model`,
	`default_effort`,
	`default_approval_policy`,
	`tool_groups`,
	`sandbox`,
	`env`,
	`skills`,
	`mcp`,
	`plugins_json`,
	`delegation`,
	`include_global_context`,
	`compaction`,
	`run_guard`,
	`deleted_at`,
	`created_at`,
	`updated_at`
)
SELECT
	`id`,
	`name`,
	`avatar_path`,
	`description`,
	`instructions`,
	`default_model`,
	`default_effort`,
	`default_approval_policy`,
	`tool_groups`,
	CASE
		WHEN json_extract(`sandbox`, '$.isolationTier') IS NOT NULL THEN `sandbox`
		WHEN json_extract(`sandbox`, '$.image') IS NOT NULL THEN json_object(
			'defaultComputerId', NULL,
			'isolationTier', CASE json_extract(`sandbox`, '$.adapter')
				WHEN 'host' THEN 'direct'
				WHEN 'isolated' THEN 'os'
				WHEN 'apple-container' THEN 'container'
				ELSE 'inherit'
			END,
			'image', json_extract(`sandbox`, '$.image'),
			'isolateHome', CASE WHEN json_extract(`sandbox`, '$.isolateHome') = 1 THEN json('true') ELSE json('false') END
		)
		ELSE json_object(
			'defaultComputerId', NULL,
			'isolationTier', CASE json_extract(`sandbox`, '$.adapter')
				WHEN 'host' THEN 'direct'
				WHEN 'isolated' THEN 'os'
				WHEN 'apple-container' THEN 'container'
				ELSE 'inherit'
			END,
			'isolateHome', CASE WHEN json_extract(`sandbox`, '$.isolateHome') = 1 THEN json('true') ELSE json('false') END
		)
	END,
	`env`,
	`skills`,
	`mcp`,
	`plugins_json`,
	`delegation`,
	`include_global_context`,
	`compaction`,
	`run_guard`,
	`deleted_at`,
	`created_at`,
	`updated_at`
FROM `bot`;--> statement-breakpoint
DROP TABLE `bot`;--> statement-breakpoint
ALTER TABLE `__new_bot` RENAME TO `bot`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_bot_deleted_created` ON `bot` (`deleted_at`,`created_at`);
