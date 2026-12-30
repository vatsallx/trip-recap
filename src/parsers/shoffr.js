import { money, monthNum, ist, ymd, to24, toIST, rows } from '../util.js';

/** Shoffr: a prebooked cab. One mail confirms the booking with the fare, another carries the invoice PDF. */
export const matchesBooking = (m) => /@shoffr\.in$/.test(m.from) && /^Confirmed: your Shoffr/i.test(m.subject);
export const matchesInvoice = (m) => /@shoffr\.in$/.test(m.from) && /your invoice \(Trip #\d+\)/i.test(m.subject);

const tripId = (mail) => mail.subject.match(/Trip #(\d+)/)?.[1] ?? null;

export function parseBooking(mail) {
  const r = rows(mail.body);
  const val = (label) => r.find((c) => c[0] === label && c[1])?.[1] ?? null;
  const when = val('Pick-up')?.match(/(\d{1,2}) ([A-Za-z]{3}) (\d{4}), (\d{1,2}:\d{2} [AP]M)/);
  const fare = val('Fare')?.match(/₹ ?([\d,]+(?:\.\d{2})?)/);
  if (!when || !fare || !val('From') || !val('To')) throw new Error(`shoffr ${mail.id}: booking details not found`);
  const pickupAt = ist(ymd(when[3], monthNum(when[2]), when[1]), to24(when[4]));
  const prepaid = /\(paid\)/i.test(val('Fare'));
  return {
    kind: 'ride',
    vendor: 'Shoffr',
    messageId: mail.id,
    threadId: mail.threadId,
    tripId: tripId(mail),
    at: pickupAt,
    bookedAt: toIST(mail.date),
    paid: money(fare[1]),
    invoice: null,
    payment: { methods: prepaid ? ['Paid online'] : [], cash: false, failedAttempt: false, attempts: [], at: prepaid ? toIST(mail.date) : null },
    product: val('Trip') ?? 'Shoffr',
    km: null,
    minutes: null,
    // The mail gives the booked pickup time only. The drop time is filled in from the invoice mail if there is one.
    pickup: { at: pickupAt, address: val('From') },
    drop: { at: pickupAt, address: val('To'), timeKnown: false },
    documents: [{ type: 'receipt', source: 'email-body', name: `Shoffr booking ${tripId(mail) ?? ''}`.trim(), isTaxInvoice: false }],
    notes: [],
  };
}

export function parseInvoice(mail) {
  return {
    kind: 'ride-invoice',
    vendor: 'Shoffr',
    messageId: mail.id,
    tripId: tripId(mail),
    at: toIST(mail.date),
    documents: (mail.attachments ?? []).map((name) => ({ type: 'tax-invoice', source: 'attachment', name, isTaxInvoice: true, messageId: mail.id })),
  };
}
