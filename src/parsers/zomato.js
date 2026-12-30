import { money, toIST, rows, flat } from '../util.js';

export const matches = (mail) =>
  mail.from === 'noreply@zomato.com' && /^Your Zomato order from /i.test(mail.subject);

export function parse(mail) {
  const text = flat(mail.body);
  const id = text.match(/ORDER ID: ?(\d+)/i);
  const paid = text.match(/Total paid - ₹ ?([\d,]+(?:\.\d{1,2})?)/i);
  if (!id || !paid) throw new Error(`zomato ${mail.id}: order id or total missing`);

  const restaurant = mail.subject.replace(/^Your Zomato order from /i, '').trim();
  const r = rows(mail.body).map((c) => c[0].replace(/\*/g, '').trim());
  const iName = r.findIndex((c, i) => i > r.findIndex((x) => /^ORDER ID/i.test(x)) && c === restaurant);
  const address = iName >= 0 ? r[iName + 1] : null;
  const items = r.filter((c) => /^\d+ X /.test(c)).map((c) => {
    const m = c.match(/^(\d+) X (.+)$/);
    return { qty: Number(m[1]), name: m[2] };
  });
  const mins = text.match(/delivered in just (\d+) minutes/i);

  const docs = (mail.attachments ?? []).map((name) => ({
    type: /^Order_Invoice/.test(name) ? 'restaurant-tax-invoice'
      : /^User_Charge/.test(name) ? 'platform-fee-invoice'
      : /^Delivery_Charge/.test(name) ? 'delivery-fee-invoice'
      : 'order-summary',
    source: 'attachment',
    name,
    isTaxInvoice: /Invoice/.test(name),
  }));

  return {
    kind: 'meal',
    vendor: 'Zomato',
    messageId: mail.id,
    threadId: mail.threadId,
    at: toIST(mail.date), // the mail is sent on delivery
    deliveryMinutes: mins ? Number(mins[1]) : null,
    orderId: id[1],
    restaurant,
    address,
    items,
    paid: money(paid[1]),
    invoice: null, // filled from Order_Invoice PDF once attachments are read
    payment: { methods: [], cash: false },
    documents: docs,
    notes: ['Total paid includes delivery and platform fees. The restaurant tax invoice is smaller.'],
  };
}
