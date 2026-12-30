import { money, monthNum, to24, ist, ymd, addDays, rows } from '../util.js';

export const matches = (mail) =>
  mail.from === 'noreply@uber.com' && /trip with Uber/i.test(mail.subject);

/** Survey mails are not receipts, but they hint that a ride happened. */
export const isSurvey = (mail) =>
  /@uber\.com$/.test(mail.from) && /(Share your Uber experience|Your previous trip)/i.test(mail.subject);

const TIME = /^\d{1,2}:\d{2} [AP]M$/;
const AMOUNT = /^-?₹[\d,]+\.\d{2}$/;

export function parse(mail) {
  const r = rows(mail.body);
  const cell = (i, j = 0) => r[i]?.[j] ?? '';

  // Request time: "Dec 23, 2026 6:41 AM"
  const req = mail.body.match(/([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) ,? ?(\d{1,2}:\d{2} [AP]M)/);
  if (!req) throw new Error(`uber ${mail.id}: no request time`);
  const date = ymd(req[3], monthNum(req[1]), req[2]);
  const requestedAt = ist(date, to24(req[4]));

  const iTotal = r.findIndex((c) => c[0] === 'Total' && AMOUNT.test(c[1] ?? ''));
  const iPay = r.findIndex((c) => c[0] === 'Payments');
  const iTrip = r.findIndex((c) => c[0] === 'Trip details');
  if (iTotal < 0 || iPay < 0 || iTrip < 0) throw new Error(`uber ${mail.id}: unknown layout`);
  const total = money(cell(iTotal, 1));

  // Fare lines sit between Total and Payments.
  const fare = [];
  for (let i = iTotal + 1; i < iPay; i++) {
    if (r[i].length === 2 && AMOUNT.test(r[i][1])) fare.push({ label: r[i][0], amount: money(r[i][1]) });
  }

  // Payments: "method | amount" rows, each followed by a "timestamp | status" row.
  // A status of Processing or Failed means that attempt did not go through.
  const payments = [];
  for (let i = iPay + 1; i < iTrip; i++) {
    if (r[i].length === 2 && AMOUNT.test(r[i][1])) {
      const when = cell(i + 1).match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}) (\d{1,2}:\d{2} [AP]M)$/);
      const status = when ? cell(i + 1, 1) : '';
      payments.push({
        method: r[i][0],
        amount: money(r[i][1]),
        at: when ? ist(ymd(`20${when[3]}`, when[1], when[2]), to24(when[4])) : null,
        status: status || 'Paid',
      });
    }
  }
  const settled = payments.filter((p) => p.status === 'Paid' && p.amount > 0);
  const failed = payments.some((p) => p.status !== 'Paid');
  const paidBy = settled.map((p) => p.method);
  const cash = paidBy.length > 0 && paidBy.every((m) => /^cash$/i.test(m));

  // Trip details: product, then "27.14 kilometers, 35 minutes".
  const iDist = r.findIndex((c, i) => i > iTrip && /kilometers?/.test(c[0]));
  const dist = cell(iDist).match(/([\d.]+) kilometers?, (?:(\d+) hours? ?)?(?:(\d+) minutes?)?/);
  const product = cell(iDist - 1);
  const iPlate = r.findIndex((c) => /^License Plate/.test(c[0]));

  // Pickup and drop: a time row followed by an address row. The block repeats; take the first two.
  const stops = [];
  for (let i = iTrip; i < r.length && stops.length < 2; i++) {
    if (r[i].length === 1 && TIME.test(r[i][0]) && r[i + 1]) stops.push({ time: to24(r[i][0]), address: r[i + 1][0] });
  }
  if (stops.length < 2) throw new Error(`uber ${mail.id}: pickup/drop not found`);
  const reqHM = to24(req[4]);
  const pickupDate = stops[0].time < reqHM ? addDays(date, 1) : date; // requested before midnight, picked up after
  const dropDate = stops[1].time < stops[0].time ? addDays(pickupDate, 1) : pickupDate;

  const gst = mail.body.match(/has a GST of ₹([\d,.]+) included/);
  const driver = mail.body.match(/You rode with ([A-Za-z .]+?) \|/);

  return {
    kind: 'ride',
    vendor: 'Uber',
    messageId: mail.id,
    threadId: mail.threadId,
    at: requestedAt,
    paid: total,
    invoice: null, // Uber mails carry no attachment; the receipt is the mail itself
    gstIncluded: gst ? money(gst[1]) : null,
    layout: gst ? 'gst-inclusive' : 'suggested-fare',
    fare,
    payment: { methods: paidBy, cash, failedAttempt: failed, attempts: payments, at: settled[0]?.at ?? null },
    product,
    km: dist ? Number(dist[1]) : null,
    minutes: dist ? Number(dist[2] ?? 0) * 60 + Number(dist[3] ?? 0) : null,
    plate: iPlate >= 0 ? cell(iPlate + 1) : null,
    driver: driver ? driver[1].trim() : null,
    pickup: { at: ist(pickupDate, stops[0].time), address: stops[0].address },
    drop: { at: ist(dropDate, stops[1].time), address: stops[1].address },
    documents: [{ type: 'receipt', source: 'email-body', name: `Uber receipt ${date} ${reqHM}`, isTaxInvoice: false }],
    notes: gst ? ['Tax invoice is on the Uber trip page, not in mail.'] : [],
  };
}
