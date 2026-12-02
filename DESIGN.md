# Buku Janji

NexCal uses the appointment book as its visual reference. Patient screens follow the sequence of making an appointment. The staff workspace presents appointments and receipts as entries that can be traced back to their source.

## Colors

Use warm paper (`--nc-canvas`) for the canvas, a lighter sheet (`--nc-surface`) for content, dark ink for text and pine for navigation and primary actions. Shared colors, dark-mode counterparts and focus styles live in `src/app/globals.css`.

## Typography

Inter carries controls, operational headings and tables. Instrument Serif gives the patient introduction and sign-in page an editorial voice. Both are served locally.

## Components

- The two facing pages in `BrandMark` are the product mark. The organization name identifies the workspace. Keep the two identities distinct.
- Use the waiting-room photograph for atmosphere on entry screens. Keep imagery away from payment records and date selection.

## Working screens

Use fine rules and alignment to group information. Right-align amounts, use tabular numerals and label the period and currency. A receipt total follows its receipt date and source. The service price, deposit and outstanding balance have separate meanings.

Reserve status colors for actual states and always supply a text label. The mobile navigation, menus and dialogs must be usable with a keyboard. At small widths, keep an amount next to its label and keep the next action reachable.

## Motion

Keep the booking progress indicator anchored when the patient advances or returns to a step. Move focus to the new heading. The incoming step travels 8 px in the direction of navigation over `--nc-motion-enter` (230 ms). Use `--nc-motion-fast` (140 ms) for small changes of state.

With reduced motion enabled, show the new state immediately. The step name, completion checkmark, selected control and focus indicator must still communicate what changed.
