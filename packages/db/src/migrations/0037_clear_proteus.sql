CREATE TABLE `plugin_install_record` (
	`install_id` text(36) PRIMARY KEY NOT NULL,
	`canonical_id` text NOT NULL,
	`kind` text NOT NULL,
	`format` text NOT NULL,
	`source_json` text NOT NULL,
	`pin_json` text NOT NULL,
	`active_revision` text NOT NULL,
	`previous_revision` text,
	`install_mode` text NOT NULL,
	`local_path` text,
	`runtime_name` text,
	`enabled` integer DEFAULT true NOT NULL,
	`default_for_all_bots` integer DEFAULT true NOT NULL,
	`disabled_components_json` text DEFAULT '[]' NOT NULL,
	`installed_by` text DEFAULT 'operator' NOT NULL,
	`dependents_json` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`error_summary` text,
	`installed_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_plugin_install_canonical` ON `plugin_install_record` (`canonical_id`);--> statement-breakpoint
CREATE INDEX `idx_plugin_install_enabled_status` ON `plugin_install_record` (`enabled`,`status`);