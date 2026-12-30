import * as uber from './uber.js';
import * as zomato from './zomato.js';
import * as mmt from './makemytrip.js';
import * as indigo from './indigo.js';
import * as hdfc from './hdfc.js';
import * as shoffr from './shoffr.js';
import * as kotak from './kotak.js';
import * as googleplay from './googleplay.js';
import * as digitalocean from './digitalocean.js';

const ROUTES = [
  [uber.matches, uber.parse],
  [zomato.matches, zomato.parse],
  [shoffr.matchesBooking, shoffr.parseBooking],
  [shoffr.matchesInvoice, shoffr.parseInvoice],
  [mmt.matchesFlight, mmt.parseFlight],
  [mmt.matchesHotel, mmt.parseHotel],
  [mmt.matchesHotelInvoice, mmt.parseHotelInvoice],
  [indigo.matchesReminder, indigo.parseReminder],
  [indigo.matchesItinerary, indigo.parseItinerary],
  [indigo.matchesBoardingPass, indigo.parseBoardingPass],
  [indigo.matchesTaxInvoice, indigo.parseTaxInvoice],
  [hdfc.matches, (m) => ({ ...hdfc.parse(m), channel: 'card' })],
  [hdfc.matchesUpi, hdfc.parseUpi],
  [kotak.matchesCard, kotak.parseCard],
  [kotak.matchesUpi, kotak.parseUpi],
  [googleplay.matches, googleplay.parse],
  [digitalocean.matches, digitalocean.parse],
];

/**
 * Parse a list of messages. The input must be one entry per MESSAGE, never per thread:
 * Uber reuses subject lines, so Gmail stacks several receipts into one thread.
 */
export function parseAll(mails) {
  const parsed = [];
  const skipped = [];
  const errors = [];
  for (const mail of mails) {
    const route = ROUTES.find(([match]) => match(mail));
    if (!route) {
      skipped.push({ id: mail.id, from: mail.from, subject: mail.subject, hint: uber.isSurvey(mail) ? 'uber-survey' : null });
      continue;
    }
    try {
      parsed.push(route[1](mail));
    } catch (e) {
      errors.push({ id: mail.id, subject: mail.subject, error: e.message });
    }
  }
  return { parsed, skipped, errors };
}
