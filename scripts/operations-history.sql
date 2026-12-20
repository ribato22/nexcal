-- Use the same snapshot as pg_dump. Only counts and aggregate digests leave PostgreSQL.
SET TIME ZONE 'UTC';
SET DateStyle = 'ISO, YMD';
SELECT to_regclass('public.deposit_request_decisions') IS NOT NULL AS has_decisions,
       to_regclass('public.deposit_review_requests') IS NULL OR
         to_regclass('public.payment_receipts') IS NULL AS missing_requests,
       to_regclass('public.expired_deposit_reviews') IS NULL AS missing_expired,
       to_regclass('public.whatsapp_follow_ups') IS NULL OR
         to_regclass('public.whatsapp_handling_events') IS NULL AS missing_whatsapp,
       to_regclass('public._prisma_migrations') IS NOT NULL AS has_migrations
\gset
\set operations -
\set ready false
\if :has_decisions
  \if :missing_expired
    \set operations missing-expired
  \elif :missing_requests
    \set operations missing
  \elif :missing_whatsapp
    \set operations missing-whatsapp
  \else
    \set ready true
  \endif
\elif :has_migrations
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM public._prisma_migrations WHERE migration_name = '20261220010000_deposit_request_decisions'
      AND finished_at IS NOT NULL AND rolled_back_at IS NULL
  ) THEN 'missing' ELSE '-' END AS operations
  \gset
\endif
\if :ready
  -- Version 1 counts requests and handling events. Include the dependent rows
  -- in each digest even when editing them does not change either count.
  -- Tag each row type, fix field order and sort by bytea to ignore locale and
  -- insertion order. NULL and an empty string have distinct JSON encodings.
  WITH dp AS (
    -- Also bind the scope, deadline, cancellation and receipt count consulted
    -- by openDepositRequest. A task may disappear without its request changing.
    SELECT true AS request, sha256(convert_to(json_build_array(
             'request', r.booking_id, r.organization_id, r.requested_by_id, r.requested_by_name, r.requested_at,
             b.user_id, u.organization_id, b.status, b.payment_status, b.total_price, b.dp_amount, b.payment_gateway,
             b.payment_due_at, b.payment_expired_at, b.midtrans_review_reason, b.legacy_payment_review, b.cancel_reason,
             (SELECT count(*) FROM public.payment_receipts p WHERE p.booking_id = b.id))::text, 'UTF8')) AS digest
      FROM public.deposit_review_requests r JOIN public.bookings b ON b.id = r.booking_id
      JOIN public.users u ON u.id = b.user_id
    UNION ALL
    SELECT false, sha256(convert_to(json_build_array(
             'decision', booking_id, deadline, reviewed_by_id, reviewed_by_name, reviewed_at, note)::text, 'UTF8'))
      FROM public.deposit_request_decisions
    UNION ALL
    SELECT false, sha256(convert_to(json_build_array(
             'refund-review', e.booking_id, e.reviewed_by_id, e.reviewed_by_name, e.reviewed_at,
             e.note, e.amount)::text, 'UTF8'))
      FROM public.expired_deposit_reviews e JOIN public.deposit_review_requests USING (booking_id)
  ), wa AS (
    SELECT true AS event, sha256(convert_to(json_build_array(
             'event', id, follow_up_id, booking_id, kind, action, actor_id, actor_name, at, expires_at)::text, 'UTF8')) AS digest
      FROM public.whatsapp_handling_events
    UNION ALL
    SELECT false, sha256(convert_to(json_build_array(
             'follow-up', id, booking_id, kind, reason, opened_at, reviewed_at, reviewed_visit_at,
             reviewed_practitioner, actor_id, actor_name, outcome)::text, 'UTF8'))
      FROM public.whatsapp_follow_ups
  )
  SELECT (SELECT count(*) FILTER (WHERE request) || ' ' ||
                 encode(sha256(coalesce(string_agg(digest, ''::bytea ORDER BY digest), ''::bytea)), 'hex') FROM dp)
         || ' ' ||
         (SELECT count(*) FILTER (WHERE event) || ' ' ||
                 encode(sha256(coalesce(string_agg(digest, ''::bytea ORDER BY digest), ''::bytea)), 'hex') FROM wa)
         AS operations
  \gset
\endif
