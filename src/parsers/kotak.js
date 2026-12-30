import { ist, ymd, flat, toIST, to24 } from '../util.js';

export const matchesCard = (m) =>
  /^creditcardalerts@kotak\./i.test(m.from) && /^Transaction successful on your Kotak Credit Card/i.test(m.subject);

/** "INR 2,472.96 spent at THIRD WAVE COFFEE on 18/11/26 at 03:22:50 PM using your Kotak Credit Card x0000." */
export function parseCard(mail) {
  const text = flat(mail.body);
  const m = text.match(/([A-Z]{3}) ([\d,]+\.\d{2}) spent at (.+?) on (\d{2})\/(\d{2})\/(\d{2}) at (\d{1,2}:\d{2}):\d{2} ?([AP]M) using your (Kotak Credit Card) x?(\d{4})/i);
  if (!m) throw new Error(`kotak card ${mail.id}: spend line not found`);
  return {
    kind: 'debit',
    channel: 'card',
    messageId: mail.id,
    amount: Number(m[2].replace(/,/g, '')),
    currency: m[1].toUpperCase(), // a card used abroad or online is alerted in the currency charged, e.g. USD
    instrument: m[9],
    cardLast4: m[10],
    merchant: m[3].trim(),
    at: ist(ymd(`20${m[6]}`, m[5], m[4]), to24(`${m[7]} ${m[8]}`)),
  };
}

export const matchesUpi = (m) =>
  /^bankalerts@kotak\./i.test(m.from) && /UPI debit transaction successful/i.test(m.subject);

/**
 * "Rs.1100.00 has been successfully debited from your Kotak Bank Account ending 0000 on 19-12-26 to SWIGGY INSTAMART under UPI Reference Number (RRN) 000000000000."
 * The body has a date but no time, so the time is the mail's own timestamp.
 */
export function parseUpi(mail) {
  const text = flat(mail.body);
  const m = text.match(/Rs\.? ?([\d,]+\.\d{2}) has been successfully debited from your Kotak Bank Account ending (\d{4}) on (\d{2})-(\d{2})-(\d{2}) to (.+?) under UPI Reference Number(?: \(RRN\))? ?(\d+)?/i);
  if (!m) throw new Error(`kotak upi ${mail.id}: debit line not found`);
  return {
    kind: 'debit',
    channel: 'upi',
    messageId: mail.id,
    amount: Number(m[1].replace(/,/g, '')),
    instrument: `account ${m[2]}`,
    vpa: null,
    merchant: m[6].trim(),
    at: toIST(mail.date),
    bodyDate: ymd(`20${m[5]}`, m[4], m[3]),
    reference: m[7] ?? null,
  };
}
