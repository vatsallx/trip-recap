// A minimal PDF writer: plain text on A4, so a receipt or a printed mail joins the pack as a real PDF with no dependencies.
const W = 595, H = 842, MARGIN = 56;

// The built-in PDF fonts have no rupee sign, so amounts print as "Rs.".
const latin = (s) => String(s).replace(/₹\s?/g, 'Rs. ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/›/g, '>')
  .replace(/[^\x20-\x7e\xa0-\xff]/g, '');
const escape = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);

function wrap(text, size) {
  const max = Math.floor((W - 2 * MARGIN) / (size * 0.5)); // Helvetica averages about half its size per character
  const out = [];
  for (let rest = text; ;) {
    if (rest.length <= max) { out.push(rest); break; }
    const cut = rest.lastIndexOf(' ', max);
    out.push(rest.slice(0, cut > 0 ? cut : max));
    rest = rest.slice(cut > 0 ? cut + 1 : max);
  }
  return out;
}

/** lines: [{ text, bold?, size?, gap? }] -> Uint8Array of a PDF. `gap` is extra space above the line, in points. */
export function textPdf(lines) {
  const pages = [[]];
  let y = H - MARGIN;
  for (const l of lines) {
    const size = l.size ?? 10;
    y -= l.gap ?? 0;
    for (const part of wrap(latin(l.text ?? ''), size)) {
      if (y - size * 1.45 < MARGIN) { pages.push([]); y = H - MARGIN; }
      y -= size * 1.45;
      pages[pages.length - 1].push(`BT /${l.bold ? 'F2' : 'F1'} ${size} Tf ${MARGIN} ${y.toFixed(1)} Td (${escape(part)}) Tj ET`);
    }
  }
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  for (const [i, ops] of pages.entries()) {
    const stream = ops.join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let body = '%PDF-1.4\n';
  const offsets = [];
  for (const [i, o] of objs.entries()) { offsets.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; }
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(body, (c) => c.charCodeAt(0) & 0xff); // every character is Latin-1 by now, one byte each
}
