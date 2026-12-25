CREATE TABLE `plugin_registry_source` (
	`source_id` text PRIMARY KEY NOT NULL,
	`namespace` text NOT NULL,
	`display_name` text NOT NULL,
	`adapter_kind` text NOT NULL,
	`url` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`builtin_preset` integer DEFAULT false NOT NULL,
	`auth_headers_json` text DEFAULT '{}' NOT NULL,
	`config_json` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_plugin_registry_source_namespace` ON `plugin_registry_source` (`namespace`);--> statement-breakpoint
CREATE INDEX `idx_plugin_registry_source_enabled_kind` ON `plugin_registry_source` (`enabled`,`adapter_kind`);