// Loads the saved sample mails and the benchmark fixture. One entry per message.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadMails(dir = path.join(ROOT, 'fixtures/mail')) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f) => {
    const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    return Array.isArray(data) ? data : [data];
  });
}

export function loadFixture() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures/bengaluru-trip-fixture.json'), 'utf8'));
}

/** What a user would upload as a past expense report: only the claim, none of the answers. */
export const claimedReport = (fixture) =>
  fixture.expense_lines.map(({ n, date, time, vendor, kind, what, claimed }) => ({ n, date, time, vendor, kind, what, claimed }));
