import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConverterName, ok } from '../shared/types.ts';
import type { Converter, ConverterRegistry } from './nouns.ts';
import { outlookMsgConverter } from './outlook-msg.ts';
import { plainTextConverter } from './plain-text.ts';
import { convert } from './verbs.ts';

const encoder = new TextEncoder();

const registry = (extra: readonly Converter[] = []): ConverterRegistry => ({
  converters: [...extra, outlookMsgConverter, plainTextConverter],
});

const hostSupportsEncoding = (label: string): boolean => {
  try {
    new TextDecoder(label, { fatal: true });
    return true;
  } catch {
    return false;
  }
};

const encodeUtf16Le = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length * 2);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < text.length; i++) {
    dv.setUint16(i * 2, text.charCodeAt(i), true);
  }
  return out;
};

type MsgPropertySpec = {
  readonly propId: number;
  readonly value: number;
};

const buildPropertiesStream = (longProps: readonly MsgPropertySpec[]): Uint8Array => {
  const headerSize = 32;
  const entrySize = 16;
  const out = new Uint8Array(headerSize + longProps.length * entrySize);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < longProps.length; i++) {
    const prop = longProps[i];
    if (!prop) continue;
    const base = headerSize + i * entrySize;
    dv.setUint32(base, ((prop.propId & 0xffff) << 16) | 0x0003, true); // PT_LONG
    dv.setUint32(base + 4, 0x00000006, true);
    dv.setUint32(base + 8, prop.value >>> 0, true);
    dv.setUint32(base + 12, 0, true);
  }
  return out;
};

type SyntheticStream = {
  readonly name: string;
  readonly data: Uint8Array;
};

/**
 * Build a minimal valid v3 OLE2 container storing streams in the mini-stream (< 4096 bytes each).
 * Supports up to 14 top-level entries (including Root Entry and optional recipient storage).
 */
const buildSyntheticOle2 = (
  streams: readonly SyntheticStream[],
  options: { readonly includeRecipientStorage?: boolean } = {},
): Uint8Array => {
  const sectorSize = 512;
  const miniSectorSize = 64;
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;
  const NOSTREAM = 0xffffffff;

  type DirSpec = {
    readonly name: string;
    readonly type: number;
    readonly startSector: number;
    readonly size: number;
  };

  // Allocate mini-sectors for each stream.
  const miniSectors: Uint8Array[] = [];
  const miniFatChain: number[] = [];
  const dirEntries: DirSpec[] = [];

  if (options.includeRecipientStorage !== false) {
    dirEntries.push({ name: '__recip_version1.0_#00000000', type: 1, startSector: 0, size: 0 });
  }

  for (const s of streams) {
    if (s.data.byteLength === 0) {
      dirEntries.push({ name: s.name, type: 2, startSector: ENDOFCHAIN, size: 0 });
      continue;
    }
    const startMini = miniSectors.length;
    const count = Math.ceil(s.data.byteLength / miniSectorSize);
    for (let i = 0; i < count; i++) {
      const chunk = new Uint8Array(miniSectorSize);
      chunk.set(s.data.subarray(i * miniSectorSize, (i + 1) * miniSectorSize), 0);
      miniSectors.push(chunk);
      miniFatChain.push(i + 1 < count ? startMini + i + 1 : ENDOFCHAIN);
    }
    dirEntries.push({ name: s.name, type: 2, startSector: startMini, size: s.data.byteLength });
  }

  const totalDirEntries = 1 + dirEntries.length; // + Root Entry
  const dirSectorCount = Math.ceil(totalDirEntries / 4);
  const miniStreamBytes = miniSectors.length * miniSectorSize;
  const miniStreamSectorCount = Math.max(1, Math.ceil(miniStreamBytes / sectorSize));
  const miniFatSectorCount = 1;

  // Sector map:
  // 0: FAT
  // 1 .. dirSectorCount: Directory sectors
  // dirSectorCount + 1: Mini-FAT sector
  // dirSectorCount + 2 .. dirSectorCount + 1 + miniStreamSectorCount: Mini-stream sectors
  const firstDirSector = 1;
  const firstMiniFatSector = firstDirSector + dirSectorCount;
  const firstMiniStreamSector = firstMiniFatSector + miniFatSectorCount;
  const totalSectors = firstMiniStreamSector + miniStreamSectorCount;

  const out = new Uint8Array((1 + totalSectors) * sectorSize);
  const hv = new DataView(out.buffer, 0, sectorSize);

  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 0x0003, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, 1, true);
  hv.setUint32(48, firstDirSector, true);
  hv.setUint32(56, 4096, true);
  hv.setUint32(60, firstMiniFatSector, true);
  hv.setUint32(64, miniFatSectorCount, true);
  hv.setUint32(68, ENDOFCHAIN, true);
  hv.setUint32(72, 0, true);
  hv.setUint32(76, 0, true);
  for (let i = 1; i < 109; i++) hv.setUint32(76 + i * 4, FREESECT, true);

  // FAT sector (sector 0)
  const fat = new DataView(out.buffer, sectorSize, sectorSize);
  for (let i = 0; i < 128; i++) fat.setUint32(i * 4, FREESECT, true);
  fat.setUint32(0, FATSECT, true);
  for (let i = 0; i < dirSectorCount; i++) {
    const sec = firstDirSector + i;
    fat.setUint32(sec * 4, i + 1 < dirSectorCount ? sec + 1 : ENDOFCHAIN, true);
  }
  fat.setUint32(firstMiniFatSector * 4, ENDOFCHAIN, true);
  for (let i = 0; i < miniStreamSectorCount; i++) {
    const sec = firstMiniStreamSector + i;
    fat.setUint32(sec * 4, i + 1 < miniStreamSectorCount ? sec + 1 : ENDOFCHAIN, true);
  }

  // Directory sectors
  const writeDir = (
    slot: number,
    name: string,
    type: number,
    right: number,
    child: number,
    start: number,
    size: number,
  ): void => {
    const base = (1 + firstDirSector) * sectorSize + slot * 128;
    const dv = new DataView(out.buffer, base, 128);
    for (let i = 0; i < name.length; i++) dv.setUint16(i * 2, name.charCodeAt(i), true);
    dv.setUint16(64, (name.length + 1) * 2, true);
    out[base + 66] = type;
    out[base + 67] = 1;
    dv.setUint32(68, NOSTREAM, true);
    dv.setUint32(72, right, true);
    dv.setUint32(76, child, true);
    dv.setUint32(116, start, true);
    dv.setUint32(120, size, true);
  };

  writeDir(0, 'Root Entry', 5, NOSTREAM, dirEntries.length > 0 ? 1 : NOSTREAM, firstMiniStreamSector, miniStreamBytes);
  for (let i = 0; i < dirEntries.length; i++) {
    const entry = dirEntries[i];
    if (!entry) continue;
    const slot = i + 1;
    const right = i + 1 < dirEntries.length ? slot + 1 : NOSTREAM;
    writeDir(slot, entry.name, entry.type, right, NOSTREAM, entry.startSector, entry.size);
  }

  // Mini-FAT sector
  const mfat = new DataView(out.buffer, (1 + firstMiniFatSector) * sectorSize, sectorSize);
  for (let i = 0; i < 128; i++) mfat.setUint32(i * 4, FREESECT, true);
  for (let i = 0; i < miniFatChain.length; i++) {
    mfat.setUint32(i * 4, miniFatChain[i] ?? ENDOFCHAIN, true);
  }

  // Mini-stream sectors
  const msBase = (1 + firstMiniStreamSector) * sectorSize;
  for (let i = 0; i < miniSectors.length; i++) {
    const chunk = miniSectors[i];
    if (chunk) out.set(chunk, msBase + i * miniSectorSize);
  }

  return out;
};

describe('outlookMsgConverter (OD-1, OD-2, OD-16, OD-18)', () => {
  it('sniffs and converts upstream test_outlook_msg.msg with exact title and Markdown (OD-2, OD-16, D22, D25, D26)', async () => {
    const msgBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test_outlook_msg.msg')));

    const result = await convert(registry(), { kind: 'bytes', bytes: msgBytes });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe('Test Email Message');
    expect(result.value.markdown).toBe(
      '# Email Message\n\n**From:** test.sender@example.com\n**To:** test.recipient@example.com\n**Subject:** Test Email Message\n\n## Content\n\nThis is the body of the test email message',
    );
  });

  it('converts an Outlook MSG submitted as a stream Source Input (OD-16, D4, D25)', async () => {
    const msgBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test_outlook_msg.msg')));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(msgBytes.subarray(0, 4096));
        controller.enqueue(msgBytes.subarray(4096));
        controller.close();
      },
    });

    const result = await convert(registry(), {
      kind: 'stream',
      stream,
      streamInfo: { mediaType: 'application/vnd.ms-outlook' },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe('Test Email Message');
    expect(result.value.markdown).toContain('**From:** test.sender@example.com');
    expect(result.value.markdown).toContain('This is the body of the test email message');
  });

  it('matches .msg and exact application/vnd.ms-outlook only (OD-1, D8)', () => {
    const empty = new Uint8Array(0);
    expect(outlookMsgConverter.match({ bytes: empty, streamInfo: { extension: '.msg' }, options: {} })).toBe(true);
    expect(outlookMsgConverter.match({ bytes: empty, streamInfo: { extension: '.MSG' }, options: {} })).toBe(true);
    expect(
      outlookMsgConverter.match({ bytes: empty, streamInfo: { mediaType: 'application/vnd.ms-outlook' }, options: {} }),
    ).toBe(true);
    expect(
      outlookMsgConverter.match({
        bytes: empty,
        streamInfo: { mediaType: 'application/vnd.ms-outlook; charset=utf-8' },
        options: {},
      }),
    ).toBe(true);
    expect(
      outlookMsgConverter.match({
        bytes: empty,
        streamInfo: { mediaType: 'application/vnd.ms-outlook-extra' },
        options: {},
      }),
    ).toBe(false);
    expect(outlookMsgConverter.match({ bytes: empty, streamInfo: { extension: '.eml' }, options: {} })).toBe(false);
  });

  it('prefers Unicode 001F streams over ANSI 001E streams and strips trailing NULs (OD-16, D25)', async () => {
    const msg = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3ffd, value: 1252 }]) },
      { name: '__substg1.0_0C1F001F', data: encodeUtf16Le('unicode-sender@example.com\0') },
      { name: '__substg1.0_0C1F001E', data: encoder.encode('ansi-sender@example.com\0') },
      { name: '__substg1.0_0037001F', data: encodeUtf16Le('Unicode Subject\0\0') },
      { name: '__substg1.0_0037001E', data: encoder.encode('ANSI Subject\0') },
      { name: '__substg1.0_1000001F', data: encodeUtf16Le('Unicode body text\0') },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes: msg });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe('Unicode Subject');
    expect(result.value.markdown).toBe(
      '# Email Message\n\n**From:** unicode-sender@example.com\n**Subject:** Unicode Subject\n\n## Content\n\nUnicode body text',
    );
  });

  it('decodes ANSI 001E headers with PR_MESSAGE_CODEPAGE and body with PR_INTERNET_CPID (OD-16, D18, D25)', async () => {
    // PR_MESSAGE_CODEPAGE = 1252 (windows-1252), PR_INTERNET_CPID = 65001 (utf-8)
    const msg = buildSyntheticOle2([
      {
        name: '__properties_version1.0',
        data: buildPropertiesStream([
          { propId: 0x3ffd, value: 1252 },
          { propId: 0x3fde, value: 65001 },
        ]),
      },
      { name: '__substg1.0_0C1F001E', data: encoder.encode('alice@example.com\0') },
      { name: '__substg1.0_0037001E', data: Uint8Array.from([0x52, 0xe9, 0x73, 0x75, 0x6d, 0xe9, 0x00, 0x00]) },
      { name: '__substg1.0_1000001E', data: encoder.encode('Café — привет\0\0') },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes: msg });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe('Résumé');
    expect(result.value.markdown).toBe(
      '# Email Message\n\n**From:** alice@example.com\n**Subject:** Résumé\n\n## Content\n\nCafé — привет',
    );
  });

  it('falls back to PR_INTERNET_CPID for headers and PR_MESSAGE_CODEPAGE for body when only one is declared (OD-16, D25)', async () => {
    const onlyInternet = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3fde, value: 1252 }]) },
      { name: '__substg1.0_0037001E', data: Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x00]) }, // Café in CP1252
      { name: '__substg1.0_1000001E', data: Uint8Array.from([0x52, 0xe9, 0x73, 0x75, 0x6d, 0xe9, 0x00]) },
    ]);
    const onlyMessage = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3ffd, value: 1252 }]) },
      { name: '__substg1.0_0037001E', data: Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x00]) },
      { name: '__substg1.0_1000001E', data: Uint8Array.from([0x52, 0xe9, 0x73, 0x75, 0x6d, 0xe9, 0x00]) },
    ]);

    const resA = await convert(registry(), { kind: 'bytes', bytes: onlyInternet });
    const resB = await convert(registry(), { kind: 'bytes', bytes: onlyMessage });

    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
    if (!resA.ok || !resB.ok) return;
    expect(resA.value.title).toBe('Café');
    expect(resA.value.markdown).toContain('Résumé');
    expect(resB.value.title).toBe('Café');
    expect(resB.value.markdown).toContain('Résumé');
  });

  it('decodes Windows-1251, Windows-1253, and ISO-8859-5 ANSI streams when host TextDecoder supports them (OD-16, D18, D25)', async () => {
    if (hostSupportsEncoding('windows-1251')) {
      // CP1251 "Привет мир"
      const cp1251 = Uint8Array.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x20, 0xec, 0xe8, 0xf0, 0x00]);
      const msg = buildSyntheticOle2([
        { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3ffd, value: 1251 }]) },
        { name: '__substg1.0_0037001E', data: cp1251 },
        { name: '__substg1.0_1000001E', data: cp1251 },
      ]);
      const res = await convert(registry(), { kind: 'bytes', bytes: msg });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.title).toBe('Привет мир');
        expect(res.value.markdown).toContain('Привет мир');
      }
    }

    if (hostSupportsEncoding('windows-1253')) {
      // CP1253 "Ελλάδα" = 0xC5 0xEB 0xEB 0xDC 0xE4 0xE1
      const cp1253 = Uint8Array.from([0xc5, 0xeb, 0xeb, 0xdc, 0xe4, 0xe1, 0x00]);
      const msg = buildSyntheticOle2([
        { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3ffd, value: 1253 }]) },
        { name: '__substg1.0_0037001E', data: cp1253 },
      ]);
      const res = await convert(registry(), { kind: 'bytes', bytes: msg });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.title).toBe('Ελλάδα');
      }
    }

    if (hostSupportsEncoding('iso-8859-5')) {
      // ISO-8859-5 "Привет" = 0xBF 0xE0 0xD8 0xD2 0xD5 0xE2
      const iso5 = Uint8Array.from([0xbf, 0xe0, 0xd8, 0xd2, 0xd5, 0xe2, 0x00]);
      const msg = buildSyntheticOle2([
        { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3fde, value: 28595 }]) },
        { name: '__substg1.0_1000001E', data: iso5 },
      ]);
      const res = await convert(registry(), { kind: 'bytes', bytes: msg });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.markdown).toContain('Привет');
      }
    }
  });

  it('normalizes ISO-2022-JP 50222 SO/SI Katakana controls when host ICU supports iso-2022-jp (OD-16, D18, D25)', async () => {
    if (!hostSupportsEncoding('iso-2022-jp')) return;

    // ESC ( J "ABC" SO (0x0E) halfwidth-katakana "ｱｲｳ" (0x31 0x32 0x33) SI (0x0F) "XYZ"
    // Followed by ESC $ B kanji "日本" (0x46 0x7C 0x4B 0x5C) SO 0x31 SI 0x46 0x7C ESC ( B
    const iso2022Payload = Uint8Array.from([
      0x1b, 0x28, 0x4a, 0x41, 0x42, 0x43, 0x0e, 0x31, 0x32, 0x33, 0x0f, 0x58, 0x59, 0x5a, 0x1b, 0x24, 0x42, 0x46, 0x7c,
      0x4b, 0x5c, 0x0e, 0x31, 0x0f, 0x46, 0x7c, 0x1b, 0x28, 0x42, 0x00,
    ]);
    const msg = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3fde, value: 50222 }]) },
      { name: '__substg1.0_1000001E', data: iso2022Payload },
    ]);

    const res = await convert(registry(), { kind: 'bytes', bytes: msg });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.markdown).toContain('ABCｱｲｳXYZ日本ｱ日');
  });

  it('falls back cleanly when codepage is missing, unknown, or contradicted (20127 ASCII with high bytes) (OD-16, D25)', async () => {
    // Declared 20127 (strict 7-bit ASCII) but stream contains UTF-8 bytes "Café" -> falls back to strict UTF-8
    const contradictedUtf8 = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3ffd, value: 20127 }]) },
      { name: '__substg1.0_0037001E', data: encoder.encode('Café\0') },
    ]);
    // Declared 20127 (strict 7-bit ASCII) but stream contains CP1252 0xE9 ("Résumé") -> falls back to windows-1252
    const contradictedCp1252 = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3ffd, value: 20127 }]) },
      { name: '__substg1.0_0037001E', data: Uint8Array.from([0x52, 0xe9, 0x73, 0x75, 0x6d, 0xe9, 0x00]) },
    ]);
    // Unknown codepage 99999 with UTF-8 body
    const unknownCodepage = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3fde, value: 99999 }]) },
      { name: '__substg1.0_1000001E', data: encoder.encode('Hello 世界\0') },
    ]);

    const r1 = await convert(registry(), { kind: 'bytes', bytes: contradictedUtf8 });
    const r2 = await convert(registry(), { kind: 'bytes', bytes: contradictedCp1252 });
    const r3 = await convert(registry(), { kind: 'bytes', bytes: unknownCodepage });

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    if (!r1.ok || !r2.ok || !r3.ok) return;
    expect(r1.value.title).toBe('Café');
    expect(r2.value.title).toBe('Résumé');
    expect(r3.value.markdown).toContain('Hello 世界');
  });

  it('omits empty headers and leaves title undefined/absent when Subject is missing (OD-16, D25)', async () => {
    const msg = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([]) },
      { name: '__substg1.0_0037001E', data: Uint8Array.from([0x00, 0x00]) },
      { name: '__substg1.0_1000001F', data: encodeUtf16Le('Body without headers') },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes: msg });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect('title' in result.value).toBe(false);
    expect(result.value.markdown).toBe('# Email Message\n\n## Content\n\nBody without headers');
  });

  it('refuses non-MSG OLE2 containers and corrupt bytes declared as .msg immediately without fallback (OD-18, D5, D19, I2, I5)', async () => {
    let fallbackCalled = false;
    const genericFallback: Converter = {
      name: ConverterName('GenericMsgFallback'),
      priority: 'generic',
      extensions: ['.msg'],
      mediaTypes: ['application/vnd.ms-outlook'],
      match: () => true,
      convert: async () => {
        fallbackCalled = true;
        return ok({ markdown: 'Fallback', warnings: [] });
      },
    };

    const xlsBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.xls')));
    const nonMsgOle2 = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: xlsBytes,
      streamInfo: { extension: '.msg' },
    });
    const corrupt = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: encoder.encode('Not a valid MSG file'),
      streamInfo: { mediaType: 'application/vnd.ms-outlook' },
    });

    expect(fallbackCalled).toBe(false);
    expect(nonMsgOle2.ok).toBe(false);
    expect(corrupt.ok).toBe(false);
    if (!nonMsgOle2.ok) {
      expect(nonMsgOle2.error.kind).toBe('conversion_failed');
      expect(nonMsgOle2.error.message).toBe(
        'conversion failed (OutlookMSG: invalid MSG: missing __properties_version1.0)',
      );
    }
    if (!corrupt.ok) {
      expect(corrupt.error.kind).toBe('conversion_failed');
      expect(corrupt.error.message).toBe('conversion failed (OutlookMSG: invalid MSG: invalid OLE2 container)');
    }
  });

  it('preserves UTF-16 code units when decoding ANSI 001E streams declared with CP 1200 (UTF-16LE) or 1201 (UTF-16BE) (OD-16, D25)', async () => {
    const encodeUtf16Be = (text: string): Uint8Array => {
      const out = new Uint8Array(text.length * 2);
      const dv = new DataView(out.buffer);
      for (let i = 0; i < text.length; i++) {
        dv.setUint16(i * 2, text.charCodeAt(i), false);
      }
      return out;
    };

    const msg = buildSyntheticOle2([
      {
        name: '__properties_version1.0',
        data: buildPropertiesStream([
          { propId: 0x3ffd, value: 1200 }, // UTF-16LE for headers
          { propId: 0x3fde, value: 1201 }, // UTF-16BE for body
        ]),
      },
      { name: '__substg1.0_0C1F001E', data: encodeUtf16Le('Hi') },
      { name: '__substg1.0_0037001E', data: encodeUtf16Le('Café\0') },
      { name: '__substg1.0_1000001E', data: encodeUtf16Be('Hi\u0100\0') },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes: msg });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe('Café');
    expect(result.value.markdown).toBe('# Email Message\n\n**From:** Hi\n**Subject:** Café\n\n## Content\n\nHi\u0100');
  });

  it('fails immediately without fallback when a MAPI header or body OLE2 stream chain is corrupt (OD-18, D19, I5)', async () => {
    let fallbackCalled = false;
    const genericFallback: Converter = {
      name: ConverterName('GenericMsgFallback'),
      priority: 'generic',
      extensions: ['.msg'],
      mediaTypes: ['application/vnd.ms-outlook'],
      match: () => true,
      convert: async () => {
        fallbackCalled = true;
        return ok({ markdown: 'Fallback', warnings: [] });
      },
    };

    const corruptEntryStartSector = (ole2Bytes: Uint8Array, dirSlot: number, badStartSector: number): Uint8Array => {
      const copy = new Uint8Array(ole2Bytes);
      // In buildSyntheticOle2, firstDirSector = 1 -> byte offset 2 * 512 = 1024
      const base = 1024 + dirSlot * 128;
      new DataView(copy.buffer, base, 128).setUint32(116, badStartSector, true);
      return copy;
    };

    // Slots: 0=Root, 1=__recip, 2=__properties_version1.0, 3=Subject(001F), 4=Body(001F)
    const baseUnicode = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([]) },
      { name: '__substg1.0_0037001F', data: encodeUtf16Le('Valid Subject') },
      { name: '__substg1.0_1000001F', data: encodeUtf16Le('Valid Body') },
    ]);
    const corruptUnicodeBody = corruptEntryStartSector(baseUnicode, 4, 999);

    // Slots: 0=Root, 1=__recip, 2=__properties_version1.0, 3=Subject(001E)
    const baseAnsi = buildSyntheticOle2([
      { name: '__properties_version1.0', data: buildPropertiesStream([{ propId: 0x3ffd, value: 1252 }]) },
      { name: '__substg1.0_0037001E', data: encoder.encode('Ansi Subject') },
    ]);
    const corruptAnsiSubject = corruptEntryStartSector(baseAnsi, 3, 999);

    const r1 = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: corruptUnicodeBody,
      streamInfo: { extension: '.msg' },
    });
    const r2 = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: corruptAnsiSubject,
      streamInfo: { extension: '.msg' },
    });

    expect(fallbackCalled).toBe(false);
    expect(r1.ok).toBe(false);
    expect(r2.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.error.kind).toBe('conversion_failed');
      expect(r1.error.message).toContain('OutlookMSG: invalid MSG:');
    }
    if (!r2.ok) {
      expect(r2.error.kind).toBe('conversion_failed');
      expect(r2.error.message).toContain('OutlookMSG: invalid MSG:');
    }
  });

  it('handles truncated __properties_version1.0, non-PT_LONG entries, whitespace 001F fallback, mixed-case streams, and draft MSG without recipients (OD-2, OD-16, D25, D26)', async () => {
    // 1. Truncated properties stream (valid CP1252 entry + 7 trailing partial bytes) + non-PT_LONG entry with 0x3FFD propId
    const rawProps = new Uint8Array(32 + 32 + 7);
    const pv = new DataView(rawProps.buffer);
    // Entry 0: valid PT_LONG PR_MESSAGE_CODEPAGE = 1252
    pv.setUint32(32, (0x3ffd << 16) | 0x0003, true);
    pv.setUint32(40, 1252, true);
    // Entry 1: non-PT_LONG (PT_SHORT = 0x0002) for 0x3FFD = 65001 (must be ignored)
    pv.setUint32(48, (0x3ffd << 16) | 0x0002, true);
    pv.setUint32(56, 65001, true);

    const mixedCaseAndFallback = buildSyntheticOle2(
      [
        { name: '__PROPERTIES_VERSION1.0', data: rawProps },
        { name: '__substg1.0_0037001f', data: encodeUtf16Le('   \0\0') }, // empty/whitespace 001F -> falls back to 001E
        { name: '__substg1.0_0037001e', data: Uint8Array.from([0x52, 0xe9, 0x73, 0x75, 0x6d, 0xe9, 0x00]) },
        { name: '__substg1.0_1000001f', data: encodeUtf16Le('Mixed case body') },
      ],
      { includeRecipientStorage: false },
    );

    // Without __recip_version1.0_#00000000: hintless returns unsupported_format (D25, D26), explicit .msg converts cleanly
    const hintless = await convert(registry(), { kind: 'bytes', bytes: mixedCaseAndFallback });
    expect(hintless.ok).toBe(false);
    if (!hintless.ok) {
      expect(hintless.error.kind).toBe('unsupported_format');
    }

    const explicit = await convert(registry(), {
      kind: 'bytes',
      bytes: mixedCaseAndFallback,
      streamInfo: { extension: '.msg' },
    });
    expect(explicit.ok).toBe(true);
    if (!explicit.ok) return;
    expect(explicit.value.title).toBe('Résumé');
    expect(explicit.value.markdown).toBe('# Email Message\n\n**Subject:** Résumé\n\n## Content\n\nMixed case body');
  });
});
