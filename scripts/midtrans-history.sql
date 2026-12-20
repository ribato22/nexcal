-- Read the same PostgreSQL snapshot as the dump. Only the attempt count
-- and one aggregate digest leave the database.
SET TIME ZONE 'UTC';
SET DateStyle = 'ISO, YMD';
SELECT to_regclass('public.midtrans_recovery_checks') IS NOT NULL AS has_checks,
       to_regclass('public._prisma_migrations') IS NOT NULL AS has_migrations
\gset
\set midtrans -
\if :has_checks
  WITH entries AS (
    SELECT true AS attempt, sha256(convert_to(json_build_array(
      'check', booking_id, attempt, scheduled_for, started_at, finished_at, outcome, needs_review
    )::text, 'UTF8')) AS digest
    FROM public.midtrans_recovery_checks
    UNION ALL
    -- A lost retry can strand an order before its first attempt. Also cover
    -- completed checks so a previously closed schedule cannot silently reopen.
    SELECT false, sha256(convert_to(json_build_array(
      'order', b.id, b.user_id, u.organization_id, b.status, b.payment_status, b.payment_gateway,
      b.payment_ref_id, b.payment_due_at, b.payment_expired_at, b.midtrans_next_check_at,
      b.total_price, b.dp_amount, b.legacy_payment_review, b.midtrans_review_reason,
      (SELECT json_agg(json_build_array(p.id, p.source, p.amount, p.received_at) ORDER BY p.id COLLATE "C")
         FROM public.payment_receipts p WHERE p.booking_id = b.id)
    )::text, 'UTF8'))
    FROM public.bookings b JOIN public.users u ON u.id = b.user_id
    WHERE b.midtrans_next_check_at IS NOT NULL OR EXISTS (
      SELECT 1 FROM public.midtrans_recovery_checks c WHERE c.booking_id = b.id
    )
  )
  SELECT count(*) FILTER (WHERE attempt) || ' ' ||
         encode(sha256(coalesce(string_agg(digest, ''::bytea ORDER BY digest), ''::bytea)), 'hex') AS midtrans
  FROM entries
  \gset
\elif :has_migrations
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public._prisma_migrations WHERE migration_name = '20261220130000_midtrans_outage_recovery'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL
  ) THEN 'missing' ELSE '-' END AS midtrans
  \gset
\endif
