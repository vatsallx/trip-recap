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

The Subscriptions tab on the list page groups bills that come every month (a Google Play subscription receipt, a DigitalOcean invoice) by the month they were paid. Each bill is matched to its bank or card alert. Download all gives a zip with the invoice PDFs, a PDF copy of any receipt that only exists as a mail, and a CSV.
