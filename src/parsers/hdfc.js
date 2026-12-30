import { monthNum, ist, ymd, flat, toIST } from '../util.js';

export const matches = (m) =>
  /^alerts@hdfcbank\./i.test(m.from) && /payment was made using your Credit Card/i.test(m.subject);

/** "Rs. 30155.00 has been debited from your HDFC Bank Credit Card ending 0000 towards MAKEMYTRIP INDIA PVT on 21 Dec, 2026 at 13:03:34" */
export function parse(mail) {
  const text = flat(mail.body);
  const m = text.match(/Rs\.? ?([\d,]+\.\d{2}) has been debited from your (.+?) ending (\d{4}) towards (.+?) on (\d{1,2}) ([A-Za-z]{3}),? (\d{4}) at (\d{2}:\d{2}):\d{2}/);
  if (!m) throw new Error(`hdfc ${mail.id}: debit line not found`);
  return {
    kind: 'debit',
    messageId: mail.id,
    amount: Number(m[1].replace(/,/g, '')),
    instrument: m[2],
    cardLast4: m[3],
    merchant: m[4].trim(),
    at: ist(ymd(m[7], monthNum(m[6]), m[5]), m[8]),
  };
}

export const matchesUpi = (m) =>
  /^alerts@hdfcbank\./i.test(m.from) && /You have done a UPI txn/i.test(m.subject);

/**
 * "Rs.910.00 is debited from your account ending 0000 towards VPA ***ecom@axb (SWIGGY INSTAMART PRIVATE LIMITED) on 22-12-26. UPI transaction reference no.: 000000000000."
 * The body has a date but no time, so the time is the mail's own timestamp.
 */
export function parseUpi(mail) {
  const text = flat(mail.body);
  const m = text.match(/Rs\.? ?([\d,]+\.\d{2}) is debited from your account ending (\d{4}) towards VPA (\S+) \((.+?)\) on (\d{2})-(\d{2})-(\d{2})\.?\s*(?:UPI transaction reference no\.?:? ?(\d+))?/);
  if (!m) throw new Error(`hdfc upi ${mail.id}: debit line not found`);
  return {
    kind: 'debit',
    channel: 'upi',
    messageId: mail.id,
    amount: Number(m[1].replace(/,/g, '')),
    instrument: `account ${m[2]}`,
    vpa: m[3],
    merchant: m[4].trim(),
    at: toIST(mail.date),
    bodyDate: ymd(`20${m[7]}`, m[6], m[5]),
    reference: m[8] ?? null,
  };
}
