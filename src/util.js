// Shared helpers. Every time in this project is IST (Asia/Kolkata, +05:30).

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

export const money = (s) => Number(String(s).replace(/[₹,\s]|Rs\.?|INR/gi, ''));

export const monthNum = (name) => MONTHS[name.slice(0, 3).toLowerCase()];

/** "6:41 AM" or "13:25" -> "06:41" */
export function to24(t) {
  const m = t.trim().match(/^(\d{1,2}):(\d{2})\s*([AP]M)?$/i);
  if (!m) throw new Error(`bad time: ${t}`);
  let h = Number(m[1]);
  const ap = m[3]?.toUpperCase();
  if (ap === 'PM' && h !== 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return `${pad(h)}:${m[2]}`;
}

/** ("2026-12-23", "06:41") -> "2026-12-23T06:41:00+05:30" */
export const ist = (date, hhmm) => `${date}T${hhmm}:00+05:30`;

export const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Any ISO instant -> the same instant written in IST. */
export function toIST(iso) {
  const t = new Date(new Date(iso).getTime() + 330 * 60000);
  return `${t.toISOString().slice(0, 19)}+05:30`;
}

export const ms = (iso) => new Date(iso).getTime();
export const minutesBetween = (a, b) => Math.round((ms(b) - ms(a)) / 60000);

/** Collapse a mail body to single-spaced text, dropping table pipes. */
export const flat = (body) => body.replace(/\|/g, ' ').replace(/\*/g, '').replace(/\s+/g, ' ').trim();

/** Table-ish bodies -> array of non-empty cell rows. */
export function rows(body) {
  return body
    .split('\n')
    .map((l) => l.split('|').map((c) => c.trim()).filter(Boolean))
    .filter((cells) => cells.length);
}

export const round2 = (n) => Math.round(n * 100) / 100;
