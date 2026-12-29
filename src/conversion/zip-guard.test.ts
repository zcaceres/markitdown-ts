import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { listZipEntryNames, openGuardedZip } from './zip-guard.ts';

type TestZipInput = {
  readonly name: string;
  readonly data: Uint8Array;
  readonly method?: number;
  readonly overrideDeclaredUncompressedSize?: number;
  readonly overrideCompressedBytes?: Uint8Array;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Minimal ZIP builder for unit tests (supports STORED, DEFLATED, and crafted limit-breach headers). */
const buildTestZip = (entries: readonly TestZipInput[]): Uint8Array => {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const method = entry.method ?? 0;
    const compressed =
      entry.overrideCompressedBytes ?? (method === 8 ? new Uint8Array(deflateRawSync(entry.data)) : entry.data);
    const declaredUncompressed = entry.overrideDeclaredUncompressedSize ?? entry.data.byteLength;

    const local = new Uint8Array(30 + nameBytes.byteLength + compressed.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compressed.byteLength, true);
    lv.setUint32(22, declaredUncompressed, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    local.set(nameBytes, 30);
    local.set(compressed, 30 + nameBytes.byteLength);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, compressed.byteLength, true);
    cv.setUint32(24, declaredUncompressed, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.byteLength;
  }

  const cdOffset = offset;
  const cdSize = cdParts.reduce((sum, part) => sum + part.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const total = cdOffset + cdSize + eocd.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  for (const part of cdParts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  out.set(eocd, pos);
  return out;
};

describe('zip-guard pure universal ZIP archive guard (D1, D6, D23, I1, I3)', () => {
  it('reads STORED and DEFLATED entries (including dynamic Huffman and repeated back-references) accurately', () => {
    const repeated = 'MarkItDown pure-JS inflate check — café 日本語 🚀! '.repeat(250);
    const small = 'Hello STORED world';
    const zip = buildTestZip([
      { name: 'stored.txt', data: encoder.encode(small), method: 0 },
      { name: 'deflated.txt', data: encoder.encode(repeated), method: 8 },
    ]);

    expect(listZipEntryNames(zip)).toEqual(['stored.txt', 'deflated.txt']);

    const opened = openGuardedZip(zip);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const stored = opened.value.readEntry('stored.txt');
    expect(stored.ok).toBe(true);
    if (stored.ok) expect(decoder.decode(stored.value)).toBe(small);

    const deflated = opened.value.readEntry('deflated.txt');
    expect(deflated.ok).toBe(true);
    if (deflated.ok) expect(decoder.decode(deflated.value)).toBe(repeated);
  });

  it('reads all real entries from upstream fixtures/upstream/test.epub', () => {
    const epubBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.epub')));
    const opened = openGuardedZip(epubBytes);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const mime = opened.value.readEntry('mimetype');
    expect(mime.ok).toBe(true);
    if (mime.ok) expect(decoder.decode(mime.value).trim()).toBe('application/epub+zip');

    const chap1 = opened.value.readEntry('EPUB/chap_1.xhtml');
    expect(chap1.ok).toBe(true);
    if (chap1.ok) expect(decoder.decode(chap1.value)).toContain('Chapter 1: Test Content');
  });

  it('refuses archives exceeding maxMemberBytes, maxTotalBytes, or maxEntries with resource_limit_exceeded (OD-17, D6, D23)', () => {
    const zip = buildTestZip([
      { name: 'a.txt', data: encoder.encode('a'.repeat(120)), method: 8 },
      { name: 'b.txt', data: encoder.encode('b'.repeat(120)), method: 8 },
      { name: 'c.txt', data: encoder.encode('c'.repeat(120)), method: 8 },
    ]);

    const overMember = openGuardedZip(zip, { maxMemberBytes: 100 });
    expect(overMember).toEqual({
      ok: false,
      error: {
        kind: 'resource_limit_exceeded',
        message: 'archive member exceeds maxMemberBytes limit (100 bytes)',
      },
    });

    const overTotal = openGuardedZip(zip, { maxTotalBytes: 300 });
    expect(overTotal).toEqual({
      ok: false,
      error: {
        kind: 'resource_limit_exceeded',
        message: 'archive total size exceeds maxTotalBytes limit (300 bytes)',
      },
    });

    const overEntries = openGuardedZip(zip, { maxEntries: 2 });
    expect(overEntries).toEqual({
      ok: false,
      error: {
        kind: 'resource_limit_exceeded',
        message: 'archive entry count exceeds maxEntries limit (2 entries)',
      },
    });
  });

  it('refuses archives exceeding maxCompressionRatio (beyond ratioGraceBytes) and disallowed compression methods (OD-17, D6, D23)', () => {
    const compressible = encoder.encode('0'.repeat(50_000));
    const ratioBomb = buildTestZip([{ name: 'bomb.txt', data: compressible, method: 8 }]);

    // Within grace bytes -> allowed
    const allowedWithinGrace = openGuardedZip(ratioBomb, { maxCompressionRatio: 10, ratioGraceBytes: 100_000 });
    expect(allowedWithinGrace.ok).toBe(true);

    // Beyond grace bytes -> refused
    const refusedRatio = openGuardedZip(ratioBomb, { maxCompressionRatio: 10, ratioGraceBytes: 1_000 });
    expect(refusedRatio.ok).toBe(false);
    if (!refusedRatio.ok) {
      expect(refusedRatio.error.kind).toBe('resource_limit_exceeded');
      expect(refusedRatio.error.message).toContain('maxCompressionRatio');
    }

    const bzip2Entry = buildTestZip([{ name: 'bad.bin', data: encoder.encode('hello'), method: 12 }]);
    const refusedMethod = openGuardedZip(bzip2Entry);
    expect(refusedMethod.ok).toBe(false);
    if (!refusedMethod.ok) {
      expect(refusedMethod.error.kind).toBe('resource_limit_exceeded');
      expect(refusedMethod.error.message).toContain('disallowed compression method (12)');
    }
  });

  it('stops inflation when a lying header under-declares uncompressedSize past maxMemberBytes (OD-17, I3)', () => {
    const payload = encoder.encode('Z'.repeat(500));
    const lyingZip = buildTestZip([
      {
        name: 'lie.txt',
        data: payload,
        method: 8,
        overrideDeclaredUncompressedSize: 10,
      },
    ]);

    const opened = openGuardedZip(lyingZip, { maxMemberBytes: 100 });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const read = opened.value.readEntry('lie.txt');
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.error.kind).toBe('resource_limit_exceeded');
      expect(read.error.message).toContain('maxMemberBytes');
    }
  });

  it('rejects corrupt or truncated ZIP bytes with invalid_zip', () => {
    expect(openGuardedZip(encoder.encode('not a zip')).ok).toBe(false);
    expect(listZipEntryNames(encoder.encode('not a zip'))).toBeUndefined();
  });

  it('validates all central-directory records even when duplicate entry names shadow earlier entries (OD-17, D6, D23, I3)', () => {
    const disallowedMethodDup = buildTestZip([
      { name: 'dup.txt', data: encoder.encode('bad'), method: 12 },
      { name: 'dup.txt', data: encoder.encode('ok'), method: 0 },
    ]);
    const methodResult = openGuardedZip(disallowedMethodDup);
    expect(methodResult.ok).toBe(false);
    if (!methodResult.ok) {
      expect(methodResult.error.kind).toBe('resource_limit_exceeded');
      expect(methodResult.error.message).toContain('disallowed compression method (12)');
    }

    const overMemberDup = buildTestZip([
      { name: 'dup.txt', data: encoder.encode('A'.repeat(500)), method: 8 },
      { name: 'dup.txt', data: encoder.encode('small'), method: 0 },
    ]);
    const memberResult = openGuardedZip(overMemberDup, { maxMemberBytes: 100 });
    expect(memberResult).toEqual({
      ok: false,
      error: {
        kind: 'resource_limit_exceeded',
        message: 'archive member exceeds maxMemberBytes limit (100 bytes)',
      },
    });

    const overTotalDup = buildTestZip([
      { name: 'dup.txt', data: encoder.encode('A'.repeat(80)), method: 0 },
      { name: 'dup.txt', data: encoder.encode('B'.repeat(80)), method: 0 },
    ]);
    const totalResult = openGuardedZip(overTotalDup, { maxTotalBytes: 100 });
    expect(totalResult).toEqual({
      ok: false,
      error: {
        kind: 'resource_limit_exceeded',
        message: 'archive total size exceeds maxTotalBytes limit (100 bytes)',
      },
    });

    const overRatioDup = buildTestZip([
      { name: 'dup.txt', data: encoder.encode('0'.repeat(50_000)), method: 8 },
      { name: 'dup.txt', data: encoder.encode('ok'), method: 0 },
    ]);
    const ratioResult = openGuardedZip(overRatioDup, { maxCompressionRatio: 10, ratioGraceBytes: 1_000 });
    expect(ratioResult.ok).toBe(false);
    if (!ratioResult.ok) {
      expect(ratioResult.error.kind).toBe('resource_limit_exceeded');
      expect(ratioResult.error.message).toContain('maxCompressionRatio');
    }
  });
});
