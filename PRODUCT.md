# NexCal

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Patients choose a practitioner, a service and an appointment time. They manage the appointment through a private link. Receptionists coordinate visits across the clinic. Practitioners manage their own schedules and appointments. The owner manages the team, integrations and financial reviews. The clinic operator maintains the installation and its backups.

## Product Purpose

Help an Indonesian clinic book a visit, track changes and account for the money it receives. The patient needs to know when to arrive, what has been paid and what remains due. Staff need to see the same appointment and balance when work passes between shifts.

## Positioning

NexCal is a self-hosted appointment book for an independent practice. A deployment carries the clinic's own identity. Scheduling, a Midtrans deposit, cashier settlement and the receipt history belong to the same visit. The clinic can operate and recover its own installation.

## Operating Context

Patients book on the web and may return from a phone using a private link. Receptionists and practitioners can have the same appointment open at once. Show times in the clinic's time zone. Use Indonesian for the interface and whole rupiah for amounts.

At the desk, confirm a patient's choice before allocating an opening or scheduling weekly follow-ups. Keep the waiting list separate from confirmed appointments. A place in the queue carries no payment obligation. For desk-arranged follow-ups, collect payment per visit.

## Capabilities and Constraints

Services may be free, payable in full or require a deposit. Record each receipt once, by date and source. Keep refunds traceable to the original receipt. Distinguish service price, gross receipts, refunds, net receipts and outstanding balance. A delayed payment must not displace the patient now occupying the slot.

Use role and clinic boundaries for administrative data. Keep patient links and integration credentials out of public demos, screenshots and health reports. Distinguish a verified backup archive from a successful restore.

## Brand Commitments

Keep the NexCal name and the Buku Janji identity across staff and patient surfaces. Use the clinic name to identify the practice. Keep instructions direct and state what the user can do next. DESIGN.md records the visual language.

## Evidence on Hand

The repository includes a self-hosting guide, release history and simulated booking and payment tests. The reference visit costs Rp350.000, with a Rp175.000 Midtrans deposit and Rp175.000 paid to the cashier. These are simulated amounts. Do not treat the practice clinic as evidence of adoption or a completed receptionist study.

## Product Principles

- Keep a patient's appointment and financial records traceable through changes.
- Recheck availability and consent before confirming a visit.
- Make the next action and its effect on the patient clear.
- Show uncertainty when verification is missing.
- Keep the practice in control of access, payments and recovery.

## Accessibility & Inclusion

Support keyboard navigation, visible focus, reduced motion and responsive layouts for desktop and mobile. Preserve labels and legibility in light and dark appearances. Pair status colors with text so users can act without relying on color.
