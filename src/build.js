// Builds the sample trip shown on the page (web/trip.json) from the made-up mails in fixtures/mail-day.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseAll } from './parsers/index.js';
import { buildTrip, guessHome } from './trip.js';
import { ROOT, loadMails } from './load.js';

export function build() {
  const mails = loadMails(path.join(ROOT, 'fixtures/mail-day'));
  const { parsed, skipped, errors } = parseAll(mails);
  const trip = buildTrip({ parsed, range: { from: '2026-11-12', to: '2026-11-12' }, homeAddress: guessHome(parsed) });
  trip.dates = { from: '2026-11-12', to: '2026-11-12' };
  trip.stats.mailsRead = mails.length;
  return { trip, skipped, errors };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { trip, errors } = build();
  fs.writeFileSync(path.join(ROOT, 'web/trip.json'), JSON.stringify(trip, null, 1));
  console.log(`Sample: ${trip.destinationCity}, ${trip.lines.length} lines, ${trip.unexplained.length} bank payments, ${errors.length} parse errors`);
}
