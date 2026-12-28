import { err, ok, type Result } from '../shared/types.ts';
import { type ArchiveLimits, DEFAULT_ARCHIVE_LIMITS } from './nouns.ts';

export type ZipEntryMeta = {
  readonly name: string;
  readonly compressionMethod: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
};

export type ZipGuardError =
  | { readonly kind: 'resource_limit_exceeded'; readonly message: string }
  | { readonly kind: 'invalid_zip'; readonly message: string };

export type GuardedZipArchive = {
  readonly entries: ReadonlyMap<string, ZipEntryMeta>;
  readonly entryNames: readonly string[];
  readonly readEntry: (name: string) => Result<Uint8Array, ZipGuardError>;
  readonly readEntryCaseInsensitive: (name: string) => Result<Uint8Array | undefined, ZipGuardError>;
};

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_EXTRA_ID = 0x0001;
const MAX_EOCD_COMMENT = 65_535;
const DEFAULT_SNIFF_MAX_ENTRIES = 10_000;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const latin1Decoder = new TextDecoder('iso-8859-1');

const LENGTH_BASE = new Uint16Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]);
const LENGTH_EXTRA = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]);
const DIST_BASE = new Uint16Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577,
]);
const DIST_EXTRA = new Uint8Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]);
const CODE_LENGTH_ORDER = new Uint8Array([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);

type HuffmanTable = {
  readonly counts: Uint16Array;
  readonly symbols: Uint16Array;
  readonly maxBits: number;
};

const buildHuffmanTable = (lengths: Uint8Array, numSymbols: number): HuffmanTable | undefined => {
  const counts = new Uint16Array(16);
  let maxBits = 0;

  for (let i = 0; i < numSymbols; i++) {
    const len = lengths[i] ?? 0;
    if (len > 15) return undefined;
    if (len > 0) {
      counts[len] = (counts[len] ?? 0) + 1;
      if (len > maxBits) maxBits = len;
    }
  }

  if (maxBits === 0) {
    return { counts, symbols: new Uint16Array(0), maxBits: 0 };
  }

  // Verify code tree is not oversubscribed
  let left = 1;
  for (let len = 1; len <= 15; len++) {
    left = (left << 1) - (counts[len] ?? 0);
    if (left < 0) return undefined;
  }

  const offsets = new Uint16Array(16);
  let total = 0;
  for (let len = 1; len <= 15; len++) {
    offsets[len] = total;
    total += counts[len] ?? 0;
  }

  const symbols = new Uint16Array(total);
  for (let sym = 0; sym < numSymbols; sym++) {
    const len = lengths[sym] ?? 0;
    if (len > 0) {
      const idx = offsets[len] ?? 0;
      symbols[idx] = sym;
      offsets[len] = idx + 1;
    }
  }

  return { counts, symbols, maxBits };
};

const FIXED_LIT_TABLE: HuffmanTable = (() => {
  const lengths = new Uint8Array(288);
  lengths.fill(8, 0, 144);
  lengths.fill(9, 144, 256);
  lengths.fill(7, 256, 280);
  lengths.fill(8, 280, 288);
  const table = buildHuffmanTable(lengths, 288);
  if (table === undefined) throw new Error('failed to construct fixed literal Huffman table');
  return table;
})();

const FIXED_DIST_TABLE: HuffmanTable = (() => {
  const lengths = new Uint8Array(32);
  lengths.fill(5, 0, 32);
  const table = buildHuffmanTable(lengths, 32);
  if (table === undefined) throw new Error('failed to construct fixed distance Huffman table');
  return table;
})();

/** Pure RFC 1951 raw DEFLATE decompressor bounded strictly by maxOutputBytes (D1, D6, D23, I1). */
const inflateRawBounded = (data: Uint8Array, maxOutputBytes: number): Result<Uint8Array, 'limit' | 'corrupt'> => {
  const len = data.byteLength;
  let bytePos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const ensureBits = (n: number): boolean => {
    while (bitCount < n) {
      if (bytePos >= len) return false;
      bitBuf |= (data[bytePos++] ?? 0) << bitCount;
      bitCount += 8;
    }
    return true;
  };

  const readBits = (n: number): number => {
    if (n === 0) return 0;
    if (!ensureBits(n)) return -1;
    const value = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return value;
  };

  const decodeSymbol = (table: HuffmanTable): number => {
    if (table.maxBits === 0) return -1;
    let code = 0;
    let first = 0;
    let index = 0;
    for (let bits = 1; bits <= table.maxBits; bits++) {
      if (bitCount === 0) {
        if (bytePos >= len) return -1;
        bitBuf = data[bytePos++] ?? 0;
        bitCount = 8;
      }
      code = (code << 1) | (bitBuf & 1);
      bitBuf >>>= 1;
      bitCount -= 1;

      const count = table.counts[bits] ?? 0;
      if (code - count < first) {
        return table.symbols[index + (code - first)] ?? -1;
      }
      index += count;
      first = (first + count) << 1;
    }
    return -1;
  };

  const initialCap = Math.min(Math.max(256, len * 2), Math.max(1, maxOutputBytes));
  let out = new Uint8Array(initialCap);
  let outPos = 0;

  const ensureOutCapacity = (additional: number): boolean => {
    const required = outPos + additional;
    if (required > maxOutputBytes) return false;
    if (required <= out.byteLength) return true;
    let nextCap = out.byteLength;
    while (nextCap < required) {
      nextCap = Math.min(maxOutputBytes, Math.max(nextCap * 2, required));
    }
    const resized = new Uint8Array(nextCap);
    resized.set(out.subarray(0, outPos));
    out = resized;
    return true;
  };

  let isFinal = 0;
  while (isFinal === 0) {
    isFinal = readBits(1);
    const blockType = readBits(2);
    if (isFinal < 0 || blockType < 0 || blockType === 3) {
      return err('corrupt');
    }

    if (blockType === 0) {
      // Align to next byte boundary
      const discard = bitCount & 7;
      if (discard > 0) {
        bitBuf >>>= discard;
        bitCount -= discard;
      }
      // Put back any whole buffered bytes
      while (bitCount >= 8) {
        bytePos -= 1;
        bitCount -= 8;
      }
      bitBuf = 0;
      bitCount = 0;

      if (bytePos + 4 > len) return err('corrupt');
      const blockLen = (data[bytePos] ?? 0) | ((data[bytePos + 1] ?? 0) << 8);
      const nlen = (data[bytePos + 2] ?? 0) | ((data[bytePos + 3] ?? 0) << 8);
      bytePos += 4;
      if ((blockLen ^ 0xffff) !== nlen) return err('corrupt');
      if (bytePos + blockLen > len) return err('corrupt');
      if (!ensureOutCapacity(blockLen)) return err('limit');

      out.set(data.subarray(bytePos, bytePos + blockLen), outPos);
      bytePos += blockLen;
      outPos += blockLen;
      continue;
    }

    let litTable: HuffmanTable;
    let distTable: HuffmanTable;

    if (blockType === 1) {
      litTable = FIXED_LIT_TABLE;
      distTable = FIXED_DIST_TABLE;
    } else {
      const hlit = readBits(5);
      const hdist = readBits(5);
      const hclen = readBits(4);
      if (hlit < 0 || hdist < 0 || hclen < 0) return err('corrupt');

      const numLit = hlit + 257;
      const numDist = hdist + 1;
      const numCodeLen = hclen + 4;
      if (numLit > 286 || numDist > 30) return err('corrupt');

      const codeLens = new Uint8Array(19);
      for (let i = 0; i < numCodeLen; i++) {
        const cl = readBits(3);
        if (cl < 0) return err('corrupt');
        const target = CODE_LENGTH_ORDER[i];
        if (target !== undefined) codeLens[target] = cl;
      }

      const codeLenTable = buildHuffmanTable(codeLens, 19);
      if (codeLenTable === undefined) return err('corrupt');

      const totalCodes = numLit + numDist;
      const allLengths = new Uint8Array(totalCodes);
      let idx = 0;
      while (idx < totalCodes) {
        const sym = decodeSymbol(codeLenTable);
        if (sym < 0) return err('corrupt');
        if (sym < 16) {
          allLengths[idx++] = sym;
        } else if (sym === 16) {
          if (idx === 0) return err('corrupt');
          const extra = readBits(2);
          if (extra < 0) return err('corrupt');
          const repeat = extra + 3;
          const prev = allLengths[idx - 1] ?? 0;
          if (idx + repeat > totalCodes) return err('corrupt');
          for (let r = 0; r < repeat; r++) allLengths[idx++] = prev;
        } else if (sym === 17) {
          const extra = readBits(3);
          if (extra < 0) return err('corrupt');
          const repeat = extra + 3;
          if (idx + repeat > totalCodes) return err('corrupt');
          idx += repeat;
        } else if (sym === 18) {
          const extra = readBits(7);
          if (extra < 0) return err('corrupt');
          const repeat = extra + 11;
          if (idx + repeat > totalCodes) return err('corrupt');
          idx += repeat;
        } else {
          return err('corrupt');
        }
      }

      const builtLit = buildHuffmanTable(allLengths.subarray(0, numLit), numLit);
      const builtDist = buildHuffmanTable(allLengths.subarray(numLit), numDist);
      if (builtLit === undefined || builtDist === undefined) return err('corrupt');
      litTable = builtLit;
      distTable = builtDist;
    }

    while (true) {
      const sym = decodeSymbol(litTable);
      if (sym < 0) return err('corrupt');
      if (sym < 256) {
        if (!ensureOutCapacity(1)) return err('limit');
        out[outPos++] = sym;
      } else if (sym === 256) {
        break;
      } else if (sym <= 285) {
        const lenIdx = sym - 257;
        const baseLen = LENGTH_BASE[lenIdx];
        const extraLenBits = LENGTH_EXTRA[lenIdx];
        if (baseLen === undefined || extraLenBits === undefined) return err('corrupt');
        const extraLen = readBits(extraLenBits);
        if (extraLen < 0) return err('corrupt');
        const copyLen = baseLen + extraLen;

        const distSym = decodeSymbol(distTable);
        if (distSym < 0 || distSym > 29) return err('corrupt');
        const baseDist = DIST_BASE[distSym];
        const extraDistBits = DIST_EXTRA[distSym];
        if (baseDist === undefined || extraDistBits === undefined) return err('corrupt');
        const extraDist = readBits(extraDistBits);
        if (extraDist < 0) return err('corrupt');
        const dist = baseDist + extraDist;

        if (dist <= 0 || dist > outPos) return err('corrupt');
        if (!ensureOutCapacity(copyLen)) return err('limit');
        for (let k = 0; k < copyLen; k++) {
          out[outPos] = out[outPos - dist] ?? 0;
          outPos++;
        }
      } else {
        return err('corrupt');
      }
    }
  }

  return ok(out.subarray(0, outPos));
};

export const resolveArchiveLimits = (overrides?: Partial<ArchiveLimits>): ArchiveLimits => ({
  maxMemberBytes: overrides?.maxMemberBytes ?? DEFAULT_ARCHIVE_LIMITS.maxMemberBytes,
  maxTotalBytes: overrides?.maxTotalBytes ?? DEFAULT_ARCHIVE_LIMITS.maxTotalBytes,
  maxEntries: overrides?.maxEntries ?? DEFAULT_ARCHIVE_LIMITS.maxEntries,
  maxDepth: overrides?.maxDepth ?? DEFAULT_ARCHIVE_LIMITS.maxDepth,
  maxCompressionRatio: overrides?.maxCompressionRatio ?? DEFAULT_ARCHIVE_LIMITS.maxCompressionRatio,
  ratioGraceBytes: overrides?.ratioGraceBytes ?? DEFAULT_ARCHIVE_LIMITS.ratioGraceBytes,
});

const findEocdOffset = (bytes: Uint8Array, view: DataView): number => {
  if (bytes.byteLength < 22) return -1;
  const minOffset = Math.max(0, bytes.byteLength - 22 - MAX_EOCD_COMMENT);
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLen === bytes.byteLength) {
        return offset;
      }
    }
  }
  return -1;
};

const readUint64Safe = (view: DataView, offset: number): number | undefined => {
  const low = view.getUint32(offset, true);
  const high = view.getUint32(offset + 4, true);
  const value = high * 0x1_0000_0000 + low;
  return Number.isSafeInteger(value) ? value : undefined;
};

const parseZip64Extra = (
  extra: Uint8Array,
  needUncompressed: boolean,
  needCompressed: boolean,
  needLocalOffset: boolean,
): { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } | undefined => {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let pos = 0;
  while (pos + 4 <= extra.byteLength) {
    const id = view.getUint16(pos, true);
    const size = view.getUint16(pos + 2, true);
    pos += 4;
    if (pos + size > extra.byteLength) return undefined;
    if (id === ZIP64_EXTRA_ID) {
      let cur = pos;
      const result: { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } = {};
      if (needUncompressed) {
        if (cur + 8 > pos + size) return undefined;
        const val = readUint64Safe(view, cur);
        if (val === undefined) return undefined;
        result.uncompressedSize = val;
        cur += 8;
      }
      if (needCompressed) {
        if (cur + 8 > pos + size) return undefined;
        const val = readUint64Safe(view, cur);
        if (val === undefined) return undefined;
        result.compressedSize = val;
        cur += 8;
      }
      if (needLocalOffset) {
        if (cur + 8 > pos + size) return undefined;
        const val = readUint64Safe(view, cur);
        if (val === undefined) return undefined;
        result.localHeaderOffset = val;
      }
      return result;
    }
    pos += size;
  }
  return undefined;
};

type ParsedCentralDirectory = {
  readonly entries: Map<string, ZipEntryMeta>;
  readonly allEntries: readonly ZipEntryMeta[];
  readonly entryNames: string[];
};

const parseCentralDirectory = (
  bytes: Uint8Array,
  maxEntries: number,
): Result<ParsedCentralDirectory, ZipGuardError> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes, view);
  if (eocdOffset === -1) {
    return err({ kind: 'invalid_zip', message: 'invalid ZIP archive' });
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries > maxEntries) {
    return err({
      kind: 'resource_limit_exceeded',
      message: `archive entry count exceeds maxEntries limit (${maxEntries} entries)`,
    });
  }

  if (cdOffset + cdSize > eocdOffset) {
    return err({ kind: 'invalid_zip', message: 'invalid ZIP central directory bounds' });
  }

  const entries = new Map<string, ZipEntryMeta>();
  const allEntries: ZipEntryMeta[] = [];
  const entryNames: string[] = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdEnd || view.getUint32(pos, true) !== CD_SIGNATURE) {
      return err({ kind: 'invalid_zip', message: 'corrupt ZIP central directory entry' });
    }

    const flags = view.getUint16(pos + 8, true);
    const compressionMethod = view.getUint16(pos + 10, true);
    let compressedSize = view.getUint32(pos + 20, true);
    let uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    let localHeaderOffset = view.getUint32(pos + 42, true);

    const recordEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd) {
      return err({ kind: 'invalid_zip', message: 'truncated ZIP central directory entry' });
    }

    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
    const name = (flags & 0x0800) !== 0 ? utf8Decoder.decode(nameBytes) : latin1Decoder.decode(nameBytes);

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const extraBytes = bytes.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
      const z64 = parseZip64Extra(
        extraBytes,
        uncompressedSize === 0xffffffff,
        compressedSize === 0xffffffff,
        localHeaderOffset === 0xffffffff,
      );
      if (z64 === undefined) {
        return err({ kind: 'invalid_zip', message: 'invalid ZIP64 extra field' });
      }
      if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize;
      if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset;
    }

    const meta: ZipEntryMeta = {
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    };
    entries.set(name, meta);
    allEntries.push(meta);
    entryNames.push(name);
    pos = recordEnd;
  }

  return ok({ entries, allEntries, entryNames });
};

/** Fast synchronous central-directory entry listing for binary container sniffing (D26). */
export const listZipEntryNames = (
  bytes: Uint8Array,
  maxEntries: number = DEFAULT_SNIFF_MAX_ENTRIES,
): readonly string[] | undefined => {
  const parsed = parseCentralDirectory(bytes, maxEntries);
  return parsed.ok ? parsed.value.entryNames : undefined;
};

/** Safely read a single tiny ZIP entry (such as `mimetype`) for container sniffing without inflating other members (D26). */
export const readSmallZipEntry = (
  bytes: Uint8Array,
  targetLowerName: string,
  maxBytes = 256,
  maxEntries: number = DEFAULT_SNIFF_MAX_ENTRIES,
): Uint8Array | undefined => {
  const parsed = parseCentralDirectory(bytes, maxEntries);
  if (!parsed.ok) return undefined;

  let meta: ZipEntryMeta | undefined;
  for (const entry of parsed.value.entries.values()) {
    if (entry.name.toLowerCase() === targetLowerName) {
      meta = entry;
      break;
    }
  }
  if (meta === undefined) return undefined;
  if (meta.compressionMethod !== 0 && meta.compressionMethod !== 8) return undefined;
  if (meta.uncompressedSize > maxBytes) return undefined;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = meta.localHeaderOffset;
  if (offset + 30 > bytes.byteLength || view.getUint32(offset, true) !== LOCAL_SIGNATURE) {
    return undefined;
  }
  const localNameLen = view.getUint16(offset + 26, true);
  const localExtraLen = view.getUint16(offset + 28, true);
  const dataOffset = offset + 30 + localNameLen + localExtraLen;
  if (dataOffset + meta.compressedSize > bytes.byteLength) return undefined;

  const rawData = bytes.subarray(dataOffset, dataOffset + meta.compressedSize);
  if (meta.compressionMethod === 0) {
    return rawData.byteLength === meta.uncompressedSize ? rawData : undefined;
  }
  const inflated = inflateRawBounded(rawData, maxBytes);
  return inflated.ok && inflated.value.byteLength === meta.uncompressedSize ? inflated.value : undefined;
};

/** Open a ZIP archive with D6/D23 archive resource-limit enforcement (I1, I3). */
export const openGuardedZip = (
  bytes: Uint8Array,
  overrides?: Partial<ArchiveLimits>,
): Result<GuardedZipArchive, ZipGuardError> => {
  const limits = resolveArchiveLimits(overrides);
  const parsed = parseCentralDirectory(bytes, limits.maxEntries);
  if (!parsed.ok) return parsed;

  const { entries, allEntries, entryNames } = parsed.value;
  let declaredTotal = 0;

  for (const entry of allEntries) {
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
      return err({
        kind: 'resource_limit_exceeded',
        message: `archive entry "${entry.name}" uses disallowed compression method (${entry.compressionMethod})`,
      });
    }
    if (entry.uncompressedSize > limits.maxMemberBytes) {
      return err({
        kind: 'resource_limit_exceeded',
        message: `archive member exceeds maxMemberBytes limit (${limits.maxMemberBytes} bytes)`,
      });
    }
    if (entry.compressedSize === 0 && entry.uncompressedSize > 0) {
      return err({
        kind: 'resource_limit_exceeded',
        message: `archive member exceeds maxCompressionRatio limit (${limits.maxCompressionRatio}x)`,
      });
    }
    if (
      entry.uncompressedSize > limits.ratioGraceBytes &&
      entry.compressedSize > 0 &&
      entry.uncompressedSize / entry.compressedSize > limits.maxCompressionRatio
    ) {
      return err({
        kind: 'resource_limit_exceeded',
        message: `archive member exceeds maxCompressionRatio limit (${limits.maxCompressionRatio}x)`,
      });
    }
    declaredTotal += entry.uncompressedSize;
    if (declaredTotal > limits.maxTotalBytes) {
      return err({
        kind: 'resource_limit_exceeded',
        message: `archive total size exceeds maxTotalBytes limit (${limits.maxTotalBytes} bytes)`,
      });
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cache = new Map<string, Uint8Array>();
  let cumulativeReadBytes = 0;

  const readEntry = (name: string): Result<Uint8Array, ZipGuardError> => {
    const cached = cache.get(name);
    if (cached !== undefined) return ok(cached);

    const meta = entries.get(name);
    if (meta === undefined) {
      return err({ kind: 'invalid_zip', message: `missing archive entry "${name}"` });
    }

    const offset = meta.localHeaderOffset;
    if (offset + 30 > bytes.byteLength || view.getUint32(offset, true) !== LOCAL_SIGNATURE) {
      return err({ kind: 'invalid_zip', message: `invalid local file header for "${name}"` });
    }

    const localNameLen = view.getUint16(offset + 26, true);
    const localExtraLen = view.getUint16(offset + 28, true);
    const dataOffset = offset + 30 + localNameLen + localExtraLen;
    if (dataOffset + meta.compressedSize > bytes.byteLength) {
      return err({ kind: 'invalid_zip', message: `truncated archive entry "${name}"` });
    }

    const remainingTotal = limits.maxTotalBytes - cumulativeReadBytes;
    const rawData = bytes.subarray(dataOffset, dataOffset + meta.compressedSize);

    let output: Uint8Array;
    if (meta.compressionMethod === 0) {
      if (meta.compressedSize !== meta.uncompressedSize) {
        return err({ kind: 'invalid_zip', message: `stored entry size mismatch for "${name}"` });
      }
      if (rawData.byteLength > limits.maxMemberBytes) {
        return err({
          kind: 'resource_limit_exceeded',
          message: `archive member exceeds maxMemberBytes limit (${limits.maxMemberBytes} bytes)`,
        });
      }
      if (rawData.byteLength > remainingTotal) {
        return err({
          kind: 'resource_limit_exceeded',
          message: `archive total size exceeds maxTotalBytes limit (${limits.maxTotalBytes} bytes)`,
        });
      }
      output = rawData;
    } else {
      const memberBound = Math.min(limits.maxMemberBytes, remainingTotal);
      const inflated = inflateRawBounded(rawData, memberBound);
      if (!inflated.ok) {
        if (inflated.error === 'limit') {
          if (remainingTotal < limits.maxMemberBytes) {
            return err({
              kind: 'resource_limit_exceeded',
              message: `archive total size exceeds maxTotalBytes limit (${limits.maxTotalBytes} bytes)`,
            });
          }
          return err({
            kind: 'resource_limit_exceeded',
            message: `archive member exceeds maxMemberBytes limit (${limits.maxMemberBytes} bytes)`,
          });
        }
        return err({ kind: 'invalid_zip', message: `corrupt DEFLATE stream for "${name}"` });
      }
      output = inflated.value;

      if (
        output.byteLength > limits.ratioGraceBytes &&
        meta.compressedSize > 0 &&
        output.byteLength / meta.compressedSize > limits.maxCompressionRatio
      ) {
        return err({
          kind: 'resource_limit_exceeded',
          message: `archive member exceeds maxCompressionRatio limit (${limits.maxCompressionRatio}x)`,
        });
      }
      if (output.byteLength !== meta.uncompressedSize) {
        return err({
          kind: 'invalid_zip',
          message: `decompressed size mismatch for "${name}"`,
        });
      }
    }

    cumulativeReadBytes += output.byteLength;
    cache.set(name, output);
    return ok(output);
  };

  const lowerIndex = new Map<string, string>();
  for (const entryName of entryNames) {
    const lower = entryName.toLowerCase();
    if (!lowerIndex.has(lower)) lowerIndex.set(lower, entryName);
  }

  const readEntryCaseInsensitive = (name: string): Result<Uint8Array | undefined, ZipGuardError> => {
    if (entries.has(name)) {
      return readEntry(name);
    }
    const matched = lowerIndex.get(name.toLowerCase());
    if (matched === undefined) return ok(undefined);
    return readEntry(matched);
  };

  return ok({
    entries,
    entryNames,
    readEntry,
    readEntryCaseInsensitive,
  });
};
