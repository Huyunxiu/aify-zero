CREATE TABLE `step_index` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`step_seq` integer NOT NULL,
	`step_id` text NOT NULL,
	`step_type` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`completed_at` integer,
	`event_seq` integer NOT NULL,
	`facet_mask` integer DEFAULT 0 NOT NULL,
	`action_mask` integer DEFAULT 0 NOT NULL,
	`duration_ms` integer,
	`total_tokens` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_step_index_session_turn_seq` ON `step_index` (`session_id`,`turn_id`,`step_seq`);--> statement-breakpoint
CREATE INDEX `idx_step_index_covering` ON `step_index` (`session_id`,`turn_id`,`step_seq`,`facet_mask`,`action_mask`,`step_type`,`status`,`event_seq`);--> statement-breakpoint
CREATE TABLE `step_tag` (
	`session_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`tag` text NOT NULL,
	`step_seq` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_step_tag_pk` ON `step_tag` (`session_id`,`turn_id`,`tag`,`step_seq`);--> statement-breakpoint
CREATE TABLE `trace_span` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`span_id` text NOT NULL,
	`trace_id` text NOT NULL,
	`parent_span_id` text,
	`session_id` text NOT NULL,
	`root_session_id` text NOT NULL,
	`run_id` text,
	`turn_id` text,
	`step_id` text,
	`step_seq` integer,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`action_category` text,
	`status` text NOT NULL,
	`entity_kind` text,
	`entity_id` text,
	`started_at` integer NOT NULL,
	`ended_at` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	`ttft_ms` integer,
	`tpot_ms` real,
	`wait_ms` integer DEFAULT 0 NOT NULL,
	`provider_id` text,
	`model_id` text,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`cache_read_tokens` integer DEFAULT 0 NOT NULL,
	`cache_write_tokens` integer DEFAULT 0 NOT NULL,
	`reasoning_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`context_tokens` integer,
	`request_digest` text,
	`request_summary` text,
	`attrs` text,
	`input_bytes` integer,
	`output_bytes` integer,
	`summary` text,
	`error_code` text,
	`error_text` text,
	`event_seq` integer NOT NULL,
	`ref_event_seq` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_trace_span_session_span` ON `trace_span` (`session_id`,`span_id`);--> statement-breakpoint
CREATE INDEX `idx_trace_span_session_time` ON `trace_span` (`session_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_trace_span_root_time` ON `trace_span` (`root_session_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_trace_span_session_turn` ON `trace_span` (`session_id`,`turn_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_trace_span_session_entity` ON `trace_span` (`session_id`,`entity_kind`,`entity_id`);--> statement-breakpoint
CREATE INDEX `idx_trace_span_parent` ON `trace_span` (`parent_span_id`);--> statement-breakpoint
CREATE INDEX `idx_trace_span_session_kind_dur` ON `trace_span` (`session_id`,`kind`,`duration_ms`);--> statement-breakpoint
CREATE INDEX `idx_trace_span_root_name_time` ON `trace_span` (`root_session_id`,`name`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_trace_span_session_status` ON `trace_span` (`session_id`,`status`);