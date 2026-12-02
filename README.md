<h1 align="center">🗓️ NexCal</h1>

<p align="center">
  <strong>The Self-Hosted Booking Platform That Rivals Premium SaaS</strong><br/>
  Multi-provider scheduling, built-in payments, Google Calendar sync, WhatsApp notifications — all in a single Docker container you own.<br/>
  Zero subscription fees. Zero vendor lock-in. 100% yours.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-16-black?logo=nextdotjs" alt="Next.js 16" />
  <img src="https://img.shields.io/badge/TypeScript-5-blue?logo=typescript" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma" alt="Prisma 7" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-336791?logo=postgresql" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss" alt="Tailwind CSS 4" />
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker" alt="Docker" />
  <img src="https://img.shields.io/badge/License-MIT-green" alt="MIT License" />
</p>

---

## ✨ What is NexCal?

**NexCal** is a production-grade, self-hosted appointment scheduling platform built for **teams** — clinics with multiple doctors, salons with many stylists, consulting firms, studios, and any business with multiple practitioners.

Unlike other open-source booking tools, NexCal ships with features you'd normally pay $50+/month for: **built-in payment gateway, virtual consultations via Google Meet, business intelligence dashboard, smart scheduling engine, and WhatsApp notifications** — all running on your own server.

> **One `docker compose up` and you're live.** No sign-ups. No monthly fees. No data leaving your server.

---

## 🎯 Killer Features

### 💳 Built-in Payment Gateway (Midtrans)

Patients can pay a deposit or the full service price through Midtrans Snap.

| Feature | Detail |
|---------|--------|
| **SaaS-Ready Config** | Server Key, Client Key, and Production mode configured via Admin → Settings (no `.env` needed!) |
| **Gateway** | Midtrans Snap checkout with server-side verification |
| **DP (Down Payment) Support** | Set a deposit percentage per service. A verified deposit confirms the appointment and leaves the balance due. |
| **Cashier** | Record the outstanding balance once, including after the appointment. The portal and admin show how much has been received. |
| **Graceful Degradation** | No payment keys configured = payments disabled, booking works normally |
| **Patient Portal Payment** | "💳 Bayar Sekarang" button in patient self-service portal |

In **Admin → Settings**, select Sandbox or Production. From **Settings → Access Keys** in the same Midtrans environment, copy the **Server Key** and **Signature Secret Key** into their matching fields. The Server Key needs **Snap Checkout** write access to create a checkout and access to read transaction status. The Client Key can be left empty for redirect checkout. Older integrations can leave the signing secret unset if Midtrans still uses their original Server Key to sign notifications. [Midtrans access keys and permissions](https://docs.midtrans.com/docs/access-keys)

Set the **Payment Notification URL** in Midtrans to `https://YOUR-DOMAIN/api/payment/callback`. NexCal checks the notification signature with the signing secret, then uses the Server Key to confirm the order, IDR amount and payment state with the Get Status API. Replacing the stored signing secret takes effect immediately, so retries signed with the previous key will fail verification. The browser return page directs the patient to their private booking link. [Midtrans access keys](https://docs.midtrans.com/docs/access-keys) · [Midtrans notification setup](https://docs.midtrans.com/docs/https-notification-webhooks) · [Get transaction status](https://docs.midtrans.com/reference/get-transaction-status)

For a Rp200,000 service with a 50% deposit, a successful checkout records Rp100,000. The cashier can then record the remaining Rp100,000. The dashboard reports gross receipts in the period received, including receipts on subsequently cancelled appointments. A current checkout without a provider timestamp uses the first verified observation. A payment received after cancellation stays on the cancelled booking for review. Check it, refunds, chargebacks, reversals and excess payments against the merchant statement. Fees and refunds are excluded from the gross-receipts calculation.

**Upgrading an existing installation.** Older releases stored a single paid flag without an auditable amount or payment time. During migration, previously paid bookings with a positive price are marked **Perlu rekonsiliasi**. They keep their appointment status and are excluded from collection while under review. For online payments, resend the notification from the Midtrans dashboard. If the verified payment covers only a deposit, use **Admin → Reservasi → Rekonsiliasi pembayaran lama** to confirm the remaining balance against the cash records. For offline payments, use the same action to confirm the amount supported by records. Historical amounts with unknown receipt dates count towards the booking balance and are excluded from period reports.

Open **Dashboard → Tinjau pembayaran** to find bookings with a payment that needs review, including older or cancelled appointments. Search by patient or filter by appointment status to narrow the list. Staff see their own bookings and organization owners see their team's bookings.

### 💻 Virtual Consultations (Google Meet)

Turn any service into a virtual consultation with auto-generated Google Meet links.

| Feature | Detail |
|---------|--------|
| **Per-Service Toggle** | Mark services as "Konsultasi Online" from the service editor |
| **Auto-Generated Meet Links** | Google Meet link created automatically when admin confirms booking |
| **Confirmation Guard** | Virtual bookings cannot be confirmed if staff hasn't connected Google Calendar |
| **Patient Portal** | Meet link displayed in patient's self-service portal after confirmation |
| **Fallback UX** | Before confirmation, patients see "Tautan sedang diproses" placeholder |

### 📊 Business Intelligence Dashboard

Your admin dashboard is a **command center**, not just a schedule viewer.

| Component | What It Shows |
|-----------|---------------|
| 💰 **Cash received** | Dated gross receipts in rupiah for this month, with growth versus last month |
| 📈 **30-Day Trend** | Pure CSS bar chart — hover for daily breakdown, zero external libraries |
| 🏆 **Top Services** | Ranked with visual progress bars + revenue per service |
| 👥 **Staff Performance** | Bookings, completions, revenue per practitioner (Owner-only) |
| ⏳ **Operational Metrics** | Pending count, total completed, cancellation rate % |

> All analytics respect **RBAC**: Owner sees org-wide data, Staff sees only their own.

### ⏱️ Smart Scheduling Engine

Dual-layer buffer time system that prevents provider burnout and appointment overlap.

```
Booking A ends 10:30 (30 min service)
├── Buffer: 10 minutes
├── Block zone: 10:00 – 10:40
└── Next available slot: 10:40+
```

- **Per-service buffer times** — Emergency consultation gets 5 min, surgery gets 30 min
- **Real-time past-time filter** — Slots before current time are auto-disabled for today
- **Cancelled slot recycling** — Cancelled bookings release their time slot for re-booking

### 🏢 Multi-Provider & Team Management
- **Organization-first architecture** — All staff belong to a single org, data isolated by default
- **Role-Based Access Control (RBAC):** `OWNER` manages the entire team; `STAFF` manages their own
- **Staff Management Page** — Add new practitioners with one click (OWNER-only)
- **Provider Selection** — Customers choose their practitioner before picking a service
- **Auto-skip logic** — If only 1 provider exists, the step is seamlessly skipped

### 👤 Patient Self-Service Portal

Patients get a unique management link (`/booking/manage/[token]`) to:

- 📋 View booking details, status, and payment info
- 💳 Pay the initial deposit or full online charge and check the balance due at the cashier
- 💻 Access Google Meet link (for virtual services)
- 📅 Reschedule once by choosing an available time for the same practitioner. Both the current appointment and the new time must be at least 24 hours away.
- ❌ Cancel appointments (up to 24 hours before)

### 🏥 Admin Dashboard & Operations
- 📊 **Analytics Dashboard** — Revenue, trends, top services, staff performance
- 📋 **Booking Management** — Filter, search, manage with payment status badges
- ✅ **Status Actions** — Confirm (with payment guard), Complete, Cancel, No-Show
- 💰 **Mark as Paid** — Manual payment confirmation for cash/transfer payments
- 🗓️ **Schedule Editor** — Operating hours with multiple sessions per day
- 📅 **Date Overrides** — Block holidays, vacations, special dates
- 🏷️ **Service Management** — Custom prices, durations, colors, buffer times, virtual toggle

### ⚙️ Admin Settings (SaaS-Ready)

All integrations configured from the UI — **no `.env` file editing required for tenants**.

| Integration | Configuration |
|-------------|---------------|
| 💬 **WhatsApp** | MultiWA API URL, API Key, Session ID |
| 📆 **Google Calendar** | OAuth Client ID & Secret |
| 💳 **Midtrans** | Server Key, Signature Secret Key, optional Client Key, Production/Sandbox toggle |

### 🔗 Integrations
- 📢 **WhatsApp Notifications** — Auto-notify via [MultiWA](https://github.com/ribato22/MultiWA) on booking + payment confirmation
- 📆 **Google Calendar Sync** — Confirmed bookings → provider's Google Calendar with Meet link
- 💳 **Midtrans Payment** — Snap API with redirect-based payment flow
- 🔒 **Secure Auth** — Cookie-based authentication with bcrypt hashing

### 🛡️ Anti Double-Booking System

**Zero possibility of double bookings**, guaranteed by two independent safety layers:

| Layer | Mechanism | Where |
|-------|-----------|-------|
| **Layer 1** | Zod schema validation — rejects invalid time ranges | Server Action |
| **Layer 2** | Real-time slot availability re-check with status filter `['PENDING', 'CONFIRMED']` | Server Action |

Cancelled and no-show bookings are automatically excluded, freeing up slots for new patients.

---

## 🖥️ Tech Stack

| Category | Technology |
|----------|------------|
| Framework | Next.js 16 (App Router, React Server Components) |
| Language | TypeScript 5 (Strict mode) |
| Database | PostgreSQL 16 |
| ORM | Prisma 7 (with `@prisma/adapter-pg`) |
| Auth | Auth.js v5 (NextAuth) |
| Styling | Tailwind CSS v4 |
| Payments | Gateway-agnostic factory (Midtrans plugin included) |
| Video | Google Meet (via Calendar API) |
| Charts | Pure CSS (zero chart library dependencies) |
| Notifications | WhatsApp via MultiWA, Google Calendar sync |
| Containerization | Docker (multi-stage Alpine build, standalone output) |

---

## 🚀 Self-Hosting Guide

### Prerequisites
- [Docker](https://docs.docker.com/get-docker/) & [Docker Compose](https://docs.docker.com/compose/install/)
- That's it! 🎉

### Quick Start (Docker — Recommended)

```bash
# 1. Clone the repository
git clone https://github.com/ribato22/nexcal.git
cd nexcal

# 2. Create environment file
cp .env.production.example .env

# 3. Edit .env — set your passwords and auth secret
#    Generate auth secret: openssl rand -base64 32
nano .env

# 4. Wait for migrations and the login page to be ready
docker compose -f docker-compose.prod.yml up -d --build --wait

# 5. Create the first organization and owner on this installation
docker compose -f docker-compose.prod.yml exec app node prisma/first-owner.mjs
```

The app applies its database migrations on startup. The setup command prompts for the organization name, your name, email and password. Sign in at [localhost:3000/login](http://localhost:3000/login), create your first service under **Layanan** and set your hours under **Jadwal**. The public booking page will then offer your available times.

The setup command is for an empty installation. Running it again preserves the existing organization and login. For remote hosting, set `NEXT_PUBLIC_APP_URL` to the public URL and configure `APP_BIND_ADDRESS` for your reverse proxy. Before accepting real bookings, practice recovering the database on a separate instance. [Backup and restore guide](docs/backup-and-restore.md)

The booking migration uses PostgreSQL's `btree_gist` extension. For an existing deployment, ensure the migration role can install it or ask the database administrator to install it first. Resolve overlapping active bookings for the same provider before upgrading.

Keep the application server in the same scheduling time zone when upgrading or moving an existing installation. New bookings and reschedules store the selected calendar date explicitly. The portal, availability checks, and reports use the scheduled start time to handle older bookings whose stored date may be one day early. The upgrade adds an index and leaves historical rows intact. If an installation has used several server time zones, check appointments near midnight against their original confirmations before correcting historical records.

> 💡 **After first login**, go to **Admin → Settings** to configure Midtrans, WhatsApp, and Google Calendar — all from the UI!

### Optional multi-provider demo

For a separate, empty demo installation, set a custom `SEED_PASSWORD` in `.env` before starting Compose. Skip first-owner setup on that instance and run the following command to load example staff, services, schedules and bookings. Running the seed again resets the demo providers' schedules.

```bash
docker compose -f docker-compose.prod.yml exec app ./node_modules/.bin/prisma db seed
```

| Role | Email |
|------|-------|
| 👑 OWNER | `admin@kliniku.com` |
| 👤 STAFF | `dr.budi@kliniku.com` |
| 👤 STAFF | `bidan.sari@kliniku.com` |

Use the `SEED_PASSWORD` you set for these demo accounts.

### Local Development

Use Node.js 22 or later.

```bash
# Start PostgreSQL
docker compose up -d

# Install dependencies
npm install

# Apply the project migrations and create the first owner on an empty database
npx prisma migrate deploy
node --env-file=.env prisma/first-owner.mjs

# Start dev server
npm run dev
```

Run `sh tests/docker-smoke.sh` to verify startup, first-owner creation, optional demo seeding, legacy booking migration and slot reuse on an isolated Docker installation.

Run `npm run test:calendar` for calendar and timezone unit tests. To exercise booking creation, rescheduling, and the patient portal data with PostgreSQL, set `NEXCAL_TEST_DATABASE_URL` to a disposable database with the project migrations applied, then run `npm run test:booking-dates`. CI repeats the integration test in UTC, Jakarta, and Los Angeles.

With the same disposable database, run `npm run test:payments` for checkout, webhook retries, deposit and cashier balances, historical reconciliation and dashboard totals. The tests substitute local fixtures for Midtrans and send no real transactions.

### External calendar availability (Outlook / ICS)

In Outlook, open **Settings → Calendar → Shared calendars → Publish a calendar**, choose the smallest permission that exposes busy times, and copy the **ICS** link. In NexCal, sign in as the provider and paste it under **Admin → Settings → Kalender Eksternal (ICS)**. Other providers can use their public HTTPS or `webcal://` calendar link. Treat published links as private, since anyone with the link can read the published calendar.

NexCal reads busy times for that provider. Slot browsing may use a feed downloaded in the last minute. Booking and patient rescheduling recheck the feed before saving. If the feed cannot be read, those bookings wait until it is reachable again or the provider disconnects it. Calendar changes must first appear in the feed published by Outlook or the other provider. Timed events use their calendar time zones and all-day events use the NexCal server's calendar day. Feeds using `RDATE`, `RECURRENCE-ID;RANGE=THISANDFUTURE`, or recurrences every second or minute are unsupported. Run `npm run test:calendar` to check ICS handling.

---

## 📁 Project Structure

```
nexcal/
├── prisma/
│   ├── schema.prisma           # Database models (Organization, ServiceType, Booking)
│   ├── seed.ts                 # Demo data with realistic pricing
│   └── migrations/             # Version-controlled migrations
├── src/
│   ├── app/
│   │   ├── admin/              # Admin dashboard + analytics (RSC)
│   │   ├── booking/manage/     # Patient self-service portal
│   │   └── login/              # Auth page
│   ├── actions/
│   │   ├── analytics.ts        # BI engine (9 parallel RBAC queries)
│   │   ├── booking.ts          # Booking creation + payment flow
│   │   ├── admin-bookings.ts   # CRUD with payment + GCal guards
│   │   └── settings.ts         # Org settings (WhatsApp, GCal, Midtrans)
│   ├── components/
│   │   ├── booking/            # Public booking wizard (multi-step)
│   │   └── admin/              # Dashboard, tables, badges, settings forms
│   └── lib/
│       ├── payment/
│       │   ├── core.ts         # PaymentProvider interface + factory
│       │   └── midtrans.ts     # Midtrans Snap plugin (DB-first config)
│       ├── gcal.ts             # Google Calendar + Meet link generation
│       ├── slots.ts            # Slot engine with buffer time + past-time filter
│       └── rbac.ts             # Role-Based Access Control
├── Dockerfile                  # Multi-stage production build (standalone)
├── docker-compose.yml          # Dev (PostgreSQL only)
├── docker-compose.prod.yml     # Production (app + PostgreSQL)
└── docker-entrypoint.sh        # Apply migrations and start the app
```

---

## 🔧 Environment Variables

Owners configure Midtrans, Google Calendar and WhatsApp for their organization in **Admin → Settings**. If an organization has no Midtrans Server Key, NexCal can use the application process's `MIDTRANS_SERVER_KEY`, `MIDTRANS_SIGNATURE_SECRET_KEY`, `MIDTRANS_CLIENT_KEY` and `MIDTRANS_IS_PRODUCTION` together. The supplied production Compose deployment uses the admin settings for Midtrans.

NexCal checks the Server Key and optional Client Key against the selected environment before contacting Midtrans. If an existing organization has mismatched keys, correct them in **Admin → Settings** to resume online payments. Bookings and cashier payments remain available in the meantime.

### Server-Level (Required in `.env`)

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | ✅ | PostgreSQL connection string |
| `AUTH_SECRET` | ✅ | Secret for signing auth tokens (`openssl rand -base64 32`) |
| `AUTH_TRUST_HOST` | ✅ | Set `true` behind a reverse proxy |
| `NEXT_PUBLIC_APP_URL` | ✅ | Public URL (e.g., `https://booking.yourdomain.com`) |
| `NEXT_PUBLIC_APP_NAME` | ❌ | Display name (default: "NexCal") |
| `SEED_PASSWORD` | ❌ | Custom password required when running the demo seed |

### Tenant-Level (Configured via Admin → Settings UI)

| Integration | Fields |
|-------------|--------|
| 💳 Midtrans | Server Key, Signature Secret Key, optional Client Key, Production/Sandbox mode |
| 📆 Google Calendar | OAuth Client ID, Client Secret |
| 💬 WhatsApp | MultiWA URL, API Key, Session ID |

> See [`.env.production.example`](.env.production.example) for the full server template.

---

## 🌐 Deployment Recommendations

| Strategy | Best For | Pros | Cons |
|----------|----------|------|------|
| **Docker on VPS** (DigitalOcean, Hetzner, AWS EC2) | Full control, single-tenant | Complete ownership, predictable cost ($5-10/mo), easy backup | Manual SSL/updates |
| **Vercel + Neon/Supabase** | Serverless, zero-ops | Auto-scaling, free tier, built-in CDN | Cold starts, function timeouts, vendor lock-in |
| **Docker on Coolify/CapRover** | Self-hosted PaaS | Git-push deploy, auto-SSL, still your server | Learning curve |

**Our recommendation:** For an Indonesian SaaS MVP, **Docker on a $6/mo Hetzner VPS** with Caddy (auto-SSL) gives you the best cost-to-performance ratio. Add Cloudflare as CDN for free.

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).

---

## 🤝 Contributing

Contributions, issues, and feature requests are welcome!

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

---

## 💡 Roadmap

### ✅ Completed (v1.0 – v2.5)
- [x] Multi-provider support (organizations with OWNER/STAFF roles)
- [x] Staff management UI & provider-aware booking wizard
- [x] WhatsApp booking reminders (via [MultiWA](https://github.com/ribato22/MultiWA))
- [x] Google Calendar sync (1-way push on confirm)
- [x] ⏱️ Smart buffer time scheduling engine (v2.2)
- [x] 💳 Gateway-agnostic payment system + Midtrans plugin (v2.3)
- [x] 📊 Analytics dashboard with revenue tracking & BI (v2.4)
- [x] 💻 Virtual consultations with auto Google Meet links (v2.5)
- [x] 🏥 Patient self-service portal with reschedule/cancel (v2.5)
- [x] ⚙️ SaaS-ready admin settings — Midtrans, GCal, WhatsApp via UI (v2.5)
- [x] 🛡️ Payment guard, GCal error handling, past-time filter (v2.5)

### 🔮 Future (v3.0+)
- [ ] 🔄 Recurring bookings — Weekly/monthly subscription schedules
- [ ] 🌍 Multi-language support (i18n)
- [ ] 📱 Progressive Web App (PWA) with push notifications
- [ ] 🏪 Multi-tenant SaaS mode (shared instance, org isolation)

---

<p align="center">
  Made with ❤️ in Indonesia<br/>
  <strong>NexCal</strong> — Your schedule, your data, your rules.
</p>
