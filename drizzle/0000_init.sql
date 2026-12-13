CREATE TABLE `bans` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`place_id` text NOT NULL,
	`member_id` text,
	`until` text NOT NULL,
	`reason` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`place_id`) REFERENCES `places`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `bans_team` ON `bans` (`team_id`);--> statement-breakpoint
CREATE TABLE `confirm_tokens` (
	`token` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`tool` text NOT NULL,
	`input` text NOT NULL,
	`summary` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `daily_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`date` text NOT NULL,
	`candidates` text NOT NULL,
	`shown_place_ids` text NOT NULL,
	`seed` integer NOT NULL,
	`explore_used` integer DEFAULT 0 NOT NULL,
	`confirmed_place_id` text,
	`confirmed_by` text,
	`skipped_member_ids` text NOT NULL,
	`slack_ts` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`confirmed_place_id`) REFERENCES `places`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`confirmed_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `daily_sessions_team_date` ON `daily_sessions` (`team_id`,`date`);--> statement-breakpoint
CREATE TABLE `events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`team_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`tool` text NOT NULL,
	`input` text NOT NULL,
	`result` text,
	`undo` text,
	`source` text NOT NULL,
	`raw_text` text,
	`created_at` integer NOT NULL,
	`undone_at` integer
);
--> statement-breakpoint
CREATE INDEX `events_team_actor` ON `events` (`team_id`,`actor_id`);--> statement-breakpoint
CREATE TABLE `feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`member_id` text NOT NULL,
	`place_id` text NOT NULL,
	`date` text NOT NULL,
	`rating` integer,
	`aspects` text NOT NULL,
	`note` text,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`place_id`) REFERENCES `places`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_member_place_date` ON `feedback` (`member_id`,`place_id`,`date`);--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`name` text NOT NULL,
	`slack_user_id` text,
	`role` text DEFAULT 'member' NOT NULL,
	`settings` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_team_name` ON `members` (`team_id`,`name`);--> statement-breakpoint
CREATE TABLE `places` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`name` text NOT NULL,
	`genre` text NOT NULL,
	`category` text,
	`lat` real,
	`lng` real,
	`address` text,
	`distance_m` integer,
	`price_min` integer,
	`price_max` integer,
	`hours` text,
	`note` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`source_id` text,
	`source_url` text,
	`removed_at` integer,
	`removed_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `places_team` ON `places` (`team_id`);--> statement-breakpoint
CREATE INDEX `places_source` ON `places` (`team_id`,`source`,`source_id`);--> statement-breakpoint
CREATE TABLE `teams` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slack_channel` text,
	`lat` real,
	`lng` real,
	`address` text,
	`timezone` text DEFAULT 'Asia/Seoul' NOT NULL,
	`settings` text NOT NULL,
	`explore_credit` real DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `teams_name_unique` ON `teams` (`name`);--> statement-breakpoint
CREATE TABLE `visits` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`place_id` text NOT NULL,
	`date` text NOT NULL,
	`basis` text NOT NULL,
	`member_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`place_id`) REFERENCES `places`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `visits_team_date` ON `visits` (`team_id`,`date`);