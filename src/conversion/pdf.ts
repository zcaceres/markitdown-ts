import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import {
  type Converter,
  type ConverterFailure,
  type ConverterInput,
  DEFAULT_PDF_LIMITS,
  type PdfCharacterBudget,
  type PdfExtractError,
  type PdfExtractedDocument,
  type PdfExtractMode,
  type PdfLimits,
  type StreamInfo,
} from './nouns.ts';
import { extractFormPage, mergePartialNumberingLines } from './pdf-layout.ts';
import type { PdfExtractor } from './ports.ts';

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const ZIP_SIGNATURES: readonly (readonly [number, number, number, number])[] = [
  [0x50, 0x4b, 0x03, 0x04], // PK\x03\x04 local file header
  [0x50, 0x4b, 0x05, 0x06], // PK\x05\x06 empty archive EOCD
  [0x50, 0x4b, 0x07, 0x08], // PK\x07\x08 spanned archive
];

const PDF_MEDIA_TYPES = new Set(['application/pdf', 'application/x-pdf']);

/** Return true when bytes begin with the 5-byte %PDF- header (D29). */
export const hasPdfHeader = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < PDF_MAGIC.length) return false;
  for (let i = 0; i < PDF_MAGIC.length; i++) {
    if (bytes[i] !== PDF_MAGIC[i]) return false;
  }
  return true;
};

/** Return true when bytes begin with any ZIP signature excluded from PDF matching (D29). */
export const hasZipSignature = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < 4) return false;
  for (const sig of ZIP_SIGNATURES) {
    if (bytes[0] === sig[0] && bytes[1] === sig[1] && bytes[2] === sig[2] && bytes[3] === sig[3]) {
      return true;
    }
  }
  return false;
};

const normalizeExt = (extension: string | undefined): string | undefined => {
  if (extension === undefined) return undefined;
  const trimmed = extension.trim().toLowerCase();
  if (trimmed === '' || trimmed === '.') return undefined;
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
};

const normalizeMime = (mediaType: string | undefined): string | undefined => {
  if (mediaType === undefined) return undefined;
  const base = (mediaType.split(';')[0] ?? '').trim().toLowerCase();
  return base === '' ? undefined : base;
};

/** Return true when Stream Info declares a PDF extension or media type (D29). */
export const isPdfStreamInfoHint = (streamInfo: StreamInfo): boolean => {
  const ext = normalizeExt(streamInfo.extension);
  if (ext === '.pdf') return true;
  const mime = normalizeMime(streamInfo.mediaType);
  return mime !== undefined && PDF_MEDIA_TYPES.has(mime);
};

const PDF_LIMIT_FIELDS: readonly (keyof PdfLimits)[] = [
  'maxInputBytes',
  'maxCharsPerPage',
  'maxTotalChars',
  'maxOutputChars',
];

/** Validate and merge caller PdfLimits overrides with upstream v0.1.10 defaults (D6, D29, I2). */
export const resolvePdfLimits = (
  overrides?: Partial<PdfLimits>,
): Result<PdfLimits, { readonly kind: 'invalid_input'; readonly message: string }> => {
  if (overrides === undefined) {
    return ok(DEFAULT_PDF_LIMITS);
  }

  for (const field of PDF_LIMIT_FIELDS) {
    const value = overrides[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      return err({
        kind: 'invalid_input',
        message: `invalid pdfLimits.${field}: must be a positive integer`,
      });
    }
  }

  return ok({
    maxInputBytes: overrides.maxInputBytes ?? DEFAULT_PDF_LIMITS.maxInputBytes,
    maxCharsPerPage: overrides.maxCharsPerPage ?? DEFAULT_PDF_LIMITS.maxCharsPerPage,
    maxTotalChars: overrides.maxTotalChars ?? DEFAULT_PDF_LIMITS.maxTotalChars,
    maxOutputChars: overrides.maxOutputChars ?? DEFAULT_PDF_LIMITS.maxOutputChars,
  });
};

type PdfBudgetTracker = PdfCharacterBudget & {
  readonly hasRecordedPage: (pageIndex: number) => boolean;
  readonly hasRecordedAnyInPass: () => boolean;
  readonly addTotalChars: (count: number) => Result<void, PdfExtractError>;
  readonly beginPass: () => void;
};

const createPdfBudgetTracker = (limits: PdfLimits): PdfBudgetTracker => {
  const pageCounts = new Map<number, number>();
  let totalChars = 0;
  let outputChars = 0;
  let terminalFailure: PdfExtractError | undefined;

  const fail = (message: string): Result<void, PdfExtractError> => {
    terminalFailure = { kind: 'resource_limit_exceeded', message };
    return err(terminalFailure);
  };

  const check = (): Result<void, PdfExtractError> =>
    terminalFailure !== undefined ? err(terminalFailure) : ok(undefined);

  const addPageChars = (pageIndex: number, count: number): Result<void, PdfExtractError> => {
    if (terminalFailure !== undefined) return err(terminalFailure);
    if (count <= 0) return ok(undefined);

    const nextPageCount = (pageCounts.get(pageIndex) ?? 0) + count;
    if (nextPageCount > limits.maxCharsPerPage) {
      return fail(`PDF page exceeds maxCharsPerPage limit (${limits.maxCharsPerPage} chars)`);
    }

    const nextTotal = totalChars + count;
    if (nextTotal > limits.maxTotalChars) {
      return fail(`PDF exceeds maxTotalChars limit (${limits.maxTotalChars} chars)`);
    }

    pageCounts.set(pageIndex, nextPageCount);
    totalChars = nextTotal;
    return ok(undefined);
  };

  const addTotalChars = (count: number): Result<void, PdfExtractError> => {
    if (terminalFailure !== undefined) return err(terminalFailure);
    if (count <= 0) return ok(undefined);

    const nextTotal = totalChars + count;
    if (nextTotal > limits.maxTotalChars) {
      return fail(`PDF exceeds maxTotalChars limit (${limits.maxTotalChars} chars)`);
    }

    totalChars = nextTotal;
    return ok(undefined);
  };

  const checkOutputAddition = (count: number): Result<void, PdfExtractError> => {
    if (terminalFailure !== undefined) return err(terminalFailure);
    if (count <= 0) return ok(undefined);
    if (outputChars + count > limits.maxOutputChars) {
      return fail(`PDF output exceeds maxOutputChars limit (${limits.maxOutputChars} chars)`);
    }
    return ok(undefined);
  };

  const addOutputChars = (count: number): Result<void, PdfExtractError> => {
    const checked = checkOutputAddition(count);
    if (!checked.ok) return checked;
    if (count > 0) {
      outputChars += count;
    }
    return ok(undefined);
  };

  return {
    addPageChars,
    addTotalChars,
    addOutputChars,
    checkOutputAddition,
    check,
    hasRecordedPage: (pageIndex: number) => pageCounts.has(pageIndex),
    hasRecordedAnyInPass: () => pageCounts.size > 0,
    beginPass: () => {
      pageCounts.clear();
    },
  };
};

/** Create a sticky terminal PDF character and output budget for enforcing PdfLimits (D6, D29, I3). */
export const createPdfCharacterBudget = (limits: PdfLimits): PdfCharacterBudget => {
  const tracker = createPdfBudgetTracker(limits);
  return {
    addPageChars: tracker.addPageChars,
    addOutputChars: tracker.addOutputChars,
    checkOutputAddition: tracker.checkOutputAddition,
    check: tracker.check,
  };
};

const mapExtractError = (error: PdfExtractError): ConverterFailure => {
  switch (error.kind) {
    case 'resource_limit_exceeded':
      return { kind: 'resource_limit_exceeded', message: error.message };
    case 'encrypted':
      return { kind: 'conversion_failed', message: `encrypted PDF: ${error.message}`, stopFallback: true };
    case 'corrupt':
      return { kind: 'conversion_failed', message: `invalid PDF: ${error.message}`, stopFallback: true };
    case 'extract_failed':
      return { kind: 'conversion_failed', message: `PDF extraction failed: ${error.message}`, stopFallback: true };
    default:
      return error satisfies never;
  }
};

const invokeExtractor = async (
  extractor: PdfExtractor,
  bytes: Uint8Array,
  budget: PdfBudgetTracker,
  mode: PdfExtractMode,
): Promise<Result<PdfExtractedDocument, PdfExtractError>> => {
  try {
    const extracted = await extractor(bytes, budget, mode);
    const terminalBudget = budget.check();
    if (!terminalBudget.ok) return terminalBudget;
    return extracted;
  } catch (error) {
    const terminalBudget = budget.check();
    if (!terminalBudget.ok) return terminalBudget;
    const message = error instanceof Error ? error.message : String(error);
    return err({ kind: 'extract_failed', message: message || 'unexpected PDF extractor error' });
  }
};

const pageCharLength = (page: {
  readonly plainText: string;
  readonly words: readonly { readonly text: string }[];
}): number => {
  if (page.plainText.length > 0) return page.plainText.length;
  let total = 0;
  for (const word of page.words) {
    total += word.text.length;
  }
  return total;
};

const assemblePlainDocument = (
  doc: PdfExtractedDocument,
  budget: PdfBudgetTracker,
): Result<string, PdfExtractError> => {
  if (doc.fallbackText !== undefined) {
    if (!budget.hasRecordedAnyInPass() && doc.fallbackText.length > 0) {
      const charStep = budget.addTotalChars(doc.fallbackText.length);
      if (!charStep.ok) return charStep;
    }
    const trimmed = doc.fallbackText.trim();
    const outStep = budget.addOutputChars(trimmed.length);
    if (!outStep.ok) return outStep;
    return ok(trimmed);
  }

  const pageTexts: string[] = [];
  for (let pageIndex = 0; pageIndex < doc.pages.length; pageIndex++) {
    const page = doc.pages[pageIndex];
    if (page === undefined) continue;

    if (!budget.hasRecordedPage(pageIndex)) {
      const chars = pageCharLength(page);
      if (chars > 0) {
        const charStep = budget.addPageChars(pageIndex, chars);
        if (!charStep.ok) return charStep;
      }
    }

    const trimmed = page.plainText.trim();
    if (trimmed.length === 0) continue;

    const separatorLength = pageTexts.length > 0 ? 2 : 0;
    const outStep = budget.addOutputChars(separatorLength + trimmed.length);
    if (!outStep.ok) return outStep;
    pageTexts.push(trimmed);
  }

  return ok(pageTexts.join('\n\n'));
};

const runPlainFallback = async (
  extractor: PdfExtractor,
  bytes: Uint8Array,
  budget: PdfBudgetTracker,
): Promise<Result<string, PdfExtractError>> => {
  budget.beginPass();
  const plain = await invokeExtractor(extractor, bytes, budget, 'plain');
  if (!plain.ok) return plain;
  return assemblePlainDocument(plain.value, budget);
};

/** Build the pure PDF converter wired to a default PdfExtractor port (D1, D27, D28, D29, I1, I3, I5). */
export const createPdfConverter = (defaultExtractor: PdfExtractor): Converter => ({
  name: ConverterName('PDF'),
  priority: 'specific',
  extensions: ['.pdf'],
  mediaTypes: ['application/pdf', 'application/x-pdf'],
  match: (input: ConverterInput): boolean => {
    if (hasZipSignature(input.bytes)) return false;
    return isPdfStreamInfoHint(input.streamInfo);
  },
  convert: async (input: ConverterInput) => {
    if (hasZipSignature(input.bytes)) {
      return err({ kind: 'conversion_failed', message: 'ZIP input is not a PDF' });
    }

    const resolvedLimits = resolvePdfLimits(input.options.pdfLimits);
    if (!resolvedLimits.ok) return err(resolvedLimits.error);
    const limits = resolvedLimits.value;

    if (input.bytes.byteLength > limits.maxInputBytes) {
      return err({
        kind: 'resource_limit_exceeded',
        message: `PDF input exceeds maxInputBytes limit (${limits.maxInputBytes} bytes)`,
      });
    }

    const finishMarkdown = (raw: string) => ok({ markdown: mergePartialNumberingLines(raw), warnings: [] });

    const budget = createPdfBudgetTracker(limits);
    const extractor = input.options.pdfExtractor ?? defaultExtractor;
    const structured = await invokeExtractor(extractor, input.bytes, budget, 'structured');

    if (!structured.ok) {
      // Fall back to plain extraction only on non-limit, non-corrupt, non-encrypted structured failures (PD-9, D28, I3, I5).
      if (structured.error.kind === 'extract_failed') {
        const fallback = await runPlainFallback(extractor, input.bytes, budget);
        if (!fallback.ok) return err(mapExtractError(fallback.error));
        return finishMarkdown(fallback.value);
      }
      return err(mapExtractError(structured.error));
    }

    const doc = structured.value;
    type PageChunk = { readonly kind: 'form' | 'plain'; readonly text: string };
    const chunks: PageChunk[] = [];
    let formPageCount = 0;

    for (let pageIndex = 0; pageIndex < doc.pages.length; pageIndex++) {
      const page = doc.pages[pageIndex];
      if (page === undefined) continue;

      if (!budget.hasRecordedPage(pageIndex)) {
        const chars = pageCharLength(page);
        if (chars > 0) {
          const charStep = budget.addPageChars(pageIndex, chars);
          if (!charStep.ok) return err(mapExtractError(charStep.error));
        }
      }

      const formResult = extractFormPage(page, budget);
      if (!formResult.ok) return err(mapExtractError(formResult.error));

      if (formResult.value !== null) {
        formPageCount++;
        const trimmed = formResult.value.trim();
        if (trimmed.length > 0) {
          chunks.push({ kind: 'form', text: trimmed });
        }
      } else {
        const trimmed = page.plainText.trim();
        if (trimmed.length > 0) {
          chunks.push({ kind: 'plain', text: trimmed });
        }
      }
    }

    if (formPageCount > 0) {
      const pageOutputs: string[] = [];
      for (const chunk of chunks) {
        const separatorLength = pageOutputs.length > 0 ? 2 : 0;
        const extraChars = chunk.kind === 'form' ? separatorLength : separatorLength + chunk.text.length;
        const outStep = budget.addOutputChars(extraChars);
        if (!outStep.ok) return err(mapExtractError(outStep.error));
        pageOutputs.push(chunk.text);
      }

      const markdown = pageOutputs.join('\n\n');
      if (markdown.length === 0 && doc.fallbackText === undefined && doc.plainFallbackAvailable !== false) {
        const fallback = await runPlainFallback(extractor, input.bytes, budget);
        if (!fallback.ok) return err(mapExtractError(fallback.error));
        return finishMarkdown(fallback.value);
      }

      const finalBudget = budget.check();
      if (!finalBudget.ok) return err(mapExtractError(finalBudget.error));
      return finishMarkdown(markdown);
    }

    // Zero form pages: prefer explicit plain fallback when available, else assemble prose (PD-8, PD-9, D28).
    if (doc.plainFallbackAvailable === true) {
      const fallback = await runPlainFallback(extractor, input.bytes, budget);
      if (!fallback.ok) return err(mapExtractError(fallback.error));
      return finishMarkdown(fallback.value);
    }

    const plainResult = assemblePlainDocument(doc, budget);
    if (!plainResult.ok) return err(mapExtractError(plainResult.error));

    if (plainResult.value.length === 0 && doc.fallbackText === undefined && doc.plainFallbackAvailable !== false) {
      const fallback = await runPlainFallback(extractor, input.bytes, budget);
      if (!fallback.ok) return err(mapExtractError(fallback.error));
      return finishMarkdown(fallback.value);
    }

    const finalBudget = budget.check();
    if (!finalBudget.ok) return err(mapExtractError(finalBudget.error));
    return finishMarkdown(plainResult.value);
  },
});
