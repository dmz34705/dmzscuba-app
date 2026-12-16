# Reminder: local-first trip booking imports

Recorded October 23, 2026. Planning only; implementation is deferred.

## Intended approach

Make routine email and PDF imports work on the phone, with server-assisted reading
available for ambiguous or unfamiliar confirmations. Avoid requiring a large
on-device language model for ordinary booking extraction.

- Extract text from emails and text-based PDFs locally. Evaluate on-device OCR
  separately for scanned PDFs.
- Read structured reservation markup (JSON-LD/Microdata) from original HTML emails
  before flattening them to text. Printed PDFs may not retain that markup.
- Reuse and improve the existing local flight and booking parsers.
- Detect missing or conflicting details and offer server assistance when needed.
  Clearly labeled changes and cancellations may be handled locally; ambiguity,
  rather than the document category alone, should trigger fallback.
- Keep the itinerary review step before applying imports or updating saved bookings.

## Example confirmations and regression coverage

Build a representative collection of anonymized confirmations paired with expected
itinerary output. These are parser development and regression fixtures, not an AI
training requirement. Start with a few dozen varied examples and keep some separate
to evaluate unfamiliar documents.

Cover airlines, hotels, rental cars, dive operators, liveaboards, connections,
multiple passengers, overnight arrivals, forwarded emails, changes, cancellations,
and unconventional layouts. Preserve layout when anonymizing PDFs, and remove
personal details, real confirmation numbers, ticket numbers and usable barcodes.

Sources to investigate:

- [KDE KItinerary](https://github.com/KDE/kitinerary): local travel extraction,
  provider-specific extractors and information about donated sample data. Check
  availability and licensing before reusing code or samples.
- [Google reservation email examples](https://developers.google.com/workspace/gmail/markup/reference/flight-reservation):
  structured field examples, including connections and multiple passengers.
- [Google email markup documentation](https://developers.google.com/workspace/gmail/markup/getting-started):
  JSON-LD and Microdata extraction opportunities.
- User-provided, anonymized original emails and PDFs from providers actually used
  for DMZ Scuba trips.

Regression to retain: a changed American Airlines confirmation can have an old
ORD-to-TPA subject while the current flight card says TPA-to-ORD. Read the current
card's departure/arrival airports and their associated local dates and times;
do not let the subject override them. Also cover flight numbers positioned between
departure and arrival details in PDF/email layouts.

## Existing implementation and next step

- Email decoding: `src/features/planner/bookingImport/emailText.js`
- Local flight parser: `src/features/planner/bookingImport/parseFlightText.js`
- Other bookings: `src/features/planner/bookingImport/parseBookingText.js`
- Local/server selection: `src/features/planner/bookingImport/readBooking.js`
- File selection: `src/features/planner/bookingImport/ImportSheet.js`
- Regression checks: `scripts/verify-booking-import.cjs`
- Current PDF service: `C:\Users\Zachary\dmzscuba-inference`

Currently emails try local parsing first, while PDFs always use the server.
Next implementation task: evaluate local PDF text extraction for the Expo/native
app, then feed extracted text into the existing parsers and measure accuracy and
fallback behavior against the fixture collection. Native integration will require
a new app build. Do not treat a complete set of fields alone as proof of accuracy;
test incorrect routes and conflicting dates as well as missing values.
