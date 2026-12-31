import { z } from 'zod';
import type { PdfExtractedPage } from '../../src/conversion/nouns.ts';
import type { PdfExtractorFailureKind } from '../../src/integrations/pdf/mock.ts';
import { err, ok } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const unescapeToken = (raw: string): string => {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      switch (next) {
        case 'n':
          out += '\n';
          i++;
          continue;
        case 'r':
          out += '\r';
          i++;
          continue;
        case 't':
          out += '\t';
          i++;
          continue;
        case 's':
          out += ' ';
          i++;
          continue;
        case '\\':
          out += '\\';
          i++;
          continue;
        default:
          break;
      }
    }
    if (ch !== undefined) out += ch;
  }
  return out;
};

const MockWordSchema = z.object({
  text: z.string(),
  x0: z.number(),
  x1: z.number(),
  top: z.number(),
  bottom: z.number(),
});

const MockPageSchema = z.object({
  width: z.number().optional(),
  height: z.number().optional(),
  words: z.array(MockWordSchema).optional(),
  plainText: z.string(),
});

const MockPagesSchema = z.array(MockPageSchema);

const isFailureKind = (value: string): value is PdfExtractorFailureKind =>
  value === 'corrupt' || value === 'encrypted' || value === 'extract_failed';

export const pdfExtractorCommand: Command = {
  kind: 'world',
  usage:
    'pdf-extractor <reset | mock-pages <json> | mock-fallback <text> | fail-next <corrupt|encrypted|extract_failed> <message> | fail-structured-next <message> <fallback-text>>',
  summary: 'control the harness PDF extractor mock for deterministic extraction, fallback, and failure scenarios',
  run: async (args, world) => {
    const subcommand = args[0];
    switch (subcommand) {
      case 'reset':
        if (args.length !== 1) return err('usage: pdf-extractor reset');
        world.pdfExtractor.reset();
        return ok(['pdf-extractor: default']);

      case 'mock-pages': {
        const rawJson = args[1];
        if (rawJson === undefined || args.length !== 2) {
          return err('usage: pdf-extractor mock-pages <json>');
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(unescapeToken(rawJson));
        } catch (cause) {
          const detail = cause instanceof Error ? cause.message : String(cause);
          return err(`invalid mock-pages JSON: ${detail}`);
        }
        const validated = MockPagesSchema.safeParse(parsedJson);
        if (!validated.success) {
          return err(`invalid mock-pages payload: ${validated.error.issues.map((i) => i.message).join('; ')}`);
        }
        const pages: PdfExtractedPage[] = validated.data.map((page) => ({
          width: page.width ?? 612,
          height: page.height ?? 792,
          words: page.words ?? [],
          plainText: page.plainText,
        }));
        world.pdfExtractor.mockPages(pages);
        return ok([`pdf-extractor: mocked (${pages.length} ${pages.length === 1 ? 'page' : 'pages'})`]);
      }

      case 'mock-fallback': {
        const rawText = args[1];
        if (rawText === undefined || args.length !== 2) {
          return err('usage: pdf-extractor mock-fallback <text>');
        }
        world.pdfExtractor.mockFallback(unescapeToken(rawText));
        return ok(['pdf-extractor: fallback set']);
      }

      case 'fail-next': {
        const rawKind = args[1];
        const rawMessage = args[2];
        if (rawKind === undefined || rawMessage === undefined || args.length !== 3) {
          return err('usage: pdf-extractor fail-next <corrupt|encrypted|extract_failed> <message>');
        }
        if (!isFailureKind(rawKind)) {
          return err(`invalid pdf-extractor failure kind: "${rawKind}"`);
        }
        world.pdfExtractor.failNext(rawKind, unescapeToken(rawMessage));
        return ok([`pdf-extractor: will fail next call (${rawKind})`]);
      }

      case 'fail-structured-next': {
        const rawMessage = args[1];
        const rawFallback = args[2];
        if (rawMessage === undefined || rawFallback === undefined || args.length !== 3) {
          return err('usage: pdf-extractor fail-structured-next <message> <fallback-text>');
        }
        world.pdfExtractor.failStructuredNext(unescapeToken(rawMessage), unescapeToken(rawFallback));
        return ok(['pdf-extractor: will fail next structured call']);
      }

      default:
        return err(
          'usage: pdf-extractor <reset | mock-pages <json> | mock-fallback <text> | fail-next <kind> <message> | fail-structured-next <message> <fallback-text>>',
        );
    }
  },
};
