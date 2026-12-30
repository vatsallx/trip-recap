// Tiny static server for web/. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadMails, loadFixture } from './load.js';

const has = (p) => fs.existsSync(path.join(ROOT, p));
const devMails = () => ['fixtures/mail', 'fixtures/mail-oct', 'fixtures/mail-day'].filter(has).flatMap((d) => loadMails(path.join(ROOT, d)));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const port = Number(process.env.PORT ?? 4173);
const web = path.join(ROOT, 'web');

http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  // Local testing only: the saved sample mails and calendar, so the live flow can be run against a stand-in for Google.
  if (rel === '/dev/fixture.json') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ mails: devMails(), calendar: has('fixtures/bengaluru-trip-fixture.json') ? loadFixture().calendar_events : [] }));
    return;
  }
  // The page runs the same parsers as the tests, so /src is served too.
  const file = rel.startsWith('/src/') || rel.startsWith('/dev/') ? path.join(ROOT, rel) : path.join(web, rel === '/' ? 'index.html' : rel);
  if (!(file.startsWith(web) || file.startsWith(path.join(ROOT, 'src')) || file.startsWith(path.join(ROOT, 'dev'))) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': `${TYPES[path.extname(file)] ?? 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`Trip recap on http://localhost:${port}`));
