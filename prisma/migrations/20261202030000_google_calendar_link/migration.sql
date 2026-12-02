ALTER TABLE "users"
  ADD COLUMN "google_link_hash" TEXT,
  ADD COLUMN "google_link_verifier" TEXT,
  ADD COLUMN "google_link_expires_at" TIMESTAMP(3);
