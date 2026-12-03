# WhatsApp reminder pilot

In NexCal 2.9.0, an owner can offer appointment reminders under **Pengaturan → WhatsApp (MultiWA)**. Enter the practice's gateway URL, API key and session ID, then enable **Pengingat WhatsApp 24 jam sebelum janji**. The setting is off by default. Turning it off cancels outstanding reminders.

Patients can opt in when booking an eligible time or withdraw through their private booking link. Staff can open the patient name under **Reservasi** to see the appointment time, balance and reminder status. **Terkirim** records the gateway's acknowledgement.

At the start of a shift, open **Reservasi**, choose **Hari ini dan besok**, select **Pengingat perlu diperiksa**, and press **Filter**. The list shows failed reminders for visits on those two dates in the clinic's time zone. Each result shows the reason and the next step. When it says **Pengiriman belum terverifikasi**, check the gateway's history before contacting the patient. Opening the list or a booking only reads the reminder status.

The browser pilot creates one synthetic practice in a disposable PostgreSQL database. Its MultiWA endpoint listens on the loopback interface and acknowledges test requests locally. The test opens NexCal on an ephemeral port, books appointments as a patient and signs in as the practice owner. The phone numbers, payments and recipients are fixtures.

## Run the pilot

Install the project dependencies and generate the Prisma client. Set `NEXCAL_TEST_DATABASE_URL` to a disposable PostgreSQL database with the project migrations applied. Run the following with Google Chrome installed, or set `NEXCAL_BROWSER_EXECUTABLE` to a local Chromium executable.

```sh
node --import tsx --test tests/booking-reminder-browser.test.ts
```

Use `NEXCAL_BROWSER_SCREENSHOT_DIR` to save the reservation detail at 390 × 844 and 1440 × 960. The test starts its own Next.js development server. Run it separately from other browser tests that use the same checkout.

## What is checked

- Patients see the reminder choice only after the owner has enabled it in WhatsApp settings. At booking, the reminder starts unchecked. A confirmed booking with consent schedules one reminder 24 hours before the visit. A patient who leaves the box unchecked has no reminder.
- Rescheduling in the patient portal moves the reminder to the new time. Cancelling the booking or withdrawing consent cancels its pending reminder.
- The test advances the synthetic reminder deadline, runs the dispatcher twice and checks that the local gateway received one request with the updated visit time.
- In the staff detail, the new visit time appears next to the reminder status and the balance. A Rp350,000 visit with a synthetic Rp175,000 receipt has Rp175,000 outstanding. The sent status reflects the local gateway's acknowledgement.

This pilot measures application behavior. Measuring changes in manual follow-ups, attendance or WhatsApp delivery to an actual handset would require a separate field pilot.

For a future clinic trial, record the weekly count of manual reminder messages and confirmed appointments eligible for a 24-hour reminder. Compare manual reminders per 100 eligible appointments before and after opt-in becomes available, alongside the number of patients who opt in and the number of uncertain deliveries. Aggregate counts suffice.
