// Turns parsed mails + calendar events into one trip: journey segments, places, expense lines, flags.
import { ms, minutesBetween, round2, addDays } from './util.js';

const HOUR = 3600e3;

/* ---------- places ---------- */

const CITY_ALIASES = { Bangalore: 'Bengaluru', Bengaluru: 'Bengaluru', Gurugram: 'Gurugram', Gurgaon: 'Gurugram', 'New Delhi': 'Delhi', Delhi: 'Delhi', Mumbai: 'Mumbai', Hyderabad: 'Hyderabad', Chennai: 'Chennai', Pune: 'Pune' };
const NOT_A_NAME = /^(\d+[\/-]?\d*[a-z]?$|no\.? ?\d|[A-Z0-9]{4}\+|block-|[a-z]-\d+$|.*\bfloor\b|ward\b|near\b)/i;

export function readAddress(address) {
  const segs = address.split(',').map((s) => s.trim()).filter(Boolean);
  const pincode = address.match(/\b(\d{6})\b/)?.[1] ?? null;
  const cityAt = segs.findIndex((s) => CITY_ALIASES[s]);
  const city = cityAt >= 0 ? CITY_ALIASES[segs[cityAt]] : null;
  const specific = segs.filter((s, i) => !CITY_ALIASES[s] && !/\b\d{6}\b/.test(s) && !/^(India|IN|KA)$/i.test(s) && (cityAt < 0 || i < cityAt || i === cityAt + 1 && !/\d{6}/.test(s)));
  const named = specific.filter((s) => !NOT_A_NAME.test(s));
  const road = named[0] ?? null;
  const locality = cityAt > 0 ? segs[cityAt - 1] : named[named.length - 1] ?? null;
  return { address, pincode, city, specific, road, locality };
}

/** same: share the first named part. near: same pincode. far: neither. */
export function relate(a, b) {
  const A = readAddress(a);
  const B = readAddress(b);
  if (a === b) return 'same';
  const shared = A.specific.filter((s) => !NOT_A_NAME.test(s) && B.specific.includes(s));
  if (A.pincode && A.pincode === B.pincode) return shared.includes(A.road) || shared.includes(B.road) ? 'same' : 'near';
  return 'far';
}

function placeLabel(address) {
  const a = readAddress(address);
  if (!a.road) return a.city ?? address;
  const road = a.road.replace(/ \d+$/, '').replace(/^([a-z])/, (c) => c.toUpperCase());
  return a.locality && a.locality !== a.road ? `${road}, ${a.locality}` : road;
}

/* ---------- flights ---------- */

/** Every flight booking found in mail is a candidate trip. Newest first. */
export function findTrips(parsed) {
  return parsed
    .filter((p) => p.kind === 'flight' && p.legs.length)
    .map((b) => ({ bookingId: b.bookingId, from: b.legs[0].from.city, to: b.legs[0].to.city, start: b.legs[0].departs, end: b.legs[b.legs.length - 1].arrives, bookedAt: b.at }))
    .sort((a, b) => ms(b.start) - ms(a.start));
}

function mergeFlights(parsed, bookingId) {
  const bookings = parsed.filter((p) => p.kind === 'flight');
  const booking = (bookingId ? bookings.find((b) => b.bookingId === bookingId) : bookings[0]) ?? null;
  if (!booking) return { booking: null, legs: [] };
  const sameDay = (a, b) => a.slice(0, 10) === b.slice(0, 10);
  const updates = parsed.filter((p) => p.kind === 'flight-update');
  const itin = parsed.find((p) => p.kind === 'flight-itinerary' && booking.legs.some((l) => l.pnr === p.pnr));
  const legs = booking.legs.map((leg) => {
    const sources = [...leg.arrivalSources];
    for (const l of itin?.legs ?? []) if (l.flight === leg.flight && sameDay(l.departs, leg.departs)) sources.push({ source: l.source, at: l.arrives, seenAt: l.seenAt });
    for (const u of updates) if (u.flight === leg.flight && sameDay(u.departs, leg.departs)) sources.push({ source: u.source, at: u.arrives, seenAt: u.seenAt });
    sources.sort((a, b) => ms(a.seenAt) - ms(b.seenAt));
    const newest = sources[sources.length - 1];
    const distinct = [...new Set(sources.map((s) => s.at))];
    return { ...leg, arrives: newest.at, arrivalSources: sources, arrivalDisagrees: distinct.length > 1 };
  });
  return { booking, legs, airlineFare: itin?.airlineFare ?? null };
}

/* ---------- rides ---------- */

/** The same ride can be mailed twice (a retried payment). Keep the newest mail. */
function dedupeRides(rides) {
  const byKey = new Map();
  for (const r of rides) {
    const key = `${r.at}|${r.paid}|${r.pickup.address}`;
    const prev = byKey.get(key);
    if (!prev) byKey.set(key, { ...r, alsoMailedAs: [] });
    else {
      const [keep, drop] = r.messageId > prev.messageId ? [r, prev] : [prev, r];
      byKey.set(key, { ...keep, alsoMailedAs: [...(prev.alsoMailedAs ?? []), drop.messageId], payment: { ...keep.payment, failedAttempt: keep.payment.failedAttempt || drop.payment.failedAttempt } });
    }
  }
  return [...byKey.values()].sort((a, b) => ms(a.at) - ms(b.at));
}

/* ---------- day trips ---------- */

const ONLINE = /google play|myntra|amazon|flipkart|netflix|spotify|apple|instamart|blinkit|zepto|bigbasket|bank|insurance|recharge|airtel|jio\b|vodafone|electricity|broadband|zerodha|groww|indmoney|mutual|cred\b/i;
const AIRPORT = /airport|\bterminal \d|\bIGI\b|devanahalli/i;

/** The day a moment belongs to when a travel day runs 04:00 to 04:00, so a ride home after midnight stays with its evening. */
export const travelDay = (iso) => new Date(ms(iso) + (5.5 - 4) * HOUR).toISOString().slice(0, 10);

/** "…, Sector 15, Sonipat, Haryana 131001, India" -> "Sonipat": the part just before the state and pincode. */
export function townOf(address) {
  const segs = address.split(',').map((x) => x.trim()).filter(Boolean);
  const i = segs.findIndex((x) => /\b\d{6}\b/.test(x));
  const town = i > 0 ? segs[i - 1] : null;
  return town ? CITY_ALIASES[town] ?? town : null;
}

/** Home is where most days start: the pincode of the first pickup of the day, most often. */
export function guessHome(parsed) {
  const firstOfDay = new Map();
  for (const r of parsed.filter((p) => p.kind === 'ride' && p.vendor === 'Uber').sort((x, y) => ms(x.pickup.at) - ms(y.pickup.at))) {
    const day = travelDay(r.pickup.at);
    if (!firstOfDay.has(day)) firstOfDay.set(day, r.pickup.address);
  }
  const byPin = new Map();
  for (const address of firstOfDay.values()) {
    const pin = readAddress(address).pincode;
    if (pin) byPin.set(pin, [...(byPin.get(pin) ?? []), address]);
  }
  const top = [...byPin.values()].sort((x, y) => y.length - x.length)[0];
  return top && top.length >= 2 ? top[top.length - 1] : null;
}

/** Where a day of rides went: the far end of its longest ride that is not home. */
function dayName(rides, home) {
  const ends = [...rides].sort((a, b) => (b.km ?? 0) - (a.km ?? 0)).flatMap((r) => [r.drop.address, r.pickup.address])
    .filter((end) => !AIRPORT.test(end) && !(home && relate(end, home) !== 'far'));
  // Another town beats another part of your own town.
  const away = ends.map(townOf).find((town) => town && (!home || town !== townOf(home)));
  return away ?? (ends[0] ? placeLabel(ends[0]) : null);
}

/**
 * Days worth offering as a trip: a cab ride of 25 km or more that is not to or from an airport,
 * on a day no flight trip already covers. Newest first.
 */
export function findDays(parsed, trips = [], home = guessHome(parsed)) {
  const covered = (day) => trips.some((t) => day >= t.start.slice(0, 10) && day <= travelDay(t.end));
  const byDay = new Map();
  for (const r of dedupeRides(parsed.filter((p) => p.kind === 'ride'))) {
    const day = travelDay(r.pickup.at);
    byDay.set(day, [...(byDay.get(day) ?? []), r]);
  }
  return [...byDay.entries()]
    .filter(([day, rides]) => !covered(day) && rides.some((r) => (r.km ?? 0) >= 25 && !AIRPORT.test(r.pickup.address) && !AIRPORT.test(r.drop.address)))
    .map(([day, rides]) => ({ id: `day-${day}`, from: day, to: day, name: dayName(rides, home), rides: rides.length, spend: round2(rides.reduce((t, r) => t + r.paid, 0)) }))
    .sort((a, b) => (a.from < b.from ? 1 : -1));
}

/* ---------- the trip ---------- */

/**
 * A trip is anchored on a flight booking, or on a date range the user picked (a day trip by cab).
 * range: { from, to } as YYYY-MM-DD travel days. A travel day runs 04:00 to 04:00.
 */
export function buildTrip({ parsed, calendar = [], claimedReport = null, bookingId = null, range = null, homeAddress: knownHome = null }) {
  const { booking, legs, airlineFare } = range ? { booking: null, legs: [], airlineFare: null } : mergeFlights(parsed, bookingId);
  const hotel = !legs.length ? null : parsed.find((p) => p.kind === 'hotel' && p.checkIn && p.checkIn.date >= addDays(legs[0].departs.slice(0, 10), -1) && p.checkIn.date <= legs[legs.length - 1].arrives.slice(0, 10)) ?? null;
  const allRides = dedupeRides(parsed.filter((p) => p.kind === 'ride').map((r) => {
    // A prebooked cab mails its invoice when the ride ends. That mail is the only record of the drop time.
    const inv = r.tripId ? parsed.find((p) => p.kind === 'ride-invoice' && p.tripId === r.tripId) : null;
    if (!inv) return r;
    const ended = ms(inv.at) > ms(r.pickup.at) && ms(inv.at) - ms(r.pickup.at) < 4 * HOUR;
    return { ...r, drop: ended ? { ...r.drop, at: inv.at, approx: true } : r.drop, documents: [...r.documents.map((d) => ({ ...d, messageId: r.messageId })), ...inv.documents], notes: ended ? [...r.notes, `Drop time is when ${r.vendor} mailed the invoice.`] : r.notes };
  }));
  if (!legs.length && !range) throw new Error('No flight found to anchor a trip on.');

  let window;
  let rideOut = null;
  if (range) {
    window = { start: `${range.from}T04:00:00+05:30`, end: `${addDays(range.to, 1)}T04:00:00+05:30` };
  } else {
    // Window: opens at the ride to the departure airport, closes at the ride home from the arrival airport.
    const first = legs[0];
    const last = legs[legs.length - 1];
    rideOut = [...allRides].reverse().find((r) => ms(r.drop.at) <= ms(first.departs) && ms(first.departs) - ms(r.drop.at) < 4 * HOUR);
    const rideHome = allRides.find((r) => ms(r.pickup.at) >= ms(last.arrives) - 0.5 * HOUR && ms(r.pickup.at) - ms(last.arrives) < 4 * HOUR);
    const roundTrip = legs.length > 1 && last.to.code === first.from.code;
    // A one-way booking has no flight home, so the trip runs to hotel check-out, or two days.
    const openEnd = hotel?.checkOut ? `${hotel.checkOut.date}T${hotel.checkOut.before}:00+05:30` : new Date(ms(last.arrives) + 48 * HOUR).toISOString();
    window = { start: rideOut?.at ?? first.departs, end: roundTrip ? rideHome?.drop.at ?? last.arrives : openEnd };
  }
  const inWindow = (at) => ms(at) >= ms(window.start) - 60e3 && ms(at) <= ms(window.end) + 60e3;
  const rides = allRides.filter((r) => inWindow(r.at));
  const meals = parsed.filter((p) => p.kind === 'meal' && inWindow(p.at)).sort((a, b) => ms(a.at) - ms(b.at));

  /* places */
  const places = [];
  const addPlace = (p) => {
    const hit = places.find((x) => x.id === p.id);
    if (hit) return hit;
    places.push(p);
    return p;
  };
  const airport = (end) => addPlace({ id: `airport-${end.code}`, type: 'airport', label: `${end.city} airport`, code: end.code, city: end.city === 'Delhi' ? 'Delhi NCR' : end.city });
  const homeAddress = rideOut?.pickup.address ?? knownHome;
  const cityOf = (address) => {
    const c = readAddress(address).city;
    return c === 'Delhi' || c === 'Gurugram' ? 'Delhi NCR' : c;
  };
  const placeFor = (address) => {
    const isHotel = hotel && (address.toLowerCase().includes(hotel.hotel.replace(/ (Bangalore|Bengaluru)$/i, '').toLowerCase()) || (hotel.address && relate(address, hotel.address) !== 'far' && readAddress(address).road === readAddress(hotel.address).road));
    if (isHotel) {
      return addPlace({ id: 'hotel', type: 'hotel', label: hotel.hotel.replace(/ (Bangalore|Bengaluru)$/i, ''), address: hotel.address ?? address, city: cityOf(hotel.address ?? address) });
    }
    if (homeAddress && relate(address, homeAddress) !== 'far') {
      return addPlace({ id: 'home', type: 'home', label: 'Home', address: homeAddress, city: cityOf(homeAddress) });
    }
    return addPlace({ id: stopId(address), type: 'stop', label: placeLabel(address), address, city: cityOf(address) });
  };
  const stopId = (address) => {
    const a = readAddress(address);
    return `p-${a.pincode}-${(a.road ?? a.city ?? '').toLowerCase().replace(/\W+/g, '-')}`;
  };
  /** A pickup in the same pincode as the last drop is the same stop, unless it is a place already visited. */
  const knownElsewhere = (address, current) => {
    if (hotel && current.id !== 'hotel' && address.toLowerCase().includes(hotel.hotel.replace(/ (Bangalore|Bengaluru)$/i, '').toLowerCase())) return true;
    return places.some((x) => x.id !== current.id && x.address && (x.id === stopId(address) || relate(x.address, address) === 'same'));
  };

  /* movements in time order */
  const moves = [
    ...rides.map((r) => ({ type: 'ride', start: r.pickup.at, end: r.drop.at, ride: r })),
    ...legs.map((l) => ({ type: 'flight', start: l.departs, end: l.arrives, leg: l })),
  ].sort((a, b) => ms(a.start) - ms(b.start));

  const segments = [];
  const flags = [];
  let prev = null; // { place, address, at }
  for (const [i, m] of moves.entries()) {
    let from;
    let to;
    let pickupNote = null;
    if (m.type === 'flight') {
      from = airport(m.leg.from);
      to = airport(m.leg.to);
    } else {
      const next = moves[i + 1];
      const before = moves[i - 1];
      const fromAirport = before?.type === 'flight' && ms(m.start) - ms(before.end) < 4 * HOUR;
      const toAirport = next?.type === 'flight' && ms(next.start) - ms(m.end) < 4 * HOUR;
      if (fromAirport) from = airport(before.leg.to);
      else if (prev && prev.address && relate(prev.address, m.ride.pickup.address) !== 'far' && !(relate(prev.address, m.ride.pickup.address) === 'near' && knownElsewhere(m.ride.pickup.address, prev.place))) {
        from = prev.place;
        if (relate(prev.address, m.ride.pickup.address) === 'near') pickupNote = `Picked up nearby, at ${placeLabel(m.ride.pickup.address)}`;
      } else from = placeFor(m.ride.pickup.address);
      to = toAirport ? airport(next.leg.from) : placeFor(m.ride.drop.address);
    }

    if (prev) {
      if (prev.place.id !== from.id) {
        // The last movement ended at A, this one starts at B, and nothing in mail connects them.
        const flag = {
          type: 'gap',
          from: prev.place.id,
          to: from.id,
          start: prev.at,
          end: m.start,
          near: Boolean(prev.address && from.address && relate(prev.address, from.address) === 'near'),
          text: `Nothing in mail between ${prev.place.label} and ${from.label}`,
          question: `How did you get from ${prev.place.label} to ${from.label}?`,
        };
        flags.push(flag);
        segments.push({ type: 'gap', from: prev.place.id, to: from.id, start: prev.at, end: m.start, question: flag.question, near: flag.near });
      } else {
        segments.push({ type: 'dwell', place: from.id, start: prev.at, end: m.start, minutes: minutesBetween(prev.at, m.start) });
      }
    }

    if (m.type === 'flight') {
      segments.push({ type: 'flight', from: from.id, to: to.id, start: m.start, end: m.end, minutes: minutesBetween(m.start, m.end), flight: m.leg.flight, leg: m.leg });
      prev = { place: to, address: null, at: m.end };
    } else {
      segments.push({ type: 'ride', from: from.id, to: to.id, start: m.start, end: m.end, minutes: minutesBetween(m.start, m.end), lineId: `ride-${m.ride.messageId}`, pickupNote, endKnown: m.ride.drop.timeKnown !== false, endApprox: Boolean(m.ride.drop.approx) });
      prev = { place: to, address: m.ride.drop.address, at: m.end };
    }
  }
  for (const leg of legs) {
    if (leg.arrivalDisagrees) {
      flags.push({ type: 'sources-disagree', flight: leg.flight, text: `${leg.flight} landing time differs between mails`, sources: leg.arrivalSources, chosen: leg.arrives });
    }
  }

  const segmentAt = (at) => segments.find((s) => ms(s.start) <= ms(at) && ms(at) < ms(s.end)) ?? null;
  const dwellAt = (at) => {
    const s = segmentAt(at);
    return s?.type === 'dwell' ? s : null;
  };

  /* calendar: what was scheduled, and what the journey says about it */
  const hhmm = (iso) => iso.slice(11, 16);
  const withZone = (t) => (t.length === 16 ? `${t}:00+05:30` : t);
  const events = calendar
    .map((e) => ({ ...e, start: withZone(e.start), end: withZone(e.end) }))
    .filter((e) => inWindow(e.start))
    .sort((a, b) => ms(a.start) - ms(b.start))
    .map((e, i) => ({ id: `ev-${i}`, ...e }));
  for (const e of events) {
    const overlap = (s) => Math.max(0, Math.min(ms(e.end), ms(s.end)) - Math.max(ms(e.start), ms(s.start)));
    const flight = segments.find((s) => s.type === 'flight' && overlap(s) > 0.5 * (ms(e.end) - ms(e.start)));
    if (flight) {
      e.role = 'travel-block';
      continue;
    }
    e.role = 'meeting';
    e.inPerson = /in[- ]person/i.test(e.title) || Boolean(e.location);
    e.clashesWith = events.filter((o) => o !== e && o.role !== 'travel-block' && ms(o.start) < ms(e.end) && ms(e.start) < ms(o.end) && !/hold/i.test(o.title) && !/hold/i.test(e.title)).map((o) => o.id);
    const mid = new Date((ms(e.start) + ms(e.end)) / 2).toISOString();
    const dwells = segments.filter((s) => s.type === 'dwell').map((s) => ({ s, o: overlap(s) })).filter((d) => d.o > 0).sort((a, b) => b.o - a.o);
    // An in-person meeting is where you arrived for it, even if you arrived late.
    const arrivedFor = e.inPerson ? dwells.find((d) => minutesBetween(e.start, d.s.start) >= -30 && minutesBetween(e.start, d.s.start) <= 60) : null;
    const where = (arrivedFor ?? dwells[0])?.s ?? null;
    e.place = where?.place ?? segmentAt(mid)?.place ?? null;
    if (where) {
      const place = places.find((p) => p.id === where.place);
      const lateBy = minutesBetween(e.start, where.start);
      const arrivedByRide = segments.some((s) => s.type === 'ride' && s.end === where.start);
      const leftByRide = segments.some((s) => s.type === 'ride' && s.start === where.end);
      if (e.inPerson && arrivedByRide && leftByRide && place.type === 'stop') {
        e.evidence = lateBy > 10
          ? `A ride reached ${place.label} at ${hhmm(where.start)}, ${lateBy} min after the scheduled start. The next pickup there was ${hhmm(where.end)}.`
          : `A ride dropped you at ${place.label} at ${hhmm(where.start)} and the next pickup there was ${hhmm(where.end)}.`;
        e.located = true;
      } else {
        e.evidence = `You were at ${place.label} from ${hhmm(where.start)} to ${hhmm(where.end)}.`;
        e.located = false;
      }
    } else {
      const s = segmentAt(mid);
      e.evidence = s?.type === 'ride' ? 'You were in a ride for most of this slot.' : null;
    }
    if (e.clashesWith.length) e.evidence = `${e.evidence ? `${e.evidence} ` : ''}Clashes with another event, so only one of them can have happened.`;
  }

  /* expense lines */
  const gmail = (id) => `https://mail.google.com/mail/u/0/#all/${id}`;
  const lines = [];
  const pnrs = [...new Set(legs.map((l) => l.pnr))];
  if (booking) {
    lines.push({
      id: `flight-${booking.messageId}`, kind: 'flight', vendor: 'MakeMyTrip', at: booking.at,
      title: `${legs[0].from.city} to ${legs[0].to.city}${legs.length > 1 && legs[legs.length - 1].to.code === legs[0].from.code ? ', round trip' : ''}`,
      detail: `${legs.map((l) => l.flight).join(' and ')}, PNR ${pnrs.join(' and ')}, booking ${booking.bookingId}`,
      paid: booking.paid, invoice: null, payment: booking.payment,
      documents: [...booking.documents.map((d) => ({ ...d, messageId: booking.messageId })), ...parsed.filter((p) => p.kind === 'boarding-pass' && pnrs.includes(p.pnr)).flatMap((p) => p.documents), ...parsed.filter((p) => p.kind === 'airline-invoice').flatMap((p) => p.documents)],
      pending: parsed.some((p) => p.kind === 'airline-invoice') ? booking.pending.filter((t) => !/Airline/.test(t)) : booking.pending,
      notes: airlineFare ? [`IndiGo's own fare on the itinerary is ₹${airlineFare.toLocaleString('en-IN')}. The rest is the agent's fees and add-ons.`] : [],
      messageId: booking.messageId, gmailUrl: gmail(booking.messageId),
    });
  }
  if (hotel) {
    const inv = parsed.find((p) => p.kind === 'hotel-invoice' && p.bookingId === hotel.bookingId);
    lines.push({
      id: `hotel-${hotel.messageId}`, kind: 'hotel', vendor: 'MakeMyTrip', at: hotel.at,
      title: hotel.nights ? `${hotel.hotel}, ${hotel.nights} ${hotel.nights === 1 ? 'night' : 'nights'}` : hotel.hotel,
      detail: `Booking ${hotel.bookingId}`,
      paid: hotel.paid, invoice: null, payment: hotel.payment,
      documents: [...hotel.documents.map((d) => ({ ...d, messageId: hotel.messageId })), ...(inv?.documents ?? [])],
      pending: inv ? [] : ['Hotel tax invoice not mailed yet'],
      notes: inv ? ['The booking mail rounds the amount. The exact figure is on the attached tax invoice.'] : [],
      messageId: hotel.messageId, gmailUrl: gmail(hotel.messageId), stayStart: hotel.checkIn, stayEnd: hotel.checkOut,
    });
  }
  for (const r of rides) {
    const seg = segments.find((s) => s.lineId === `ride-${r.messageId}`);
    const label = (id) => places.find((p) => p.id === id).label;
    lines.push({
      id: `ride-${r.messageId}`, kind: 'ride', vendor: r.vendor ?? 'Uber', at: r.at,
      title: `${label(seg.from)} to ${label(seg.to)}`,
      detail: r.km != null ? `${r.product}, ${r.km} km, ${r.minutes} min` : `${r.product}, booked for ${r.pickup.at.slice(11, 16)}${r.tripId ? `, trip ${r.tripId}` : ''}`,
      paid: r.paid, invoice: null, payment: r.payment,
      documents: r.documents.map((d) => ({ messageId: r.messageId, ...d })),
      pending: [], notes: [...r.notes, ...(r.alsoMailedAs.length ? ['Uber mailed this receipt twice after a failed UPI attempt. Counted once.'] : [])],
      messageId: r.messageId, gmailUrl: gmail(r.messageId), ride: r,
    });
  }
  for (const m of meals) {
    lines.push({
      id: `meal-${m.messageId}`, kind: 'meal', vendor: 'Zomato', at: m.at,
      title: m.restaurant, detail: `${m.items.map((i) => `${i.qty} × ${i.name}`).join(', ')}. Order ${m.orderId}`,
      paid: m.paid, invoice: null, payment: m.payment,
      documents: m.documents.map((d) => ({ ...d, messageId: m.messageId })),
      pending: [], notes: m.notes, messageId: m.messageId, gmailUrl: gmail(m.messageId),
      place: dwellAt(m.at)?.place ?? null,
    });
  }
  for (const l of lines) l.source = 'mail';

  /* bank tally */
  const debits = parsed.filter((p) => p.kind === 'debit' && (p.currency ?? 'INR') === 'INR').map((d, i) => ({ id: `d-${i}`, ...d, lineId: null }));
  const dayOf = (iso) => iso.slice(0, 10);
  const tryMatch = (line, test) => {
    const pool = debits.filter((d) => !d.lineId && test(d)).sort((a, b) => Math.abs(a.amount - line.paid) - Math.abs(b.amount - line.paid) || Math.abs(ms(a.at) - ms(line.at)) - Math.abs(ms(b.at) - ms(line.at)));
    if (!pool.length) return;
    pool[0].lineId = line.id;
    line.bank = { amount: pool[0].amount, at: pool[0].at, via: pool[0].channel ?? 'card', to: pool[0].merchant, debitId: pool[0].id };
  };
  for (const l of lines) {
    const payDay = dayOf(l.payment?.at ?? l.at);
    if (l.kind === 'ride') tryMatch(l, (d) => d.channel === 'upi' && Math.abs(d.amount - l.paid) <= 1 && [payDay, addDays(payDay, -1), addDays(payDay, 1)].includes(dayOf(d.at)) && !/zomato|swiggy|makemytrip/i.test(d.merchant));
    else tryMatch(l, (d) => Math.abs(d.amount - l.paid) < 0.01 && Math.abs(ms(d.at) - ms(l.at)) < 36 * HOUR);
  }

  // A cash ride is often settled by UPI to the driver as the ride ends, rounded up or with a tip.
  for (const l of lines) {
    if (l.kind !== 'ride' || l.bank || !l.payment?.cash) continue;
    const drop = l.ride.drop.at;
    const pool = debits.filter((d) => !d.lineId && d.channel === 'upi' && Math.abs(ms(d.at) - ms(drop)) <= 20 * 60e3 && d.amount > l.paid && d.amount <= l.paid * 1.3 + 50 && !/zomato|swiggy|makemytrip|uber/i.test(d.merchant))
      .sort((a, b) => Math.abs(ms(a.at) - ms(drop)) - Math.abs(ms(b.at) - ms(drop)));
    if (!pool.length) continue;
    pool[0].lineId = l.id;
    l.bank = { amount: pool[0].amount, at: pool[0].at, via: 'upi', to: pool[0].merchant, debitId: pool[0].id, over: round2(pool[0].amount - l.paid) };
    l.notes.push(`You paid ₹${pool[0].amount.toLocaleString('en-IN')} by UPI as this ride ended. The receipt says ₹${l.paid.toLocaleString('en-IN')}.`);
  }

  /* the claimed report, if one was uploaded */
  if (claimedReport) {
    const unclaimed = [...claimedReport];
    const take = (pred) => {
      const i = unclaimed.findIndex(pred);
      return i >= 0 ? unclaimed.splice(i, 1)[0] : null;
    };
    for (const l of lines) {
      const c = l.kind === 'ride'
        ? take((c) => c.kind === 'ride' && c.date === dayOf(l.at) && c.time === hhmm(l.at)) ?? take((c) => c.kind === 'ride' && !c.time && c.date === dayOf(l.at) && Math.abs(c.claimed - l.paid) < 0.01)
        : take((c) => c.kind === l.kind && Math.abs(c.claimed - l.paid) / l.paid < 0.12 && (l.kind !== 'meal' || c.date === dayOf(l.at)));
      if (c) {
        l.claimed = c.claimed;
        l.reportLine = c.n;
      }
    }
    for (const c of unclaimed) {
      const line = {
        id: `report-${c.n}`, kind: c.kind, vendor: c.vendor, at: `${c.date}T${c.time ?? '12:00'}:00+05:30`, timeKnown: Boolean(c.time),
        title: c.vendor, detail: c.what ?? '', paid: null, invoice: null, claimed: c.claimed, reportLine: c.n,
        payment: null, documents: [], pending: [], notes: [], source: 'report',
      };
      // A counter payment leaves no receipt in mail but can still show up as a UPI debit.
      const pool = debits.filter((d) => !d.lineId && Math.abs(d.amount - c.claimed) < 0.01 && dayOf(d.at) === c.date);
      if (pool.length) {
        pool[0].lineId = line.id;
        line.bank = { amount: pool[0].amount, at: pool[0].at, via: pool[0].channel ?? 'card', to: pool[0].merchant, debitId: pool[0].id };
        line.at = pool[0].at;
        line.timeKnown = pool[0].timeKnown !== false;
      }
      lines.push(line);
    }
  }

  /* one state per line, plus hints for spend that mail cannot see */
  for (const l of lines) {
    const differs = l.claimed != null && l.paid != null && Math.abs(l.claimed - l.paid) >= 0.005;
    if (l.source === 'report') l.state = l.bank ? 'bank-only' : 'not-in-mail';
    else if (l.pending.length) l.state = 'document-pending';
    else if (differs) l.state = 'amounts-differ';
    else if (l.bank) l.state = l.payment?.cash ? 'cash-via-upi' : 'matched';
    else if (l.payment?.cash) l.state = 'cash';
    else l.state = 'no-debit';
    l.also = [];
    if (l.state === 'document-pending' && l.bank) l.also.push('matched');
    if (l.state === 'amounts-differ' && l.bank) l.also.push('matched');
    if (l.state === 'amounts-differ' && !l.bank) l.also.push('no-debit');
    if (differs) l.delta = round2(l.claimed - l.paid);
  }
  lines.sort((a, b) => ms(a.at) - ms(b.at));

  const hints = [];
  for (const e of events) {
    if (e.role === 'meeting' && e.location && e.place) {
      const d = segments.find((s) => s.type === 'dwell' && s.place === e.place && ms(s.start) <= ms(e.end) && ms(e.start) <= ms(s.end));
      const covered = lines.some((l) => l.kind === 'meal' && l.source === 'mail' && d && ms(l.at) >= ms(d.start) && ms(l.at) <= ms(d.end));
      if (d && !covered && !hints.some((h) => h.location === e.location)) {
        hints.push({ type: 'venue-on-calendar', location: e.location, place: e.place, start: d.start, end: d.end, text: `${e.location} was on your calendar and a ride dropped you there. If you paid a bill, mail has no receipt for it.` });
      }
    }
  }
  const unexplained = debits.filter((d) => !d.lineId && inWindow(d.at)).sort((x, y) => ms(x.at) - ms(y.at)).map((d) => {
    // Paid within half an hour of being dropped somewhere: that is where it was paid, even if the next pickup was elsewhere.
    const s = segmentAt(d.at);
    const place = dwellAt(d.at)?.place ?? (s?.type === 'gap' && minutesBetween(s.start, d.at) <= 30 ? s.from : null);
    // Worth ticking by default: paid at an airport, within half an hour of being dropped somewhere,
    // or while at a stop that is neither home nor the hotel. Never an online purchase.
    const atAirport = places.find((p) => p.id === place)?.type === 'airport';
    const justArrived = s && (s.type === 'dwell' || s.type === 'gap') && minutesBetween(s.start, d.at) <= 30 && segments.some((x) => x.type === 'ride' && x.end === s.start);
    const out = ['home', 'hotel'];
    const atStop = Boolean(dwellAt(d.at)) && !out.includes(places.find((p) => p.id === place)?.type);
    const online = ONLINE.test(d.merchant);
    return { ...d, place, online, likely: !online && Boolean(atAirport || justArrived || atStop) };
  });

  const sum = (xs) => round2(xs.reduce((a, b) => a + b, 0));
  const mailLines = lines.filter((l) => l.source === 'mail');
  const stats = {
    total: sum(lines.map((l) => l.claimed ?? l.paid ?? l.bank?.amount ?? 0)),
    lines: lines.length,
    linesInMail: mailLines.length,
    paidInMail: sum(mailLines.map((l) => l.paid)),
    claimedTotal: claimedReport ? sum(lines.map((l) => l.claimed ?? 0)) : null,
    claimedInMail: claimedReport ? sum(mailLines.map((l) => l.claimed ?? 0)) : null,
    rides: rides.length,
    rideKm: round2(rides.reduce((a, r) => a + (r.km ?? 0), 0)),
    rideMinutes: rides.reduce((a, r) => a + (r.minutes ?? 0), 0),
    flights: legs.length,
    nights: hotel?.nights ?? 0,
    gaps: flags.filter((f) => f.type === 'gap').length,
    unexplained: unexplained.length,
    threadsWithSeveralReceipts: [...new Set(allRides.map((r) => r.threadId))].filter((t) => allRides.filter((r) => r.threadId === t).length > 1).length,
  };

  const dest = places.find((p) => p.type === 'hotel')?.city ?? legs[0]?.to.city ?? dayName(rides, homeAddress) ?? 'Day out';
  return {
    name: dest,
    homeCity: places.find((p) => p.type === 'home')?.city ?? legs[0]?.from.city ?? null,
    dayTrip: Boolean(range),
    destinationCity: dest,
    window, legs, hotel: hotel && { name: hotel.hotel, address: hotel.address, nights: hotel.nights, checkIn: hotel.checkIn, checkOut: hotel.checkOut, bookingId: hotel.bookingId },
    places, segments, events, lines, flags, hints, unexplained, stats,
  };
}
