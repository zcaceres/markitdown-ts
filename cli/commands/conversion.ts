import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ArchiveLimits,
  ConversionOptions,
  Converter,
  ConverterPriority,
  PdfLimits,
  SourceInput,
  StreamInfo,
} from '../../src/conversion/nouns.ts';
import { decodeBytes } from '../../src/conversion/plain-text.ts';
import { supportedFormats } from '../../src/conversion/queries.ts';
import { registerConverter, convert as runConvert } from '../../src/conversion/verbs.ts';
import { ConverterName, err, ok, type Result } from '../../src/shared/types.ts';
import type { Command } from '../command.ts';

const encoder = new TextEncoder();
const FIXTURES_DIR = join(process.cwd(), 'fixtures', 'upstream');

const unescapeText = (raw: string): string => {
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

const parseHex = (hex: string): Result<Uint8Array, string> => {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    return err(`invalid hex payload: "${hex}"`);
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return ok(bytes);
};

const parsePositiveIntFlag = (flag: string, raw: string): Result<number, string> => {
  if (!/^[1-9]\d*$/.test(raw)) {
    return err(`invalid value for ${flag}: "${raw}"`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return err(`invalid value for ${flag}: "${raw}"`);
  }
  return ok(value);
};

const parsePositiveNumberFlag = (flag: string, raw: string): Result<number, string> => {
  if (!/^\d+(?:\.\d+)?$/.test(raw)) {
    return err(`invalid value for ${flag}: "${raw}"`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return err(`invalid value for ${flag}: "${raw}"`);
  }
  return ok(value);
};

const parseRawNumberFlag = (flag: string, raw: string): Result<number, string> => {
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) {
    return err(`invalid value for ${flag}: "${raw}"`);
  }
  return ok(Number(raw));
};

const readFixtureBytes = (name: string): Result<Uint8Array, string> => {
  if (name.includes('/') || name.includes('\\') || name === '.' || name === '..' || name.includes('..')) {
    return err(`invalid fixture name: "${name}"`);
  }
  try {
    return ok(new Uint8Array(readFileSync(join(FIXTURES_DIR, name))));
  } catch {
    return err(`fixture not found: "${name}"`);
  }
};

const bytesToStream = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

type ParsedConvertCommand = {
  readonly input: SourceInput;
  readonly options: ConversionOptions;
};

const readStructuredValue = (flag: string, value: string | undefined): Result<string, string> => {
  if (value === undefined || value.trim() === '' || value.startsWith('--')) {
    return err(`missing value for ${flag}`);
  }
  return ok(value);
};

const parseConvertArgs = (args: readonly string[]): Result<ParsedConvertCommand, string> => {
  let extension: string | undefined;
  let mediaType: string | undefined;
  let charset: string | undefined;
  let asStream = false;
  let keepDataUris = false;
  let bytes: Uint8Array | undefined;
  let maxMemberBytes: number | undefined;
  let maxTotalBytes: number | undefined;
  let maxEntries: number | undefined;
  let maxCompressionRatio: number | undefined;
  let pdfMaxInputBytes: number | undefined;
  let pdfMaxCharsPerPage: number | undefined;
  let pdfMaxTotalChars: number | undefined;
  let pdfMaxOutputChars: number | undefined;
  const styleMap: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    switch (token) {
      case '--ext': {
        const parsed = readStructuredValue('--ext', args[++i]);
        if (!parsed.ok) return parsed;
        extension = parsed.value;
        break;
      }
      case '--media-type': {
        const parsed = readStructuredValue('--media-type', args[++i]);
        if (!parsed.ok) return parsed;
        mediaType = parsed.value;
        break;
      }
      case '--charset': {
        const parsed = readStructuredValue('--charset', args[++i]);
        if (!parsed.ok) return parsed;
        charset = parsed.value;
        break;
      }
      case '--stream':
        asStream = true;
        break;
      case '--keep-data-uris':
        keepDataUris = true;
        break;
      case '--style-map': {
        const raw = readStructuredValue('--style-map', args[++i]);
        if (!raw.ok) return raw;
        styleMap.push(unescapeText(raw.value));
        break;
      }
      case '--max-member-bytes': {
        const raw = readStructuredValue('--max-member-bytes', args[++i]);
        if (!raw.ok) return raw;
        const parsed = parsePositiveIntFlag('--max-member-bytes', raw.value);
        if (!parsed.ok) return parsed;
        maxMemberBytes = parsed.value;
        break;
      }
      case '--max-total-bytes': {
        const raw = readStructuredValue('--max-total-bytes', args[++i]);
        if (!raw.ok) return raw;
        const parsed = parsePositiveIntFlag('--max-total-bytes', raw.value);
        if (!parsed.ok) return parsed;
        maxTotalBytes = parsed.value;
        break;
      }
      case '--max-entries': {
        const raw = readStructuredValue('--max-entries', args[++i]);
        if (!raw.ok) return raw;
        const parsed = parsePositiveIntFlag('--max-entries', raw.value);
        if (!parsed.ok) return parsed;
        maxEntries = parsed.value;
        break;
      }
      case '--max-ratio': {
        const raw = readStructuredValue('--max-ratio', args[++i]);
        if (!raw.ok) return raw;
        const parsed = parsePositiveNumberFlag('--max-ratio', raw.value);
        if (!parsed.ok) return parsed;
        maxCompressionRatio = parsed.value;
        break;
      }
      case '--pdf-max-input-bytes': {
        const raw = readStructuredValue('--pdf-max-input-bytes', args[++i]);
        if (!raw.ok) return raw;
        const parsed = parseRawNumberFlag('--pdf-max-input-bytes', raw.value);
        if (!parsed.ok) return parsed;
        pdfMaxInputBytes = parsed.value;
        break;
      }
      case '--pdf-max-chars-per-page': {
        const raw = readStructuredValue('--pdf-max-chars-per-page', args[++i]);
        if (!raw.ok) return raw;
        const parsed = parseRawNumberFlag('--pdf-max-chars-per-page', raw.value);
        if (!parsed.ok) return parsed;
        pdfMaxCharsPerPage = parsed.value;
        break;
      }
      case '--pdf-max-total-chars': {
        const raw = readStructuredValue('--pdf-max-total-chars', args[++i]);
        if (!raw.ok) return raw;
        const parsed = parseRawNumberFlag('--pdf-max-total-chars', raw.value);
        if (!parsed.ok) return parsed;
        pdfMaxTotalChars = parsed.value;
        break;
      }
      case '--pdf-max-output-chars': {
        const raw = readStructuredValue('--pdf-max-output-chars', args[++i]);
        if (!raw.ok) return raw;
        const parsed = parseRawNumberFlag('--pdf-max-output-chars', raw.value);
        if (!parsed.ok) return parsed;
        pdfMaxOutputChars = parsed.value;
        break;
      }
      case '--text': {
        const value = args[++i];
        if (value === undefined) return err('missing value for --text');
        if (bytes !== undefined) return err('specify only one of --text, --hex, or --fixture');
        bytes = encoder.encode(unescapeText(value));
        break;
      }
      case '--hex': {
        const raw = readStructuredValue('--hex', args[++i]);
        if (!raw.ok) return raw;
        if (bytes !== undefined) return err('specify only one of --text, --hex, or --fixture');
        const parsed = parseHex(raw.value);
        if (!parsed.ok) return parsed;
        bytes = parsed.value;
        break;
      }
      case '--fixture': {
        const raw = readStructuredValue('--fixture', args[++i]);
        if (!raw.ok) return raw;
        if (bytes !== undefined) return err('specify only one of --text, --hex, or --fixture');
        const loaded = readFixtureBytes(raw.value);
        if (!loaded.ok) return loaded;
        bytes = loaded.value;
        break;
      }
      default:
        return err(`unknown argument: "${token ?? ''}"`);
    }
  }

  if (bytes === undefined) {
    return err('convert requires --text <escaped>, --hex <hex>, or --fixture <name>');
  }

  const streamInfo: StreamInfo = {
    ...(extension !== undefined ? { extension } : {}),
    ...(mediaType !== undefined ? { mediaType } : {}),
    ...(charset !== undefined ? { charset } : {}),
  };

  const archiveLimits: Partial<ArchiveLimits> = {
    ...(maxMemberBytes !== undefined ? { maxMemberBytes } : {}),
    ...(maxTotalBytes !== undefined ? { maxTotalBytes } : {}),
    ...(maxEntries !== undefined ? { maxEntries } : {}),
    ...(maxCompressionRatio !== undefined ? { maxCompressionRatio } : {}),
  };

  const pdfLimits: Partial<PdfLimits> = {
    ...(pdfMaxInputBytes !== undefined ? { maxInputBytes: pdfMaxInputBytes } : {}),
    ...(pdfMaxCharsPerPage !== undefined ? { maxCharsPerPage: pdfMaxCharsPerPage } : {}),
    ...(pdfMaxTotalChars !== undefined ? { maxTotalChars: pdfMaxTotalChars } : {}),
    ...(pdfMaxOutputChars !== undefined ? { maxOutputChars: pdfMaxOutputChars } : {}),
  };

  const options: ConversionOptions = {
    ...(keepDataUris ? { keepDataUris: true } : {}),
    ...(Object.keys(archiveLimits).length > 0 ? { archiveLimits } : {}),
    ...(Object.keys(pdfLimits).length > 0 ? { pdfLimits } : {}),
    ...(styleMap.length > 0 ? { styleMap } : {}),
  };

  if (asStream) {
    return ok({ input: { kind: 'stream', stream: bytesToStream(bytes), streamInfo }, options });
  }
  return ok({ input: { kind: 'bytes', bytes, streamInfo }, options });
};

export const supportedFormatsCommand: Command = {
  kind: 'domain',
  usage: 'supported-formats',
  summary: 'list derived extensions and media types handled by registered converters',
  run: async (args, world) => {
    if (args.length > 0) return err('usage: supported-formats');
    const formats = supportedFormats(world.registry.read());
    return ok([`extensions: ${formats.extensions.join(' ')}`, `media-types: ${formats.mediaTypes.join(' ')}`]);
  },
};

export const convertCommand: Command = {
  kind: 'domain',
  usage:
    'convert [--ext <ext>] [--media-type <media-type>] [--charset <charset>] [--stream] [--keep-data-uris] [--style-map <rule>...] [--max-member-bytes <n>] [--max-total-bytes <n>] [--max-entries <n>] [--max-ratio <n>] [--pdf-max-input-bytes <n>] [--pdf-max-chars-per-page <n>] [--pdf-max-total-chars <n>] [--pdf-max-output-chars <n>] (--text <escaped> | --hex <hex> | --fixture <name>)',
  summary: 'convert a byte or stream source input into normalized Markdown',
  run: async (args, world) => {
    const parsed = parseConvertArgs(args);
    if (!parsed.ok) return parsed;

    const result = await runConvert(world.registry.read(), parsed.value.input, parsed.value.options);
    if (!result.ok) {
      return err(`${result.error.kind}: ${result.error.message}`);
    }

    const lines: string[] = ['status: ok'];
    if (result.value.title !== undefined) {
      lines.push(`title: ${JSON.stringify(result.value.title)}`);
    }
    lines.push(`markdown: ${JSON.stringify(result.value.markdown)}`);
    for (const warning of result.value.warnings) {
      lines.push(`warning: ${warning.code}: ${warning.message}`);
    }
    return ok(lines);
  },
};

type CustomBehavior =
  | { readonly kind: 'template'; readonly template: string }
  | { readonly kind: 'conversion_failed'; readonly message: string }
  | { readonly kind: 'resource_limit_exceeded'; readonly message: string }
  | { readonly kind: 'enrichment_failed'; readonly message: string };

const normalizeDeclaredExtension = (ext: string): string | undefined => {
  const lower = ext.trim().toLowerCase();
  const body = lower.startsWith('.') ? lower.slice(1) : lower;
  if (body === '') return undefined;
  return `.${body}`;
};

const mediaTypeMatches = (declared: string, actual: string): boolean => {
  if (declared.endsWith('/*')) {
    return actual.startsWith(declared.slice(0, -1));
  }
  return actual === declared;
};

const parseRegisterConverterArgs = (args: readonly string[]): Result<Converter, string> => {
  const name = args[0];
  if (name === undefined || name.startsWith('--') || name.trim() === '') {
    return err('register-converter requires a converter name');
  }

  let priority: ConverterPriority | undefined;
  const extensions: string[] = [];
  const mediaTypes: string[] = [];
  let behavior: CustomBehavior | undefined;

  for (let i = 1; i < args.length; i++) {
    const token = args[i];
    switch (token) {
      case '--priority': {
        const value = args[++i];
        if (value !== 'specific' && value !== 'generic') {
          return err(`invalid --priority "${value ?? ''}" (expected specific or generic)`);
        }
        priority = value;
        break;
      }
      case '--ext': {
        const raw = readStructuredValue('--ext', args[++i]);
        if (!raw.ok) return raw;
        const normalized = normalizeDeclaredExtension(raw.value);
        if (normalized === undefined) return err(`invalid value for --ext: "${raw.value}"`);
        extensions.push(normalized);
        break;
      }
      case '--media-type': {
        const raw = readStructuredValue('--media-type', args[++i]);
        if (!raw.ok) return raw;
        mediaTypes.push(raw.value.trim().toLowerCase());
        break;
      }
      case '--template': {
        const value = args[++i];
        if (value === undefined) return err('missing value for --template');
        if (behavior !== undefined)
          return err('specify only one of --template, --fail, --fail-limit, --fail-enrichment');
        behavior = { kind: 'template', template: unescapeText(value) };
        break;
      }
      case '--fail': {
        const value = args[++i];
        if (value === undefined) return err('missing value for --fail');
        if (behavior !== undefined)
          return err('specify only one of --template, --fail, --fail-limit, --fail-enrichment');
        behavior = { kind: 'conversion_failed', message: unescapeText(value) };
        break;
      }
      case '--fail-limit': {
        const value = args[++i];
        if (value === undefined) return err('missing value for --fail-limit');
        if (behavior !== undefined)
          return err('specify only one of --template, --fail, --fail-limit, --fail-enrichment');
        behavior = { kind: 'resource_limit_exceeded', message: unescapeText(value) };
        break;
      }
      case '--fail-enrichment': {
        const value = args[++i];
        if (value === undefined) return err('missing value for --fail-enrichment');
        if (behavior !== undefined)
          return err('specify only one of --template, --fail, --fail-limit, --fail-enrichment');
        behavior = { kind: 'enrichment_failed', message: unescapeText(value) };
        break;
      }
      default:
        return err(`unknown argument: "${token ?? ''}"`);
    }
  }

  if (priority === undefined) return err('register-converter requires --priority <specific|generic>');
  if (extensions.length === 0 && mediaTypes.length === 0) {
    return err('register-converter requires at least one --ext or --media-type');
  }
  if (behavior === undefined) {
    return err('register-converter requires one of --template, --fail, --fail-limit, or --fail-enrichment');
  }

  const activeBehavior = behavior;
  return ok({
    name: ConverterName(name),
    priority,
    extensions,
    mediaTypes,
    match: (input) => {
      const ext = input.streamInfo.extension;
      if (ext !== undefined && extensions.includes(ext)) return true;
      const mediaType = input.streamInfo.mediaType;
      if (mediaType !== undefined && mediaTypes.some((declared) => mediaTypeMatches(declared, mediaType))) return true;
      return false;
    },
    convert: async (input) => {
      switch (activeBehavior.kind) {
        case 'template': {
          const decoded = decodeBytes(input.bytes, input.streamInfo.charset);
          if (!decoded.ok) return decoded;
          return ok({
            markdown: activeBehavior.template.replaceAll('{{text}}', decoded.value),
            warnings: [],
          });
        }
        case 'conversion_failed':
          return err({ kind: 'conversion_failed', message: activeBehavior.message });
        case 'resource_limit_exceeded':
          return err({ kind: 'resource_limit_exceeded', message: activeBehavior.message });
        case 'enrichment_failed':
          return err({ kind: 'enrichment_failed', message: activeBehavior.message });
        default:
          return activeBehavior satisfies never;
      }
    },
  });
};

export const registerConverterCommand: Command = {
  kind: 'domain',
  usage:
    'register-converter <name> --priority <specific|generic> [--ext <ext>...] [--media-type <media-type>...] (--template <escaped> | --fail <escaped> | --fail-limit <escaped> | --fail-enrichment <escaped>)',
  summary: 'register a custom converter in the active converter registry',
  run: async (args, world) => {
    const parsed = parseRegisterConverterArgs(args);
    if (!parsed.ok) return parsed;

    const updated = registerConverter(world.registry.read(), parsed.value);
    if (!updated.ok) {
      return err(`${updated.error.kind}: ${updated.error.message}`);
    }

    world.registry.save(updated.value);
    return ok([`registered: ${parsed.value.name} (${parsed.value.priority})`]);
  },
};
