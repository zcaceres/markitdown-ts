import { getDocumentProxy } from 'unpdf';
import type {
  PdfCharacterBudget,
  PdfExtractError,
  PdfExtractedDocument,
  PdfExtractedPage,
  PdfExtractMode,
  PdfWord,
} from '../../conversion/nouns.ts';
import type { PdfExtractor } from '../../conversion/ports.ts';
import { err, ok, type Result } from '../../shared/types.ts';

type PdfJsTextItem = {
  readonly str: string;
  readonly width: number;
  readonly height: number;
  readonly transform: readonly number[];
  readonly hasEOL: boolean;
};

const isTextItem = (item: unknown): item is PdfJsTextItem => {
  if (typeof item !== 'object' || item === null) return false;
  if (!('str' in item) || typeof item.str !== 'string') return false;
  if (!('transform' in item) || !Array.isArray(item.transform) || item.transform.length < 6) return false;
  if (!('width' in item) || typeof item.width !== 'number') return false;
  if (!('height' in item) || typeof item.height !== 'number') return false;
  if (!('hasEOL' in item) || typeof item.hasEOL !== 'boolean') return false;
  return true;
};

const classifyPdfJsError = (error: unknown): PdfExtractError => {
  const name =
    typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string' ? error.name : '';
  const rawMessage = error instanceof Error ? error.message : String(error);

  if (name === 'PasswordException' || /password/i.test(rawMessage)) {
    return { kind: 'encrypted', message: 'password required' };
  }
  if (
    name === 'InvalidPDFException' ||
    name === 'MissingPDFException' ||
    name === 'FormatError' ||
    /invalid pdf|pdf header|xref|corrupt/i.test(rawMessage)
  ) {
    return { kind: 'corrupt', message: 'invalid PDF structure' };
  }
  return { kind: 'extract_failed', message: rawMessage || 'unknown PDF extraction error' };
};

type RawWordSpan = {
  text: string;
  x0: number;
  x1: number;
  top: number;
  bottom: number;
};

/**
 * Split a PDF.js text item into word spans preserving internal single spaces (matching pdfplumber's
 * keep_blank_chars=True behavior) while splitting on multi-space column gaps.
 */
const splitItemIntoSpans = (
  text: string,
  x0: number,
  width: number,
  top: number,
  bottom: number,
): readonly RawWordSpan[] => {
  if (text.trim() === '') return [];
  const totalChars = text.length;
  const charWidth = totalChars > 0 && width > 0 ? width / totalChars : 0;
  const spans: RawWordSpan[] = [];

  const segmentRegex = /\S+(?: \S+)*/g;
  for (const match of text.matchAll(segmentRegex)) {
    const token = match[0];
    const start = match.index ?? 0;
    const end = start + token.length;
    spans.push({
      text: token,
      x0: x0 + start * charWidth,
      x1: x0 + end * charWidth,
      top,
      bottom,
    });
  }
  return spans;
};

/**
 * Merge horizontally adjacent PDF.js spans on the same baseline within x_tolerance (3pt) and
 * y_tolerance (3pt), mirroring pdfplumber.extract_words(keep_blank_chars=True, x_tolerance=3, y_tolerance=3).
 */
const buildPageWords = (items: readonly PdfJsTextItem[], pageHeight: number): readonly PdfWord[] => {
  const rawSpans: RawWordSpan[] = [];

  for (const item of items) {
    if (item.str.trim() === '') continue;
    const tx = item.transform[4] ?? 0;
    const ty = item.transform[5] ?? 0;
    const itemHeight = Math.abs(item.height) || Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0) || 12;
    const top = pageHeight - ty - itemHeight;
    const bottom = pageHeight - ty;
    for (const span of splitItemIntoSpans(item.str, tx, item.width, top, bottom)) {
      rawSpans.push(span);
    }
  }

  if (rawSpans.length === 0) return [];

  // Sort strictly by (top, x0) for a deterministic strict weak ordering across V8 and JSC (D1, D28),
  // then band spans within 3pt of each band's anchor top and merge left-to-right within each band.
  rawSpans.sort((a, b) => a.top - b.top || a.x0 - b.x0);

  const bands: RawWordSpan[][] = [];
  let currentBand: RawWordSpan[] = [];
  let bandAnchorTop: number | undefined;

  for (const span of rawSpans) {
    if (bandAnchorTop === undefined || span.top - bandAnchorTop > 3) {
      if (currentBand.length > 0) {
        bands.push(currentBand);
      }
      currentBand = [span];
      bandAnchorTop = span.top;
    } else {
      currentBand.push(span);
    }
  }
  if (currentBand.length > 0) {
    bands.push(currentBand);
  }

  const merged: RawWordSpan[] = [];
  for (const band of bands) {
    band.sort((a, b) => a.x0 - b.x0 || a.top - b.top);
    const bandStart = merged.length;
    for (const span of band) {
      const prev = merged.length > bandStart ? merged[merged.length - 1] : undefined;
      if (prev !== undefined) {
        const gap = span.x0 - prev.x1;
        const fontHeight = Math.max(6, prev.bottom - prev.top);
        const mergeTolerance = Math.max(3, fontHeight * 0.45);
        if (gap >= -2 && gap <= mergeTolerance) {
          const needsSpace = gap > Math.max(1.5, fontHeight * 0.16);
          prev.text = needsSpace ? `${prev.text} ${span.text}` : `${prev.text}${span.text}`;
          prev.x1 = Math.max(prev.x1, span.x1);
          prev.top = Math.min(prev.top, span.top);
          prev.bottom = Math.max(prev.bottom, span.bottom);
          continue;
        }
      }
      merged.push({ ...span });
    }
  }

  return merged;
};

const extractPagePlainText = (items: readonly PdfJsTextItem[]): string => {
  const parts: string[] = [];
  let prevXEnd: number | undefined;
  let prevY: number | undefined;
  let prevFontHeight = 12;
  let prevHadEol = false;
  let prevEndsWithSpace = true;

  for (const item of items) {
    const str = item.str;
    const tx = item.transform[4] ?? 0;
    const ty = item.transform[5] ?? 0;
    const fontHeight =
      Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0) || Math.abs(item.height) || prevFontHeight || 12;

    if (str === '') {
      if (item.hasEOL && parts.length > 0 && !prevHadEol) {
        parts.push('\n');
        prevHadEol = true;
        prevEndsWithSpace = true;
      }
      continue;
    }

    if (prevY !== undefined) {
      const yDelta = Math.abs(ty - prevY);
      const lineThreshold = Math.max(2, Math.min(fontHeight, prevFontHeight) * 0.5);
      const paragraphThreshold = Math.max(fontHeight, prevFontHeight) * 1.6;

      if (yDelta > lineThreshold) {
        if (!prevHadEol) {
          parts.push(yDelta > paragraphThreshold ? '\n\n' : '\n');
        } else if (yDelta > paragraphThreshold && !parts[parts.length - 1]?.endsWith('\n\n')) {
          parts.push('\n');
        }
        prevEndsWithSpace = true;
      } else if (prevHadEol) {
        prevEndsWithSpace = true;
      } else if (prevXEnd !== undefined && !prevEndsWithSpace && !/^\s/.test(str)) {
        const xGap = tx - prevXEnd;
        const spaceThreshold = Math.max(1, fontHeight * 0.15);
        if (xGap > spaceThreshold) {
          parts.push(' ');
          prevEndsWithSpace = true;
        }
      }
    }

    parts.push(str);
    if (item.hasEOL) {
      parts.push('\n');
      prevHadEol = true;
      prevEndsWithSpace = true;
    } else {
      prevHadEol = false;
      prevEndsWithSpace = /\s$/.test(str);
    }

    prevXEnd = tx + Math.max(0, item.width);
    prevY = ty;
    prevFontHeight = fontHeight;
  }

  return parts.join('').trim();
};

/**
 * Default universal serverless PDF.js extractor (D1, D27, I1).
 * Operates strictly on Uint8Array with zero filesystem, subprocess, or worker-file I/O.
 */
export const serverlessPdfjsExtractor: PdfExtractor = async (
  bytes: Uint8Array,
  budget: PdfCharacterBudget,
  mode: PdfExtractMode = 'structured',
): Promise<Result<PdfExtractedDocument, PdfExtractError>> => {
  const initialCheck = budget.check();
  if (!initialCheck.ok) return initialCheck;

  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    // Copy caller bytes so PDF.js cannot detach or mutate the caller's Uint8Array buffer.
    pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  } catch (error) {
    const budgetCheck = budget.check();
    if (!budgetCheck.ok) return budgetCheck;
    return err(classifyPdfJsError(error));
  }

  const pages: PdfExtractedPage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const pageIndex = pageNumber - 1;
      const page = await pdf.getPage(pageNumber);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const textContent = await page.getTextContent({ includeMarkedContent: false });
        const textItems: PdfJsTextItem[] = [];

        for (const rawItem of textContent.items) {
          if (!isTextItem(rawItem)) continue;

          if (rawItem.str.length > 0) {
            const budgetStep = budget.addPageChars(pageIndex, rawItem.str.length);
            if (!budgetStep.ok) return budgetStep;
          }

          textItems.push(rawItem);
        }

        const plainText = extractPagePlainText(textItems);
        const words = mode === 'structured' ? buildPageWords(textItems, viewport.height) : [];
        pages.push({
          width: viewport.width,
          height: viewport.height,
          words,
          plainText,
        });
      } finally {
        page.cleanup();
      }
    }
  } catch (error) {
    const budgetCheck = budget.check();
    if (!budgetCheck.ok) return budgetCheck;
    return err(classifyPdfJsError(error));
  } finally {
    await pdf.cleanup();
  }

  const finalCheck = budget.check();
  if (!finalCheck.ok) return finalCheck;

  return ok({ pages, plainFallbackAvailable: false });
};
