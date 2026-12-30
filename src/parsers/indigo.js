import { monthNum, ist, ymd, toIST, flat } from '../util.js';

const hhmm = (s) => `${s.slice(0, 2)}:${s.slice(2)}`;

export const matchesReminder = (m) =>
  m.from === 'services@goindigo.in' && /Important Travel Information/i.test(m.subject);
export const matchesItinerary = (m) =>
  m.from === 'reservations@customer.goindigo.in' && /Your IndiGo Itinerary/i.test(m.subject);
export const matchesBoardingPass = (m) =>
  m.from === 'reservations@goindigo.in' && /^Boarding Pass for PNR/i.test(m.subject);
export const matchesTaxInvoice = (m) => /6EGSTInvoice@goindigo\.in/i.test(m.from);

/** "flight 6E 873 23 Dec from DEL(T1) to BLR(T1) 0815-1055". The newest schedule the airline has sent. */
export function parseReminder(mail) {
  const text = flat(mail.body);
  const m = text.match(/flight (6E) ?(\d{2,4}) (\d{1,2}) ([A-Za-z]{3}) from ([A-Z]{3})\((T\d)\) to ([A-Z]{3})\((T\d)\) (\d{4})-(\d{4})/);
  if (!m) throw new Error(`indigo reminder ${mail.id}: schedule line not found`);
  // The mail has no year. Take the first such date on or after the day before the mail.
  const sent = new Date(mail.date);
  let year = sent.getUTCFullYear();
  if (new Date(`${ymd(year, monthNum(m[4]), m[3])}T23:59:59+05:30`) < sent) year += 1;
  const date = ymd(year, monthNum(m[4]), m[3]);
  const dep = hhmm(m[9]);
  const arr = hhmm(m[10]);
  return {
    kind: 'flight-update',
    messageId: mail.id,
    flight: `${m[1]} ${m[2]}`,
    from: { code: m[5], terminal: m[6] },
    to: { code: m[7], terminal: m[8] },
    departs: ist(date, dep),
    arrives: ist(arr < dep ? ymd(year, monthNum(m[4]), Number(m[3]) + 1) : date, arr),
    source: 'IndiGo reminder',
    seenAt: toIST(mail.date),
  };
}

/** Itinerary: airline's own fare, which differs from what the agent charged. */
export function parseItinerary(mail) {
  const text = flat(mail.body);
  const pnr = mail.subject.match(/- (\w+)$/)?.[1];
  const total = text.match(/Total Fare INR ([\d,]+\.\d{2})/);
  const legs = [...text.matchAll(/(\d{1,2}) ([A-Za-z]{3}) (\d{2}) (\w+) \(T (\d)\) (\d{2}:\d{2}) (6E \d{2,4}) .+? (\w+) \(T (\d)\) (\d{2}:\d{2})/g)].map((m) => {
    const date = ymd(`20${m[3]}`, monthNum(m[2]), m[1]);
    return { flight: m[7], departs: ist(date, m[6]), arrives: ist(date, m[10]), source: 'IndiGo itinerary', seenAt: toIST(mail.date) };
  });
  return { kind: 'flight-itinerary', messageId: mail.id, pnr, airlineFare: total ? Number(total[1].replace(/,/g, '')) : null, legs };
}

export function parseBoardingPass(mail) {
  const text = flat(mail.body);
  const m = text.match(/From To ([A-Z]{3}) ([A-Z]{3}) .+? PNR Journey Date (\w+) (\d{1,2}) ([A-Za-z]{3}),(\d{2})/);
  return {
    kind: 'boarding-pass',
    messageId: mail.id,
    pnr: m?.[3] ?? mail.subject.match(/PNR (\w+)/)?.[1],
    from: m?.[1] ?? null,
    to: m?.[2] ?? null,
    date: m ? ymd(`20${m[6]}`, monthNum(m[5]), m[4]) : null,
    documents: (mail.attachments ?? []).map((name) => ({ type: 'boarding-pass', source: 'attachment', name, isTaxInvoice: false, messageId: mail.id })),
  };
}

export function parseTaxInvoice(mail) {
  return {
    kind: 'airline-invoice',
    messageId: mail.id,
    number: mail.subject.match(/TaxInvoice - ?(\S+)/i)?.[1] ?? null,
    documents: (mail.attachments ?? []).map((name) => ({ type: 'airline-gst-invoice', source: 'attachment', name, isTaxInvoice: true, messageId: mail.id })),
  };
}
