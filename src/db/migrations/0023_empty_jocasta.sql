CREATE TABLE "notificationPolicyOverrides" (
	"event" text NOT NULL,
	"channel" text NOT NULL,
	"enabled" boolean NOT NULL,
	CONSTRAINT "notificationPolicyOverrides_event_channel_pk" PRIMARY KEY("event","channel")
);
