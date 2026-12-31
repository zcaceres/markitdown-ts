import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serverlessPdfjsExtractor } from '../integrations/pdf/serverless-pdfjs.ts';
import { createDefaultRegistry } from '../integrations/registry/mock.ts';
import { ConverterName, err, ok } from '../shared/types.ts';
import { epubConverter } from './epub.ts';
import type { Converter, PdfLimits } from './nouns.ts';
import {
  createPdfCharacterBudget,
  createPdfConverter,
  hasPdfHeader,
  hasZipSignature,
  resolvePdfLimits,
} from './pdf.ts';
import { plainTextConverter } from './plain-text.ts';
import type { PdfExtractor } from './ports.ts';
import { supportedFormats } from './queries.ts';
import { convert, registerConverter } from './verbs.ts';

const encoder = new TextEncoder();

const buildMinimalPdf = (pages: readonly string[]): Uint8Array => {
  const objects: string[] = [];
  const pageObjectIds: number[] = [];

  // 1: Catalog, 2: Pages, 3: Font Helvetica
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(''); // placeholder for object 2
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  let nextId = 4;
  for (const text of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageObjectIds.push(pageId);
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = escaped.length > 0 ? `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET` : '';
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    objects.push(`${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`);
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>\nendobj\n`;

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

const chunkedStream = (
  bytes: Uint8Array,
  chunkSize: number,
  onChunk?: (index: number) => void,
): ReadableStream<Uint8Array> => {
  let offset = 0;
  let chunkIndex = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const next = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength));
      offset += next.byteLength;
      onChunk?.(chunkIndex++);
      controller.enqueue(next);
    },
  });
};

const genericFallbackConverter: Converter = {
  name: ConverterName('GenericPdfFallback'),
  priority: 'generic',
  extensions: ['.pdf'],
  mediaTypes: ['application/pdf', 'application/x-pdf'],
  match: () => true,
  convert: async () => ok({ markdown: 'FALLBACK', warnings: [] }),
};

describe('PDF resource limits and header guards (PD-3, PD-11, PD-12, D6, D29)', () => {
  it('validates positive safe integers for every PdfLimits field (PD-11, D29)', () => {
    const valid = resolvePdfLimits({ maxInputBytes: 1024, maxCharsPerPage: 10, maxTotalChars: 20, maxOutputChars: 30 });
    expect(valid).toEqual(ok({ maxInputBytes: 1024, maxCharsPerPage: 10, maxTotalChars: 20, maxOutputChars: 30 }));

    const invalidCases: ReadonlyArray<readonly [keyof PdfLimits, number]> = [
      ['maxInputBytes', 0],
      ['maxInputBytes', -5],
      ['maxCharsPerPage', 1.5],
      ['maxTotalChars', Number.NaN],
      ['maxOutputChars', Number.POSITIVE_INFINITY],
    ];
    for (const [field, value] of invalidCases) {
      const resolved = resolvePdfLimits({ [field]: value });
      expect(resolved).toEqual(
        err({
          kind: 'invalid_input',
          message: `invalid pdfLimits.${field}: must be a positive integer`,
        }),
      );
    }
  });

  it('recognizes leading %PDF- headers and all three ZIP signatures (PD-2, PD-3, D29)', () => {
    expect(hasPdfHeader(encoder.encode('%PDF-1.7\n'))).toBe(true);
    expect(hasPdfHeader(encoder.encode('prefix %PDF-1.7\n'))).toBe(false);
    expect(hasZipSignature(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(hasZipSignature(new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe(true);
    expect(hasZipSignature(new Uint8Array([0x50, 0x4b, 0x07, 0x08]))).toBe(true);
    expect(hasZipSignature(encoder.encode('%PDF-1.4\n'))).toBe(false);
  });

  it('resets per-page character counts across pages while tracking cumulative total and sticky terminal failures (PD-12, D29, I3)', () => {
    const budget = createPdfCharacterBudget({
      maxInputBytes: 1000,
      maxCharsPerPage: 5,
      maxTotalChars: 9,
      maxOutputChars: 50,
    });
    expect(budget.addPageChars(0, 5).ok).toBe(true);
    expect(budget.addPageChars(1, 4).ok).toBe(true);
    const exceeded = budget.addPageChars(1, 1);
    expect(exceeded).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF exceeds maxTotalChars limit (9 chars)',
      }),
    );
    expect(budget.check()).toEqual(exceeded);
  });
});

describe('PDF conversion, sniffing, ZIP exclusion, and refusals (PD-1..PD-6, PD-11..PD-13)', () => {
  it('registers PDF extensions and media types in built-in Supported Formats (PD-1, D2, D8)', () => {
    const formats = supportedFormats(createDefaultRegistry());
    expect(formats.extensions).toContain('.pdf');
    expect(formats.mediaTypes).toContain('application/pdf');
    expect(formats.mediaTypes).toContain('application/x-pdf');
  });

  it('sniffs and converts single-page, multi-page, and stream PDFs with universal serverless PDF.js (PD-2, PD-4, D1, D27, D28)', async () => {
    const registry = createDefaultRegistry();
    const singlePage = buildMinimalPdf(['Hello PDF world']);
    const multiPage = buildMinimalPdf(['First page text', 'Second page text']);

    const singleBytes = await convert(registry, { kind: 'bytes', bytes: singlePage });
    expect(singleBytes).toEqual(ok({ markdown: 'Hello PDF world', warnings: [] }));

    const singleStream = await convert(registry, { kind: 'stream', stream: chunkedStream(singlePage, 17) });
    expect(singleStream).toEqual(ok({ markdown: 'Hello PDF world', warnings: [] }));

    const multiResult = await convert(registry, { kind: 'bytes', bytes: multiPage });
    expect(multiResult).toEqual(ok({ markdown: 'First page text\n\nSecond page text', warnings: [] }));
  });

  it('returns empty Markdown for a valid PDF page with no extractable text (PD-5, D12, D28)', async () => {
    const blankPage = buildMinimalPdf(['']);
    const result = await convert(createDefaultRegistry(), { kind: 'bytes', bytes: blankPage });
    expect(result).toEqual(ok({ markdown: '', warnings: [] }));
  });

  it('supports a caller-supplied PdfExtractor implementation via options.pdfExtractor (PD-6, D27, I1)', async () => {
    const customExtractor: PdfExtractor = async (_bytes, budget) => {
      const checked = budget.addPageChars(0, 11);
      if (!checked.ok) return checked;
      return ok({
        pages: [{ width: 612, height: 792, words: [], plainText: 'Custom page' }],
      });
    };
    const result = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: customExtractor },
    );
    expect(result).toEqual(ok({ markdown: 'Custom page', warnings: [] }));
  });

  it('excludes ZIP-prefixed inputs from PDF matching and PDF input limits even with .pdf or application/pdf hints (PD-3, PD-12, D29)', async () => {
    const epubBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.epub')));
    const registry = { converters: [createPdfConverter(serverlessPdfjsExtractor), epubConverter, plainTextConverter] };

    const withExt = await convert(
      registry,
      { kind: 'bytes', bytes: epubBytes, streamInfo: { extension: '.pdf' } },
      { pdfLimits: { maxInputBytes: 1 } },
    );
    expect(withExt.ok).toBe(true);
    if (withExt.ok) {
      expect(withExt.value.markdown).toContain('# Chapter 1: Test Content');
    }

    const withStream = await convert(
      registry,
      { kind: 'stream', stream: chunkedStream(epubBytes, 1), streamInfo: { mediaType: 'application/pdf' } },
      { pdfLimits: { maxInputBytes: 1 } },
    );
    expect(withStream.ok).toBe(true);
    if (withStream.ok) {
      expect(withStream.value.markdown).toContain('# Chapter 1: Test Content');
    }
  });

  it('enforces maxInputBytes incrementally on PDF streams while exempting non-PDF streams (PD-12, D6, D29, I3, I5)', async () => {
    const registry = createDefaultRegistry();
    const oversizedPdf = encoder.encode(`%PDF-1.7\n${'A'.repeat(500)}`);
    let chunksRead = 0;

    const splitHeaderResult = await convert(
      registry,
      {
        kind: 'stream',
        stream: chunkedStream(oversizedPdf, 2, () => {
          chunksRead++;
        }),
        streamInfo: { extension: '.txt', mediaType: 'text/plain' },
      },
      { pdfLimits: { maxInputBytes: 12 } },
    );
    expect(splitHeaderResult).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF input exceeds maxInputBytes limit (12 bytes)',
      }),
    );
    expect(chunksRead).toBeLessThan(20);

    const textMentioningPdf = encoder.encode(`This text mentions %PDF-1.7\n${'ordinary text\n'.repeat(20)}`);
    const textResult = await convert(
      registry,
      {
        kind: 'stream',
        stream: chunkedStream(textMentioningPdf, 5),
        streamInfo: { extension: '.txt', mediaType: 'text/plain' },
      },
      { pdfLimits: { maxInputBytes: 16 } },
    );
    expect(textResult.ok).toBe(true);
    if (textResult.ok) {
      expect(textResult.value.markdown).toContain('This text mentions %PDF-1.7');
    }
  });

  it('stops immediately without fallback on per-page, total, and output character breaches (PD-12, D6, D29, I3, I5)', async () => {
    const registered = registerConverter(createDefaultRegistry(), genericFallbackConverter);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const twoPages: PdfExtractor = async (_bytes, budget) => {
      const p0 = budget.addPageChars(0, 6);
      if (!p0.ok) return p0;
      const p1 = budget.addPageChars(1, 6);
      if (!p1.ok) return p1;
      return ok({
        pages: [
          { width: 612, height: 792, words: [], plainText: 'AAAAAA' },
          { width: 612, height: 792, words: [], plainText: 'BBBBBB' },
        ],
      });
    };

    const perPage = await convert(
      registered.value,
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: twoPages, pdfLimits: { maxCharsPerPage: 5 } },
    );
    expect(perPage).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF page exceeds maxCharsPerPage limit (5 chars)',
      }),
    );

    const total = await convert(
      registered.value,
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: twoPages, pdfLimits: { maxCharsPerPage: 6, maxTotalChars: 10 } },
    );
    expect(total).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF exceeds maxTotalChars limit (10 chars)',
      }),
    );

    const output = await convert(
      registered.value,
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: twoPages, pdfLimits: { maxOutputChars: 10 } },
    );
    expect(output).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF output exceeds maxOutputChars limit (10 chars)',
      }),
    );
  });

  it('refuses corrupt declared PDFs and password-encrypted PDFs immediately without fallback (PD-13, D19, D29, I5)', async () => {
    const registered = registerConverter(createDefaultRegistry(), genericFallbackConverter);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const corrupt = await convert(registered.value, {
      kind: 'bytes',
      bytes: encoder.encode('Not a valid PDF document'),
      streamInfo: { extension: '.pdf', charset: 'utf-8' },
    });
    expect(corrupt.ok).toBe(false);
    if (!corrupt.ok) {
      expect(corrupt.error.kind).toBe('conversion_failed');
      expect(corrupt.error.message).toContain('PDF: invalid PDF:');
    }

    const encryptedExtractor: PdfExtractor = async () => err({ kind: 'encrypted', message: 'password required' });
    const encrypted = await convert(
      registered.value,
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: encryptedExtractor },
    );
    expect(encrypted).toEqual(
      err({
        kind: 'conversion_failed',
        message: 'conversion failed (PDF: encrypted PDF: password required)',
        attempts: [{ converterName: ConverterName('PDF'), message: 'encrypted PDF: password required' }],
      }),
    );

    // Live /Encrypt PDF binary through real universal serverless PDF.js (PD-13, D27, D29)
    const encryptedBinary = encoder.encode(
      [
        '%PDF-1.4',
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj',
        '3 0 obj << /Filter /Standard /V 1 /R 2 /O (0123456789abcdef0123456789abcdef) /U (0123456789abcdef0123456789abcdef) /P -4 >> endobj',
        'trailer << /Root 1 0 R /Encrypt 3 0 R /ID [(0123456789abcdef) (0123456789abcdef)] >>',
        '%%EOF',
      ].join('\n'),
    );
    const liveEncrypted = await convert(registered.value, {
      kind: 'bytes',
      bytes: encryptedBinary,
      streamInfo: { extension: '.pdf' },
    });
    expect(liveEncrypted).toEqual(
      err({
        kind: 'conversion_failed',
        message: 'conversion failed (PDF: encrypted PDF: password required)',
        attempts: [{ converterName: ConverterName('PDF'), message: 'encrypted PDF: password required' }],
      }),
    );
  });

  it('preserves mixed form+plain pages and falls back to plain mode only when zero pages have forms or structured fails non-terminally (PD-8, PD-9, PD-12, D28, D29)', async () => {
    const calls: string[] = [];
    const mixedExtractor: PdfExtractor = async (_bytes, budget, mode = 'structured') => {
      calls.push(mode);
      const step = budget.addPageChars(0, 10);
      if (!step.ok) return step;
      return ok({
        pages: [
          {
            width: 612,
            height: 792,
            plainText: 'Code Name Price\nA1 Bolt $5',
            words: [
              { text: 'Code', x0: 40, x1: 70, top: 50, bottom: 62 },
              { text: 'Name', x0: 160, x1: 195, top: 50, bottom: 62 },
              { text: 'Price', x0: 300, x1: 335, top: 50, bottom: 62 },
              { text: 'A1', x0: 40, x1: 55, top: 70, bottom: 82 },
              { text: 'Bolt', x0: 160, x1: 185, top: 70, bottom: 82 },
              { text: '$5', x0: 300, x1: 315, top: 70, bottom: 82 },
            ],
          },
          {
            width: 612,
            height: 792,
            plainText: 'Plain page two.',
            words: [{ text: 'Plain page two.', x0: 40, x1: 140, top: 50, bottom: 62 }],
          },
        ],
      });
    };

    const mixedResult = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: mixedExtractor },
    );
    expect(mixedResult).toEqual(
      ok({
        markdown: '| Code | Name | Price |\n| ---- | ---- | ----- |\n| A1   | Bolt | $5    |\n\nPlain page two.',
        warnings: [],
      }),
    );
    expect(calls).toEqual(['structured']);

    const fallbackCalls: string[] = [];
    const nonLimitFailExtractor: PdfExtractor = async (_bytes, budget, mode = 'structured') => {
      fallbackCalls.push(mode);
      if (mode === 'structured') {
        const s = budget.addPageChars(0, 12);
        if (!s.ok) return s;
        return err({ kind: 'extract_failed', message: 'structured parser failed' });
      }
      const p = budget.addPageChars(0, 12);
      if (!p.ok) return p;
      return ok({ pages: [{ width: 612, height: 792, words: [], plainText: 'Fallback ok!' }] });
    };

    const recovered = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: nonLimitFailExtractor },
    );
    expect(recovered).toEqual(ok({ markdown: 'Fallback ok!', warnings: [] }));
    expect(fallbackCalls).toEqual(['structured', 'plain']);

    // Shared budget across structured + plain fallback: 12 + 12 = 24 > 20 fails terminally
    const sharedBudgetBreach = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: nonLimitFailExtractor, pdfLimits: { maxTotalChars: 20 } },
    );
    expect(sharedBudgetBreach).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF exceeds maxTotalChars limit (20 chars)',
      }),
    );

    // Budget failure in structured mode must NEVER invoke plain fallback
    const noRetryCalls: string[] = [];
    const limitFailExtractor: PdfExtractor = async (_bytes, budget, mode = 'structured') => {
      noRetryCalls.push(mode);
      const step = budget.addPageChars(0, 15);
      if (!step.ok) return step;
      return ok({ pages: [] });
    };
    const noRetry = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: limitFailExtractor, pdfLimits: { maxCharsPerPage: 10 } },
    );
    expect(noRetry).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF page exceeds maxCharsPerPage limit (10 chars)',
      }),
    );
    expect(noRetryCalls).toEqual(['structured']);
  });

  it('falls back to plain mode on empty structured output without plainFallbackAvailable and never retries plain mode on corrupt or encrypted errors (PD-9, D28, I5)', async () => {
    const emptyCalls: string[] = [];
    const emptyStructuredExtractor: PdfExtractor = async (_bytes, _budget, mode = 'structured') => {
      emptyCalls.push(mode);
      if (mode === 'structured') {
        return ok({ pages: [{ width: 612, height: 792, words: [], plainText: '' }] });
      }
      return ok({ pages: [{ width: 612, height: 792, words: [], plainText: 'Recovered plain!' }] });
    };

    const recovered = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: emptyStructuredExtractor },
    );
    expect(recovered).toEqual(ok({ markdown: 'Recovered plain!', warnings: [] }));
    expect(emptyCalls).toEqual(['structured', 'plain']);

    for (const kind of ['corrupt', 'encrypted'] as const) {
      const terminalCalls: string[] = [];
      const terminalExtractor: PdfExtractor = async (_bytes, _budget, mode = 'structured') => {
        terminalCalls.push(mode);
        return err({ kind, message: `${kind} failure` });
      };
      const refused = await convert(
        createDefaultRegistry(),
        { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
        { pdfExtractor: terminalExtractor },
      );
      expect(refused.ok).toBe(false);
      expect(terminalCalls).toEqual(['structured']);
    }
  });

  it('enforces maxTotalChars on unrecorded fallbackText and maxCharsPerPage on words-only pages from custom extractors (PD-12, D29, I3)', async () => {
    const fallbackExtractor: PdfExtractor = async () => ok({ pages: [], fallbackText: 'A'.repeat(50) });
    const fallbackRefused = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: fallbackExtractor, pdfLimits: { maxTotalChars: 10, maxOutputChars: 1000 } },
    );
    expect(fallbackRefused).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF exceeds maxTotalChars limit (10 chars)',
      }),
    );

    const wordsOnlyExtractor: PdfExtractor = async () =>
      ok({
        pages: [
          {
            width: 612,
            height: 792,
            plainText: '',
            words: [
              { text: 'CodeColumn', x0: 40, x1: 110, top: 50, bottom: 62 },
              { text: 'NameColumn', x0: 180, x1: 250, top: 50, bottom: 62 },
              { text: 'PriceCol', x0: 320, x1: 380, top: 50, bottom: 62 },
            ],
          },
        ],
      });
    const wordsRefused = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: wordsOnlyExtractor, pdfLimits: { maxCharsPerPage: 10, maxOutputChars: 1000 } },
    );
    expect(wordsRefused).toEqual(
      err({
        kind: 'resource_limit_exceeded',
        message: 'PDF page exceeds maxCharsPerPage limit (10 chars)',
      }),
    );
  });

  it('applies MasterFormat partial-numbering merge across plain, mixed form+prose, and fallback PDF outputs (PD-10, D28)', async () => {
    const mixedExtractor: PdfExtractor = async () =>
      ok({
        pages: [
          {
            width: 612,
            height: 792,
            plainText: 'Code Name Price\nA1 Bolt $5',
            words: [
              { text: 'Code', x0: 40, x1: 70, top: 50, bottom: 62 },
              { text: 'Name', x0: 160, x1: 195, top: 50, bottom: 62 },
              { text: 'Price', x0: 300, x1: 335, top: 50, bottom: 62 },
              { text: 'A1', x0: 40, x1: 55, top: 70, bottom: 82 },
              { text: 'Bolt', x0: 160, x1: 185, top: 70, bottom: 82 },
              { text: '$5', x0: 300, x1: 315, top: 70, bottom: 82 },
            ],
          },
          {
            width: 612,
            height: 792,
            plainText: 'INTENT\n.1\n\nThe intent of this Request.',
            words: [],
          },
        ],
      });

    const mixedResult = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: encoder.encode('%PDF-1.4\n'), streamInfo: { extension: '.pdf' } },
      { pdfExtractor: mixedExtractor },
    );
    expect(mixedResult).toEqual(
      ok({
        markdown:
          '| Code | Name | Price |\n| ---- | ---- | ----- |\n| A1   | Bolt | $5    |\n\nINTENT\n.1 The intent of this Request.',
        warnings: [],
      }),
    );
  });

  it('converts unexpected PdfExtractor throws into extract_failed so structured throws fall back to plain mode and terminal throws stop dispatch without fallback (PD-9, D19, D28, D29, I5)', async () => {
    const pdfBytes = encoder.encode('%PDF-1.4\nraw pdf bytes');

    const structuredThrowCalls: string[] = [];
    const structuredThrowsPlainSucceeds: PdfExtractor = async (_bytes, _budget, mode = 'structured') => {
      structuredThrowCalls.push(mode);
      if (mode === 'structured') {
        throw new Error('structured boom');
      }
      return ok({
        pages: [{ width: 612, height: 792, words: [], plainText: 'Recovered plain text' }],
      });
    };

    const recovered = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: pdfBytes, streamInfo: { extension: '.pdf' } },
      { pdfExtractor: structuredThrowsPlainSucceeds },
    );
    expect(recovered).toEqual(ok({ markdown: 'Recovered plain text', warnings: [] }));
    expect(structuredThrowCalls).toEqual(['structured', 'plain']);

    const registered = registerConverter(createDefaultRegistry(), genericFallbackConverter);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const expectedFailure = err({
      kind: 'conversion_failed',
      message: 'conversion failed (PDF: PDF extraction failed: extractor crash)',
      attempts: [{ converterName: ConverterName('PDF'), message: 'PDF extraction failed: extractor crash' }],
    });

    const plainTextFallthroughCalls: string[] = [];
    const alwaysThrows: PdfExtractor = async (_bytes, _budget, mode = 'structured') => {
      plainTextFallthroughCalls.push(mode);
      throw new Error('extractor crash');
    };

    const withCharset = await convert(
      createDefaultRegistry(),
      { kind: 'bytes', bytes: pdfBytes, streamInfo: { extension: '.pdf', charset: 'utf-8' } },
      { pdfExtractor: alwaysThrows },
    );
    expect(withCharset).toEqual(expectedFailure);
    expect(plainTextFallthroughCalls).toEqual(['structured', 'plain']);

    const genericFallthroughCalls: string[] = [];
    const alwaysThrowsGeneric: PdfExtractor = async (_bytes, _budget, mode = 'structured') => {
      genericFallthroughCalls.push(mode);
      throw new Error('extractor crash');
    };

    const withGenericFallback = await convert(
      registered.value,
      { kind: 'bytes', bytes: pdfBytes, streamInfo: { extension: '.pdf' } },
      { pdfExtractor: alwaysThrowsGeneric },
    );
    expect(withGenericFallback).toEqual(expectedFailure);
    expect(genericFallthroughCalls).toEqual(['structured', 'plain']);
  });
});
