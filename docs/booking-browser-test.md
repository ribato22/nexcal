# Patient and staff browser tests

Run `npm run test:booking-browser` with `NEXCAL_TEST_DATABASE_URL` pointing to a disposable, migrated PostgreSQL database. Install project dependencies with `npm ci` and generate the Prisma client with `npx prisma generate`. The test uses a locally installed Google Chrome. To select a Chromium executable explicitly, set `NEXCAL_BROWSER_EXECUTABLE` to its full path.

The test starts Next.js on a temporary loopback port, disables delivery workers and creates a synthetic practice with a Rp350.000 service and a 50% deposit. An occupied appointment and its buffer remove the first two times on the first day. On desktop and mobile, the test selects the third available time, checks its date, fills in the patient form and reads all three amounts above the confirmation button. It stops before submitting the form. The Midtrans callback and cashier settlement have separate integration tests under `npm run test:payments`.

Keyboard checks cover the calendar, revisiting a completed booking step and the mobile admin drawer. The test signs in as a synthetic owner, checks both receipt sources and switches the trend chart between bookings and revenue. Phone checks also exercise the reduced-motion preference.

Set `NEXCAL_BROWSER_SCREENSHOT_DIR` to save the patient and staff captures. The examples show [three available appointments on mobile](screenshots/buku-janji/booking-slots-phone.png), the final review on [desktop](screenshots/buku-janji/booking-costs-desktop.png) and [mobile](screenshots/buku-janji/booking-costs-phone.png), the [staff dashboard](screenshots/buku-janji/dashboard-desktop.png) and [mobile navigation](screenshots/buku-janji/admin-navigation-phone.png).

The [booking walkthrough](screenshots/buku-janji/booking-motion.webm) shows the desktop flow with normal motion. To make a new recording, set `NEXCAL_BROWSER_RECORDING` to the desired `.webm` path. Recording uses the Playwright FFmpeg binary, installable with `npx playwright-core install ffmpeg`.
