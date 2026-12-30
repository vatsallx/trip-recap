// Google sign-in and read-only Gmail and Calendar access, all in the browser.
// Mail is fetched straight from Google to this page and never touches a server of ours.

const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events.readonly';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

const SENDERS = [
  'noreply@uber.com', 'noreply@zomato.com', 'noreply@makemytrip.com',
  'reservations@customer.goindigo.in', 'reservations@goindigo.in', 'services@goindigo.in', '6EGSTInvoice@goindigo.in',
  'alerts@hdfcbank.bank.in', 'creditcardalerts@kotak.bank.in', 'bankalerts@kotak.bank.in', 'notifications@shoffr.in', 'updates@shoffr.in',
];
const fromAny = (list) => `{${list.map((s) => `from:${s}`).join(' ')}}`;
const day = (ymd) => ymd.replaceAll('-', '/');

// Only subjects a parser understands. Without this, every offer and newsletter from these senders is read in full.
const SUBJECTS = [
  'trip with Uber', 'Your Zomato order from',
  'E-Ticket for Your Flight', 'Booking Confirmation', 'Tax Invoice for your Hotel',
  'IndiGo Itinerary', 'Boarding Pass for PNR', 'Important Travel Information', 'TaxInvoice', 'your Shoffr', 'riding with Shoffr',
  'payment was made using your Credit Card', 'You have done a UPI txn',
  'Transaction successful on your Kotak Credit Card', 'UPI debit transaction successful',
];
const subjectAny = (list = SUBJECTS) => `{${list.map((s) => `subject:"${s}"`).join(' ')}}`;

/** Flight e-tickets only, in a date range (YYYY-MM-DD, end exclusive): enough to find the trips. */
export const bookingQuery = (from, to) => `from:noreply@makemytrip.com subject:"E-Ticket for Your Flight" after:${day(from)} before:${day(to)}`;
/** Receipts, bookings and bank alerts from known senders inside a date range (end exclusive). */
export const rangeQuery = (from, to, senders = SENDERS) => `${fromAny(senders)} ${subjectAny()} after:${day(from)} before:${day(to)}`;
/** Every cab receipt in a date range: enough to spot day trips that have no flight. */
export const ridesQuery = (from, to) => `from:noreply@uber.com subject:"trip with Uber" after:${day(from)} before:${day(to)}`;
/** Bills that come every month: app-store subscription receipts and hosting invoices. */
export const billsQuery = (from, to) => `{from:googleplay-noreply@google.com from:support@digitalocean.com} {subject:"Google Play Order Receipt" subject:"invoice is available"} after:${day(from)} before:${day(to)}`;
/** Senders of bank and card alerts. */
export const BANK_SENDERS = SENDERS.filter((s) => /hdfcbank|kotak/.test(s));
/** Mail from the banks in a date range that no parser reads: the safety net for a kind of alert this tool has not met. */
export const strayQuery = (from, to) => `${fromAny(BANK_SENDERS)} -${subjectAny()} after:${day(from)} before:${day(to)}`;
export const TRAVEL_SENDERS = SENDERS.filter((s) => /makemytrip|goindigo/.test(s));

let gisLoading;
function loadGis() {
  gisLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Google sign-in. Check your connection.'));
    document.head.append(s);
  });
  return gisLoading;
}

/** Opens Google's consent window and resolves with a short-lived access token (kept in memory only). */
export async function signIn(clientId) {
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPES,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        const granted = (r.scope ?? '').split(' ');
        if (!granted.some((g) => g.endsWith('gmail.readonly'))) return reject(new Error('Gmail access was not granted, so there is nothing to read.'));
        resolve(r.access_token);
      },
      error_callback: (e) => reject(new Error(e.type === 'popup_closed' ? 'The Google window was closed before access was given.' : e.message || e.type)),
    });
    // Always show the account chooser: the browser's default Google account is often a work one, not the one with the receipts.
    client.requestAccessToken({ prompt: 'select_account' });
  });
}

// Google allows a fixed number of mail reads per minute. Requests leave at a steady pace well under it,
// and one that is still turned away for going too fast waits and tries again instead of failing the trip.
const PACE_MS = 25; // 40 a second, about 12,000 of the 15,000 units a minute Gmail allows
const LANES = 12; // requests in the air at once, across everything the page is reading
const WAITS = [2, 5, 10, 20, 30, 30]; // seconds
const sleep = (msec) => new Promise((r) => setTimeout(r, msec));
let nextSlot = 0;
let pausedUntil = 0;
const throttle = { onWait: null };
/** Called with the seconds left whenever Google asks us to slow down, and with 0 when reading resumes. */
export const onWait = (fn) => { throttle.onWait = fn; };
let flying = 0;
const waiting = []; // requests queued for a lane
// Every request has a place in line: 0 is what the user clicked, higher numbers wait behind lower ones.
// The place may be a function, asked each time a lane frees up, so reading done in advance moves up the moment the user points at it.
const placeOf = (u) => (typeof u === 'function' ? u() : u === true ? 0 : u === false ? 3 : u);
async function turn(urgent) {
  if (flying >= LANES) await new Promise((resume) => waiting.push({ resume, urgent }));
  else flying++;
  const at = Math.max(Date.now(), nextSlot, pausedUntil);
  nextSlot = at + PACE_MS;
  if (at > Date.now()) await sleep(at - Date.now());
}
const land = () => {
  if (!waiting.length) { flying--; return; }
  let best = 0;
  let bestPlace = Infinity;
  for (const [i, w] of waiting.entries()) { const p = placeOf(w.urgent); if (p < bestPlace) { best = i; bestPlace = p; } }
  waiting.splice(best, 1)[0].resume(); // lowest place first; first come first served within a place
};
const tooFast = (status, detail) => status === 429 || (status === 403 && /quota|rate ?limit/i.test(`${detail.error?.status} ${detail.error?.message} ${JSON.stringify(detail.error?.errors ?? '')}`));

/** token: the access token, or a function that returns one (asked only when a request really has to go to Google). */
async function api(token, url, urgent = true) {
  let renewed = false;
  for (let attempt = 0; ; attempt++) {
    const bearer = typeof token === 'function' ? await token(false) : token;
    await turn(urgent);
    let res;
    try { res = await fetch(url, { headers: { Authorization: `Bearer ${bearer}` } }); } finally { land(); }
    if (res.ok) return res.json();
    const detail = await res.json().catch(() => ({}));
    // The hour-long token ran out: ask for a new one once and carry on.
    if (res.status === 401 && typeof token === 'function' && !renewed) { renewed = true; await token(true); attempt--; continue; }
    if (tooFast(res.status, detail) && attempt < WAITS.length) {
      const secs = Number(res.headers.get('retry-after')) || WAITS[attempt];
      pausedUntil = Math.max(pausedUntil, Date.now() + secs * 1000); // everything in flight waits, not just this request
      throttle.onWait?.(secs);
      await sleep(pausedUntil - Date.now());
      throttle.onWait?.(0);
      continue;
    }
    if (tooFast(res.status, detail)) throw new Error('Google is limiting how fast mail can be read right now. Wait a minute and try again.');
    throw new Error(detail.error?.message ?? `Google returned ${res.status}`);
  }
}

const b64 = (data) => Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const utf8 = (data) => new TextDecoder().decode(b64(data));

/**
 * HTML mail -> the text shape the parsers expect: one line per innermost table row,
 * cells separated by pipes, and plain lines for text outside tables.
 */
export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style, head, title').forEach((n) => n.remove());
  const clean = (t) => t.replace(/\s+/g, ' ').trim();
  const lines = [];
  let buf = '';
  const flush = () => {
    if (clean(buf)) lines.push(clean(buf));
    buf = '';
  };
  // textContent glues "26.<br>UPI" into "26.UPI". A line break inside a cell is a space.
  const cellText = (n) => (n.nodeType === 3 ? n.nodeValue : n.nodeType !== 1 ? '' : `${BLOCK.test(n.tagName) ? ' ' : ''}${[...n.childNodes].map(cellText).join('')}${BLOCK.test(n.tagName) ? ' ' : ''}`);
  const BLOCK = /^(P|DIV|BR|TABLE|TBODY|TR|TD|TH|LI|UL|OL|H[1-6]|SECTION|CENTER)$/;
  (function walk(n) {
    if (n.nodeType === 3) { buf += n.nodeValue; return; }
    if (n.nodeType !== 1) return;
    if (n.tagName === 'TR' && !n.querySelector('tr')) {
      flush();
      lines.push(`| ${[...n.children].filter((c) => /^T[DH]$/.test(c.tagName)).map((c) => clean(cellText(c))).join(' | ')} |`);
      return;
    }
    const block = BLOCK.test(n.tagName);
    if (block) flush();
    n.childNodes.forEach(walk);
    if (block) flush();
  })(doc.body);
  flush();
  return lines.join('\n');
}

/**
 * The sender's own "Download PDF" button in a receipt mail, if it has one. Uber's receipts carry no attached file;
 * the button leads to the PDF on Uber's site, behind the rider's Uber sign-in. Only an https link on uber.com is accepted.
 */
export function downloadLink(html) {
  if (!html || typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const a = doc.querySelector('td.disclaimer-button > a[href]') ?? [...doc.querySelectorAll('a[href]')].find((x) => /^\s*Download PDF\s*$/i.test(x.textContent));
  const href = a?.getAttribute('href') ?? '';
  return /^https:\/\/([a-z0-9-]+\.)*uber\.com\//i.test(href) ? href : null;
}

/** A Gmail API message -> { id, threadId, from, fromName, subject, date, attachments, body, pdfLink? }. */
function toMail(msg, attachmentIds) {
  const header = (name) => msg.payload.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? '';
  const fromRaw = header('from');
  const addr = fromRaw.match(/<([^>]+)>/)?.[1] ?? fromRaw.trim();
  let plain = '';
  let html = '';
  const attachments = [];
  (function walk(part) {
    if (part.filename && part.body?.attachmentId) {
      attachments.push(part.filename);
      attachmentIds.set(`${msg.id}|${part.filename}`, { messageId: msg.id, attachmentId: part.body.attachmentId, mimeType: part.mimeType });
    } else if (part.mimeType === 'text/plain' && part.body?.data) plain += utf8(part.body.data);
    else if (part.mimeType === 'text/html' && part.body?.data) html += utf8(part.body.data);
    (part.parts ?? []).forEach(walk);
  })(msg.payload);
  // Same rule the parsers were built on: the plain part when the sender wrote one, else the HTML as rows.
  const body = plain.trim().length > 80 ? plain.replace(/<https?:\/\/[^>]+>/g, '') : htmlToText(html);
  return {
    id: msg.id,
    threadId: msg.threadId,
    from: addr.toLowerCase(),
    fromName: fromRaw.replace(/<[^>]+>/, '').replace(/"/g, '').trim(),
    subject: header('subject'),
    date: new Date(Number(msg.internalDate)).toISOString(),
    attachments,
    body,
    ...(/@uber\.com$/i.test(addr) && downloadLink(html) ? { pdfLink: downloadLink(html) } : {}),
  };
}

/**
 * Lists by MESSAGE, never by thread, then reads each one in full.
 * Uber reuses subject lines, so one Gmail thread can hold several receipts.
 */
/**
 * The ids a search returns. `settled` says the date range is over, so no new mail can join it:
 * a settled search that was run before is answered from this browser without asking Google.
 */
async function listIds(token, query, { store, settled, urgent }) {
  const key = `q:${query}`;
  if (settled && store) {
    const known = await store.get(key);
    if (known) return known;
  }
  const ids = [];
  let pageToken = '';
  do {
    const page = await api(token, `${GMAIL}/messages?maxResults=500&q=${encodeURIComponent(query)}${pageToken ? `&pageToken=${pageToken}` : ''}`, urgent);
    ids.push(...(page.messages ?? []).map((m) => m.id));
    pageToken = page.nextPageToken ?? '';
  } while (pageToken);
  if (settled) store?.set(key, ids);
  return ids;
}

/**
 * Lists by MESSAGE, never by thread, then reads each one in full.
 * Uber reuses subject lines, so one Gmail thread can hold several receipts.
 * A mail never changes once delivered, so one read before (this session, or an earlier visit) is not read again.
 */
/** Mails read on an earlier visit, by id: id -> mail for the ones this browser still has. */
export async function recall(ids, { attachmentIds = new Map(), cache, store } = {}) {
  const unknown = ids.filter((id) => !cache?.has(id));
  const kept = store && unknown.length ? await store.getMany(unknown.map((id) => `m:${id}`)) : new Map();
  for (const id of unknown) {
    const rec = kept.get(`m:${id}`);
    if (!rec) continue;
    cache?.set(id, rec.mail);
    // Attachment handles from an earlier visit may have lapsed, so only the file name is kept; the handle is asked for again on download.
    for (const a of rec.files) if (!attachmentIds.has(`${id}|${a.filename}`)) attachmentIds.set(`${id}|${a.filename}`, { messageId: id, filename: a.filename, mimeType: a.mimeType });
  }
  return new Map(ids.map((id) => [id, cache?.get(id) ?? kept.get(`m:${id}`)?.mail]));
}

/** background: true marks reading done ahead of time, which waits behind anything the user asked for. A { rank } object gives its place in line and can change it later. */
const urgency = (background) => (background && typeof background === 'object' ? () => background.rank : !background);
export async function fetchMails(token, query, { attachmentIds = new Map(), onProgress, cache, store, settled = false, background = false } = {}) {
  const urgent = urgency(background);
  const ids = await listIds(token, query, { store, settled, urgent });
  const have = await recall(ids, { attachmentIds, cache, store });
  const queue = ids.filter((id) => !have.get(id));
  const total = queue.length;
  let done = 0;
  const fresh = [];
  await Promise.all(queue.map(async (id) => {
    const mail = toMail(await api(token, `${GMAIL}/messages/${id}?format=full`, urgent), attachmentIds);
    cache?.set(id, mail);
    have.set(id, mail);
    fresh.push([`m:${id}`, { mail, files: mail.attachments.map((filename) => ({ filename, mimeType: attachmentIds.get(`${id}|${filename}`)?.mimeType })) }]);
    onProgress?.(++done, total);
  }));
  if (fresh.length) store?.setMany(fresh);
  return ids.map((id) => have.get(id));
}

/** Bank mails in a search that look like a payment but that no parser reads. Only the subject and first line are fetched. */
export async function fetchStrays(token, query, { store, settled = false, background = false } = {}) {
  const urgent = urgency(background);
  const ids = (await listIds(token, query, { store, settled, urgent })).slice(0, 40);
  const kept = store ? await store.getMany(ids.map((id) => `s:${id}`)) : new Map();
  const fresh = [];
  const out = await Promise.all(ids.map(async (id) => {
    if (kept.has(`s:${id}`)) return kept.get(`s:${id}`);
    const msg = await api(token, `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=Subject`, urgent);
    const s = { id, subject: msg.payload?.headers?.find((h) => h.name.toLowerCase() === 'subject')?.value ?? '', snippet: msg.snippet ?? '', date: new Date(Number(msg.internalDate)).toISOString() };
    fresh.push([`s:${id}`, s]);
    return s;
  }));
  if (fresh.length) store?.setMany(fresh);
  // Money leaving the account, said the way banks say it. Statements, OTPs and offers are not payments.
  return out.filter((s) => /\b(debited|spent|withdrawn|paid|purchase|payment of)\b/i.test(`${s.subject} ${s.snippet}`) && /(?:rs\.?|inr|₹|usd)\s?[\d,]+/i.test(`${s.subject} ${s.snippet}`) && !/\b(otp|one time password|statement|credited to your|will be debited|due)\b/i.test(`${s.subject} ${s.snippet}`));
}

/**
 * A mail exactly as it was sent, for receipts that have no attached file:
 * `eml` is the original message byte for byte (it opens in any mail app and carries the sender's signature headers),
 * `html` is the body the sender designed, untouched, and `text` is the plain body for mails with no design.
 */
export async function fetchOriginal(token, id) {
  const [raw, full] = await Promise.all([
    api(token, `${GMAIL}/messages/${id}?format=raw`),
    api(token, `${GMAIL}/messages/${id}?format=full`),
  ]);
  const header = (name) => full.payload.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? '';
  let html = '';
  let text = '';
  (function walk(part) {
    if (!part.filename && part.mimeType === 'text/html' && part.body?.data) html += utf8(part.body.data);
    else if (!part.filename && part.mimeType === 'text/plain' && part.body?.data) text += utf8(part.body.data);
    (part.parts ?? []).forEach(walk);
  })(full.payload);
  return { id, eml: b64(raw.raw), html, text, pdfLink: /@uber\.com>?\s*$/i.test(header('from')) ? downloadLink(html) : null, from: header('from'), to: header('to'), subject: header('subject'), date: new Date(Number(full.internalDate)).toISOString() };
}

export async function fetchAttachment(token, { messageId, attachmentId, filename, mimeType }) {
  if (!attachmentId) {
    // Known from an earlier visit by file name only: ask for the mail's current handle.
    const refs = new Map();
    toMail(await api(token, `${GMAIL}/messages/${messageId}?format=full`), refs);
    ({ attachmentId, mimeType } = refs.get(`${messageId}|${filename}`) ?? {});
    if (!attachmentId) throw new Error(`${filename} is no longer attached to that mail.`);
  }
  const part = await api(token, `${GMAIL}/messages/${messageId}/attachments/${attachmentId}`);
  return new Blob([b64(part.data)], { type: mimeType || 'application/octet-stream' });
}

/** Calendar events as scheduled, in IST. All-day events are skipped. */
export async function fetchCalendar(token, fromIso, toIso) {
  const q = new URLSearchParams({ timeMin: new Date(fromIso).toISOString(), timeMax: new Date(toIso).toISOString(), singleEvents: 'true', orderBy: 'startTime', timeZone: 'Asia/Kolkata', maxResults: '250' });
  const data = await api(token, `${CAL}?${q}`);
  return (data.items ?? [])
    .filter((e) => e.start?.dateTime && e.status !== 'cancelled')
    .map((e) => ({
      title: e.summary ?? 'Untitled event',
      start: e.start.dateTime,
      end: e.end.dateTime,
      location: e.location && !/^https?:/.test(e.location) ? e.location : undefined,
      mode: e.hangoutLink || e.conferenceData ? 'video' : undefined,
      response: { needsAction: 'not answered', declined: 'declined', tentative: 'maybe' }[e.attendees?.find((a) => a.self)?.responseStatus],
    }))
    .filter((e) => e.response !== 'declined');
}
