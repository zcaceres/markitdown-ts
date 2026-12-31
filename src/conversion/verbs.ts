import { err, ok, type Result } from '../shared/types.ts';
import type {
  ConversionError,
  ConversionOptions,
  ConversionResult,
  Converter,
  ConverterRegistry,
  FailedAttempt,
  PdfLimits,
  SourceInput,
  StreamInfo,
} from './nouns.ts';
import { hasPdfHeader, hasZipSignature, isPdfStreamInfoHint, resolvePdfLimits } from './pdf.ts';
import { sniffMagicBytes } from './sniff.ts';

const EXTENSION_TO_MEDIA_TYPE: Readonly<Record<string, string>> = {
  '.atom': 'application/atom+xml',
  '.cfg': 'text/plain',
  '.conf': 'text/plain',
  '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.env': 'text/plain',
  '.epub': 'application/epub+zip',
  '.gif': 'image/gif',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.ini': 'text/plain',
  '.ipynb': 'application/x-ipynb+json',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.jsonl': 'application/jsonl',
  '.log': 'text/plain',
  '.markdown': 'text/markdown',
  '.md': 'text/markdown',
  '.mp3': 'audio/mpeg',
  '.msg': 'application/vnd.ms-outlook',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.rss': 'application/rss+xml',
  '.text': 'text/plain',
  '.toml': 'text/plain',
  '.txt': 'text/plain',
  '.wav': 'audio/wav',
  '.webp': 'image/webp',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.zip': 'application/zip',
};

const MEDIA_TYPE_TO_EXTENSION: Readonly<Record<string, string>> = {
  'application/atom': '.atom',
  'application/atom+xml': '.atom',
  'application/csv': '.csv',
  'application/epub': '.epub',
  'application/epub+zip': '.epub',
  'application/excel': '.xls',
  'application/json': '.json',
  'application/jsonl': '.jsonl',
  'application/markdown': '.md',
  'application/pdf': '.pdf',
  'application/rss': '.rss',
  'application/rss+xml': '.rss',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.ms-outlook': '.msg',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/x-epub+zip': '.epub',
  'application/x-ipynb+json': '.ipynb',
  'application/x-pdf': '.pdf',
  'application/xhtml+xml': '.html',
  'application/xml': '.xml',
  'application/zip': '.zip',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'image/gif': '.gif',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'text/csv': '.csv',
  'text/html': '.html',
  'text/markdown': '.md',
  'text/plain': '.txt',
  'text/xml': '.xml',
  'text/yaml': '.yaml',
};

const normalizeExtension = (extension: string): string | undefined => {
  const lower = extension.trim().toLowerCase();
  const body = lower.startsWith('.') ? lower.slice(1) : lower;
  if (body === '') return undefined;
  return `.${body}`;
};

const normalizeMediaType = (mediaType: string): string | undefined => {
  const base = (mediaType.split(';')[0] ?? '').trim().toLowerCase();
  return base === '' ? undefined : base;
};

const extractMediaTypeCharset = (mediaType: string): string | undefined => {
  const params = mediaType.split(';').slice(1);
  for (const param of params) {
    const eqIndex = param.indexOf('=');
    if (eqIndex === -1) continue;
    const key = param.slice(0, eqIndex).trim().toLowerCase();
    if (key !== 'charset') continue;
    let value = param.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1).trim();
    }
    return value === '' ? undefined : value;
  }
  return undefined;
};

const enrichStreamInfo = (base: StreamInfo): StreamInfo => {
  const extension = base.extension !== undefined ? normalizeExtension(base.extension) : undefined;
  const mediaType = base.mediaType !== undefined ? normalizeMediaType(base.mediaType) : undefined;
  const charset =
    base.charset !== undefined
      ? base.charset
      : base.mediaType !== undefined
        ? extractMediaTypeCharset(base.mediaType)
        : undefined;

  const derivedMediaType = mediaType ?? (extension !== undefined ? EXTENSION_TO_MEDIA_TYPE[extension] : undefined);
  const derivedExt = extension ?? (mediaType !== undefined ? MEDIA_TYPE_TO_EXTENSION[mediaType] : undefined);

  const { extension: _ignoredExt, mediaType: _ignoredMediaType, charset: _ignoredCharset, ...rest } = base;
  return {
    ...rest,
    ...(derivedMediaType !== undefined ? { mediaType: derivedMediaType } : {}),
    ...(derivedExt !== undefined ? { extension: derivedExt } : {}),
    ...(charset !== undefined ? { charset } : {}),
  };
};

const guessKey = (info: StreamInfo): string =>
  `${info.extension ?? ''}\0${info.mediaType ?? ''}\0${info.charset ?? ''}`;

const resolveStreamInfoGuesses = (bytes: Uint8Array, base: StreamInfo): readonly StreamInfo[] => {
  const hintGuess = enrichStreamInfo(base);
  const detected = sniffMagicBytes(bytes);
  const guesses: StreamInfo[] = [];

  if (detected !== undefined) {
    const mediaTypeCompatible = hintGuess.mediaType === undefined || hintGuess.mediaType === detected.mediaType;
    const extCompatible =
      hintGuess.extension === undefined ||
      hintGuess.extension === detected.extension ||
      (hintGuess.mediaType === detected.mediaType &&
        EXTENSION_TO_MEDIA_TYPE[hintGuess.extension] === detected.mediaType);

    if (mediaTypeCompatible && extCompatible) {
      guesses.push({
        ...hintGuess,
        mediaType: hintGuess.mediaType ?? detected.mediaType,
        extension: hintGuess.extension ?? detected.extension,
      });
    } else {
      const { extension: _ignoredExt, mediaType: _ignoredMediaType, charset: _ignoredCharset, ...rest } = hintGuess;
      guesses.push(hintGuess);
      guesses.push({
        ...rest,
        extension: detected.extension,
        mediaType: detected.mediaType,
      });
    }
  } else {
    guesses.push(hintGuess);
  }

  const seen = new Set(guesses.map(guessKey));
  const bare: StreamInfo = {};
  if (!seen.has(guessKey(bare))) {
    guesses.push(bare);
  }
  return guesses;
};

const readStreamBytes = async (
  stream: ReadableStream<Uint8Array>,
  streamInfo: StreamInfo,
  pdfLimits: PdfLimits,
): Promise<Result<Uint8Array, ConversionError>> => {
  if (stream.locked) {
    return err({
      kind: 'invalid_input',
      message: 'source stream is already locked',
    });
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  const prefix = new Uint8Array(8);
  let prefixLen = 0;
  let totalLength = 0;
  const pdfHinted = isPdfStreamInfoHint(enrichStreamInfo(streamInfo));

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;

      if (prefixLen < prefix.byteLength && value.byteLength > 0) {
        const take = Math.min(prefix.byteLength - prefixLen, value.byteLength);
        prefix.set(value.subarray(0, take), prefixLen);
        prefixLen += take;
      }

      totalLength += value.byteLength;
      const excludedZip = prefixLen >= 4 && hasZipSignature(prefix.subarray(0, 4));
      const recognizedPdfHeader = !excludedZip && prefixLen >= 5 && hasPdfHeader(prefix.subarray(0, 5));

      if (
        totalLength > pdfLimits.maxInputBytes &&
        !excludedZip &&
        (recognizedPdfHeader || (pdfHinted && prefixLen >= 4))
      ) {
        await reader.cancel().catch(() => {});
        return err({
          kind: 'resource_limit_exceeded',
          message: `PDF input exceeds maxInputBytes limit (${pdfLimits.maxInputBytes} bytes)`,
        });
      }

      chunks.push(value);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return err({
      kind: 'io_failure',
      message: `failed to read source stream: ${detail}`,
    });
  } finally {
    reader.releaseLock();
  }

  const excludedZip = prefixLen >= 4 && hasZipSignature(prefix.subarray(0, 4));
  const recognizedPdfHeader = !excludedZip && prefixLen >= 5 && hasPdfHeader(prefix.subarray(0, 5));
  if (totalLength > pdfLimits.maxInputBytes && !excludedZip && (recognizedPdfHeader || pdfHinted)) {
    return err({
      kind: 'resource_limit_exceeded',
      message: `PDF input exceeds maxInputBytes limit (${pdfLimits.maxInputBytes} bytes)`,
    });
  }

  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return ok(combined);
};

const resolveBytes = async (input: SourceInput, pdfLimits: PdfLimits): Promise<Result<Uint8Array, ConversionError>> => {
  switch (input.kind) {
    case 'bytes':
      return ok(input.bytes);
    case 'stream':
      return readStreamBytes(input.stream, input.streamInfo ?? {}, pdfLimits);
    default:
      return input satisfies never;
  }
};

const normalizeMarkdown = (markdown: string): string =>
  markdown
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');

const priorityRank = (converter: Converter): number => {
  switch (converter.priority) {
    case 'specific':
      return 0;
    case 'generic':
      return 1;
    default:
      return converter.priority satisfies never;
  }
};

const orderedConverters = (registry: ConverterRegistry): readonly Converter[] =>
  [...registry.converters].sort((a, b) => priorityRank(a) - priorityRank(b));

/** Register a custom converter ahead of existing converters in the same priority tier (D4, D8). */
export const registerConverter = (
  registry: ConverterRegistry,
  converter: Converter,
): Result<ConverterRegistry, ConversionError> => {
  if (converter.name.trim() === '') {
    return err({
      kind: 'invalid_input',
      message: 'converter name must not be empty',
    });
  }

  return ok({
    converters: [converter, ...registry.converters],
  });
};

/** Convert a byte or stream Source Input into a normalized Conversion Result (D4, D5, D8, D10, D21, D29, I1, I2, I5). */
export const convert = async (
  registry: ConverterRegistry,
  input: SourceInput,
  options: ConversionOptions = {},
): Promise<Result<ConversionResult, ConversionError>> => {
  const resolvedPdfLimits = resolvePdfLimits(options.pdfLimits);
  if (!resolvedPdfLimits.ok) return err(resolvedPdfLimits.error);

  const resolvedBytes = await resolveBytes(input, resolvedPdfLimits.value);
  if (!resolvedBytes.ok) return resolvedBytes;

  const bytes = resolvedBytes.value;
  const guesses = resolveStreamInfoGuesses(bytes, input.streamInfo ?? {});
  const sorted = orderedConverters(registry);
  const attempts: FailedAttempt[] = [];
  const attemptedConverters = new Set<Converter>();

  for (const streamInfo of guesses) {
    for (const converter of sorted) {
      if (attemptedConverters.has(converter)) continue;

      const converterInput = { bytes, streamInfo, options };
      let matched = false;
      try {
        matched = converter.match(converterInput);
      } catch {
        continue;
      }
      if (!matched) continue;

      attemptedConverters.add(converter);
      let outcome: Awaited<ReturnType<Converter['convert']>>;
      try {
        outcome = await converter.convert(converterInput);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        attempts.push({ converterName: converter.name, message });
        continue;
      }

      if (outcome.ok) {
        return ok({
          ...outcome.value,
          markdown: normalizeMarkdown(outcome.value.markdown),
        });
      }

      switch (outcome.error.kind) {
        case 'invalid_input':
        case 'resource_limit_exceeded':
        case 'enrichment_failed':
          return err(outcome.error);
        case 'conversion_failed':
          attempts.push({
            converterName: converter.name,
            message: outcome.error.message,
          });
          if (outcome.error.stopFallback) {
            const details = attempts.map((attempt) => `${attempt.converterName}: ${attempt.message}`).join('; ');
            return err({
              kind: 'conversion_failed',
              message: `conversion failed (${details})`,
              attempts,
            });
          }
          break;
        default:
          return outcome.error satisfies never;
      }
    }
  }

  if (attempts.length > 0) {
    const details = attempts.map((attempt) => `${attempt.converterName}: ${attempt.message}`).join('; ');
    return err({
      kind: 'conversion_failed',
      message: `conversion failed (${details})`,
      attempts,
    });
  }

  return err({
    kind: 'unsupported_format',
    message: 'no converter matched the source input',
  });
};
