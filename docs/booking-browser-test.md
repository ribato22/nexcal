# Patient and staff browser tests

Run `npm run test:booking-browser` with `NEXCAL_TEST_DATABASE_URL` pointing to a disposable, migrated PostgreSQL database. Install project dependencies with `npm ci` and generate the Prisma client with `npx prisma generate`. The test uses a locally installed Google Chrome. To select a Chromium executable explicitly, set `NEXCAL_BROWSER_EXECUTABLE` to its full path.

The test starts Next.js on a temporary loopback port, disables delivery workers and signs in to a synthetic practice. The owner creates a service, checks the live patient cost preview including rounding to whole rupiah, and edits the service to cost Rp350.000 with a 50% deposit, a 30-minute duration and a 10-minute buffer. An occupied appointment and its buffer remove the first two times on the first day. On desktop and mobile, the test selects the third available time, checks its date, fills in the patient form and compares all three amounts above the confirmation button with the owner's preview. It stops before submitting the form. The Midtrans callback and cashier settlement have separate integration tests under `npm run test:payments`.

Keyboard checks cover the service dialog, the calendar, revisiting a completed booking step and the mobile admin drawer. The test signs in as a synthetic owner, checks both receipt sources and switches the trend chart between bookings and revenue. It downloads the daily closing CSV and verifies that two distinct receipts for the same booking contribute Rp175.000 each, one from Midtrans and one from the cashier. Phone checks also exercise the reduced-motion preference.

Set `NEXCAL_BROWSER_SCREENSHOT_DIR` to save the patient and staff captures. The examples show [three available appointments on mobile](screenshots/buku-janji/booking-slots-phone.png), the final review on [desktop](screenshots/buku-janji/booking-costs-desktop.png) and [mobile](screenshots/buku-janji/booking-costs-phone.png), the [staff dashboard](screenshots/buku-janji/dashboard-desktop.png) and [mobile navigation](screenshots/buku-janji/admin-navigation-phone.png).

The service price preview is captured on [desktop](screenshots/buku-janji/service-preview-desktop.png) and [mobile](screenshots/buku-janji/service-preview-phone.png). The same output directory also receives the synthetic CSV downloaded by the signed-in test owner.

The [booking walkthrough](screenshots/buku-janji/booking-motion.webm) shows the desktop flow with normal motion. To make a new recording, set `NEXCAL_BROWSER_RECORDING` to the desired `.webm` path. Recording uses the Playwright FFmpeg binary, installable with `npx playwright-core install ffmpeg`.

## Waiting list, weekly visits and system health

Use the disposable database and browser setup above. Stop any development server running from the same checkout, then run these suites in sequence.

```sh
npm run test:clinic
npm run test:clinic-browser
```

The first suite checks local archive reports, clinic access, booking conflicts, queue order and separate cashier payments. Its backup checks use a POSIX shell and GNU utilities on Linux or Git Bash on Windows. The browser suite checks patient requests, duplicate phone formats, receptionist confirmation, weekly scheduling and owner access on desktop and mobile. The backup status test supplies a temporary report so it can exercise stale, malformed and valid data without reading a clinic archive.

The waiting list test submits the same claim from two accounts together. It simulates expiry, rejects an old confirmation after takeover and checks that a released contact cannot be called from another tab. The test never places a call. After a refusal, only the next patient can be booked. The new appointment has no receipt until the patient pays.
