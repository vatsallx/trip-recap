import { flat, toIST } from '../util.js';
import { mailCopy } from './copy.js';

export const matches = (m) =>
  /^support@digitalocean\.com$/i.test(m.from) && /^\[DigitalOcean\] Your \d{4}-\d{2} invoice is available/i.test(m.subject);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * "[DigitalOcean] Your 2026-11 invoice is available" ... "automatically charged to your Visa ending in 0000" ...
 * "Invoice Total: $14.16". The invoice PDF is attached. It is mailed, and charged, on the 1st of the next month.
 */
export function parse(mail) {
  const text = flat(mail.body);
  const total = text.match(/Invoice Total: ?\$ ?([\d,]+\.\d{2})/);
  if (!total) throw new Error(`digitalocean ${mail.id}: invoice total not found`);
  const [, y, mo] = mail.subject.match(/Your (\d{4})-(\d{2}) invoice/);
  const card = text.match(/charged to your (.+?) ending in (\d{4})/);
  const pdf = (mail.attachments ?? []).filter((n) => /\.pdf$/i.test(n));
  return {
    kind: 'bill',
    messageId: mail.id,
    vendor: 'DigitalOcean',
    title: `DigitalOcean, ${MONTHS[Number(mo) - 1]} ${y} usage`,
    detail: card ? `Charged to ${card[1]} ending ${card[2]}` : 'Invoice',
    at: toIST(mail.date),
    amount: Number(total[1].replace(/,/g, '')),
    currency: 'USD',
    order: null,
    gst: null,
    method: card ? `${card[1]} ${card[2]}` : null,
    recurring: true,
    documents: pdf.map((name) => ({ type: 'invoice', name, source: 'attachment' })),
    copy: mailCopy(mail),
  };
}
