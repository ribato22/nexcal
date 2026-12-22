# NexCal roadmap

## 2.43.1 — self-hosted clinics

One installation serves one independent practice. The patient chooses a practitioner and time. Staff follow the appointment and collect its balance. The owner reviews individual receipts and gross receipts for the practice.

| Available in the 2.43 release line | What a clinic can do |
|---|---|
| Scheduling and Buku Janji | Owners and receptionists can reschedule an upcoming visit with an active practitioner, or transfer one from a deactivated practitioner after the patient agrees. The visit keeps its booking ID and payment history. Set practitioner hours and service buffer times, import blocked times from an ICS calendar, and test the first available appointment from the dashboard. [Hari ini](docs/daily-operations-design.md) combines the clinic’s schedule and pending tasks for receptionists and owners. |
| Payments | Collect a Midtrans deposit, settle the balance at the cashier, and review the two receipts on one booking. Owners can find upcoming visits with missing checkout links from their dashboard, recover a link on the original booking, and check a payment with Midtrans when a receipt is missing. |
| Cashier cancellations | For a visit paid in full by cash or bank transfer without online checkout, the owner can track partial returns on the original receipt and close the task when the entire payment has been returned. |
| Missing deposits | Receptionists can [flag a missing Midtrans deposit](docs/daily-operations-design.md#menindaklanjuti-dp) for the owner. Two receptionists flagging the same booking create one task. An on-time receipt clears it. After expiry, the owner can record that no payment was found. Any later payment still needs review. |
| Cancellations with a Midtrans deposit | A patient, practitioner or owner can cancel an appointment. A verified deposit creates one owner task whether it arrives before or after cancellation. For [clinic cancellations](docs/daily-operations-design.md#jika-praktisi-atau-pemilik-membatalkan-reservasi), the owner sees who cancelled and when. If the cashier collected the balance, the same task tracks both receipts. Return each payment and record it against its original receipt before closing the review. The replacement patient's slot stays booked. |
| Late payments on cancelled visits | Track one owner task for the full cashier receipt and an additional Midtrans deposit or full payment. Account for prior refunds on each receipt, preserve earlier decisions and close at zero net. |
| Late Midtrans deposits | If a deposit arrives after full payment at the cashier, patients can see how much the clinic has returned and any excess still due. Once the full excess has been refunded and recorded, the owner can close the review with a dated note. |
| Missing notifications and expired orders | After an outage, owners can review automatic Midtrans checks and document a missing deposit without creating a receipt. A verified deposit or full payment on an expired booking automatically appears as [one owner task in Hari ini](docs/daily-operations-design.md#jika-batas-pembayaran-sudah-lewat), even without a receptionist request. The replacement patient keeps the slot. Restore drills check the attempts, scheduled retries and owner decisions. |
| Refunds | If another tab has already recorded a refund, staff can review the updated booking balance before recording a separate return. |
| Cash closing | Record how refunds were paid, save the daily drawer count and reopen it from monthly history. Owners can inspect later transactions and their cash impact, then record a dated review note. Another transaction flags the day for a fresh review. |
| Integrations | Link a practitioner's Google Calendar, generate Google Meet for virtual services, offer opt-in WhatsApp reminders through MultiWA and send signed booking webhooks. Owners and receptionists can [hand off unresolved WhatsApp cases](docs/daily-operations-design.md#saat-berganti-sif) across appointment dates and check earlier decisions in Notifikasi. Assign a case for ten minutes and return it to the queue for another operator. Ask patients to confirm the country code for a number starting with a bare 8. [Review an ambiguous number](docs/reminder-pilot.md#nomor-tidak-valid) before contacting the patient through an agreed channel. |
| Operations | Install the tagged container or build from source, create the first owner and recover an existing owner's access from the host. Verify the clinic's HTTPS address and callback URLs, check database readiness, and run the backup, freshness check and restore-drill commands. Check the startup status of both services and allow up to 90 seconds for PostgreSQL to shut down. |
| Recovery and training | Schedule SSH copies and weekly PostgreSQL restore drills on a recovery host. Receive alerts when a copy or drill fails or becomes overdue. Compare receipts, refunds and closing records. Check waiting list assignments, deadlines and the latest action. Verify series changes, deposit checks, owner decisions and WhatsApp handoffs against the original backup snapshot. Backups made with the current script let NexCal hold old WhatsApp deliveries for review on restore. |
| Return visits | Receptionists can open the calendar for the same practitioner and service from an earlier visit. The practice clinic lets staff rehearse choosing an alternative time when the requested slot is full. |
| Waiting list | Visible tabs check upcoming openings and assignments every 20 seconds. Owners and receptionists can record a reply and hand off an unanswered call after 15 minutes. A regular booking can still take the opening until a patient agrees and the operator saves the visit. |
| Weekly follow-ups | Owners and receptionists can schedule 2–12 weeks, change one visit, move future visits together or cancel the remaining dates. Each visit keeps its own payments. The clinic can review the patient's agreement and the changes made by staff. Staff can record separate WhatsApp reminder consent when scheduling eligible visits. Preview, print or share an up-to-date patient schedule without staff notes or private booking links. |
| System health | Owners can check database access, Midtrans reviews and integration failures. Optional reports show the [local backup](docs/backup-and-restore.md#tampilkan-status-cadangan-kepada-pemilik), [recovery copy and weekly restore drill](docs/backup-and-restore.md#pantau-server-pemulihan-dari-nexcal) separately. Check the age of each copy and whether the last drill verified deposit reviews and WhatsApp handoffs. |
| Changes from another tab | Patients review the latest appointment before cancelling or rescheduling. Practitioners review it before changing status, and receptionists choose a new time if a colleague has already moved the visit. The server blocks completion and no-show actions before the latest scheduled start. |

See the [changelog](CHANGELOG.md) for the release history and the [installation guide](README.md#self-hosting-guide) for supported deployment paths.

## Service pricing and daily cash closing in 2.8

- Staff can preview the online charge and cashier balance while editing a service. The preview uses the same whole-rupiah calculation and payment configuration as the patient booking flow.
- For daily cash closing, open **Laporan penerimaan**, choose **Harian** and the receipt date, then select **Unduh CSV harian**. The download includes one row per dated receipt in the current view, across all pages. When a booking filter is active, **Unduh CSV reservasi** exports that booking's receipts for the selected day. The gross amount column contains whole rupiah and each timestamp includes its local UTC offset.

## Candidates for a future release

The [return-visit study](docs/return-visit-study.md) compares the shortcut introduced in v2.19.0 with manual selection when the preferred time is full.

| Candidate | Question to validate with clinics |
|---|---|
| Reminder preferences | Which practices need a lead time other than the current 24 hours? |
| Notification follow-up | Can the next receptionist identify which WhatsApp deliveries still need attention without contacting the same patient twice? |
| Alternative notifications | Which practices need an email fallback when WhatsApp delivery is unavailable? |
| Additional languages and mobile access | Which patient and staff tasks need translation, offline access or installation on a phone? |

Use a GitHub issue to share a workflow, how staff handle it today and a synthetic example that would demonstrate the improvement. Omit real patient details.

## Historical roadmap from v2.4.0

The original proposals below record the project’s direction at v2.4.0. Their target versions, API sketches and priorities reflect that period. The overview above describes the current release.

<details>
<summary>Read the original milestones, design proposals and contributor guidance</summary>

> **Release at the time:** v2.4.0 (Stable)
> **Project status at the time:** Feature-frozen. Accepting bug fixes and community contributions only.

This document outlines the long-term vision for NexCal. If you're a contributor interested in building any of these features, please open an issue to discuss the approach before starting work.

---

## ✅ Completed (v1.0 – v2.4)

| Version | Feature | Status |
|---------|---------|--------|
| v1.0 | Multi-provider booking system with RBAC | ✅ Shipped |
| v1.0 | 3-layer anti double-booking engine | ✅ Shipped |
| v1.0 | WhatsApp reminders via MultiWA | ✅ Shipped |
| v1.0 | Google Calendar sync (1-way push) | ✅ Shipped |
| v2.0 | Organization & staff management | ✅ Shipped |
| v2.2 | Smart scheduling engine (dual-layer buffer times) | ✅ Shipped |
| v2.3 | Gateway-agnostic payment system (Midtrans plugin) | ✅ Shipped |
| v2.3 | Payment webhook with auto-confirm + WhatsApp receipt | ✅ Shipped |
| v2.4 | Business intelligence dashboard (revenue, trends, staff perf) | ✅ Shipped |

---

## 🔮 v3.0 — "Global Scheduling Platform"

Two major features that transform NexCal from a physical booking tool into a global virtual consulting and subscription scheduling platform.

---

### 🎥 Feature 1: Virtual Consulting — Auto-Generated Meeting Links

**Problem:** Online consultants, therapists, tutors, and telemedicine providers need booking systems that automatically provision video conference rooms. Currently, they manually create Zoom links and paste them into messages — error-prone and unprofessional.

**Solution:** NexCal auto-generates meeting links when a virtual service is booked.

#### User Flow

```
1. Admin marks a service as "Virtual" or "Hybrid" in Service Management
2. Customer books the service through the normal booking wizard
3. NexCal auto-generates a Zoom or Google Meet link via API
4. Meeting link is sent to the customer via WhatsApp and stored in booking
5. At appointment time → 1-click join from both customer and admin dashboard
6. After appointment → meeting link auto-expires
```

#### Proposed Architecture

```
src/lib/meeting/
├── core.ts           # MeetingProvider interface + factory
│                     # (same plugin pattern as lib/payment/)
├── zoom.ts           # Zoom Server-to-Server OAuth + Create Meeting API
└── google-meet.ts    # Google Calendar API (existing OAuth reusable)
```

**Interface Design:**

```typescript
// lib/meeting/core.ts

interface MeetingProvider {
  createMeeting(params: {
    topic: string;
    startTime: Date;
    durationMinutes: number;
    hostEmail?: string;
  }): Promise<{
    meetingUrl: string;
    meetingId: string;
    hostUrl?: string;    // Host-specific URL (Zoom)
    password?: string;   // Meeting password (Zoom)
  }>;

  cancelMeeting(meetingId: string): Promise<void>;
}

function getMeetingProvider(): MeetingProvider | null {
  switch (process.env.DEFAULT_MEETING_PROVIDER) {
    case "ZOOM": return new ZoomProvider();
    case "GOOGLE_MEET": return new GoogleMeetProvider();
    default: return null;
  }
}
```

**Schema Changes:**

```prisma
enum ServiceMode {
  PHYSICAL
  VIRTUAL
  HYBRID
}

model ServiceType {
  // ... existing fields
  mode            ServiceMode @default(PHYSICAL)
}

model Booking {
  // ... existing fields
  meetingUrl       String?
  meetingProvider   String?
  meetingId        String?
}
```

**Environment Variables:**

```env
DEFAULT_MEETING_PROVIDER=ZOOM    # or GOOGLE_MEET, empty = disabled
ZOOM_ACCOUNT_ID=...
ZOOM_CLIENT_ID=...
ZOOM_CLIENT_SECRET=...
```

**Target Market Expansion:** Telemedicine, online tutoring, coaching, therapy, legal consulting — a global market valued at $50B+.

---

### 🔄 Feature 2: Recurring Bookings — Subscription Scheduling

**Problem:** Patients in physiotherapy book weekly sessions. Piano students book every Tuesday at 4 PM. Currently, they must manually re-book each time — tedious and leads to missed appointments.

**Solution:** Customers or admins can create recurring schedules that auto-generate future bookings.

#### User Flow

```
1. Customer/Admin selects "Jadwal Berulang" (Recurring Schedule) during booking
2. Choose frequency: Weekly / Bi-weekly / Monthly
3. Set duration: 4 weeks, 8 weeks, or specific end date
4. NexCal auto-generates all future bookings in a single transaction
5. Optional: Package payment (10 sessions = 15% discount)
6. Automatic reminders before each session
7. Admin: "Kelola Paket" page shows remaining sessions
```

#### Proposed Architecture

**Schema Changes:**

```prisma
model RecurringSchedule {
  id              String    @id @default(cuid())
  bookingPattern  String    // "WEEKLY" | "BIWEEKLY" | "MONTHLY"
  dayOfWeek       Int?      // 0-6 (for weekly)
  preferredTime   String    // "10:00"
  startDate       DateTime
  endDate         DateTime?
  maxOccurrences  Int       @default(12)
  totalSessions   Int
  completedCount  Int       @default(0)
  status          String    @default("ACTIVE") // ACTIVE | PAUSED | COMPLETED | CANCELLED

  // Payment package
  packagePrice    Int       @default(0)
  packagePaid     Boolean   @default(false)

  // Relations
  userId          String
  serviceTypeId   String
  bookings        Booking[]
  createdAt       DateTime  @default(now())
}

model Booking {
  // ... existing fields
  recurringScheduleId  String?
  recurringSchedule    RecurringSchedule? @relation(fields: [recurringScheduleId], references: [id])
}
```

**Key Components:**

```
src/actions/recurring.ts     # CRUD for recurring schedules
src/lib/recurring-engine.ts  # Generate next batch of bookings
                             # (can run via cron or on-demand)
src/app/admin/packages/      # Admin UI for managing packages
```

**Business Logic:**

```typescript
// lib/recurring-engine.ts

async function generateRecurringBookings(schedule: RecurringSchedule) {
  const dates = calculateFutureDates(
    schedule.bookingPattern,
    schedule.startDate,
    schedule.endDate,
    schedule.maxOccurrences - schedule.completedCount
  );

  // Batch-check slot availability for all dates
  const available = await checkBatchAvailability(dates, schedule);

  // Create bookings in a single transaction
  await prisma.$transaction(
    available.map(date =>
      prisma.booking.create({
        data: {
          date,
          startTime: parseTime(schedule.preferredTime),
          serviceTypeId: schedule.serviceTypeId,
          userId: schedule.userId,
          recurringScheduleId: schedule.id,
          status: schedule.packagePaid ? "CONFIRMED" : "PENDING",
        }
      })
    )
  );
}
```

**Business Impact:**
- 3-5x customer retention rate
- Predictable Monthly Recurring Revenue (MRR)
- Complete differentiation from all open-source booking tools

---

## 🌍 v3.1+ — Future Ideas

These are lower-priority ideas. Community input welcome.

| Feature | Description | Priority |
|---------|-------------|----------|
| 🌐 Multi-language (i18n) | English, Indonesian, + community translations | Medium |
| 📱 PWA + Push Notifications | Installable app with browser push reminders | Medium |
| 🧑‍💼 Customer Portal | Appointment history, reschedule, cancel self-service | Medium |
| 📧 Email Notifications | Transactional emails as WhatsApp fallback | Low |
| 🔌 Zapier/Webhook Integration | Generic webhook on booking events for automation | Low |
| 📊 Export Reports | CSV/PDF export for revenue and booking reports | Low |

---

## 🤝 Contributing to the Roadmap

1. **Pick a feature** from the list above
2. **Open an issue** with your proposed implementation approach
3. **Discuss** with maintainers before writing code
4. **Submit a PR** following the existing architecture patterns

The codebase follows consistent patterns (e.g., `PaymentProvider` interface for payments, `getDataScope()` for RBAC). New features should follow these patterns for consistency.

---

<p align="center">
  <strong>NexCal</strong> — Open-source scheduling, built for the future.
</p>

</details>
