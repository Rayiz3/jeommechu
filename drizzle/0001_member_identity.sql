ALTER TABLE `members` ADD `deactivated_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `members_team_slack` ON `members` (`team_id`,`slack_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `teams_slack_channel` ON `teams` (`slack_channel`);