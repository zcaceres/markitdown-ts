import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import type { ConversionResult, Converter, ConverterFailure, ConverterInput } from './nouns.ts';
import { openOle2 } from './ole2.ts';
import { baseMediaType } from './plain-text.ts';
import { formatSheetsMarkdown, type SpreadsheetSheet } from './xlsx.ts';

const XLS_EXTENSIONS: readonly string[] = ['.xls'];
const XLS_MEDIA_TYPES: readonly string[] = ['application/vnd.ms-excel', 'application/excel'];

const REC_EOF = 0x000a;
const REC_FILEPASS = 0x002f;
const REC_CONTINUE = 0x003c;
const REC_CODEPAGE = 0x0042;
const REC_BOUNDSHEET = 0x0085;
const REC_MULRK = 0x00bd;
const REC_RSTRING = 0x00d6;
const REC_SST = 0x00fc;
const REC_LABELSST = 0x00fd;
const REC_FORMULA = 0x0006;
const REC_NUMBER = 0x0203;
const REC_LABEL = 0x0204;
const REC_BOOLERR = 0x0205;
const REC_STRING = 0x0207;
const REC_RK = 0x027e;
const REC_ARRAY = 0x0221;
const REC_TABLE = 0x0236;
const REC_SHRFMLA = 0x04bc;
const REC_BOF_BIFF8 = 0x0809;
const REC_BOF_BIFF5 = 0x0409;
const REC_BOF_BIFF4 = 0x0209;
const REC_BOF_BIFF2 = 0x0009;

const BIFF_ERRORS: Readonly<Record<number, string>> = {
  0: '#NULL!',
  7: '#DIV/0!',
  15: '#VALUE!',
  23: '#REF!',
  29: '#NAME?',
  36: '#NUM!',
  42: '#N/A',
};

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const matchesXlsHint = (input: ConverterInput): boolean => {
  const ext = input.streamInfo.extension;
  if (ext !== undefined && XLS_EXTENSIONS.includes(normalizeExtension(ext))) {
    return true;
  }
  const mediaType = baseMediaType(input.streamInfo.mediaType);
  return mediaType !== undefined && XLS_MEDIA_TYPES.includes(mediaType);
};

const xlsInvalid = (reason: string): ConverterFailure => ({
  kind: 'conversion_failed',
  message: `invalid XLS: ${reason}`,
  stopFallback: true,
});

const isBofRecord = (id: number): boolean =>
  id === REC_BOF_BIFF8 || id === REC_BOF_BIFF5 || id === REC_BOF_BIFF4 || id === REC_BOF_BIFF2;

type BiffRecord = {
  readonly id: number;
  readonly offset: number;
  readonly body: Uint8Array;
};

const readRecordAt = (
  stream: Uint8Array,
  pos: number,
): { readonly rec: BiffRecord; readonly nextPos: number } | undefined => {
  if (pos < 0 || pos + 4 > stream.byteLength) return undefined;
  const dv = new DataView(stream.buffer, stream.byteOffset + pos, 4);
  const id = dv.getUint16(0, true);
  const len = dv.getUint16(2, true);
  if (pos + 4 + len > stream.byteLength) return undefined;
  return {
    rec: { id, offset: pos, body: stream.subarray(pos + 4, pos + 4 + len) },
    nextPos: pos + 4 + len,
  };
};

const decodeCompressedChars = (bytes: Uint8Array, offset: number, count: number): string => {
  let out = '';
  const end = Math.min(bytes.byteLength, offset + count);
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
};

const decodeUtf16LeChars = (bytes: Uint8Array, offset: number, count: number): string => {
  const maxBytes = Math.min(bytes.byteLength - offset, count * 2);
  if (maxBytes <= 0) return '';
  const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, maxBytes);
  let out = '';
  for (let i = 0; i + 1 < maxBytes; i += 2) {
    out += String.fromCharCode(dv.getUint16(i, true));
  }
  return out;
};

const decodeBiff8ShortString = (body: Uint8Array, offset: number): string => {
  if (offset + 2 > body.byteLength) return '';
  const cch = body[offset] ?? 0;
  const flags = body[offset + 1] ?? 0;
  const isUtf16 = (flags & 0x01) !== 0;
  return isUtf16 ? decodeUtf16LeChars(body, offset + 2, cch) : decodeCompressedChars(body, offset + 2, cch);
};

const decodeBiff8LongString = (body: Uint8Array, offset: number): string => {
  if (offset + 3 > body.byteLength) return '';
  const dv = new DataView(body.buffer, body.byteOffset + offset, body.byteLength - offset);
  const cch = dv.getUint16(0, true);
  const flags = body[offset + 2] ?? 0;
  const isUtf16 = (flags & 0x01) !== 0;
  const hasExt = (flags & 0x04) !== 0;
  const hasRich = (flags & 0x08) !== 0;
  let pos = offset + 3;
  if (hasRich) pos += 2;
  if (hasExt) pos += 4;
  return isUtf16 ? decodeUtf16LeChars(body, pos, cch) : decodeCompressedChars(body, pos, cch);
};

const decodeBiff5CodepageString = (bytes: Uint8Array, offset: number, len: number, codepage: number): string => {
  const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + len));
  const label = codepage === 65001 ? 'utf-8' : codepage === 1200 ? 'utf-16le' : 'windows-1252';
  try {
    return new TextDecoder(label, { fatal: false }).decode(slice);
  } catch {
    return new TextDecoder('iso-8859-1').decode(slice);
  }
};

class SstCursor {
  private chunkIdx = 0;
  private offset = 0;
  private readonly chunks: readonly Uint8Array[];

  constructor(chunks: readonly Uint8Array[]) {
    this.chunks = chunks;
  }

  private advanceIfEmpty(): boolean {
    while (this.chunkIdx < this.chunks.length) {
      const chunk = this.chunks[this.chunkIdx];
      if (chunk !== undefined && this.offset < chunk.byteLength) return true;
      this.chunkIdx++;
      this.offset = 0;
    }
    return false;
  }

  readByte(): number | undefined {
    if (!this.advanceIfEmpty()) return undefined;
    const chunk = this.chunks[this.chunkIdx];
    if (chunk === undefined) return undefined;
    return chunk[this.offset++];
  }

  readUint16(): number | undefined {
    const b0 = this.readByte();
    const b1 = this.readByte();
    if (b0 === undefined || b1 === undefined) return undefined;
    return b0 | (b1 << 8);
  }

  readUint32(): number | undefined {
    const b0 = this.readByte();
    const b1 = this.readByte();
    const b2 = this.readByte();
    const b3 = this.readByte();
    if (b0 === undefined || b1 === undefined || b2 === undefined || b3 === undefined) return undefined;
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }

  skipBytes(count: number): boolean {
    let remaining = count;
    while (remaining > 0) {
      if (!this.advanceIfEmpty()) return false;
      const chunk = this.chunks[this.chunkIdx];
      if (chunk === undefined) return false;
      const avail = chunk.byteLength - this.offset;
      const step = Math.min(avail, remaining);
      this.offset += step;
      remaining -= step;
    }
    return true;
  }

  readChars(cch: number, initialUtf16: boolean): string | undefined {
    let remaining = cch;
    let isUtf16 = initialUtf16;
    let out = '';

    while (remaining > 0) {
      const current = this.chunks[this.chunkIdx];
      if (current === undefined || this.offset >= current.byteLength) {
        this.chunkIdx++;
        this.offset = 0;
        const nextChunk = this.chunks[this.chunkIdx];
        if (nextChunk === undefined || nextChunk.byteLength === 0) return undefined;
        // BIFF8 CONTINUE record starting mid-string begins with a 1-byte compression flag
        const contFlags = nextChunk[this.offset++] ?? 0;
        isUtf16 = (contFlags & 0x01) !== 0;
        continue;
      }

      const bytesPerChar = isUtf16 ? 2 : 1;
      const availChars = Math.floor((current.byteLength - this.offset) / bytesPerChar);
      if (availChars <= 0) return undefined;
      const take = Math.min(remaining, availChars);
      out += isUtf16
        ? decodeUtf16LeChars(current, this.offset, take)
        : decodeCompressedChars(current, this.offset, take);
      this.offset += take * bytesPerChar;
      remaining -= take;
    }

    return out;
  }
}

const parseSst = (chunks: readonly Uint8Array[]): readonly string[] => {
  const cursor = new SstCursor(chunks);
  const total = cursor.readUint32();
  const unique = cursor.readUint32();
  if (total === undefined || unique === undefined) return [];

  const strings: string[] = [];
  const cap = Math.min(unique, 1_000_000);
  for (let i = 0; i < cap; i++) {
    const cch = cursor.readUint16();
    const flags = cursor.readByte();
    if (cch === undefined || flags === undefined) break;

    const isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;

    let rtCount = 0;
    if (hasRich) {
      const rt = cursor.readUint16();
      if (rt === undefined) break;
      rtCount = rt;
    }

    let extSize = 0;
    if (hasExt) {
      const ext = cursor.readUint32();
      if (ext === undefined) break;
      extSize = ext;
    }

    const text = cursor.readChars(cch, isUtf16);
    if (text === undefined) break;
    strings.push(text);

    if (rtCount > 0 && !cursor.skipBytes(rtCount * 4)) break;
    if (extSize > 0 && !cursor.skipBytes(extSize)) break;
  }

  return strings;
};

const rkScratch = new ArrayBuffer(8);
const rkScratchView = new DataView(rkScratch);

const decodeRk = (rk: number): number => {
  let value: number;
  if ((rk & 0x02) !== 0) {
    // Signed 30-bit integer (JS >> preserves sign bit)
    value = rk >> 2;
  } else {
    rkScratchView.setUint32(0, 0, true);
    rkScratchView.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
    value = rkScratchView.getFloat64(0, true);
  }
  if ((rk & 0x01) !== 0) {
    value /= 100;
  }
  return value;
};

const formatNumber = (value: number): string => {
  if (!Number.isFinite(value)) return '';
  if (Object.is(value, -0) || value === 0) return '0';
  return String(value);
};

type BoundSheet = {
  readonly name: string;
  readonly offset: number;
  readonly sheetType: number;
};

const parseWorksheetSubstream = (
  stream: Uint8Array,
  startOffset: number,
  sharedStrings: readonly string[],
  isBiff8: boolean,
  codepage: number,
): readonly (readonly string[])[] => {
  const first = readRecordAt(stream, startOffset);
  if (first === undefined || !isBofRecord(first.rec.id)) {
    return [];
  }

  const rowMap = new Map<number, Map<number, string>>();
  const setCell = (row: number, col: number, value: string): void => {
    if (row < 0 || col < 0 || col >= 16_384) return;
    let cols = rowMap.get(row);
    if (cols === undefined) {
      cols = new Map();
      rowMap.set(row, cols);
    }
    cols.set(col, value);
  };

  let pos = first.nextPos;
  let pendingFormula: { readonly row: number; readonly col: number } | undefined;

  while (pos < stream.byteLength) {
    const step = readRecordAt(stream, pos);
    if (step === undefined) break;
    const { rec, nextPos } = step;
    pos = nextPos;

    if (rec.id === REC_EOF) break;

    if (rec.id === REC_STRING && pendingFormula !== undefined) {
      const text = isBiff8
        ? decodeBiff8LongString(rec.body, 0)
        : rec.body.byteLength >= 2
          ? decodeBiff5CodepageString(
              rec.body,
              2,
              new DataView(rec.body.buffer, rec.body.byteOffset, 2).getUint16(0, true),
              codepage,
            )
          : '';
      setCell(pendingFormula.row, pendingFormula.col, text);
      pendingFormula = undefined;
      continue;
    }

    if (rec.id !== REC_SHRFMLA && rec.id !== REC_ARRAY && rec.id !== REC_TABLE) {
      pendingFormula = undefined;
    }

    const body = rec.body;
    switch (rec.id) {
      case REC_LABELSST: {
        if (body.byteLength < 10) break;
        const dv = new DataView(body.buffer, body.byteOffset, 10);
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        const sstIdx = dv.getUint32(6, true);
        setCell(row, col, sharedStrings[sstIdx] ?? '');
        break;
      }
      case REC_LABEL:
      case REC_RSTRING: {
        if (body.byteLength < 8) break;
        const dv = new DataView(body.buffer, body.byteOffset, 8);
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        const text = isBiff8
          ? decodeBiff8LongString(body, 6)
          : decodeBiff5CodepageString(body, 8, dv.getUint16(6, true), codepage);
        setCell(row, col, text);
        break;
      }
      case REC_NUMBER: {
        if (body.byteLength < 14) break;
        const dv = new DataView(body.buffer, body.byteOffset, 14);
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        setCell(row, col, formatNumber(dv.getFloat64(6, true)));
        break;
      }
      case REC_RK: {
        if (body.byteLength < 10) break;
        const dv = new DataView(body.buffer, body.byteOffset, 10);
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        setCell(row, col, formatNumber(decodeRk(dv.getUint32(6, true))));
        break;
      }
      case REC_MULRK: {
        if (body.byteLength < 12) break;
        const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
        const row = dv.getUint16(0, true);
        const colFirst = dv.getUint16(2, true);
        const colLast = dv.getUint16(body.byteLength - 2, true);
        const count = colLast - colFirst + 1;
        for (let i = 0; i < count; i++) {
          const rkOffset = 4 + i * 6 + 2;
          if (rkOffset + 4 > body.byteLength - 2) break;
          setCell(row, colFirst + i, formatNumber(decodeRk(dv.getUint32(rkOffset, true))));
        }
        break;
      }
      case REC_BOOLERR: {
        if (body.byteLength < 8) break;
        const dv = new DataView(body.buffer, body.byteOffset, 8);
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        const val = body[6] ?? 0;
        const isErr = body[7] ?? 0;
        if (isErr === 0) {
          setCell(row, col, val !== 0 ? 'TRUE' : 'FALSE');
        } else {
          setCell(row, col, BIFF_ERRORS[val] ?? `#ERR:${val}`);
        }
        break;
      }
      case REC_FORMULA: {
        if (body.byteLength < 14) break;
        const dv = new DataView(body.buffer, body.byteOffset, 14);
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        const marker = dv.getUint16(12, true);
        if (marker === 0xffff) {
          const kind = body[6] ?? 0;
          if (kind === 0x00) {
            pendingFormula = { row, col };
          } else if (kind === 0x01) {
            setCell(row, col, (body[8] ?? 0) !== 0 ? 'TRUE' : 'FALSE');
          } else if (kind === 0x02) {
            const errCode = body[8] ?? 0;
            setCell(row, col, BIFF_ERRORS[errCode] ?? `#ERR:${errCode}`);
          } else if (kind === 0x03) {
            setCell(row, col, '');
          }
        } else {
          setCell(row, col, formatNumber(dv.getFloat64(6, true)));
        }
        break;
      }
      default:
        break;
    }
  }

  const sortedRowIndices = [...rowMap.keys()].sort((a, b) => a - b);
  const rows: string[][] = [];
  for (const rIdx of sortedRowIndices) {
    const cols = rowMap.get(rIdx);
    if (cols === undefined) continue;
    let maxCol = -1;
    for (const cIdx of cols.keys()) {
      if (cIdx > maxCol) maxCol = cIdx;
    }
    if (maxCol < 0) continue;
    const rowArr = Array.from({ length: maxCol + 1 }, (_v, c) => cols.get(c) ?? '');
    if (rowArr.some((cell) => cell.trim() !== '')) {
      rows.push(rowArr);
    }
  }
  return rows;
};

/** Built-in pure universal legacy binary XLS (OLE2/BIFF8) converter (OD-1, OD-2, OD-12, OD-18, D1, D10, D19, D24, I1). */
export const xlsConverter: Converter = {
  name: ConverterName('XLS'),
  priority: 'specific',
  extensions: XLS_EXTENSIONS,
  mediaTypes: XLS_MEDIA_TYPES,
  match: matchesXlsHint,
  convert: async (input: ConverterInput): Promise<Result<ConversionResult, ConverterFailure>> => {
    const opened = openOle2(input.bytes);
    if (!opened.ok) {
      return err(xlsInvalid(opened.error));
    }

    const wbRead = opened.value.readStreamCaseInsensitive('Workbook');
    if (!wbRead.ok) {
      return err(xlsInvalid(wbRead.error));
    }
    let stream = wbRead.value;
    if (stream === undefined) {
      const bookRead = opened.value.readStreamCaseInsensitive('Book');
      if (!bookRead.ok) return err(xlsInvalid(bookRead.error));
      stream = bookRead.value;
    }
    if (stream === undefined) {
      return err(xlsInvalid('missing Workbook stream'));
    }

    const first = readRecordAt(stream, 0);
    if (first === undefined || !isBofRecord(first.rec.id) || first.rec.body.byteLength < 4) {
      return err(xlsInvalid('invalid BIFF workbook header'));
    }

    const bofView = new DataView(first.rec.body.buffer, first.rec.body.byteOffset, 4);
    const biffVersion = bofView.getUint16(0, true);
    const isBiff8 = biffVersion >= 0x0600;

    let codepage = 1252;
    const boundSheets: BoundSheet[] = [];
    let sstChunks: Uint8Array[] = [];

    let pos = first.nextPos;
    while (pos < stream.byteLength) {
      const step = readRecordAt(stream, pos);
      if (step === undefined) break;
      const { rec, nextPos } = step;
      pos = nextPos;

      if (rec.id === REC_EOF) break;
      if (rec.id === REC_FILEPASS) {
        return err(xlsInvalid('encrypted XLS workbooks are not supported'));
      }

      if (rec.id === REC_CODEPAGE && rec.body.byteLength >= 2) {
        codepage = new DataView(rec.body.buffer, rec.body.byteOffset, 2).getUint16(0, true);
      } else if (rec.id === REC_BOUNDSHEET && rec.body.byteLength >= 8) {
        const dv = new DataView(rec.body.buffer, rec.body.byteOffset, 6);
        const offset = dv.getUint32(0, true);
        const grbit = dv.getUint16(4, true);
        const sheetType = (grbit >> 8) & 0xff;
        const name = isBiff8
          ? decodeBiff8ShortString(rec.body, 6)
          : decodeBiff5CodepageString(rec.body, 7, rec.body[6] ?? 0, codepage);
        boundSheets.push({ name: name || `Sheet${boundSheets.length + 1}`, offset, sheetType });
      } else if (rec.id === REC_SST) {
        sstChunks = [rec.body];
        while (pos < stream.byteLength) {
          const peek = readRecordAt(stream, pos);
          if (peek === undefined || peek.rec.id !== REC_CONTINUE) break;
          sstChunks.push(peek.rec.body);
          pos = peek.nextPos;
        }
      }
    }

    const sharedStrings = sstChunks.length > 0 ? parseSst(sstChunks) : [];
    const sheets: SpreadsheetSheet[] = [];

    for (const bs of boundSheets) {
      if (bs.sheetType !== 0x00) continue; // skip charts/macros
      const rows = parseWorksheetSubstream(stream, bs.offset, sharedStrings, isBiff8, codepage);
      sheets.push({ name: bs.name, rows });
    }

    return ok({
      markdown: formatSheetsMarkdown(sheets),
      warnings: [],
    });
  },
};
