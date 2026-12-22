CREATE TABLE "hardware_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'custom' NOT NULL,
	"preset_key" text,
	"cpu_name" text,
	"gpu_name" text,
	"ram_mb" integer,
	"vram_mb" integer,
	"disk_free_mb" integer,
	"os" text,
	"is_default_filter" boolean DEFAULT false NOT NULL,
	"created_at" bigint DEFAULT (EXTRACT(EPOCH FROM now()) * 1000)::bigint,
	"updated_at" bigint DEFAULT (EXTRACT(EPOCH FROM now()) * 1000)::bigint
);
--> statement-breakpoint
ALTER TABLE "hardware_profiles" ADD CONSTRAINT "hardware_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hardware_profiles_user_idx" ON "hardware_profiles" USING btree ("user_id");