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
const PACE_MS = 50; // 20 a second, about 6,000 of the 15,000 units a minute Gmail allows
const WAITS = [2, 5, 10, 20, 30, 30]; // seconds
const sleep = (msec) => new Promise((r) => setTimeout(r, msec));
let nextSlot = 0;
let pausedUntil = 0;
const throttle = { onWait: null };
/** Called with the seconds left whenever Google asks us to slow down, and with 0 when reading resumes. */
export const onWait = (fn) => { throttle.onWait = fn; };
async function turn() {
  const at = Math.max(Date.now(), nextSlot, pausedUntil);
  nextSlot = at + PACE_MS;
  if (at > Date.now()) await sleep(at - Date.now());
}
const tooFast = (status, detail) => status === 429 || (status === 403 && /quota|rate ?limit/i.test(`${detail.error?.status} ${detail.error?.message} ${JSON.stringify(detail.error?.errors ?? '')}`));

async function api(token, url) {
  for (let attempt = 0; ; attempt++) {
    await turn();
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) return res.json();
    const detail = await res.json().catch(() => ({}));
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

/** A Gmail API message -> { id, threadId, from, fromName, subject, date, attachments, body }. */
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
  };
}

/**
 * Lists by MESSAGE, never by thread, then reads each one in full.
 * Uber reuses subject lines, so one Gmail thread can hold several receipts.
 */
export async function fetchMails(token, query, { attachmentIds, onProgress, cache } = {}) {
  const ids = [];
  let pageToken = '';
  do {
    const page = await api(token, `${GMAIL}/messages?maxResults=500&q=${encodeURIComponent(query)}${pageToken ? `&pageToken=${pageToken}` : ''}`);
    ids.push(...(page.messages ?? []).map((m) => m.id));
    pageToken = page.nextPageToken ?? '';
  } while (pageToken);

  // A mail already read in this session is not fetched again.
  const mails = ids.filter((id) => cache?.has(id)).map((id) => cache.get(id));
  const queue = ids.filter((id) => !cache?.has(id));
  const total = queue.length;
  let done = 0;
  await Promise.all(Array.from({ length: 12 }, async () => {
    while (queue.length) {
      const id = queue.shift();
      const mail = toMail(await api(token, `${GMAIL}/messages/${id}?format=full`), attachmentIds ?? new Map());
      cache?.set(id, mail);
      mails.push(mail);
      onProgress?.(++done, total);
    }
  }));
  return mails;
}

export async function fetchAttachment(token, { messageId, attachmentId, mimeType }) {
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
