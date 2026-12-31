import { csvConverter } from '../../conversion/csv.ts';
import { docxConverter } from '../../conversion/docx.ts';
import { epubConverter } from '../../conversion/epub.ts';
import { htmlConverter } from '../../conversion/html.ts';
import { ipynbConverter } from '../../conversion/ipynb.ts';
import type { ConverterRegistry } from '../../conversion/nouns.ts';
import { outlookMsgConverter } from '../../conversion/outlook-msg.ts';
import { createPdfConverter } from '../../conversion/pdf.ts';
import { plainTextConverter } from '../../conversion/plain-text.ts';
import type { PdfExtractor, ReadRegistry, SaveRegistry } from '../../conversion/ports.ts';
import { pptxConverter } from '../../conversion/pptx.ts';
import { rssConverter } from '../../conversion/rss.ts';
import { xlsConverter } from '../../conversion/xls.ts';
import { xlsxConverter } from '../../conversion/xlsx.ts';
import { serverlessPdfjsExtractor } from '../pdf/serverless-pdfjs.ts';

export type RegistryMock = {
  readonly read: ReadRegistry;
  readonly save: SaveRegistry;
};

/** Default built-in converter registry fixtures. */
export const createDefaultRegistry = (pdfExtractor: PdfExtractor = serverlessPdfjsExtractor): ConverterRegistry => ({
  converters: [
    createPdfConverter(pdfExtractor),
    docxConverter,
    pptxConverter,
    xlsxConverter,
    xlsConverter,
    epubConverter,
    outlookMsgConverter,
    csvConverter,
    htmlConverter,
    ipynbConverter,
    rssConverter,
    plainTextConverter,
  ],
});

/** In-memory converter registry store used by the harness; reset creates a fresh store. */
export const createRegistryMock = (initial: ConverterRegistry = createDefaultRegistry()): RegistryMock => {
  let current: ConverterRegistry = { converters: [...initial.converters] };
  return {
    read: () => current,
    save: (next) => {
      current = next;
    },
  };
};
