import { describe, expect, it } from 'vitest';
import { DEFAULT_PDF_LIMITS } from '../../conversion/nouns.ts';
import { createPdfCharacterBudget } from '../../conversion/pdf.ts';
import { serverlessPdfjsExtractor } from './serverless-pdfjs.ts';

const encoder = new TextEncoder();

const buildPositionedPdf = (spans: ReadonlyArray<readonly [text: string, x: number, y: number]>): Uint8Array => {
  const ops = spans.map(([text, x, y]) => `1 0 0 1 ${x} ${y} Tm (${text}) Tj`).join(' ');
  const stream = `BT /F1 12 Tf ${ops} ET`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    `5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  let output = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(output.length);
    output += obj;
  }
  const xrefOffset = output.length;
  output += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    output += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encoder.encode(output);
};

describe('serverlessPdfjsExtractor deterministic word ordering and merging (D1, D28, PD-7, PD-8)', () => {
  it('produces permutation-invariant word order across staggered baselines within y_tolerance', async () => {
    const a = ['Alpha', 200, 680] as const; // top = 100
    const b = ['Beta', 100, 678] as const; // top = 102
    const c = ['Gamma', 50, 676] as const; // top = 104

    const permutations = [
      [a, b, c],
      [a, c, b],
      [c, b, a],
    ] as const;

    const results: string[][] = [];
    for (const order of permutations) {
      const extracted = await serverlessPdfjsExtractor(
        buildPositionedPdf(order),
        createPdfCharacterBudget(DEFAULT_PDF_LIMITS),
        'structured',
      );
      expect(extracted.ok).toBe(true);
      if (!extracted.ok) return;
      const page = extracted.value.pages[0];
      expect(page).toBeDefined();
      if (page === undefined) return;
      results.push(page.words.map((word) => word.text));
    }

    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });

  it('merges adjacent same-baseline spans even when staggered nearby baselines exist', async () => {
    const pdf = buildPositionedPdf([
      ['Gam', 50, 676], // top = 104
      ['Alpha', 200, 680], // top = 100
      ['Beta', 100, 678], // top = 102
      ['ma', 76, 676], // top = 104, immediately adjacent to "Gam"
    ]);

    const extracted = await serverlessPdfjsExtractor(pdf, createPdfCharacterBudget(DEFAULT_PDF_LIMITS), 'structured');
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    const page = extracted.value.pages[0];
    expect(page).toBeDefined();
    if (page === undefined) return;

    const texts = page.words.map((word) => word.text);
    expect(texts).toContain('Gamma');
    expect(texts).not.toContain('Gam');
    expect(texts).not.toContain('ma');
  });
});
