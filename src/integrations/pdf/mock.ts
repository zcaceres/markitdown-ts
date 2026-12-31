import type {
  PdfCharacterBudget,
  PdfExtractError,
  PdfExtractedDocument,
  PdfExtractedPage,
  PdfExtractMode,
} from '../../conversion/nouns.ts';
import type { PdfExtractor } from '../../conversion/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';
import { serverlessPdfjsExtractor } from './serverless-pdfjs.ts';

export type PdfExtractorFailureKind = 'corrupt' | 'encrypted' | 'extract_failed';

export type PdfExtractorMock = {
  readonly extract: PdfExtractor;
  readonly reset: () => void;
  readonly mockPages: (pages: readonly PdfExtractedPage[]) => void;
  readonly mockFallback: (text: string) => void;
  readonly failNext: (kind: PdfExtractorFailureKind, message: string) => void;
  readonly failStructuredNext: (message: string, fallbackText: string) => void;
};

/**
 * Controllable PDF extractor wrapper used by the harness.
 * Defaults to the universal serverless PDF.js adapter and supports world-command overrides for
 * deterministic failure, custom-extractor, fallback, and resource-limit scenarios (D27).
 */
export const createPdfExtractorMock = (fallback: PdfExtractor = serverlessPdfjsExtractor): PdfExtractorMock => {
  let mockedPages: readonly PdfExtractedPage[] | undefined;
  let mockedFallback: string | undefined;
  let nextFailure: { readonly kind: PdfExtractorFailureKind; readonly message: string } | undefined;
  let nextStructuredFailure: { readonly message: string; readonly fallbackText: string } | undefined;
  let pendingStructuredFallback: string | undefined;

  const extract: PdfExtractor = async (
    bytes: Uint8Array,
    budget: PdfCharacterBudget,
    mode: PdfExtractMode = 'structured',
  ): Promise<Result<PdfExtractedDocument, PdfExtractError>> => {
    const initial = budget.check();
    if (!initial.ok) return initial;

    if (mode === 'plain' && pendingStructuredFallback !== undefined) {
      const text = pendingStructuredFallback;
      pendingStructuredFallback = undefined;
      if (text.length > 0) {
        const step = budget.addPageChars(0, text.length);
        if (!step.ok) return step;
      }
      return ok({ pages: [], fallbackText: text });
    }

    if (nextFailure !== undefined) {
      const failure = nextFailure;
      nextFailure = undefined;
      return err({ kind: failure.kind, message: failure.message });
    }

    if (mode === 'structured' && nextStructuredFailure !== undefined) {
      const failure = nextStructuredFailure;
      nextStructuredFailure = undefined;
      pendingStructuredFallback = failure.fallbackText;
      return err({ kind: 'extract_failed', message: failure.message });
    }

    if (mode === 'plain' && mockedFallback !== undefined) {
      if (mockedFallback.length > 0) {
        const step = budget.addPageChars(0, mockedFallback.length);
        if (!step.ok) return step;
      }
      return ok({ pages: [], fallbackText: mockedFallback });
    }

    if (mockedPages !== undefined) {
      for (let pageIndex = 0; pageIndex < mockedPages.length; pageIndex++) {
        const page = mockedPages[pageIndex];
        if (page === undefined) continue;
        const charCount =
          page.words.length > 0 ? page.words.reduce((sum, word) => sum + word.text.length, 0) : page.plainText.length;
        if (charCount > 0) {
          const step = budget.addPageChars(pageIndex, charCount);
          if (!step.ok) return step;
        }
      }
      return ok({
        pages: mockedPages,
        ...(mockedFallback !== undefined ? { plainFallbackAvailable: true } : {}),
      });
    }

    return fallback(bytes, budget, mode);
  };

  return {
    extract,
    reset: () => {
      mockedPages = undefined;
      mockedFallback = undefined;
      nextFailure = undefined;
      nextStructuredFailure = undefined;
      pendingStructuredFallback = undefined;
    },
    mockPages: (pages) => {
      mockedPages = pages;
      mockedFallback = undefined;
    },
    mockFallback: (text) => {
      mockedFallback = text;
    },
    failNext: (kind, message) => {
      nextFailure = { kind, message };
    },
    failStructuredNext: (message, fallbackText) => {
      nextStructuredFailure = { message, fallbackText };
      pendingStructuredFallback = undefined;
    },
  };
};
