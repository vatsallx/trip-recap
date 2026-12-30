/** The mail as it would print: who sent it, when, and its text line by line. Kept for bills whose mail is the receipt. */
export function mailCopy(mail) {
  const lines = mail.body.split('\n')
    .map((l) => l.replace(/^\s*\|\s*|\s*\|\s*$/g, '').replace(/\s*\|\s*/g, '   ').replace(/<\/?a[^>]*>/g, '').trim())
    .filter((l, i, all) => l || (all[i - 1] ?? '').replace(/[|\s]/g, ''));
  return { from: mail.fromName ? `${mail.fromName} <${mail.from}>` : mail.from, subject: mail.subject, date: mail.date, lines };
}
