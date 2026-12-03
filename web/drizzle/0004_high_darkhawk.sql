CREATE TABLE "work_block_tasks" (
	"block_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"minutes_done" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_block_tasks_block_id_task_id_pk" PRIMARY KEY("block_id","task_id"),
	CONSTRAINT "work_block_tasks_minutes_not_negative" CHECK ("work_block_tasks"."minutes_done" >= 0)
);
--> statement-breakpoint
CREATE TABLE "work_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"event_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_blocks_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
ALTER TABLE "work_block_tasks" ADD CONSTRAINT "work_block_tasks_block_id_work_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."work_blocks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_block_tasks" ADD CONSTRAINT "work_block_tasks_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_blocks" ADD CONSTRAINT "work_blocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_blocks" ADD CONSTRAINT "work_blocks_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_block_tasks_task" ON "work_block_tasks" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "work_blocks_user" ON "work_blocks" USING btree ("user_id");