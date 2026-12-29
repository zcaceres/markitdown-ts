import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import type { Converter, ConverterFailure, ConverterInput } from './nouns.ts';

const PLAIN_TEXT_EXTENSIONS: readonly string[] = [
  '.cfg',
  '.conf',
  '.env',
  '.ini',
  '.json',
  '.jsonl',
  '.log',
  '.markdown',
  '.md',
  '.text',
  '.toml',
  '.txt',
  '.xml',
  '.yaml',
  '.yml',
];

const PLAIN_TEXT_MEDIA_TYPES: readonly string[] = [
  'application/json',
  'application/markdown',
  'application/xml',
  'text/*',
];

const PLAIN_TEXT_MEDIA_TYPE_PREFIXES: readonly string[] = [
  'text/',
  'application/json',
  'application/xml',
  'application/markdown',
];

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

/** Extract the normalized base media type before any `;` parameters. */
export const baseMediaType = (mediaType?: string): string | undefined => {
  const base = mediaType?.split(';')[0]?.trim().toLowerCase();
  return base === undefined || base === '' ? undefined : base;
};

const CHARSET_ALIASES: Readonly<Record<string, string>> = {
  cp932: 'windows-31j',
};

/** Decode raw bytes using the standard WHATWG TextDecoder (D1, D18). */
export const decodeBytes = (
  bytes: Uint8Array,
  charset?: string,
): Result<string, Extract<ConverterFailure, { readonly kind: 'invalid_input' }>> => {
  if (charset === undefined) {
    return ok(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
  }

  const label = CHARSET_ALIASES[charset.trim().toLowerCase()] ?? charset;

  try {
    const decoder = new TextDecoder(label, { fatal: false });
    return ok(decoder.decode(bytes));
  } catch {
    return err({
      kind: 'invalid_input',
      message: `unrecognized character encoding "${charset}"`,
    });
  }
};

const matchesPlainText = (input: ConverterInput): boolean => {
  if (input.streamInfo.charset !== undefined) return true;

  const extension = input.streamInfo.extension;
  if (extension !== undefined && PLAIN_TEXT_EXTENSIONS.includes(normalizeExtension(extension))) {
    return true;
  }

  const mediaType = input.streamInfo.mediaType?.trim().toLowerCase();
  if (mediaType !== undefined && PLAIN_TEXT_MEDIA_TYPE_PREFIXES.some((prefix) => mediaType.startsWith(prefix))) {
    return true;
  }

  return false;
};

/** Built-in Plain Text converter (D15, D18). */
export const plainTextConverter: Converter = {
  name: ConverterName('PlainText'),
  priority: 'generic',
  extensions: PLAIN_TEXT_EXTENSIONS,
  mediaTypes: PLAIN_TEXT_MEDIA_TYPES,
  match: matchesPlainText,
  convert: async (input) => {
    const decoded = decodeBytes(input.bytes, input.streamInfo.charset);
    if (!decoded.ok) return decoded;
    return ok({ markdown: decoded.value, warnings: [] });
  },
};
