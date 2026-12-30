// Local test harness: stands in for Google sign-in, Gmail and Calendar using the saved sample mails.
// Load it in the page with `await import('/dev/mock-google.js')`, then click Connect Google.
const { mails, calendar } = await (await fetch('/dev/fixture.json')).json();
const b64url = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const istDay = (iso) => new Date(new Date(iso).getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
function search(full) {
  // "-{subject:...}" means none of these subjects.
  const none = [...(full.match(/-\{([^}]*)\}/)?.[1] ?? '').matchAll(/subject:"([^"]+)"/g)].map((m) => m[1].toLowerCase());
  const q = full.replace(/-\{[^}]*\}/, '');
  const froms = [...q.matchAll(/from:(\S+?)[\s}]/g)].map((m) => m[1].toLowerCase());
  const subjects = [...q.matchAll(/subject:"([^"]+)"/g)].map((m) => m[1].toLowerCase());
  const after = q.match(/after:(\S+)/)?.[1].replaceAll('/', '-');
  const before = q.match(/before:(\S+)/)?.[1].replaceAll('/', '-');
  return mails.filter((m) => {
    const d = istDay(m.date);
    return (!froms.length || froms.includes(m.from.toLowerCase()))
      && (!subjects.length || subjects.some((s) => m.subject.toLowerCase().includes(s)))
      && !none.some((s) => m.subject.toLowerCase().includes(s))
      && (!after || d >= after) && (!before || d < before);
  });
}
const json = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
const real = window.fetch.bind(window);
const log = (window.__mockLog = { lists: [], gets: 0, attachments: 0 });
window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (url.hostname === 'gmail.googleapis.com') {
    await new Promise((r) => setTimeout(r, window.__mockDelay ?? 15)); // set window.__mockDelay = 180 to feel like the real network
    // window.__mockLimit = n turns the next n mail requests away the way Google does when read too fast.
    if (window.__mockLimit > 0) {
      window.__mockLimit--;
      log.limited = (log.limited ?? 0) + 1;
      return new Response(JSON.stringify({ error: { code: 403, status: 'RESOURCE_EXHAUSTED', message: "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com' for consumer 'project_number:0'.", errors: [{ reason: 'rateLimitExceeded' }] } }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    const tail = url.pathname.split('/users/me/')[1];
    if (tail === 'messages') {
      const hits = search(`${url.searchParams.get('q')} `);
      log.lists.push({ q: url.searchParams.get('q'), hits: hits.length });
      return json({ messages: hits.map((m) => ({ id: m.id, threadId: m.threadId })) });
    }
    const att = tail.match(/^messages\/([^/]+)\/attachments\//);
    if (att) { log.attachments++; return json({ data: b64url('%PDF-1.4 stand-in file') }); }
    const m = mails.find((x) => x.id === tail.split('/')[1]);
    if (url.searchParams.get('format') === 'raw') {
      log.raws = (log.raws ?? 0) + 1;
      return json({ id: m.id, raw: b64url(`From: ${m.fromName ?? ''} <${m.from}>\r\nTo: you@example.com\r\nSubject: ${m.subject}\r\nDate: ${new Date(m.date).toUTCString()}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${m.body}`) });
    }
    if (url.searchParams.get('format') === 'metadata') {
      log.peeks = (log.peeks ?? 0) + 1;
      return json({ id: m.id, internalDate: String(new Date(m.date).getTime()), snippet: m.body.replace(/[|\s]+/g, ' ').trim().slice(0, 200), payload: { headers: [{ name: 'Subject', value: m.subject }] } });
    }
    log.gets++;
    return json({
      id: m.id, threadId: m.threadId, internalDate: String(new Date(m.date).getTime()),
      payload: {
        mimeType: 'multipart/mixed',
        headers: [{ name: 'From', value: `"${m.fromName ?? ''}" <${m.from}>` }, { name: 'To', value: 'you@example.com' }, { name: 'Subject', value: m.subject }],
        parts: [
          // Bank alerts arrive as HTML only, one table cell with <br> between sentences, exactly as HDFC sends them.
          /hdfcbank/.test(m.from) && /UPI txn/.test(m.subject)
            ? { mimeType: 'text/html', filename: '', body: { data: b64url(`<html><body><table><tbody><tr><td><table><tbody><tr><td class="td esd-text">Dear Customer,<br><br>Greetings from HDFC Bank!<br><br>${m.body.replace(/^[\s\S]*?(Rs\.)/, '$1').replace(/\|/g, '').trim().replace(/\. ?UPI transaction/, '.<br><br>UPI transaction')}<br><br>If you did not authorize this transaction, please report it immediately.<br><br>Warm regards,<br>HDFC Bank</td></tr></tbody></table></td></tr></tbody></table></body></html>`) } }
            : { mimeType: 'text/plain', filename: '', body: { data: b64url(m.body) } },
          // Uber receipts carry a Download PDF button, built the way the real mail builds it.
          ...(/uber/.test(m.from) ? [{ mimeType: 'text/html', filename: '', body: { data: b64url(`<html><body><table><tr><td class="disclaimer-text">Download the receipt in a PDF format</td><td class="disclaimer-button"><a href="https://tracking.ibt.uber.com/tracking/1/click/STANDIN-${m.id}"><table><tr><td class="disclaimer-buttonText">Download PDF</td></tr></table></a></td></tr></table><p>${m.subject}</p></body></html>`) } }] : []),
          ...(m.attachments ?? []).map((name, i) => ({ mimeType: 'application/pdf', filename: name, body: { attachmentId: `att-${m.id}-${i}` } })),
        ],
      },
    });
  }
  if (url.hostname === 'www.googleapis.com' && url.pathname.includes('/calendar/')) {
    return json({ items: calendar.map((e) => ({ summary: e.title, status: 'confirmed', start: { dateTime: e.start }, end: { dateTime: e.end }, location: e.location, hangoutLink: e.mode === 'video' ? 'https://meet.example' : undefined })) });
  }
  return real(input, init);
};
window.__tripRecapTestToken = 'local-test-token';
export const ready = { mails: mails.length, calendar: calendar.length, calendarKeys: Object.keys(calendar[0] ?? {}) };
