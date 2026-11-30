CREATE TABLE "proposal_number_counters" (
	"year" integer PRIMARY KEY NOT NULL,
	"last_seq" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Capture the existing high-water mark without changing any historical contract.
INSERT INTO "proposal_number_counters" ("year", "last_seq")
SELECT split_part("proposal_number", '/', 5)::integer,
       max(split_part(split_part("proposal_number", '/', 1), '.', 2)::numeric)::integer
FROM "contracts"
WHERE "proposal_number" ~ '^P\.[0-9]+/[^/]+/[^/]+/[IVX]+/[0-9]{4}$'
GROUP BY split_part("proposal_number", '/', 5)::integer;
