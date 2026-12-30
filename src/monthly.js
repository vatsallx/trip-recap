// Bills that come every month (a subscription, a hosting invoice) and the bank or card payment for each.
import { ms, round2 } from './util.js';

const HOUR = 3600e3;
const byTime = (a, b) => ms(a.at) - ms(b.at);

/** Months that have bills, newest first. A bill belongs to the month it was charged in. */
export function findMonths(parsed) {
  const months = new Map();
  for (const b of parsed.filter((p) => p.kind === 'bill').sort(byTime)) {
    const key = b.at.slice(0, 7);
    const m = months.get(key) ?? months.set(key, { month: key, vendors: [], bills: 0, totals: {} }).get(key);
    if (!m.vendors.includes(b.vendor)) m.vendors.push(b.vendor);
    m.bills++;
    m.totals[b.currency] = round2((m.totals[b.currency] ?? 0) + b.amount);
  }
  return [...months.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
}

/** One month's bills as expense lines, each with the debit that paid it when a bank or card alert shows one. */
export function buildMonth({ parsed, month }) {
  const debits = parsed.filter((p) => p.kind === 'debit').map((d) => ({ ...d, used: false }));
  const lines = parsed.filter((p) => p.kind === 'bill' && p.at.slice(0, 7) === month).sort(byTime).map((b) => {
    // Same amount in the same currency, within a day and a half of the bill.
    const hit = debits.filter((d) => !d.used && (d.currency ?? 'INR') === b.currency && Math.abs(d.amount - b.amount) < 0.005 && Math.abs(ms(d.at) - ms(b.at)) <= 36 * HOUR)
      .sort((x, y) => Math.abs(ms(x.at) - ms(b.at)) - Math.abs(ms(y.at) - ms(b.at)))[0];
    if (hit) hit.used = true;
    const foreign = b.currency !== 'INR';
    return {
      id: `bill-${b.messageId}`, kind: 'bill', messageId: b.messageId, vendor: b.vendor, title: b.title, detail: b.detail, at: b.at,
      amount: b.amount, currency: b.currency, order: b.order, gst: b.gst, method: b.method,
      bank: hit ? { amount: hit.amount, currency: hit.currency ?? 'INR', at: hit.at, via: hit.channel ?? 'card', to: hit.merchant, instrument: hit.cardLast4 ? `${hit.instrument} ${hit.cardLast4}` : hit.instrument } : null,
      state: hit ? (foreign ? 'paid-foreign' : 'matched') : 'no-debit',
      note: foreign ? 'Charged in dollars. The rupee amount is on your card statement.' : null,
      documents: b.documents, copy: b.documents.length ? null : b.copy,
    };
  });
  const totals = {};
  for (const l of lines) totals[l.currency] = round2((totals[l.currency] ?? 0) + l.amount);
  return { month, lines, totals };
}
