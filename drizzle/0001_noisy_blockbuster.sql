CREATE TABLE `provider_circuits` (
	`scope` varchar(128) NOT NULL,
	`blockedUntil` timestamp,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `provider_circuits_scope` PRIMARY KEY(`scope`)
);
--> statement-breakpoint
CREATE TABLE `quota_buckets` (
	`id` int AUTO_INCREMENT NOT NULL,
	`scope` varchar(128) NOT NULL,
	`windowType` enum('minute','day') NOT NULL,
	`windowKey` varchar(32) NOT NULL,
	`requestCount` int NOT NULL DEFAULT 0,
	`tokenCount` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `quota_buckets_id` PRIMARY KEY(`id`),
	CONSTRAINT `quota_buckets_scope_window_uq` UNIQUE(`scope`,`windowType`,`windowKey`)
);
--> statement-breakpoint
CREATE TABLE `quota_reservations` (
	`id` varchar(64) NOT NULL,
	`scope` varchar(128) NOT NULL,
	`minuteWindowKey` varchar(32) NOT NULL,
	`dayWindowKey` varchar(32) NOT NULL,
	`reservedTokens` int NOT NULL,
	`actualTokens` int,
	`priority` enum('interactive','background') NOT NULL,
	`kind` enum('video','token-count','retry','text') NOT NULL,
	`status` enum('reserved','settled','released','charged') NOT NULL DEFAULT 'reserved',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`finalizedAt` timestamp,
	CONSTRAINT `quota_reservations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `quota_reservations_scope_created_idx` ON `quota_reservations` (`scope`,`createdAt`);--> statement-breakpoint
CREATE INDEX `quota_reservations_status_created_idx` ON `quota_reservations` (`status`,`createdAt`);