# Trip recap

Connect Gmail and Calendar, pick a trip or a day, and get its expenses, journey and receipts for a reimbursement claim.

Mail is read in the browser, straight from Google. Nothing is sent to a server; the site is static files.

## Run locally

    npm run dev

Then open http://localhost:4173. Needs Node 22 or later, no dependencies.

## Test

    npm test

## What it reads

Uber, Shoffr, Zomato, MakeMyTrip and IndiGo mails, and bank alerts from HDFC and Kotak.

## Sign-in

The Google sign-in client is in `web/config.js`. While the Google app is on "Testing", only people added as test users can sign in.

## Subscriptions

The Subscriptions tab on the list page groups bills that come every month (a Google Play subscription receipt, a DigitalOcean invoice) by the month they were paid. Each bill is matched to its bank or card alert. Download all gives a zip with the invoice PDFs, the original mail for any receipt that only exists as a mail, and a CSV.

## Speed

- Mail is read in parallel, at most 12 requests at once and about 40 a second, inside Gmail's per-minute limit.
- A mail never changes once delivered, so each one is read once and remembered in this browser (IndexedDB). A search over days that are already over is remembered too.
- A return visit opens on the lists from last time, and a finished trip opens without asking Google anything.
- Reading follows how the list is used. The newest trip is read first, then the rest one at a time from the top. A row under the pointer, a finger or the keyboard focus moves to the front, and a click goes ahead of everything.
- Disconnect wipes everything remembered.

## Not missing a payment

Every trip also lists bank mail in its dates that no parser reads. One that looks like a payment shows in Review with a link to Gmail, so a new kind of alert is flagged instead of dropped.

## Only original documents

Every PDF in a pack is the file attached to the mail, byte for byte. A receipt with no attached file (a cab receipt, an app-store receipt) is handed over as the original mail: the `.eml` in `receipts/`, and `print-these-receipts.html`, which shows each mail exactly as it was sent so it can be printed or saved as a PDF. The Receipt link on a subscription row opens the same view. On a cab row it opens the sender's own Download PDF link from the mail, which gives Uber's PDF after signing in to Uber; the page cannot fetch that file itself, so it is not in the pack. Nothing is retyped. Only the sample trip, which has no mail behind it, uses a rendered receipt.
