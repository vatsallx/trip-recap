import { ist, ymd, flat, toIST, to24, monthNum } from '../util.js';
import { mailCopy } from './copy.js';

export const matches = (m) =>
  /^googleplay-noreply@google\.com$/i.test(m.from) && /^Your Google Play Order Receipt/i.test(m.subject);

/**
 * "Your subscription from Anthropic, PBC on Google Play has renewed. ... Order number: GPA.0000-0000-0000-00000..2
 *  Order date: Dec 6, 2026 10:45:27 PM GMT+5:30 ... Claude Subscription (Claude by Anthropic) ₹12,493.75/month ...
 *  Total: ₹12,493.75/month (Includes GST of ₹1,905.83) Payment method: UPI: Paytm"
 * There is no attachment: the mail itself is the receipt.
 */
export function parse(mail) {
  const text = flat(mail.body);
  const total = text.match(/Total:? ?₹ ?([\d,]+(?:\.\d{1,2})?)/);
  if (!total) throw new Error(`google play ${mail.id}: total not found`);
  const seller = text.match(/(?:subscription|purchase|order) from (.+?) on Google Play/i)?.[1]?.trim() ?? 'Google Play';
  const item = text.match(/Item Price (.+?) ₹ ?[\d,]/)?.[1]?.trim() ?? null;
  const d = text.match(/Order date: ([A-Za-z]{3}) (\d{1,2}), (\d{4}) (\d{1,2}:\d{2}):\d{2} ?([AP]M) GMT\+5:30/);
  return {
    kind: 'bill',
    messageId: mail.id,
    vendor: seller.replace(/,? (PBC|Inc\.?|LLC|Ltd\.?|Limited)$/i, ''),
    title: item ?? `${seller} subscription`,
    detail: 'Google Play subscription',
    at: d ? ist(ymd(d[3], monthNum(d[1]), d[2]), to24(`${d[4]} ${d[5]}`)) : toIST(mail.date),
    amount: Number(total[1].replace(/,/g, '')),
    currency: 'INR',
    order: text.match(/Order number: (\S+)/)?.[1] ?? null,
    gst: Number(text.match(/Includes GST of ₹ ?([\d,]+(?:\.\d{1,2})?)/)?.[1]?.replace(/,/g, '') ?? 0) || null,
    method: text.match(/Payment method: (.+?) By subscribing/)?.[1]?.trim() ?? null,
    recurring: /\/month|Auto-renewing/i.test(text),
    documents: [],
    copy: mailCopy(mail),
  };
}
