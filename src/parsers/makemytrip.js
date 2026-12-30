import { money, monthNum, ist, ymd, toIST, to24, flat, rows } from '../util.js';

const FROM = 'noreply@makemytrip.com';
export const matchesFlight = (m) => m.from === FROM && /^E-Ticket for Your Flight Booking ID/i.test(m.subject);
export const matchesHotel = (m) => m.from === FROM && (/^Booking Confirmation - .+\| ?Booking ID/i.test(m.subject) || /^Your Booking Confirmation Voucher for /i.test(m.subject));
export const matchesHotelInvoice = (m) => m.from === FROM && /^Tax Invoice for your Hotel Booking id/i.test(m.subject);

const AIRPORT_CITY = { DEL: 'Delhi', BLR: 'Bengaluru', BOM: 'Mumbai', HYD: 'Hyderabad', MAA: 'Chennai', CCU: 'Kolkata', PNQ: 'Pune', GOI: 'Goa', AMD: 'Ahmedabad' };
export const airportCity = (code) => AIRPORT_CITY[code] ?? code;

export function parseFlight(mail) {
  const text = flat(mail.body);
  const bookingId = mail.subject.match(/Booking ID: ?(\w+)/i)?.[1];
  const year = text.match(/Booked on \d{1,2} [A-Za-z]{3} (\d{4})/)?.[1] ?? mail.date.slice(0, 4);
  const total = text.match(/Total Amount ₹ ?([\d,]+(?:\.\d{2})?)/);
  if (!bookingId || !total) throw new Error(`mmt flight ${mail.id}: booking id or total missing`);
  const card = text.match(/Paid by (.+?) (\d{4}) ₹/);

  // One leg: "6E 873 PNR: OG49TA New Delhi DEL 08:15 hrs Wed, Dec 23 <airport> Terminal 1 02 h 55 m Bengaluru 11:10 hrs BLR Wed, Dec 23 <airport> Terminal 1"
  const legRe = /([A-Z0-9]{2} \d{2,4}) PNR: (\w+) .+? ([A-Z]{3}) (\d{2}:\d{2}) hrs \w{3}, (\w{3}) (\d{1,2}) (.+?) Terminal (\d) .+? (\d{2}:\d{2}) hrs ([A-Z]{3}) \w{3}, (\w{3}) (\d{1,2}) (.+?) Terminal (\d)/g;
  const seats = [...text.matchAll(/\(ADULT\) (\d{1,2}[A-F])\b/g)].map((m) => m[1]);
  const legs = [...text.matchAll(legRe)].map((m, i) => {
    const depDate = ymd(year, monthNum(m[5]), m[6]);
    const arrDate = ymd(year, monthNum(m[11]), m[12]);
    return {
      flight: m[1], pnr: m[2], seat: seats[i] ?? null,
      from: { code: m[3], terminal: `T${m[8]}`, airport: m[7].trim(), city: airportCity(m[3]) },
      to: { code: m[10], terminal: `T${m[14]}`, airport: m[13].trim(), city: airportCity(m[10]) },
      departs: ist(depDate, m[4]),
      arrives: ist(arrDate, m[9]),
      arrivalSources: [{ source: 'MakeMyTrip ticket', at: ist(arrDate, m[9]), seenAt: toIST(mail.date) }],
    };
  });
  if (!legs.length) throw new Error(`mmt flight ${mail.id}: no legs parsed`);

  return {
    kind: 'flight',
    vendor: 'MakeMyTrip',
    messageId: mail.id,
    threadId: mail.threadId,
    at: toIST(mail.date),
    bookingId,
    legs,
    paid: money(total[1]),
    invoice: null,
    payment: { methods: card ? [`${card[1]} card ${card[2]}`] : [], cash: false, cardLast4: card?.[2] ?? null },
    documents: (mail.attachments ?? []).map((name) => ({ type: 'e-ticket', source: 'attachment', name, isTaxInvoice: false })),
    pending: /invoice will be available after your travel/i.test(text)
      ? ['MakeMyTrip tax invoice appears on My Trips after travel', 'Airline GST invoice is mailed later by the airline']
      : [],
    notes: [],
  };
}

/**
 * Two layouts. Older: subject "Booking Confirmation - <hotel> | Booking ID: X", body "Total Price ₹ ...".
 * Newer: subject "Your Booking Confirmation Voucher for <hotel>", body "Booking ID: X", "Paid Amount | INR 9,012 | Paid with okicici".
 */
export function parseHotel(mail) {
  const text = flat(mail.body);
  const subj = mail.subject.match(/^Booking Confirmation - (.+?) ?\| ?Booking ID: ?(\w+)/i);
  const voucher = mail.subject.match(/^Your Booking Confirmation Voucher for (.+)$/i);
  const bookingId = subj?.[2] ?? text.match(/Booking ID: ?(\w+)/i)?.[1];
  if ((!subj && !voucher) || !bookingId) throw new Error(`mmt hotel ${mail.id}: subject not understood`);
  const hotel = (subj?.[1] ?? voucher[1]).trim();
  const amount = text.match(/Total Price ₹ ?([\d,]+(?:\.\d{2})?)/i) ?? text.match(/₹ ?([\d,]+(?:\.\d{2})?) paid using/i) ?? text.match(/Paid Amount (?:INR|₹) ?([\d,]+(?:\.\d{2})?)/i);
  if (!amount) throw new Error(`mmt hotel ${mail.id}: amount missing`);
  const nights = text.match(/(\d+) NIGHT\(S\)/i) ?? text.match(/(\d+)-Night Stay/i);
  const day = (m) => (m ? ymd(m[3], monthNum(m[2]), m[1]) : null);
  const clock = (m) => to24(`${m[4]}:${m[5] ?? '00'} ${m[6]}`);
  const cin = text.match(/Check-in \w{3}, (\d{1,2}) ([A-Za-z]{3}) (\d{4}) After (\d{1,2})(?::(\d{2}))? ?([AP]M)/i);
  const cout = text.match(/Check-out \w{3}, (\d{1,2}) ([A-Za-z]{3}) (\d{4}) Before (\d{1,2})(?::(\d{2}))? ?([AP]M)/i);
  const card = text.match(/paid using (.+?) \((\d{4})\)/i);
  const upi = text.match(/Paid with (ok\w+|\w+@\w+|UPI)/i);
  // The address is the first row with a 6 digit pincode after the hotel name.
  const r = rows(mail.body).map((c) => c[0]);
  const address = r.find((c) => /\b\d{6}\b/.test(c) && !/@/.test(c) && c.split(',').length >= 3) ?? null;

  return {
    kind: 'hotel',
    vendor: 'MakeMyTrip',
    messageId: mail.id,
    threadId: mail.threadId,
    at: toIST(mail.date),
    bookingId,
    hotel,
    address,
    nights: nights ? Number(nights[1]) : null,
    checkIn: cin ? { date: day(cin), after: clock(cin) } : null,
    checkOut: cout ? { date: day(cout), before: clock(cout) } : null,
    paid: money(amount[1]),
    invoice: null,
    payment: { methods: card ? [`${card[1]} card ${card[2]}`] : upi ? ['UPI'] : [], cash: false, cardLast4: card?.[2] ?? null },
    documents: (mail.attachments ?? []).filter((name) => !/rules|polic/i.test(name)).map((name) => ({ type: 'voucher', source: 'attachment', name, isTaxInvoice: false })),
    notes: [],
  };
}

/** The tax invoice mail carries no amount in its body, only the PDF. */
export function parseHotelInvoice(mail) {
  const id = mail.subject.match(/Booking id (\w+)/i)?.[1];
  return {
    kind: 'hotel-invoice',
    bookingId: id,
    messageId: mail.id,
    documents: (mail.attachments ?? []).map((name) => ({ type: 'tax-invoice', source: 'attachment', name, isTaxInvoice: true, messageId: mail.id })),
  };
}
