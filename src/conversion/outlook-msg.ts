import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import type { ConversionResult, Converter, ConverterFailure, ConverterInput } from './nouns.ts';
import { type Ole2Container, openOle2 } from './ole2.ts';
import { baseMediaType } from './plain-text.ts';

const MSG_EXTENSIONS: readonly string[] = ['.msg'];
const MSG_MEDIA_TYPES: readonly string[] = ['application/vnd.ms-outlook'];

const PROPERTIES_STREAM = '__properties_version1.0';
const PROPERTIES_HEADER_SIZE = 32;
const PROPERTY_ENTRY_SIZE = 16;
const PT_LONG = 0x0003;

const PR_MESSAGE_CODEPAGE = 0x3ffd; // PidTagMessageCodepage
const PR_INTERNET_CPID = 0x3fde; // PidTagInternetCodepage

const TAG_SENDER_EMAIL = '0C1F'; // PR_SENDER_EMAIL_ADDRESS
const TAG_DISPLAY_TO = '0E04'; // PR_DISPLAY_TO
const TAG_SUBJECT = '0037'; // PR_SUBJECT
const TAG_BODY = '1000'; // PR_BODY

const ISO_2022_JP_EXT_SENTINEL = 'iso-2022-jp-ext';
const STRICT_ASCII_SENTINEL = 'strict-ascii';

/**
 * Map Windows codepage identifiers (CPID) to WHATWG TextDecoder labels or internal handlers (D18, D25).
 * Mirrors upstream microsoft/markitdown v0.1.10 CODEPAGE_CODECS plus standard single-byte/CJK pages.
 */
const CODEPAGE_LABELS: Readonly<Record<number, string>> = {
  708: 'iso-8859-6',
  874: 'windows-874',
  932: 'windows-31j',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1200: 'utf-16le',
  1201: 'utf-16be',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
  10000: 'macintosh',
  10007: 'x-mac-cyrillic',
  20127: STRICT_ASCII_SENTINEL,
  20866: 'koi8-r',
  21866: 'koi8-u',
  28591: 'iso-8859-1',
  28592: 'iso-8859-2',
  28593: 'iso-8859-3',
  28594: 'iso-8859-4',
  28595: 'iso-8859-5',
  28596: 'iso-8859-6',
  28597: 'iso-8859-7',
  28598: 'iso-8859-8',
  28599: 'windows-1254',
  28603: 'iso-8859-13',
  28605: 'iso-8859-15',
  50220: 'iso-2022-jp',
  50221: ISO_2022_JP_EXT_SENTINEL,
  50222: ISO_2022_JP_EXT_SENTINEL,
  51932: 'euc-jp',
  51936: 'gbk',
  51949: 'euc-kr',
  54936: 'gb18030',
  65001: 'utf-8',
};

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const msgInvalid = (reason: string): ConverterFailure => ({
  kind: 'conversion_failed',
  message: `invalid MSG: ${reason}`,
  stopFallback: true,
});

const stripTrailingNullBytes = (data: Uint8Array): Uint8Array => {
  let end = data.byteLength;
  while (end > 0 && data[end - 1] === 0x00) {
    end -= 1;
  }
  return end === data.byteLength ? data : data.subarray(0, end);
};

const stripTrailingNullChars = (text: string): string => {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0) {
    end -= 1;
  }
  return end === text.length ? text : text.slice(0, end);
};

/** Parse fixed-width PT_LONG (0x0003) entries from the top-level __properties_version1.0 stream (D25). */
const parseLongProperties = (data: Uint8Array): Map<number, number> => {
  const props = new Map<number, number>();
  let offset = PROPERTIES_HEADER_SIZE;
  while (offset + PROPERTY_ENTRY_SIZE <= data.byteLength) {
    const dv = new DataView(data.buffer, data.byteOffset + offset, 12);
    const tag = dv.getUint32(0, true);
    const value = dv.getUint32(8, true);
    if ((tag & 0xffff) === PT_LONG) {
      props.set(tag >>> 16, value);
    }
    offset += PROPERTY_ENTRY_SIZE;
  }
  return props;
};

/**
 * Resolve a Windows codepage identifier to a decoding label supported by the current host runtime.
 * Returns undefined when the codepage is absent, unknown, or unsupported by host TextDecoder (D18, D25).
 */
const resolveCodepageLabel = (codepage: number | undefined): string | undefined => {
  if (codepage === undefined || codepage === 0) return undefined;
  const mapped = CODEPAGE_LABELS[codepage];
  if (mapped === undefined) return undefined;
  if (mapped === STRICT_ASCII_SENTINEL) return STRICT_ASCII_SENTINEL;
  const probeLabel = mapped === ISO_2022_JP_EXT_SENTINEL ? 'iso-2022-jp' : mapped;
  try {
    new TextDecoder(probeLabel, { fatal: true });
    return mapped;
  } catch {
    return undefined;
  }
};

/**
 * Normalize ISO-2022-JP (CP 50221 / 50222) SO (0x0E) / SI (0x0F) halfwidth-Katakana shifts
 * into standard ESC ( I and prior-designation escape sequences before WHATWG iso-2022-jp decoding.
 */
const normalizeIso2022JpSoSi = (data: Uint8Array): Uint8Array => {
  const out: number[] = [];
  let mode: readonly number[] = [0x1b, 0x28, 0x42]; // ESC ( B (ASCII)
  let i = 0;

  while (i < data.byteLength) {
    const b = data[i] ?? 0;
    if (b === 0x0e) {
      // SO: temporarily designate JIS X 0201 halfwidth Katakana (ESC ( I)
      out.push(0x1b, 0x28, 0x49);
      i += 1;
      continue;
    }
    if (b === 0x0f) {
      // SI: restore the designation active before SO
      for (const m of mode) out.push(m);
      i += 1;
      continue;
    }
    if (b === 0x1b && i + 2 < data.byteLength) {
      const b1 = data[i + 1] ?? 0;
      const b2 = data[i + 2] ?? 0;
      if (b1 === 0x28 && (b2 === 0x42 || b2 === 0x4a || b2 === 0x49)) {
        // ESC ( B | ESC ( J | ESC ( I
        mode = [0x1b, b1, b2];
        out.push(0x1b, b1, b2);
        i += 3;
        continue;
      }
      if (b1 === 0x24 && (b2 === 0x40 || b2 === 0x42)) {
        // ESC $ @ | ESC $ B
        mode = [0x1b, b1, b2];
        out.push(0x1b, b1, b2);
        i += 3;
        continue;
      }
      if (b1 === 0x24 && b2 === 0x28 && i + 3 < data.byteLength && data[i + 3] === 0x44) {
        // ESC $ ( D
        mode = [0x1b, 0x24, 0x28, 0x44];
        out.push(0x1b, 0x24, 0x28, 0x44);
        i += 4;
        continue;
      }
    }
    out.push(b);
    i += 1;
  }

  return Uint8Array.from(out);
};

const tryDecodeWithLabel = (data: Uint8Array, label: string): string | undefined => {
  if (label === STRICT_ASCII_SENTINEL) {
    for (let i = 0; i < data.byteLength; i++) {
      if ((data[i] ?? 0) >= 0x80) return undefined;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  }
  if (label === ISO_2022_JP_EXT_SENTINEL) {
    try {
      const normalized = normalizeIso2022JpSoSi(data);
      return new TextDecoder('iso-2022-jp', { fatal: true }).decode(normalized);
    } catch {
      return undefined;
    }
  }
  try {
    return new TextDecoder(label, { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
};

const decodeUnicodeStream = (data: Uint8Array): string | undefined => {
  if (data.byteLength === 0) return undefined;
  try {
    const decoded = stripTrailingNullChars(new TextDecoder('utf-16le', { fatal: true }).decode(data)).trim();
    return decoded === '' ? undefined : decoded;
  } catch {
    // Fall back to strict UTF-8, then lossy UTF-8 (mirrors upstream _get_stream_data).
  }
  try {
    const decoded = stripTrailingNullChars(new TextDecoder('utf-8', { fatal: true }).decode(data)).trim();
    return decoded === '' ? undefined : decoded;
  } catch {
    const decoded = stripTrailingNullChars(new TextDecoder('utf-8', { fatal: false }).decode(data)).trim();
    return decoded === '' ? undefined : decoded;
  }
};

const isUtf16Label = (label: string): boolean => label === 'utf-16le' || label === 'utf-16be';

const decodeAnsiStream = (data: Uint8Array, encodingLabel: string | undefined): string | undefined => {
  if (data.byteLength === 0) return undefined;

  if (encodingLabel !== undefined && isUtf16Label(encodingLabel)) {
    const decoded = tryDecodeWithLabel(data, encodingLabel);
    if (decoded !== undefined) {
      const cleaned = stripTrailingNullChars(decoded).trim();
      return cleaned === '' ? undefined : cleaned;
    }
  }

  const trimmed = stripTrailingNullBytes(data);
  if (trimmed.byteLength === 0) return undefined;

  if (encodingLabel !== undefined && !isUtf16Label(encodingLabel)) {
    const decoded = tryDecodeWithLabel(trimmed, encodingLabel);
    if (decoded !== undefined) {
      const cleaned = stripTrailingNullChars(decoded).trim();
      return cleaned === '' ? undefined : cleaned;
    }
  }

  // Fallback when codepage is missing, unsupported by host ICU, or contradicted by bytes:
  // try strict UTF-8 first, then Windows-1252 (D25).
  try {
    const utf8 = stripTrailingNullChars(new TextDecoder('utf-8', { fatal: true }).decode(trimmed)).trim();
    return utf8 === '' ? undefined : utf8;
  } catch {
    const cp1252 = stripTrailingNullChars(new TextDecoder('windows-1252', { fatal: false }).decode(trimmed)).trim();
    return cp1252 === '' ? undefined : cp1252;
  }
};

const readStringProperty = (
  ole: Ole2Container,
  propertyTag: string,
  encodingLabel: string | undefined,
): Result<string | undefined, ConverterFailure> => {
  const unicodeRes = ole.readStreamCaseInsensitive(`__substg1.0_${propertyTag}001F`);
  if (!unicodeRes.ok) {
    return err(msgInvalid(unicodeRes.error));
  }
  if (unicodeRes.value !== undefined) {
    const unicodeText = decodeUnicodeStream(unicodeRes.value);
    if (unicodeText !== undefined) return ok(unicodeText);
  }

  const ansiRes = ole.readStreamCaseInsensitive(`__substg1.0_${propertyTag}001E`);
  if (!ansiRes.ok) {
    return err(msgInvalid(ansiRes.error));
  }
  if (ansiRes.value !== undefined) {
    return ok(decodeAnsiStream(ansiRes.value, encodingLabel));
  }

  return ok(undefined);
};

/** Built-in pure universal Outlook MSG converter over OLE2/CFB (OD-1, OD-2, OD-16, OD-18, D1, D18, D19, D25, I1, I5). */
export const outlookMsgConverter: Converter = {
  name: ConverterName('OutlookMSG'),
  priority: 'specific',
  extensions: MSG_EXTENSIONS,
  mediaTypes: MSG_MEDIA_TYPES,
  match: (input: ConverterInput): boolean => {
    const ext = input.streamInfo.extension;
    if (ext !== undefined && MSG_EXTENSIONS.includes(normalizeExtension(ext))) {
      return true;
    }
    const mediaType = baseMediaType(input.streamInfo.mediaType);
    return mediaType !== undefined && MSG_MEDIA_TYPES.includes(mediaType);
  },
  convert: async (input: ConverterInput): Promise<Result<ConversionResult, ConverterFailure>> => {
    const opened = openOle2(input.bytes);
    if (!opened.ok) {
      return err(msgInvalid(opened.error));
    }
    const ole = opened.value;

    const propsRes = ole.readStreamCaseInsensitive(PROPERTIES_STREAM);
    if (!propsRes.ok) {
      return err(msgInvalid(propsRes.error));
    }
    if (propsRes.value === undefined) {
      return err(msgInvalid(`missing ${PROPERTIES_STREAM}`));
    }

    const longProps = parseLongProperties(propsRes.value);
    const messageEncoding = resolveCodepageLabel(longProps.get(PR_MESSAGE_CODEPAGE));
    const internetEncoding = resolveCodepageLabel(longProps.get(PR_INTERNET_CPID));
    const headerEncoding = messageEncoding ?? internetEncoding;
    const bodyEncoding = internetEncoding ?? messageEncoding;

    const fromRes = readStringProperty(ole, TAG_SENDER_EMAIL, headerEncoding);
    if (!fromRes.ok) return fromRes;
    const toRes = readStringProperty(ole, TAG_DISPLAY_TO, headerEncoding);
    if (!toRes.ok) return toRes;
    const subjectRes = readStringProperty(ole, TAG_SUBJECT, headerEncoding);
    if (!subjectRes.ok) return subjectRes;
    const bodyRes = readStringProperty(ole, TAG_BODY, bodyEncoding);
    if (!bodyRes.ok) return bodyRes;

    const from = fromRes.value;
    const to = toRes.value;
    const subject = subjectRes.value;
    const body = bodyRes.value;

    let md = '# Email Message\n\n';
    if (from !== undefined) md += `**From:** ${from}\n`;
    if (to !== undefined) md += `**To:** ${to}\n`;
    if (subject !== undefined) md += `**Subject:** ${subject}\n`;
    md += '\n## Content\n\n';
    if (body !== undefined) md += body;

    const result: ConversionResult =
      subject !== undefined
        ? { markdown: md.trim(), title: subject, warnings: [] }
        : { markdown: md.trim(), warnings: [] };

    return ok(result);
  },
};
