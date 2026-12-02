# NexCal changelog

## 2.7.0

- Patients can choose from the three nearest available slots. Before confirmation, the patient sees the amount due now and the remaining cashier balance. If the clinic changes the quoted price, the patient can review the new amount before booking.

- The Buku Janji interface brings the public booking page, patient portal, cashier, dashboard and receipt report into one workflow. A booking keeps individual Midtrans and cashier receipts with their amounts and payment times. Owners can review older payments before collecting a balance.
- Midtrans settings validate the selected environment. NexCal verifies signed notifications with Midtrans and records a verified payment once, including deposits followed by cashier settlement.
- New pending Midtrans checkouts release an unpaid appointment slot when the payment hold expires. Late verified receipts remain visible for staff review.
- A self-hosted clinic can create its first owner on an empty installation, configure its scheduling time zone and rehearse a PostgreSQL restore. CI builds and exercises the versioned Linux amd64 container before publishing it to GHCR.
- Practitioners can share a private availability feed. Patients can download a confirmed booking to their calendar, and clinic owners can send signed booking webhooks. New managed Google appointments follow reschedules and cancellations. Their event titles omit patient and service details. Older Google events without a stored event ID require manual changes.

For the image, database migration and historical receipt review, see the [upgrade and rollback guide](docs/upgrades.md).

## 2.6.0

Practitioners can import busy periods from an external Outlook or ICS calendar. The booking flow checks these periods when offering and reserving time slots. [v2.6.0 release](https://github.com/ribato22/nexcal/releases/tag/v2.6.0)

## 2.5.0

Virtual services can use Google Meet. The patient portal supports appointment management, and clinic owners can configure integrations from the admin area. [v2.5.0 release](https://github.com/ribato22/nexcal/releases/tag/v2.5.0)
