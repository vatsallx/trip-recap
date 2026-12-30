import { makeZip, download } from './zip.js';
import { textPdf } from './pdf.js';
import { findMonths, buildMonth } from './src/monthly.js';
import { parseAll } from './src/parsers/index.js';
import { buildTrip, findTrips, findDays, guessHome, travelDay } from './src/trip.js';
import { addDays } from './src/util.js';
import * as google from './google.js';
import * as store from './store.js';
import { GOOGLE_CLIENT_ID } from './config.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ms = (iso) => new Date(iso).getTime();
const hm24 = (iso) => iso.slice(11, 16);
/** "4pm", "3:30pm": the time as people say it. */
const hm = (iso) => {
  const h = Number(iso.slice(11, 13));
  const m = iso.slice(14, 16);
  return `${h % 12 || 12}${m === '00' ? '' : `:${m}`}${h < 12 ? 'am' : 'pm'}`;
};
const SIGN = { INR: '₹', USD: '$' };
/** Money in its own currency: ₹12,493.75 or $14.16. */
const money = (n, cur = 'INR') => (cur === 'INR' ? rupee(n) : `${SIGN[cur] ?? `${cur} `}${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
/** Totals kept apart by currency: "₹12,493.75 + $14.16". */
const sums = (totals, fmt = money) => Object.entries(totals).sort(([a], [b]) => (a === 'INR' ? -1 : b === 'INR' ? 1 : a.localeCompare(b))).map(([cur, n]) => fmt(n, cur)).join(' + ') || rupee(0);
const rupee = (n, dp = 2) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const rupee0 = (n) => rupee(Math.round(n), 0);
const dur = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ''}`.trim() : `${min} min`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dateParts = (ymd) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  return { wd: WEEKDAYS[d.getUTCDay()], d: d.getUTCDate(), m: MONTHS[d.getUTCMonth()], y: d.getUTCFullYear() };
};
const dateRange = (fromIso, toIso) => {
  const a = dateParts(fromIso.slice(0, 10));
  const b = dateParts(toIso.slice(0, 10));
  if (a.d === b.d && a.m === b.m) return `${b.d} ${b.m} ${b.y}`;
  return a.m === b.m ? `${a.d} to ${b.d} ${b.m} ${b.y}` : `${a.d} ${a.m} to ${b.d} ${b.m} ${b.y}`;
};
const when = (iso, timeKnown = true) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3)}${timeKnown ? `, ${hm(iso)}` : ''}`;

const SCAN = 3; // place in line of the scans that find day trips and monthly bills (see the list of places further down)
const CLIENT_KEY = 'tripRecap.googleClientId';
const savedClientId = () => localStorage.getItem(CLIENT_KEY) || GOOGLE_CLIENT_ID;
const session = { token: null, attachmentIds: new Map(), cache: new Map(), baseMails: [], rideMails: [], trips: [], days: null, home: null, rideDays: new Set(), billMails: [], months: null, live: false, expires: 0, gen: 0, scanRank: { rides: { rank: SCAN }, bills: { rank: SCAN } }, store: store.handle() };
let section = 'trips'; // 'trips' | 'bills' on the list page
let month = null; // the month of bills that is open
let screen = 'welcome';
let showAll = false;
const pick = { month: null, a: null, b: null, error: '' };
let trip = null;
let mode = null; // 'sample' | 'live'
let tab = 'expenses';
let showOther = false;
let sel = new Set(); // ids of the lines that are ticked into the claim
let dayIx = 0;
const photos = new Map();

/* ---------- welcome, sign-in, trip list ---------- */
function renderWelcome({ setup = false, error = '', progress = '' } = {}) {
  trip = null;
  screen = 'welcome';
  document.body.classList.remove('fit');
  $('bar-right').innerHTML = '';
  document.title = 'Trip recap';
  app.innerHTML = `<section class="welcome">
    <h1>Trip recap</h1>
    <p class="sub">Connect Gmail and Calendar, pick a trip or a day, and get its expenses, timeline and receipts.</p>
    ${progress ? `<p class="progress" role="status">${esc(progress)}</p>` : `<div class="actions">
      <button class="btn" type="button" data-do="connect">Connect Google</button>
      <button class="link" type="button" data-do="sample">View a sample trip</button>
    </div>`}
    ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
    ${setup ? `<div class="setup">
      <h2>One-time setup</h2>
      <ol>
        <li>In <a href="https://console.cloud.google.com/apis/library" target="_blank" rel="noopener">Google Cloud Console</a>, create a project and enable the Gmail API and the Google Calendar API.</li>
        <li>Set up the OAuth consent screen as External and add your own address as a test user.</li>
        <li>Create an OAuth client ID of type Web application, with <code>${esc(location.origin)}</code> as an authorised JavaScript origin.</li>
        <li>Paste the client ID below.</li>
      </ol>
      <form data-form="client"><input name="id" aria-label="Google OAuth client ID" placeholder="1234567890-abc.apps.googleusercontent.com" value="${esc(savedClientId() ?? '')}" required><button class="btn quiet" type="submit">Save and connect</button></form>
    </div>` : ''}
    <p class="fine">Read-only. Your mail stays in this browser and is never sent to a server. Disconnect forgets it.</p>
  </section>`;
}
const progressNote = (text) => {
  const p = document.querySelector('.progress');
  if (p) p.textContent = text;
  else renderWelcome({ progress: text });
};

const SHOWN = 6;
function renderTrips() {
  trip = null;
  screen = 'trips';
  document.body.classList.remove('fit');
  document.title = 'Your trips | Trip recap';
  $('bar-right').innerHTML = '<button class="link" type="button" data-do="connect">Refresh</button><button class="link" type="button" data-do="disconnect">Disconnect</button>';
  const rows = [
    ...session.trips.map((t) => ({ at: t.start, html: `<li><button type="button" data-trip="${esc(t.bookingId)}"><span><span class="city">${esc(t.to)}</span><span class="when">${dateRange(t.start, t.end)}</span></span><span class="meta">Flight</span><span class="go" aria-hidden="true">›</span></button></li>` })),
    ...(session.days ?? []).map((d) => ({ at: `${d.from}T12:00:00+05:30`, html: `<li><button type="button" data-day-id="${esc(d.id)}"><span><span class="city">${esc(d.name ?? 'Day out')}</span><span class="when">${dateRange(d.from, d.to)}</span></span><span class="meta">${plural(d.rides, 'ride')}, ${rupee0(d.spend)}</span><span class="go" aria-hidden="true">›</span></button></li>` })),
  ].sort((a, b) => ms(b.at) - ms(a.at));
  const shown = showAll ? rows : rows.slice(0, SHOWN);
  const seg = `<div class="tabs seg" role="tablist">${[['trips', 'Trips'], ['bills', 'Subscriptions']].map(([id, label]) => `<button role="tab" type="button" aria-selected="${section === id}" data-section="${id}">${label}</button>`).join('')}</div>`;
  if (section === 'bills') {
    const months = session.months ?? [];
    document.title = 'Subscriptions | Trip recap';
    app.innerHTML = `<section class="welcome trips-page">
      <h1>Subscriptions</h1>
      ${seg}
      <p class="sub">${months.length ? '' : session.months === null ? 'Looking through your mail…' : 'No monthly bills found in the last six months.'}</p>
      <ul class="trips">${months.slice(0, SHOWN).map((m) => `<li><button type="button" data-bills="${m.month}"><span><span class="city">${MONTHS[Number(m.month.slice(5)) - 1]} ${m.month.slice(0, 4)}</span><span class="when">${esc(m.vendors.join(', '))}</span></span><span class="meta">${sums(m.totals, (n, cur) => (cur === 'INR' ? rupee0(n) : money(n, cur)))}</span><span class="go" aria-hidden="true">›</span></button></li>`).join('')}</ul>
    </section>`;
    return;
  }
  app.innerHTML = `<section class="welcome trips-page">
    <h1>Your trips</h1>
    ${seg}
    <p class="sub">${rows.length ? '' : session.days === null ? 'Looking through your mail…' : 'No flight or long cab day found in your mail. Add a day to start from a date.'}</p>
    <ul class="trips">${shown.map((r) => r.html).join('')}</ul>
    <div class="list-foot">
      <button class="btn quiet" type="button" data-do="addday">Add a day</button>
      ${rows.length > shown.length ? `<button class="link" type="button" data-do="earlier">Show ${rows.length - shown.length} earlier</button>` : ''}
      ${session.days === null ? '<span class="fine" role="status">Looking for day trips…</span>' : ''}
    </div>
  </section>`;
}

/* ---------- add a day: a month to click on, never a text box ---------- */
const today = () => travelDay(new Date().toISOString());
const dayLabel = (ymd) => { const p = dateParts(ymd); return `${p.d} ${p.m}`; };
function renderPicker() {
  trip = null;
  screen = 'picker';
  document.body.classList.remove('fit');
  document.title = 'Add a day | Trip recap';
  pick.month ??= today().slice(0, 7);
  const [y, m] = pick.month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // weeks start on Monday
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [...Array(lead).fill(''), ...Array.from({ length: count }, (_, i) => `${pick.month}-${String(i + 1).padStart(2, '0')}`)];
  const end = pick.b ?? pick.a;
  const cell = (d) => {
    if (!d) return '<span></span>';
    const cls = [d === pick.a || d === end ? 'on' : '', pick.a && d > pick.a && d < end ? 'mid' : '', session.rideDays.has(d) ? 'has' : ''].filter(Boolean).join(' ');
    return `<button type="button" data-date="${d}" class="${cls}" ${d > today() ? 'disabled' : ''} aria-pressed="${d === pick.a || d === end}" aria-label="${dayLabel(d)}${session.rideDays.has(d) ? ', has cab rides' : ''}">${Number(d.slice(8))}</button>`;
  };
  const nextOff = pick.month >= today().slice(0, 7);
  app.innerHTML = `<section class="welcome picker">
    <h1>Add a day</h1>
    <p class="sub">Pick the day you travelled. For a longer trip, pick the first day and then the last.</p>
    <div class="month">
      <div class="cal-head"><button class="pager" type="button" data-month="-1" aria-label="Previous month">‹</button><b>${MONTHS[m - 1]} ${y}</b><button class="pager" type="button" data-month="1" aria-label="Next month" ${nextOff ? 'disabled' : ''}>›</button></div>
      <div class="cal-grid" aria-hidden="true">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((w) => `<span class="wd">${w}</span>`).join('')}</div>
      <div class="cal-grid">${cells.map(cell).join('')}</div>
      ${session.rideDays.size ? '<p class="fine">A dot marks a day with cab rides.</p>' : ''}
    </div>
    ${pick.error ? `<p class="error" role="alert">${esc(pick.error)}</p>` : ''}
    <div class="actions">
      <button class="btn" type="button" data-do="openday" ${pick.a ? '' : 'disabled'}>${pick.a ? `Open ${end !== pick.a ? `${dayLabel(pick.a)} to ${dayLabel(end)}` : dayLabel(pick.a)}` : 'Pick a day'}</button>
      <button class="link" type="button" data-do="trips">Cancel</button>
    </div>
  </section>`;
}
function pickDate(d) {
  pick.error = '';
  if (!pick.a || pick.b || d < pick.a) { pick.a = d; pick.b = null; } else if (d > pick.a) pick.b = d; else pick.b = null;
  renderPicker();
}
function shiftMonth(step) {
  const [y, m] = pick.month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + step, 1));
  pick.month = d.toISOString().slice(0, 7);
  renderPicker();
}

/* ---------- access, memory and reading ahead ---------- */
const TOKEN_KEY = 'tripRecap.token';
let signing = null;
let mayAsk = true;
/** The Google access token, asked for only when a request really has to go to Google. It lasts an hour and survives a reload of this tab. */
async function ensureToken(force = false) {
  if (!force && session.token && Date.now() < session.expires) return session.token;
  // Google's window may only open on a click. Reading started by the page itself stops here instead.
  if (!mayAsk) throw new Error('Sign in again to refresh.');
  signing ??= (async () => {
    await null; // so `signing` is set before this body can finish and clear it
    try {
      // A token set by the local test harness stands in for the Google window.
      session.token = globalThis.__tripRecapTestToken ?? await google.signIn(savedClientId());
      session.expires = Date.now() + 50 * 60e3;
      try { sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ t: session.token, e: session.expires })); } catch { /* private mode */ }
      return session.token;
    } finally { signing = null; }
  })();
  return signing;
}
const tok = (force) => ensureToken(force);
const todayYmd = () => new Date().toISOString().slice(0, 10);
/** A search whose last day is behind us can never gain a mail, so its answer can be remembered. `to` is the day after the last one. */
const settled = (to) => to <= addDays(todayYmd(), -1);
const reading = (extra = {}) => ({ attachmentIds: session.attachmentIds, cache: session.cache, store: session.store, ...extra });
async function calendarFor(fromIso, toIso, done, token = tok) {
  const key = `c:${fromIso}|${toIso}`;
  if (done) { const known = await session.store.get(key); if (known) return known; }
  try {
    const events = await google.fetchCalendar(token, fromIso, toIso);
    if (done) session.store.set(key, events);
    return events;
  } catch (e) { console.warn('Calendar not read:', e.message); return []; }
}
/** Bank mails in the window that look like a payment but that nothing here reads. Never fails a trip. */
async function straysFor(from, to, startIso, endIso, background, token = tok) {
  try {
    const all = await google.fetchStrays(token, google.strayQuery(from, to), { store: session.store, settled: settled(to), background });
    return all.filter((x) => ms(x.date) >= ms(startIso) && ms(x.date) <= ms(endIso));
  } catch (e) { console.warn('Unread bank alerts not checked:', e.message); return []; }
}

// One load per trip, day or month, shared by reading ahead and by the click that opens it.
const loads = new Map();
// Places in line. Lower goes first.
const NOW = 0; // clicked
const POINTED = 1; // under the pointer or a finger
const NEXT = 2; // the one most likely to be opened next
const LATER = 4; // read ahead, in order
function load(key, work, rank = NOW) {
  if (!loads.has(key)) {
    const job = { read: 0, onProgress: null, priority: { rank }, home: rank === POINTED ? LATER : rank };
    // Only a click may open Google's window. Reading started by a hover or done in advance stops instead.
    const gen = session.gen;
    job.tok = (force) => {
      if (session.gen !== gen) throw new Error('Disconnected.'); // reading still in the air after Disconnect stops at its next request
      if (job.priority.rank !== NOW && (force || !(session.token && Date.now() < session.expires))) throw new Error('Sign in again to refresh.');
      return ensureToken(force);
    };
    job.promise = work(job).catch((e) => { loads.delete(key); throw e; });
    job.promise.catch((e) => { if (job.priority.rank !== NOW) console.warn(`Reading ahead stopped (${key}):`, e.message); }); // retried on the click
    loads.set(key, job);
  }
  return loads.get(key);
}
/** Shows the reading screen only if the answer is not there within a blink. */
async function waitFor(job, label) {
  job.priority.rank = NOW; // if it was being read ahead, it now goes to the front
  const timer = setTimeout(() => renderWelcome({ progress: `Reading ${label}…` }), 150);
  job.onProgress = () => { if (screen === 'welcome') progressNote(`Reading ${label}. ${job.read} mails so far…`); };
  try { return await job.promise; } finally { clearTimeout(timer); job.onProgress = null; }
}

async function connect() {
  const clientId = savedClientId();
  if (!clientId) return renderWelcome({ setup: true });
  const had = session.live;
  try {
    if (!had) renderWelcome({ progress: 'Waiting for Google…' });
    await ensureToken(Date.now() >= session.expires);
    if (!had) renderWelcome({ progress: 'Looking for your trips…' });
    loads.clear();
    await scan();
  } catch (e) {
    console.error(e);
    if (had) { renderTrips(); return app.querySelector('.sub').insertAdjacentHTML('afterend', `<p class="error" role="alert">Could not refresh: ${esc(e.message)}</p>`); }
    session.token = null;
    renderWelcome({ error: e.message, setup: /client|origin|invalid|unauthori/i.test(e.message) });
  }
}

/** Finds flights, long cab days and monthly bills. The three searches run side by side; the list shows as soon as flights are in. */
async function scan() {
  const gen = session.gen;
  const token = (force) => { if (session.gen !== gen) throw new Error('Disconnected.'); return ensureToken(force); };
  const now = todayYmd();
  const rides = google.fetchMails(token, google.ridesQuery(addDays(now, -180), addDays(now, 2)), reading({ background: session.scanRank.rides })); // the flights go first: they are the list
  const bills = google.fetchMails(token, google.billsQuery(addDays(now, -185), addDays(now, 2)), reading({ background: session.scanRank.bills }));
  rides.catch(() => {});
  bills.catch(() => {});
  const base = await google.fetchMails(token, google.bookingQuery(addDays(now, -365), addDays(now, 2)), reading());
  if (session.gen !== gen) return;
  session.baseMails = base;
  session.trips = findTrips(parseAll(base).parsed);
  session.live = true;
  if (screen === 'welcome' || screen === 'trips') renderTrips();
  // The newest trip is the one most likely to be opened, so it is read next, ahead of the scans.
  const newest = [...session.trips].sort((a, b) => ms(b.start) - ms(a.start))[0];
  if (newest) load(`trip:${newest.bookingId}`, (job) => loadTrip(newest, job), NEXT);
  try { session.rideMails = await rides; } catch (e) { console.warn('Day trips not found:', e.message); }
  try { session.billMails = await bills; } catch (e) { console.warn('Monthly bills not found:', e.message); }
  if (session.gen !== gen) return;
  derive();
  if (screen === 'trips') renderTrips();
  if (screen === 'picker') renderPicker();
  session.store.set('snapshot', { base: base.map((m) => m.id), rides: session.rideMails.map((m) => m.id), bills: session.billMails.map((m) => m.id), at: Date.now() });
  readAhead();
}
/** Day trips, home and months, worked out from the mails in hand. */
function derive() {
  const { parsed } = parseAll(session.rideMails);
  session.home = guessHome(parsed);
  session.days = findDays(parsed, session.trips, session.home);
  session.rideDays = new Set(parsed.filter((p) => p.kind === 'ride').map((r) => travelDay(r.pickup.at)));
  session.months = findMonths(parseAll(session.billMails).parsed);
}
/** Brings back the lists from the last visit so the page opens with them already there. */
async function restore() {
  const snap = await session.store.get('snapshot');
  if (!snap) return false;
  const opts = reading();
  const have = await google.recall([...snap.base, ...snap.rides, ...snap.bills], opts);
  const pickUp = (ids) => ids.map((id) => have.get(id)).filter(Boolean);
  session.baseMails = pickUp(snap.base);
  session.rideMails = pickUp(snap.rides);
  session.billMails = pickUp(snap.bills);
  session.trips = findTrips(parseAll(session.baseMails).parsed);
  derive();
  session.live = true;
  return true;
}
/** What a row on the list opens, as a load that can be started early. */
const rowLoad = {
  trip: (id, rank) => { const t = session.trips.find((x) => x.bookingId === id); return t && load(`trip:${id}`, (job) => loadTrip(t, job), rank); },
  day: (id, rank) => { const d = session.days?.find((x) => x.id === id); return d && load(`day:${d.from}:${d.to}`, (job) => loadDay(d, job), rank); },
  month: (key, rank) => load(`month:${key}`, (job) => loadMonth(key, job), rank),
};
/**
 * Reads ahead the way the list is used: top to bottom, one at a time, so the likeliest row is ready first
 * instead of every row being half ready. Stops when the list is re-scanned or the user disconnects.
 */
async function readAhead() {
  const gen = session.gen;
  const rows = [
    ...session.trips.map((t) => ({ at: t.start, go: () => rowLoad.trip(t.bookingId, LATER) })),
    ...(session.days ?? []).map((d) => ({ at: `${d.from}T12:00:00+05:30`, go: () => rowLoad.day(d.id, LATER) })),
  ].sort((a, b) => ms(b.at) - ms(a.at)).slice(0, SHOWN);
  const newestMonth = session.months?.[0];
  if (newestMonth) rows.splice(2, 0, { go: () => rowLoad.month(newestMonth.month, LATER) });
  for (const r of rows) {
    if (session.gen !== gen || !session.live) return;
    await r.go()?.promise.catch(() => {});
  }
}
/** The row under the pointer or a finger goes to the front, and steps back when the pointer leaves. */
function point(target, on) {
  const el = target.closest?.('[data-trip], [data-day-id], [data-bills], [data-section="bills"]');
  if (!el || !session.live) return;
  if (el.dataset.section) { session.scanRank.bills.rank = on ? POINTED : SCAN; return; }
  const job = el.dataset.trip ? rowLoad.trip(el.dataset.trip, POINTED) : el.dataset.dayId ? rowLoad.day(el.dataset.dayId, POINTED) : rowLoad.month(el.dataset.bills, POINTED);
  if (job && job.priority.rank !== NOW) job.priority.rank = on ? Math.min(POINTED, job.home) : job.home;
}

/** One month of bills, with the bank and card alerts around each so every bill finds its payment. */
async function loadMonth(key, job) {
  const background = job.priority;
  const bills = parseAll(session.billMails).parsed.filter((p) => p.kind === 'bill' && p.at.slice(0, 7) === key);
  const days = [...new Set(bills.map((b) => b.at.slice(0, 10)))];
  const alerts = (await Promise.all(days.map((d) => google.fetchMails(job.tok, google.rangeQuery(addDays(d, -1), addDays(d, 3), google.BANK_SENDERS), reading({ background, settled: settled(addDays(d, 3)) }))))).flat();
  const mails = [...new Map([...session.billMails, ...alerts].map((m) => [m.id, m])).values()];
  const built = buildMonth({ parsed: parseAll(mails).parsed, month: key });
  built.label = `${MONTHS[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;
  return built;
}
async function openMonth(key) {
  const label = `${MONTHS[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;
  try {
    month = await waitFor(load(`month:${key}`, (job) => loadMonth(key, job)), label);
    sel = new Set(month.lines.map((l) => l.id));
    showMonth();
  } catch (e) {
    console.error(e);
    renderTrips();
    app.querySelector('.sub').insertAdjacentHTML('afterend', `<p class="error" role="alert">Could not open ${esc(label)}: ${esc(e.message)}</p>`);
  }
}

const BILL_STATUS = { matched: 'Matched', 'paid-foreign': 'In dollars', 'no-debit': 'No debit found' };
function showMonth() {
  trip = null;
  screen = 'month';
  document.body.classList.add('fit');
  document.title = `Subscriptions, ${month.label} | Trip recap`;
  $('bar-right').innerHTML = '<button class="link" type="button" data-do="trips">All months</button><button class="link" type="button" data-do="disconnect">Disconnect</button>';
  const on = month.lines.filter((l) => sel.has(l.id));
  const totals = {};
  for (const l of on) totals[l.currency] = (totals[l.currency] ?? 0) + l.amount;
  const doc = (l) => (l.documents[0]
    ? `<button class="link" type="button" data-att="${esc(`${l.messageId}|${l.documents[0].name}`)}">Invoice</button>`
    : `<button class="link" type="button" data-original="${esc(l.messageId)}">Receipt</button>`);
  app.innerHTML = `<section class="trip-head">
      <div><h1>Subscriptions</h1><p class="dates">${esc(month.label)}</p></div>
      <button class="btn quiet" type="button" data-do="pack">Download all</button>
      <p class="total"><b>${sums(totals, (n, cur) => (cur === 'INR' ? rupee0(n) : money(n, cur)))}</b><span>${plural(on.length, 'bill')}</span></p>
    </section>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th class="tick"><span class="sr">On the claim</span></th><th>Date</th><th>Bill</th><th class="num">Amount</th><th>Status</th><th>Receipt</th></tr></thead>
    <tbody>${month.lines.map((l) => `<tr class="${sel.has(l.id) ? '' : 'off'}"><td class="tick"><label class="check"><input type="checkbox" data-tick="${esc(l.id)}" ${sel.has(l.id) ? 'checked' : ''} aria-label="${esc(l.vendor)}, ${money(l.amount, l.currency)}"><span></span></label></td>
      <td class="when">${when(l.at, false)}<span class="time">${hm(l.at)}</span></td>
      <td class="what" title="${esc(l.title)}">${esc(l.vendor)}<span class="detail">${esc(l.title === l.vendor ? l.detail : l.title.replace(`${l.vendor}, `, ''))}</span></td>
      <td class="num">${money(l.amount, l.currency)}</td>
      <td class="status ${l.state === 'no-debit' ? 'flag' : ''}" title="${esc(l.note ?? (l.bank ? `${l.bank.via === 'upi' ? 'UPI' : 'Card'} payment to ${l.bank.to}` : 'No bank or card alert for this amount'))}">${l.state === 'matched' ? '' : BILL_STATUS[l.state]}</td>
      <td class="docs">${doc(l)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td></td><td></td><td colspan="2" class="num">${sums(totals)}</td><td></td><td></td></tr></tfoot></table></div>
    ${Object.keys(totals).some((c) => c !== 'INR') ? '<p class="note">Dollar bills are charged to your card in dollars. The rupee amount appears on the card statement.</p>' : ''}</section>`;
}
async function downloadMonth(button) {
  const on = month.lines.filter((l) => sel.has(l.id));
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const files = [{ name: 'expenses.csv', data: [['date', 'time', 'vendor', 'description', 'currency', 'amount', 'paid_by', 'status', 'order'].join(','), ...on.map((l) => [l.at.slice(0, 10), hm24(l.at), l.vendor, l.title, l.currency, l.amount, l.bank ? `${l.bank.via === 'upi' ? 'UPI' : l.bank.instrument}` : l.method, BILL_STATUS[l.state], l.order].map(q).join(','))].join('\n') }];
  try {
    let n = 0;
    const step = () => { button.textContent = `Fetching ${++n} of ${on.length}…`; };
    for (const l of on.filter((x) => x.documents[0])) {
      step();
      const ref = session.attachmentIds.get(`${l.messageId}|${l.documents[0].name}`);
      if (!ref) throw new Error(`${l.documents[0].name} could not be found on its mail. Press Refresh on the list and try again.`);
      files.push({ name: `invoices/${l.documents[0].name}`, data: new Uint8Array(await (await google.fetchAttachment(tok, ref)).arrayBuffer()) });
    }
    // A bill with no attached file: the mail itself is the receipt, so the original mail goes in.
    files.push(...await originalFiles(on.filter((x) => !x.documents[0]).map((l) => ({ id: l.messageId, name: mailFile(l.vendor, l.at) })), step));
  } finally {
    button.textContent = 'Download all';
  }
  download(`subscriptions-${month.month}.zip`, makeZip(files));
}

async function loadTrip(t, job) {
  const background = job.priority;
  const from = addDays(t.start.slice(0, 10), -1);
  const to = addDays(t.end.slice(0, 10), 3);
  const booked = t.bookedAt.slice(0, 10);
  const started = performance.now();
  const opts = reading({ background, settled: settled(to), onProgress: () => { job.read++; job.onProgress?.(); } });
  const [inWindow, atBooking, travel, calendar] = await Promise.all([
    google.fetchMails(job.tok, google.rangeQuery(from, to), opts),
    google.fetchMails(job.tok, google.rangeQuery(addDays(booked, -1), addDays(booked, 2), google.BANK_SENDERS), opts),
    google.fetchMails(job.tok, google.rangeQuery(addDays(booked, -1), to, google.TRAVEL_SENDERS), opts),
    calendarFor(`${from}T00:00:00+05:30`, `${to}T00:00:00+05:30`, settled(to), job.tok),
  ]);
  const mails = [...new Map([...session.baseMails, ...inWindow, ...atBooking, ...travel].map((m) => [m.id, m])).values()];
  const { parsed, skipped, errors } = parseAll(mails);
  console.info(`Trip recap: ${t.to}, ${mails.length} mails in ${((performance.now() - started) / 1000).toFixed(2)} s, ${parsed.length} understood, ${skipped.length} skipped, ${errors.length} failed`);
  if (errors.length) console.warn('Mails that could not be read:', errors);
  const built = buildTrip({ parsed, calendar, bookingId: t.bookingId });
  built.stats.mailsRead = mails.length;
  built.stats.calendarEvents = calendar.length;
  built.failed = errors;
  // The trip does not wait for this check. Anything it finds joins Review when it arrives.
  built.strays = [];
  straysFor(from, to, built.window.start, built.window.end, background, job.tok).then((found) => { built.strays = found; if (trip === built && found.length) refresh(); });
  return built;
}
async function openTrip(t) {
  try {
    showTrip(await waitFor(load(`trip:${t.bookingId}`, (job) => loadTrip(t, job)), t.to), 'live');
  } catch (e) {
    console.error(e);
    renderTrips();
    app.querySelector('.sub').insertAdjacentHTML('afterend', `<p class="error" role="alert">Could not open ${esc(t.to)}: ${esc(e.message)}</p>`);
  }
}

/** A trip with no flight: everything in mail between two dates. Resolves to null when the days are empty. */
async function loadDay({ from, to }, job) {
  const background = job.priority;
  const end = addDays(to, 3);
  const [mailsIn, calendar] = await Promise.all([
    google.fetchMails(job.tok, google.rangeQuery(addDays(from, -1), end), reading({ background, settled: settled(end), onProgress: () => { job.read++; job.onProgress?.(); } })),
    calendarFor(`${from}T00:00:00+05:30`, `${addDays(to, 2)}T00:00:00+05:30`, settled(end), job.tok),
  ]);
  const { parsed, errors } = parseAll(mailsIn);
  const built = buildTrip({ parsed, calendar, range: { from, to }, homeAddress: session.home ?? guessHome(parsed) });
  if (!built.lines.length && !built.unexplained.length) return null;
  built.dates = { from, to };
  built.failed = errors;
  // A travel day runs from 4 in the morning to 4 the next morning.
  // The trip does not wait for this check. Anything it finds joins Review when it arrives.
  built.strays = [];
  straysFor(addDays(from, -1), end, `${from}T04:00:00+05:30`, `${addDays(to, 1)}T04:00:00+05:30`, background, job.tok).then((found) => { built.strays = found; if (trip === built && found.length) refresh(); });
  return built;
}
async function openDay({ from, to, name }) {
  const label = name ?? (from === to ? dayLabel(from) : `${dayLabel(from)} to ${dayLabel(to)}`);
  const back = screen;
  try {
    const built = await waitFor(load(`day:${from}:${to}`, (job) => loadDay({ from, to }, job)), label);
    if (!built) {
      pick.error = `Nothing in your mail for ${label}: no cab receipt, food order or bank alert.`;
      return renderPicker();
    }
    showTrip(built, 'live');
  } catch (e) {
    console.error(e);
    pick.error = `Could not open ${label}: ${e.message}`;
    if (back === 'trips') { renderTrips(); app.querySelector('.sub').insertAdjacentHTML('afterend', `<p class="error" role="alert">${esc(pick.error)}</p>`); } else renderPicker();
  }
}

async function openSample() {
  showTrip(await (await fetch('trip.json')).json(), 'sample');
}

/* ---------- trip view ---------- */
const place = (id) => trip.places.find((p) => p.id === id);
const amountOf = (l) => l.claimed ?? l.paid ?? l.bank?.amount ?? 0;
const byTime = (x, y) => ms(x.at) - ms(y.at);
/** Everything that could be on the claim: receipts from mail, and bank payments with no receipt. */
const allRows = () => [...trip.lines, ...trip.candidates].sort(byTime);
/** What is on the claim: the ticked rows. The total, the review list and the pack all follow this. */
const active = () => allRows().filter((l) => sel.has(l.id));
const line = (id) => allRows().find((l) => l.id === id);

function reviewGroups() {
  const lines = active();
  const missing = lines.filter((l) => l.state === 'not-in-mail' || l.state === 'bank-only');
  const differ = lines.filter((l) => l.delta);
  const pending = lines.flatMap((l) => (l.pending ?? []).map((text) => ({ l, text })));
  const gaps = trip.flags.filter((f) => f.type === 'gap');
  return { missing, differ, pending, gaps, count: missing.filter((l) => !photos.has(l.id)).length + differ.length + pending.length + gaps.length + (trip.failed?.length ?? 0) + (trip.strays?.length ?? 0) };
}

/** A bank payment with no receipt, shaped like an expense line so it can be ticked into the claim. */
const debitLine = (d) => ({
  id: `bank-${d.id}`, kind: 'other', vendor: payee(d.merchant), at: d.at, title: payee(d.merchant), detail: `${d.channel === 'card' ? 'Card' : 'Bank'} payment, no receipt in mail`,
  paid: d.amount, bank: { amount: d.amount, at: d.at, via: d.channel ?? 'upi', to: d.merchant, debitId: d.id }, place: d.place, likely: d.likely, online: d.online,
  state: 'bank-only', source: 'bank', documents: [], pending: [], notes: [],
});

function refresh() {
  const lines = active();
  $('trip-total').innerHTML = `<b>${rupee0(lines.reduce((sum, l) => sum + amountOf(l), 0))}</b><span>${plural(lines.length, 'expense')}</span>`;
  renderExpenses();
  renderJourney();
  renderReview();
}

function showTrip(t, m) {
  trip = t;
  mode = m;
  screen = 'trip';
  tab = 'expenses';
  showOther = false;
  dayIx = 0;
  trip.candidates = (trip.unexplained ?? []).map(debitLine);
  // Receipts start ticked. A bank payment starts ticked only when it was made at an airport or just after a ride dropped you.
  sel = new Set([...trip.lines.map((l) => l.id), ...trip.candidates.filter((c) => c.likely).map((c) => c.id)]);
  const dates = trip.dates ? dateRange(trip.dates.from, trip.dates.to) : dateRange(trip.window.start, trip.window.end);
  const short = dates.replace(/\b(January|February|March|April|June|July|August|September|October|November|December)\b/g, (x) => x.slice(0, 3));
  document.title = `${trip.destinationCity}, ${dates} | Trip recap`;
  document.body.classList.add('fit');

  $('bar-right').innerHTML = mode === 'live'
    ? '<button class="link" type="button" data-do="trips">All trips</button><button class="link" type="button" data-do="disconnect">Disconnect</button>'
    : '<span>Sample trip</span><button class="link" type="button" data-do="connect">Connect Google</button>';

  const TABS = [['expenses', 'Expenses'], ['journey', 'Journey'], ['review', 'Review']];
  app.innerHTML = `<section class="trip-head">
      <div><h1 title="${esc(trip.destinationCity)}">${esc(trip.destinationCity)}</h1><p class="dates">${short}</p></div>
      <div class="tabs" role="tablist">
        ${TABS.map(([id, label]) => `<button role="tab" type="button" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${tab === id}" data-tab="${id}">${label}${id === 'review' ? '<span class="n" id="review-n"></span>' : ''}</button>`).join('')}
      </div>
      <p class="total" id="trip-total"></p>
    </section>
    ${TABS.map(([id]) => `<section class="panel" role="tabpanel" id="panel-${id}" aria-labelledby="tab-${id}" ${tab === id ? '' : 'hidden'}></section>`).join('')}`;
  refresh();
  window.scrollTo(0, 0);
}

function setTab(id) {
  tab = id;
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === id));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== `panel-${id}`;
}

/* ---------- journey: one list per day, read top to bottom ---------- */
const DAY_START_H = 4; // a travel day runs 04:00 to 04:00, so a midnight ride stays with its evening
const dayKey = (iso) => new Date(ms(iso) + (5.5 - DAY_START_H) * 3600e3).toISOString().slice(0, 10);
/** Bank alerts name payees as shouting text or UPI handles; show them as plain names. */
const payee = (name) => {
  let x = String(name ?? '');
  if (x.includes('@')) x = x.split('@')[0].replace(/^(phi|paytm|bharatpe|gpay|q)\./i, '').replace(/[._-]+/g, ' ').replace(/\d{4,}/g, '').trim();
  if (x === x.toUpperCase() || x === x.toLowerCase()) x = x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return x || String(name ?? '');
};
const eventName = (title) => {
  let x = title.replace(/\s*\(.*?\)/g, '');
  if (x.includes('<>')) x = x.split('<>')[0];
  return x.trim();
};

function renderJourney() {
  const segs = trip.segments;
  // A stop is anywhere you stood still: a stay between two movements, or the start of a stretch mail cannot explain.
  const stays = segs.filter((g) => g.type === 'dwell' || g.type === 'gap');
  const stayPlace = (g) => (g.type === 'dwell' ? g.place : g.from);
  const gapBetween = (g, a, b) => Math.max(0, ms(g.start) - b, a - ms(g.end));
  /** The stop something belongs to: the named place if known, else where you were (or were heading) at that time. */
  const stopFor = (startIso, endIso, placeId) => {
    const a = ms(startIso);
    const b = ms(endIso);
    const pool = placeId && stays.some((g) => stayPlace(g) === placeId) ? stays.filter((g) => stayPlace(g) === placeId) : stays;
    return [...pool].sort((p, q) => gapBetween(p, a, b) - gapBetween(q, a, b))[0];
  };
  const extras = new Map(stays.map((g) => [g, []]));
  const pay = (at, name, amount, noReceipt) => ({ at, amount, html: `<div class="extra"><span>${esc(name)}${noReceipt ? ' <span class="sub">no receipt</span>' : ''}</span><span class="amt">${rupee0(amount)}</span></div>` });
  for (const l of active().filter((x) => x.kind !== 'ride' && ((x.kind === 'meal' && x.source === 'mail') || x.state === 'bank-only'))) {
    const g = stopFor(l.at, l.at, l.place);
    if (g) extras.get(g).push(pay(l.at, l.title.split(',')[0], amountOf(l), l.state === 'bank-only'));
  }
  const planned = new Map();
  for (const e of trip.events.filter((x) => x.role === 'meeting')) {
    const g = stopFor(e.start, e.end, e.place);
    if (g) planned.set(g, [...(planned.get(g) ?? []), e]);
  }
  /** What was paid and planned at a stop, on one travel day (an overnight stay shows each day's own). */
  const detail = (g, key, d) => {
    const mine = (extras.get(g) ?? []).filter((x) => dayKey(x.at) === key).sort((p, q) => ms(p.at) - ms(q.at));
    const cal = (planned.get(g) ?? []).filter((e) => dayKey(e.start) === key);
    d.spend += mine.reduce((t, x) => t + x.amount, 0);
    return mine.map((x) => x.html).join('')
      + (cal.length ? `<div class="extra cal" title="${esc(`On your calendar, not confirmed by mail:\n${cal.map((e) => `${eventName(e.title)}, ${hm(e.start)} to ${hm(e.end)}`).join('\n')}`)}"><span>Planned: ${esc(cal.map((e) => `${eventName(e.title)} ${hm(e.start)}`).join(', '))}</span></div>` : '');
  };

  const days = new Map();
  const day = (iso) => {
    const key = dayKey(iso);
    if (!days.has(key)) days.set(key, { rows: [], rides: 0, spend: 0 });
    return days.get(key);
  };
  // Each day is a line of stops. A stop carries the leg that leaves it, so the line can be drawn across or down.
  const stop = (d, time, placeId, sub = '', more = '') => d.rows.push({ time, name: place(placeId).label, sub, more, leg: null });
  const leave = (d, g, leg) => {
    if (!d.rows.length || d.rows[d.rows.length - 1].leg) stop(d, '', g.from);
    d.rows[d.rows.length - 1].leg = { ...leg, grow: Math.min(4, Math.max(1, Math.sqrt((g.minutes ?? 10) / 10))).toFixed(2) };
  };

  segs.forEach((g, i) => {
    const d = day(g.start);
    const key = dayKey(g.start);
    if (g.type === 'dwell') {
      const overnight = dayKey(g.end) !== key || (place(g.place).type === 'hotel' && g.minutes > 360);
      stop(d, hm(g.start), g.place, overnight ? 'Overnight' : g.minutes ? dur(g.minutes) : '', detail(g, key, d));
      return;
    }
    const prev = segs[i - 1];
    // Starting a day from where the night was spent: show that place again, with that morning's payments.
    if (!prev || (prev.type === 'dwell' && dayKey(prev.start) !== key)) stop(d, hm(g.start), g.from, '', prev ? detail(prev, key, d) : '');
    if (g.type === 'ride') {
      const l = line(g.lineId);
      d.rides++;
      if (sel.has(l.id)) d.spend += l.paid;
      const facts = l.ride.km != null ? `${Math.round(l.ride.km)} km, ${dur(g.minutes)}` : `booked ahead${g.endApprox ? ', arrival time is when the invoice was mailed' : ''}`;
      leave(d, g, { cls: `ride${sel.has(l.id) ? '' : ' off'}`, icon: ICON.ride, label: rupee0(l.paid), more: facts, tip: `${l.vendor}${l.ride.km != null ? ` ${l.ride.product.replace(/^Uber\s+/i, '')}` : ''}, ${facts}${sel.has(l.id) ? '' : '. Not on the claim'}` });
    } else if (g.type === 'flight') {
      const note = g.leg.arrivalDisagrees ? 'Two landing times in mail. The newer one is shown.' : '';
      leave(d, g, { cls: 'flight', icon: ICON.flight, label: esc(g.flight), more: `${dur(g.minutes)}${g.leg.seat ? `<span class="seat">, seat ${esc(g.leg.seat)}</span>` : ''}`, note, tip: `${g.flight}, ${dur(g.minutes)}${g.leg.seat ? `, seat ${g.leg.seat}` : ''}${note ? `. ${note}` : ''}` });
    } else {
      const why = g.near ? `The next pickup was nearby, at ${place(g.to).label}. Nothing in mail for the move.` : `Nothing in mail for this stretch. ${g.question ?? ''}`;
      leave(d, g, { cls: 'gap', icon: '', label: 'Not in mail', more: '', note: why, tip: why });
    }
    const next = segs[i + 1];
    if (next?.type !== 'dwell') stop(d, g.endKnown === false ? '' : hm(g.end), g.to, '', next?.type === 'gap' ? detail(next, key, d) : '');
  });

  const station = (x) => `<li class="stn${x.leg ? '' : ' end'}" style="--grow:${x.leg?.grow ?? 0}"><time>${x.time}</time><span class="dot"></span>
    ${x.leg ? `<div class="leg ${x.leg.cls}" title="${esc(x.leg.tip)}"><span class="tag">${x.leg.icon}<b>${x.leg.label}</b>${x.leg.more ? `<span class="more">${x.leg.more}</span>` : ''}</span></div>` : ''}
    <div class="body"><div class="name" title="${esc(x.name)}">${esc(x.name)}</div>${x.sub ? `<div class="stay">${x.sub}</div>` : ''}${x.more}${x.leg?.note ? `<div class="why">${esc(x.leg.note)}</div>` : ''}</div></li>`;
  const list = [...days.entries()].sort();
  dayIx = Math.min(dayIx, list.length - 1);
  const pager = (step, label, off) => (list.length > 1 ? `<button class="pager" type="button" data-day="${step}" aria-label="${label}" ${off ? 'disabled' : ''}>${step < 0 ? '‹' : '›'}</button>` : '');
  $('panel-journey').innerHTML = `<div class="days">${list.map(([key, d], i) => {
    const dp = dateParts(key);
    return `<article class="day${i === dayIx ? ' on' : ''}"><div class="day-head">${pager(-1, 'Previous day', i === 0)}<h3>${dp.wd} ${dp.d} ${dp.m}</h3>${pager(1, 'Next day', i === list.length - 1)}<p>${plural(d.rides, 'ride')}, ${rupee0(d.spend)}</p></div><ol class="route">${d.rows.map(station).join('')}</ol></article>`;
  }).join('')}</div>`;
}

/* ---------- review ---------- */
const photoBtn = (l) => `<label class="link">${photos.has(l.id) ? 'Photo added' : 'Add a photo'}<input type="file" accept="image/*,application/pdf" data-photo="${l.id}"></label>`;
const gmailLink = (id) => `<a href="https://mail.google.com/mail/u/0/#all/${id}" target="_blank" rel="noopener">Open in Gmail</a>`;
function renderReview() {
  const { missing, differ, pending, gaps, count } = reviewGroups();
  const li = (what, amt, why, act = '') => `<li><span class="what" title="${esc(what)}">${esc(what)}</span><span class="amt">${amt}</span><span class="why">${esc(why)}</span>${act ? `<span class="act">${act}</span>` : ''}</li>`;
  const lines = active();
  const failed = trip.failed ?? [];
  const items = [
    ...missing.map((l) => li(l.source === 'report' ? l.vendor : l.title, rupee(amountOf(l)), l.bank ? `No receipt in mail. Paid by ${l.bank.via === 'card' ? 'card' : 'UPI'} on ${when(l.bank.at)}` : `No receipt in mail and no bank alert. ${l.detail}`, photoBtn(l))),
    ...differ.map((l) => li(l.title.split(',')[0], `${l.delta > 0 ? '+' : '−'}${rupee(Math.abs(l.delta))}`, `Paid ${rupee(l.paid)}, claimed ${rupee(l.claimed)}. ${l.kind === 'meal' ? 'Fees are on separate invoices.' : 'The tax invoice carries the paise.'}`)),
    ...pending.map(({ l, text }) => li(l.title.split(',')[0], rupee(l.paid), text)),
    ...gaps.map((f) => li(f.question, `${hm(f.start)} to ${hm(f.end)}`, f.near ? 'Same area. Nothing in mail for the move.' : 'Nothing in mail covers this stretch.')),
    ...failed.map((f) => li(f.subject, '', `This mail could not be read. ${f.error}`, gmailLink(f.id))),
    ...(trip.strays ?? []).map((x) => li(x.subject, when(x.date.slice(0, 10), false), 'A bank alert this tool does not read yet. Check it for a payment.', gmailLink(x.id))),
  ];
  $('panel-review').innerHTML = `${items.length ? `<ul class="list review">${items.join('')}</ul>` : '<p class="empty">Nothing to review.</p>'}
    ${lines.some((l) => !l.bank) ? `<p class="note">${plural(lines.filter((l) => l.bank).length, 'expense')} of ${lines.length} match a bank debit.</p>` : ''}`;
  $('review-n').textContent = count || '';
}

/* ---------- expenses ---------- */
const STATUS = { matched: 'Matched', 'cash-via-upi': 'Matched', cash: 'Cash', 'no-debit': 'No debit found', 'amounts-differ': 'Amounts differ', 'document-pending': 'Invoice pending', 'bank-only': 'No receipt', 'not-in-mail': 'No receipt' };
// A missing invoice is its own column; the status says whether the money left the bank.
const statusOf = (l) => (l.state === 'document-pending' ? (l.bank ? 'Matched' : 'No debit found') : STATUS[l.state] ?? '');
const pendingLabel = (l) => (l.pending.every((t) => /My Trips/.test(t)) ? 'Invoice on My Trips' : 'Invoice pending');
const DOC_NAME = { 'tax-invoice': 'Tax invoice', 'restaurant-tax-invoice': 'Tax invoice', 'airline-gst-invoice': 'Tax invoice', 'e-ticket': 'E-ticket', voucher: 'Voucher' };
const receiptName = (l, ext = 'html') => `${l.vendor.toLowerCase()}-${l.at.slice(0, 10)}-${hm24(l.at).replace(':', '')}.${ext}`;
/** The cab receipt as a PDF, for expense systems that only take PDFs or images. */
function receiptPdf(l) {
  const r = l.ride;
  return textPdf([
    { text: `${l.vendor} receipt`, bold: true, size: 16 },
    { text: `Requested ${when(r.at, false)} ${r.at.slice(0, 4)}, ${hm(r.at)} IST`, gap: 10 },
    { text: `${r.product}, ${r.km} km, ${r.minutes} min, plate ${r.plate}, driver ${r.driver}` },
    { text: `${hm(r.pickup.at)}   ${r.pickup.address}`, gap: 12 },
    { text: `${hm(r.drop.at)}   ${r.drop.address}` },
    ...r.fare.map((f, i) => ({ text: `${f.label}: ${f.amount < 0 ? '-' : ''}₹${Math.abs(f.amount).toFixed(2)}`, gap: i ? 0 : 12 })),
    { text: `Total: ₹${l.paid.toFixed(2)}`, bold: true, gap: 6 },
    { text: `Paid by ${r.payment.methods.join(', ')}` },
    { text: `Made by Trip recap from the ${l.vendor} receipt mail (Gmail message ${l.messageId}). ${r.layout === 'gst-inclusive' ? `Includes GST of ₹${r.gstIncluded}. The tax invoice is on the trip page.` : 'The receipt states it is not a tax invoice but can be used for reimbursement.'}`, size: 8, gap: 18 },
  ]);
}
function receiptHtml(l) {
  const r = l.ride;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Uber receipt ${r.at.slice(0, 16)}</title><style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 20px;color:#111}h1{font-size:22px}table{width:100%;border-collapse:collapse;margin:14px 0}td{padding:6px 0;border-bottom:1px solid #ddd}td:last-child{text-align:right}small{color:#555}</style></head><body>
<h1>Uber receipt</h1><p>Requested ${r.at.slice(0, 10)} ${hm(r.at)} IST<br>${esc(r.product)}, ${r.km} km, ${r.minutes} min, plate ${esc(r.plate)}, driver ${esc(r.driver)}</p>
<p><b>${hm(r.pickup.at)}</b> ${esc(r.pickup.address)}<br><b>${hm(r.drop.at)}</b> ${esc(r.drop.address)}</p>
<table>${r.fare.map((f) => `<tr><td>${esc(f.label)}</td><td>${f.amount < 0 ? '-' : ''}₹${Math.abs(f.amount).toFixed(2)}</td></tr>`).join('')}<tr><td><b>Total</b></td><td><b>₹${l.paid.toFixed(2)}</b></td></tr><tr><td>Paid by ${esc(r.payment.methods.join(', '))}</td><td>${r.payment.at ? hm(r.payment.at) : ''}</td></tr></table>
<small>Rendered by Trip recap from the Uber receipt mail (Gmail message ${l.messageId}). ${r.layout === 'gst-inclusive' ? `Includes GST of ₹${r.gstIncluded}. The tax invoice is on the Uber trip page.` : 'Uber states this receipt is not a tax invoice but can be used for official reimbursement.'}</small></body></html>`;
}
function docsCell(l) {
  if (l.kind === 'ride' && l.ride.fare) {
    if (mode !== 'live') return `<button class="link" type="button" data-receipt="${l.id}">Receipt</button>`;
    // The receipt mail has no attached file. Its own Download PDF button leads to the PDF on the sender's site.
    const pdf = session.cache.get(l.messageId)?.pdfLink;
    const hint = `Opens ${esc(l.vendor)}'s own PDF of this receipt. Sign in to ${esc(l.vendor)} if it asks.`;
    return pdf
      ? `<a href="${esc(pdf)}" target="_blank" rel="noopener" title="${hint}">Receipt</a>`
      : `<button class="link" type="button" data-senderpdf="${esc(l.messageId)}" title="${hint}">Receipt</button>`;
  }
  if (l.source !== 'mail') return sel.has(l.id) ? photoBtn(l) : '';
  const docs = l.documents.filter((d) => d.source === 'attachment');
  const main = ['tax-invoice', 'restaurant-tax-invoice', 'airline-gst-invoice', 'e-ticket', 'voucher'].map((t) => docs.find((d) => d.type === t)).find(Boolean) ?? docs[0];
  const out = [];
  if (main) {
    const id = main.messageId ?? l.messageId;
    out.push(mode === 'live'
      ? `<button class="link" type="button" data-att="${esc(`${id}|${main.name}`)}">${DOC_NAME[main.type] ?? 'Document'}</button>`
      : `<a href="https://mail.google.com/mail/u/0/#all/${id}" target="_blank" rel="noopener" title="${esc(main.name)}">${DOC_NAME[main.type] ?? 'Document'}</a>`);
  }
  if (l.pending?.length) out.push(`<span class="pending">${pendingLabel(l)}</span>`);
  return out.join('');
}
/* One small picture per kind of expense, so the column reads at a glance. */
const svg = (d) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICON = {
  flight: svg('<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>'),
  ride: svg('<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>'),
  meal: svg('<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>'),
  hotel: svg('<path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/>'),
  other: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>'),
};
/** Two fixed columns: how it was paid for (Uber, Zomato, UPI, Card), then the route, restaurant or shop. */
const who = (l) => (l.source === 'bank' ? (l.bank.via === 'card' ? 'Card' : 'UPI') : l.vendor);
const brief = (name) => name.split(',')[0];
/** A cab row shows the two ends by their short names; the full addresses and distance are in the tooltip. */
const route = (l) => {
  const [from, to] = l.title.split(' to ');
  return to && brief(from) !== brief(to) ? `${brief(from)} → ${brief(to)}` : l.title;
};
const rest = (l) => (l.source === 'bank' ? l.title : l.source === 'mail' && l.title !== l.vendor ? (l.kind === 'ride' ? route(l) : l.title) : l.detail ?? '');
const full = (l) => (l.kind === 'ride' && l.source === 'mail' ? `${l.title}${l.ride.km != null ? `, ${l.ride.km} km` : ''}` : '');
function renderExpenses() {
  const on = (l) => sel.has(l.id);
  // Bank payments that look unrelated (a card bill, an app store) stay folded into one row until asked for.
  const folded = showOther ? [] : trip.candidates.filter((c) => c.online && !on(c));
  const rows = allRows().filter((l) => !folded.includes(l));
  const flagged = (l) => on(l) && (['amounts-differ', 'bank-only', 'not-in-mail', 'no-debit'].includes(l.state) || (l.state === 'document-pending' && !l.bank)) && !photos.has(l.id);
  const name = (l) => (l.source === 'report' ? l.vendor : l.title);
  const sameDay = (a, b) => a.at.slice(0, 10) === b.at.slice(0, 10);
  const oneDay = new Set(rows.map((l) => travelDay(l.at))).size === 1; // a day trip: the time says more than the date
  $('panel-expenses').innerHTML = `<div class="table-wrap"><table class="${rows.length > 13 ? 'dense' : ''}"><thead><tr><th class="tick"><span class="sr">On the claim</span></th><th>${oneDay ? 'Time' : 'Date'}</th><th class="what">Expense</th><th class="num">Amount</th><th>Status</th><th>Receipt</th></tr></thead>
  <tbody>${rows.map((l, i) => `<tr class="${on(l) ? '' : 'off'}${i && sameDay(l, rows[i - 1]) ? '' : ' first'}"><td class="tick"><label class="check"><input type="checkbox" data-tick="${esc(l.id)}" ${on(l) ? 'checked' : ''} aria-label="${esc(name(l))}, ${rupee(amountOf(l))}"><span></span></label></td>
    <td class="when">${oneDay ? '' : `<span class="date">${i && sameDay(l, rows[i - 1]) ? '' : when(l.at, false)}</span>`}${l.timeKnown === false ? '' : `<span class="time${oneDay ? ' solo' : ''}">${hm(l.at)}</span>`}</td>
    <td class="what${l.source === 'report' ? '' : ' known'}" ${full(l) ? ` title="${esc(full(l))}"` : ''}><div class="cell">${ICON[l.kind] ?? ICON.other}<span class="who">${esc(who(l))}</span><span class="detail">${esc(rest(l))}</span></div></td>
    <td class="num">${rupee(amountOf(l))}</td>
    <td class="status ${flagged(l) ? 'flag' : ''}">${photos.has(l.id) ? 'Photo added' : statusOf(l) === 'Matched' ? '' : statusOf(l)}</td>
    <td class="docs">${docsCell(l)}</td></tr>`).join('')}${folded.length ? `<tr class="off more"><td></td><td></td><td colspan="4"><button class="link" type="button" data-do="other">${plural(folded.length, 'other bank payment')} on these days</button></td></tr>` : ''}</tbody>
  <tfoot><tr><td></td><td></td><td class="what">Total</td><td class="num">${rupee(active().reduce((t, l) => t + amountOf(l), 0))}</td><td></td><td class="docs"><button class="btn quiet" type="button" data-do="pack">Download all</button></td></tr></tfoot></table></div>`;
}

function csv() {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['date', 'time', 'kind', 'vendor', 'description', 'paid_per_mail', 'bank_debit', 'claimed', 'status'];
  return [head.join(','), ...active().map((l) => [l.at.slice(0, 10), l.timeKnown === false ? '' : hm24(l.at), l.kind, l.vendor, `${l.title}${l.detail ? `. ${l.detail}` : ''}`, l.paid ?? '', l.bank?.amount ?? '', l.claimed ?? '', statusOf(l)].map(q).join(','))].join('\n');
}
async function downloadPack(button) {
  const files = [{ name: 'expenses.csv', data: csv() }];
  const rides = active().filter((x) => x.kind === 'ride' && x.ride.fare);
  // Without Google (the sample trip) there is no mail to fetch, so the receipt is a rendering and says so.
  if (mode !== 'live') for (const l of rides) files.push({ name: `receipts/${receiptName(l, 'pdf')}`, data: receiptPdf(l) });
  for (const [id, f] of photos) files.push({ name: `photos/${id}-${f.name}`, data: new Uint8Array(await f.arrayBuffer()) });
  const docs = active().flatMap((l) => l.documents.filter((d) => d.source === 'attachment').map((d) => ({ l, d, key: `${d.messageId ?? l.messageId}|${d.name}` })));
  if (mode === 'live') {
    let n = 0;
    try {
      for (const { d, key } of docs) {
        button.textContent = `Fetching ${++n} of ${docs.length}…`;
        const ref = session.attachmentIds.get(key);
        // Never hand over a pack that is quietly missing a file.
        if (!ref) throw new Error(`${d.name} could not be found on its mail. Go back to All trips, press Refresh and try again.`);
        files.push({ name: `invoices/${d.name}`, data: new Uint8Array(await (await google.fetchAttachment(tok, ref)).arrayBuffer()) });
      }
      // A cab receipt has no attached file: the mail is the receipt, so the original mail goes in.
      files.push(...await originalFiles(rides.map((l) => ({ id: l.messageId, name: mailFile(l.vendor, l.at) })), () => { button.textContent = `Fetching receipt ${++n - docs.length} of ${rides.length}…`; }));
    } finally {
      button.textContent = 'Download all';
    }
  } else {
    files.push({ name: 'pdfs-still-in-gmail.txt', data: `These attachments belong to this trip and are still in Gmail.\nThey join the pack once Google is connected.\n\n${docs.map(({ l, d }) => `${d.name}  (${l.title})`).join('\n')}\n` });
  }
  for (const [id] of [...photos].filter(([id]) => !sel.has(id))) files.splice(files.findIndex((f) => f.name.startsWith(`photos/${id}-`)), 1);
  download(`${trip.destinationCity.toLowerCase().replace(/\W+/g, '-')}-${(trip.dates?.from ?? trip.window.start).slice(0, 10)}-pack.zip`, makeZip(files));
}

/* ---------- original mails, for receipts that have no attached file ---------- */
const originals = new Map(); // message id -> the mail as sent
async function original(id) {
  if (!originals.has(id)) originals.set(id, google.fetchOriginal(tok, id).catch((e) => { originals.delete(id); throw e; }));
  return originals.get(id);
}
const attr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
/**
 * One page that shows each mail exactly as its sender made it, under the same From / To / Date strip a mail app prints,
 * one mail per sheet. Nothing is retyped: each body sits in its own frame, with scripts off.
 */
function printPage(mails, { print = false } = {}) {
  const sheet = (m) => `<section><header><h1>${esc(m.subject)}</h1><p><b>From</b> ${esc(m.from)}</p><p><b>To</b> ${esc(m.to)}</p><p><b>Date</b> ${esc(new Date(m.date).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'full', timeStyle: 'short' }))} IST</p>${m.pdfLink ? `<p class="noprint"><a href="${attr(m.pdfLink)}" target="_blank" rel="noopener">Get the sender's own PDF of this receipt</a></p>` : ''}</header>
<iframe sandbox="allow-same-origin" scrolling="no" srcdoc="${attr(m.html || `<pre style="font:13px/1.5 -apple-system,system-ui,sans-serif;white-space:pre-wrap;margin:0">${esc(m.text)}</pre>`)}"></iframe></section>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(mails.length === 1 ? mails[0].subject : `${mails.length} receipts`)}</title>
<style>body{margin:0;font:13px/1.5 -apple-system,system-ui,sans-serif;color:#1d1d1f}section{max-width:760px;margin:0 auto;padding:24px;break-after:page}section:last-child{break-after:auto}header{border-bottom:1px solid #d2d2d7;padding-bottom:12px;margin-bottom:16px}h1{font-size:17px;margin:0 0 6px}header p{margin:0;color:#515154}header b{display:inline-block;width:44px;color:#86868b;font-weight:400}iframe{display:block;width:100%;border:0}a{color:#0071e3}@media print{section{padding:0}.noprint{display:none}}</style></head>
<body>${mails.map(sheet).join('\n')}
<script>
const frames = [...document.querySelectorAll('iframe')];
// Mails rarely declare a doctype, and then only the body reports the full height.
const fit = (f) => { try { const d = f.contentDocument; f.style.height = '0'; f.style.height = Math.max(d.body.scrollHeight, d.documentElement.scrollHeight) + 'px'; } catch (e) {} };
let left = frames.length;
// Pictures in a mail arrive late and change its height, so it is measured again before printing.
const ready = () => { frames.forEach(fit); for (const ms of [300, 1200, 3000]) setTimeout(() => frames.forEach(fit), ms); if (${print ? 'true' : 'false'}) setTimeout(() => { frames.forEach(fit); window.print(); }, 1500); };
frames.forEach((f) => { const done = () => { fit(f); if (--left === 0) ready(); }; if (f.contentDocument && f.contentDocument.readyState === 'complete') done(); else f.addEventListener('load', done, { once: true }); });
addEventListener('resize', () => frames.forEach(fit));
</script></body></html>`;
}
/** Opens the mail as sent, ready to print or save as a PDF. The tab is opened on the click itself so the browser allows it. */
async function showOriginal(ids) {
  const tab = window.open('', '_blank');
  if (tab) tab.document.write('<p style="font:15px -apple-system,system-ui,sans-serif;color:#86868b;margin:40px">Fetching the original mail…</p>');
  try {
    const mails = await Promise.all(ids.map(original));
    const url = URL.createObjectURL(new Blob([printPage(mails, { print: true })], { type: 'text/html' }));
    if (tab) tab.location.replace(url); else window.open(url, '_blank');
  } catch (e) {
    tab?.close();
    alert(`Could not fetch the original mail: ${e.message}`);
  }
}
/** A receipt read on an earlier visit: look in the original mail for the sender's PDF button, else show the mail itself. */
async function openSenderPdf(id) {
  const tab = window.open('', '_blank');
  if (tab) tab.document.write('<p style="font:15px -apple-system,system-ui,sans-serif;color:#86868b;margin:40px">Finding the receipt…</p>');
  try {
    const m = await original(id);
    const known = session.cache.get(id);
    if (m.pdfLink && known) known.pdfLink = m.pdfLink;
    const url = m.pdfLink ?? URL.createObjectURL(new Blob([printPage([m], { print: true })], { type: 'text/html' }));
    if (tab) tab.location.replace(url); else window.open(url, '_blank');
  } catch (e) {
    tab?.close();
    alert(`Could not fetch the receipt: ${e.message}`);
  }
}
const mailFile = (vendor, at) => `${vendor.toLowerCase().replace(/\W+/g, '-')}-${at.slice(0, 10)}-${hm24(at).replace(':', '')}`;
/** The original mails for the pack: each as an .eml, plus one page that prints them all. */
async function originalFiles(items, onStep) {
  const files = [];
  const mails = [];
  for (const { id, name } of items) {
    onStep?.();
    const m = await original(id);
    mails.push(m);
    files.push({ name: `receipts/${name}.eml`, data: m.eml });
  }
  if (mails.length) files.push({ name: 'receipts/print-these-receipts.html', data: printPage(mails) });
  return files;
}

/* ---------- events ---------- */
document.addEventListener('click', async (e) => {
  mayAsk = true;
  const t = e.target;
  const act = t.closest('[data-do]')?.dataset.do;
  if (act === 'connect') return connect();
  if (act === 'sample') return openSample();
  if (act === 'trips') { pick.error = ''; month = null; return renderTrips(); }
  if (act === 'addday') { pick.a = pick.b = null; pick.error = ''; pick.month = null; return renderPicker(); }
  if (act === 'other') { showOther = true; return renderExpenses(); }
  if (act === 'earlier') { showAll = true; return renderTrips(); }
  if (act === 'openday' && pick.a) return openDay({ from: pick.a, to: pick.b ?? pick.a });
  if (act === 'disconnect') { session.gen++; session.live = false; session.expires = 0; loads.clear(); store.clear(); session.store = store.handle(); session.cache = new Map(); session.attachmentIds = new Map(); try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ } session.trips = []; session.baseMails = []; session.rideMails = []; session.attachmentIds.clear(); session.token = null; session.cache.clear(); session.days = null; session.rideDays = new Set(); session.home = null; session.months = null; session.billMails = []; section = 'trips'; month = null; showAll = false; return renderWelcome(); }
  if (act === 'pack') return (screen === 'month' ? downloadMonth : downloadPack)(t.closest('[data-do]')).catch((err) => alert(err.message));
  const sec = t.closest('[data-section]');
  if (sec) { section = sec.dataset.section; return renderTrips(); }
  const bills = t.closest('[data-bills]');
  if (bills) return openMonth(bills.dataset.bills);
  const sp = t.closest('[data-senderpdf]');
  if (sp) return openSenderPdf(sp.dataset.senderpdf);
  const orig = t.closest('[data-original]');
  if (orig) return showOriginal([orig.dataset.original]);
  if (t.closest('#home')) return session.live ? renderTrips() : renderWelcome();
  const tripBtn = t.closest('[data-trip]');
  if (tripBtn) return openTrip(session.trips.find((x) => x.bookingId === tripBtn.dataset.trip));
  const dayBtn = t.closest('[data-day-id]');
  if (dayBtn) return openDay(session.days.find((x) => x.id === dayBtn.dataset.dayId));
  const date = t.closest('[data-date]');
  if (date) return pickDate(date.dataset.date);
  const monthBtn = t.closest('[data-month]');
  if (monthBtn) return shiftMonth(Number(monthBtn.dataset.month));
  const pg = t.closest('[data-day]');
  if (pg) { dayIx += Number(pg.dataset.day); return renderJourney(); }
  const tabBtn = t.closest('[data-tab]');
  if (tabBtn) return setTab(tabBtn.dataset.tab);
  const rec = t.closest('[data-receipt]');
  if (rec) { const l = line(rec.dataset.receipt); return download(receiptName(l), new Blob([receiptHtml(l)], { type: 'text/html' })); }
  const att = t.closest('[data-att]');
  if (att) {
    const ref = session.attachmentIds.get(att.dataset.att);
    if (!ref) return;
    try { download(att.dataset.att.split('|')[1], await google.fetchAttachment(tok, ref)); } catch (err) { alert(err.message); }
  }
});
// Intent shows before the click: the pointer arrives, a finger lands, or the keyboard focus moves there.
document.addEventListener('pointerover', (e) => point(e.target, true));
document.addEventListener('pointerout', (e) => { const row = e.target.closest?.('button'); if (row && !row.contains(e.relatedTarget)) point(row, false); });
document.addEventListener('focusin', (e) => point(e.target, true));
document.addEventListener('focusout', (e) => point(e.target, false));
document.addEventListener('submit', (e) => {
  if (e.target.dataset.form !== 'client') return;
  e.preventDefault();
  localStorage.setItem(CLIENT_KEY, new FormData(e.target).get('id').trim());
  connect();
});
document.addEventListener('change', (e) => {
  const tick = e.target.closest('[data-tick]');
  if (tick) {
    if (tick.checked) sel.add(tick.dataset.tick); else sel.delete(tick.dataset.tick);
    if (screen === 'month') { showMonth(); return document.querySelector(`[data-tick="${CSS.escape(tick.dataset.tick)}"]`)?.focus(); }
    const top = $('panel-expenses').scrollTop;
    refresh();
    $('panel-expenses').scrollTop = top;
    return document.querySelector(`[data-tick="${CSS.escape(tick.dataset.tick)}"]`)?.focus();
  }
  const input = e.target.closest('[data-photo]');
  if (!input?.files?.[0]) return;
  photos.set(input.dataset.photo, input.files[0]);
  refresh();
});

renderWelcome();
// A reload of this tab keeps its hour of access, and a return visit opens on the lists from last time.
(async () => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY) ?? 'null');
    if (saved?.e > Date.now()) { session.token = saved.t; session.expires = saved.e; }
  } catch { /* nothing saved */ }
  if (await restore()) {
    if (screen === 'welcome' && !document.querySelector('.progress')) renderTrips();
    if (session.token) { mayAsk = false; scan().catch((e) => console.warn('Refresh failed:', e.message)); }
  } else if (session.token && screen === 'welcome') connect();
})();
