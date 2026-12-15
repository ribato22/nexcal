-- Both backup and restore run this on PostgreSQL 16. Never export row contents.
SET TIME ZONE 'UTC';
SET DateStyle = 'ISO, YMD';
SELECT to_regclass('public.series_changes') IS NOT NULL AS has_history,
       to_regclass('public._prisma_migrations') IS NOT NULL AS has_migrations
\gset
\set history -
\if :has_history
  -- Fixed-width row digests keep the aggregate small. Match by ID, independent of
  -- restore order, locale, time zone and JSON column ordering.
  SELECT count(*) || ' ' || encode(sha256(coalesce(string_agg(
           sha256(convert_to(json_build_array(id, batch_id, booking_id, actor_id, actor_name,
             action, agreed_at, from_start, from_end, to_start, to_end, reason)::text, 'UTF8')),
           ''::bytea ORDER BY id COLLATE "C"), ''::bytea)), 'hex') AS history
    FROM public.series_changes
  \gset
\elif :has_migrations
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public._prisma_migrations WHERE migration_name = '20261215090000_series_changes'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL
  ) THEN 'missing' ELSE '-' END AS history
  \gset
\endif
