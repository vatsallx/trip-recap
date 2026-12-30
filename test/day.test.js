// Day trips with no flight, and bank alerts from more than one bank. Runs on the made-up mails in fixtures/mail-day only.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseAll } from '../src/parsers/index.js';
import { buildTrip, findDays, guessHome } from '../src/trip.js';
import { ROOT, loadMails } from '../src/load.js';

const { parsed, errors } = parseAll(loadMails(path.join(ROOT, 'fixtures/mail-day')));

test('every made-up mail is understood', () => assert.deepEqual(errors, []));

test('a long cab day is suggested, named by where it went; a short one is not', () => {
  assert.deepEqual(findDays(parsed).map((d) => [d.from, d.name, d.rides, d.spend]), [['2026-11-12', 'Sonipat', 2, 3361.08]]);
  assert.match(guessHome(parsed), /122009/);
});

test('a trip built from a date alone has both rides with their debits, and card and UPI payments from two banks', () => {
  const t = buildTrip({ parsed, range: { from: '2026-11-12', to: '2026-11-12' }, homeAddress: guessHome(parsed) });
  assert.equal(t.destinationCity, 'Sonipat');
  assert.deepEqual(t.lines.map((l) => [l.title, l.paid, l.bank?.amount]), [['Home to Ashoka University, Sonipat', 1642.18, 1643], ['Ashoka University, Sonipat to Home', 1718.9, 1719]]);
  assert.deepEqual(t.unexplained.map((d) => [d.merchant, d.amount, d.channel, d.likely]), [['Fuel Zone Cafe', 320, 'upi', true], ['THIRD WAVE COFFEE', 1540.5, 'card', true], ['Amazon Pay', 899, 'upi', false], ['CAMPUS STATIONERS', 180, 'upi', true]]);
  assert.equal(t.stats.gaps, 0);
});

/* ---------- monthly bills ---------- */
import { findMonths, buildMonth } from '../src/monthly.js';

test('monthly: bills are grouped by the month they were charged, newest first', () => {
  assert.deepEqual(findMonths(parsed).map((m) => [m.month, m.vendors, m.totals]), [
    ['2026-12', ['DigitalOcean', 'Anthropic'], { USD: 14.16, INR: 12493.75 }],
    ['2026-11', ['DigitalOcean', 'Anthropic'], { USD: 14.16, INR: 12493.75 }],
  ]);
});

test('monthly: each bill finds its payment; a dollar charge says so; a mail with no PDF keeps a printable copy', () => {
  const m = buildMonth({ parsed, month: '2026-11' });
  assert.deepEqual(m.lines.map((l) => [l.vendor, l.title, l.amount, l.currency, l.state, l.bank?.via, l.documents.length, Boolean(l.copy)]), [
    ['DigitalOcean', 'DigitalOcean, October 2026 usage', 14.16, 'USD', 'paid-foreign', 'card', 1, false],
    ['Anthropic', 'Claude Subscription (Claude by Anthropic)', 12493.75, 'INR', 'matched', 'upi', 0, true],
  ]);
  assert.equal(m.lines[1].at, '2026-11-06T22:45:00+05:30');
  assert.match(m.lines[1].copy.lines.join('\n'), /Order number: GPA/);
  // December's subscription has no bank alert in the made-up mails.
  assert.equal(buildMonth({ parsed, month: '2026-12' }).lines[1].state, 'no-debit');
});

test('monthly: a dollar card alert is never treated as a rupee payment on a trip', () => {
  const t = buildTrip({ parsed, range: { from: '2026-11-01', to: '2026-11-01' } });
  assert.deepEqual(t.unexplained.map((d) => d.merchant), []);
});
