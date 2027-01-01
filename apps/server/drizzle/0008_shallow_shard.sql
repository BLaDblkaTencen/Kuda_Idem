ALTER TABLE "events" ADD COLUMN "first_open" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "request_id" uuid;--> statement-breakpoint
-- Среди прежних открытий отмечаем только первое. Историю не удаляем.
UPDATE "events" SET "first_open" = true WHERE "id" IN (
  SELECT min("id") FROM "events" WHERE "name" = 'trip_opened'
  GROUP BY "trip_id", "user_id"
);--> statement-breakpoint
CREATE UNIQUE INDEX "events_first_open_idx" ON "events" USING btree ("trip_id","user_id") WHERE "events"."first_open";--> statement-breakpoint
CREATE UNIQUE INDEX "trips_organizer_request_idx" ON "trips" USING btree ("organizer_id","request_id");
