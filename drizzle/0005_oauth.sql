CREATE TABLE `login_codes` (
	`hash` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`member_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `oauth_clients` (
	`client_id` text PRIMARY KEY NOT NULL,
	`info` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `kind` text DEFAULT 'personal' NOT NULL;--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `client_id` text;--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `refresh_hash` text;--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `access_expires_at` integer;--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `scope` text;--> statement-breakpoint
ALTER TABLE `api_tokens` ADD `resource` text;--> statement-breakpoint
CREATE UNIQUE INDEX `api_tokens_refresh_hash_unique` ON `api_tokens` (`refresh_hash`);