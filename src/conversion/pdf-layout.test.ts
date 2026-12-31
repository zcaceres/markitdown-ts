import { describe, expect, it } from 'vitest';
import { err, ok } from '../shared/types.ts';
import { DEFAULT_PDF_LIMITS, type PdfExtractedPage, type PdfWord } from './nouns.ts';
import { createPdfCharacterBudget } from './pdf.ts';
import { extractFormPage, mergePartialNumberingLines } from './pdf-layout.ts';

const makeWord = (text: string, x0: number, x1: number, top: number): PdfWord => ({
  text,
  x0,
  x1,
  top,
  bottom: top + 12,
});

describe('PDF form and borderless-table layout extraction (PD-7, PD-8, PD-12, D28, D29)', () => {
  it('renders a borderless multi-column table interleaved with prose in reading order (PD-7, D28)', () => {
    const page: PdfExtractedPage = {
      width: 612,
      height: 792,
      plainText: 'Header line\nCode Name Price\nA1 Bolt $5\nB2 Nut $2\nFooter note',
      words: [
        makeWord('Header line', 40, 120, 20),
        makeWord('Code', 40, 70, 50),
        makeWord('Name', 160, 195, 50),
        makeWord('Price', 300, 335, 50),
        makeWord('A1', 40, 55, 70),
        makeWord('Bolt', 160, 185, 70),
        makeWord('$5', 300, 315, 70),
        makeWord('B2', 40, 55, 90),
        makeWord('Nut', 160, 180, 90),
        makeWord('$2', 300, 315, 90),
        makeWord('Footer note', 40, 115, 130),
      ],
    };

    const result = extractFormPage(page, createPdfCharacterBudget(DEFAULT_PDF_LIMITS));
    expect(result).toEqual(
      ok(
        [
          'Header line',
          '| Code | Name | Price |',
          '| ---- | ---- | ----- |',
          '| A1   | Bolt | $5    |',
          '| B2   | Nut  | $2    |',
          'Footer note',
        ].join('\n'),
      ),
    );
  });

  it('returns null for prose-only pages with fewer than three distinct columns (PD-8, D28)', () => {
    const page: PdfExtractedPage = {
      width: 612,
      height: 792,
      plainText: 'Paragraph line one\nParagraph line two',
      words: [makeWord('Paragraph line one', 40, 200, 20), makeWord('Paragraph line two', 40, 205, 40)],
    };

    expect(extractFormPage(page, createPdfCharacterBudget(DEFAULT_PDF_LIMITS))).toEqual(ok(null));
  });

  it('excludes MasterFormat partial-numbering rows (.1, .2) from table classification (D28)', () => {
    const page: PdfExtractedPage = {
      width: 612,
      height: 792,
      plainText: '',
      words: [
        makeWord('ColA', 40, 70, 20),
        makeWord('ColB', 160, 190, 20),
        makeWord('ColC', 300, 330, 20),
        makeWord('V1', 40, 55, 40),
        makeWord('V2', 160, 175, 40),
        makeWord('V3', 300, 315, 40),
        makeWord('.1', 40, 52, 70),
        makeWord('Clause text', 160, 240, 70),
      ],
    };

    const result = extractFormPage(page, createPdfCharacterBudget(DEFAULT_PDF_LIMITS));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toContain('| ColA | ColB | ColC |');
      expect(result.value).toContain('\n.1 Clause text');
      expect(result.value).not.toContain('| .1');
    }
  });

  it('enforces exact pre-padding output character limit on aligned tables without truncating (PD-12, D29, I3)', () => {
    const page: PdfExtractedPage = {
      width: 612,
      height: 792,
      plainText: '',
      words: [
        makeWord('Code', 40, 70, 50),
        makeWord('Name', 160, 195, 50),
        makeWord('Price', 300, 335, 50),
        makeWord('A1', 40, 55, 70),
        makeWord('Bolt', 160, 185, 70),
        makeWord('$5', 300, 315, 70),
      ],
    };

    // Exact rendered table:
    // "| Code | Name | Price |" (23) + "\n" (1) + "| ---- | ---- | ----- |" (23) + "\n" (1) + "| A1   | Bolt | $5    |" (23) = 71 chars
    const exactOk = extractFormPage(page, createPdfCharacterBudget({ ...DEFAULT_PDF_LIMITS, maxOutputChars: 71 }));
    expect(exactOk.ok).toBe(true);
    if (exactOk.ok) {
      expect(exactOk.value?.length).toBe(71);
    }

    const oneTooSmall = extractFormPage(page, createPdfCharacterBudget({ ...DEFAULT_PDF_LIMITS, maxOutputChars: 70 }));
    expect(oneTooSmall).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF output exceeds maxOutputChars limit (70 chars)',
      }),
    );
  });

  it('rejects sparse tables at Stage 1 minimumSize check before allocating cells or padding (PD-12, D29, I3)', () => {
    const words: PdfWord[] = [];
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 10; col++) {
        const x = 20 + col * 58;
        words.push(makeWord(`R${row}C${col}`, x, x + 20, 40 + row * 20));
      }
    }
    const page: PdfExtractedPage = { width: 612, height: 792, plainText: '', words };
    // Stage 1 minimumSize = (6 * 10 + 1) * (5 + 1) + 5 = 371
    const checkedAdditions: number[] = [];
    const baseBudget = createPdfCharacterBudget({ ...DEFAULT_PDF_LIMITS, maxOutputChars: 370 });
    const spyBudget = {
      ...baseBudget,
      checkOutputAddition: (count: number) => {
        checkedAdditions.push(count);
        return baseBudget.checkOutputAddition(count);
      },
    };

    const refused = extractFormPage(page, spyBudget);
    expect(refused).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF output exceeds maxOutputChars limit (370 chars)',
      }),
    );
    expect(checkedAdditions).toEqual([371]);
  });
});

describe('MasterFormat partial-numbering line merging (PD-10, D28)', () => {
  it('merges adjacent standalone partial-numbering lines and leaves non-matching markers untouched (PD-10, D28)', () => {
    const input = [
      '.1',
      'First clause',
      '.2',
      'Second clause',
      '.10',
      'Tenth clause',
      '.99',
      'Ninety-ninth clause',
      '1.',
      'Numbered list',
      '1.2',
      'Subheading',
      '.1.2',
      'Nested dot',
      '.a',
      'Alpha marker',
      'text',
      '',
    ].join('\n');

    expect(mergePartialNumberingLines(input)).toBe(
      [
        '.1 First clause',
        '.2 Second clause',
        '.10 Tenth clause',
        '.99 Ninety-ninth clause',
        '1.',
        'Numbered list',
        '1.2',
        'Subheading',
        '.1.2',
        'Nested dot',
        '.a',
        'Alpha marker',
        'text',
        '',
      ].join('\n'),
    );
  });

  it('merges across one blank line, multiple blank lines, and whitespace-only lines while preserving trailing orphans (PD-10, D28)', () => {
    for (const separator of ['', '\n\n', ' \n\t']) {
      const input = `Heading\n\n.1\n${separator}\nThe intent of this Request...\nContinuation.\n\n.10\n${separator}\nAvailable information.\n\n.3`;
      expect(mergePartialNumberingLines(input)).toBe(
        'Heading\n\n.1 The intent of this Request...\nContinuation.\n\n.10 Available information.\n\n.3',
      );
    }
  });
});
