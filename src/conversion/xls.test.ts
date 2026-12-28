import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConverterName, ok } from '../shared/types.ts';
import type { Converter, ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { convert } from './verbs.ts';
import { xlsConverter } from './xls.ts';
import { xlsxConverter } from './xlsx.ts';

const encoder = new TextEncoder();

const registry = (extra: readonly Converter[] = []): ConverterRegistry => ({
  converters: [...extra, xlsConverter, xlsxConverter, plainTextConverter],
});

const biffRecord = (id: number, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(4 + body.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, id, true);
  dv.setUint16(2, body.byteLength, true);
  out.set(body, 4);
  return out;
};

const concatBytes = (parts: readonly Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
};

const wrapWorkbookInOle2 = (workbookBytes: Uint8Array, streamName = 'Workbook'): Uint8Array => {
  const sectorSize = 512;
  const wbSectors = Math.max(8, Math.ceil(workbookBytes.byteLength / sectorSize)); // >= 4096B so regular FAT stream
  const totalSectors = 2 + wbSectors; // sec 0 = FAT, sec 1 = Dir, sec 2.. = Workbook
  const out = new Uint8Array((1 + totalSectors) * sectorSize);
  const hv = new DataView(out.buffer, 0, 512);

  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 0x0003, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, 1, true);
  hv.setUint32(48, 1, true);
  hv.setUint32(56, 4096, true);
  hv.setUint32(60, 0xfffffffe, true);
  hv.setUint32(68, 0xfffffffe, true);
  hv.setUint32(76, 0, true);
  for (let i = 1; i < 109; i++) hv.setUint32(76 + i * 4, 0xffffffff, true);

  const fat = new DataView(out.buffer, sectorSize, sectorSize);
  for (let i = 0; i < 128; i++) fat.setUint32(i * 4, 0xffffffff, true);
  fat.setUint32(0, 0xfffffffd, true);
  fat.setUint32(4, 0xfffffffe, true);
  for (let s = 0; s < wbSectors; s++) {
    fat.setUint32((2 + s) * 4, s + 1 < wbSectors ? 2 + s + 1 : 0xfffffffe, true);
  }

  const writeEntry = (slot: number, name: string, type: number, child: number, start: number, size: number): void => {
    const base = 2 * sectorSize + slot * 128;
    const dv = new DataView(out.buffer, base, 128);
    for (let i = 0; i < name.length; i++) dv.setUint16(i * 2, name.charCodeAt(i), true);
    dv.setUint16(64, (name.length + 1) * 2, true);
    out[base + 66] = type;
    dv.setUint32(68, 0xffffffff, true);
    dv.setUint32(72, 0xffffffff, true);
    dv.setUint32(76, child, true);
    dv.setUint32(116, start, true);
    dv.setUint32(120, size, true);
  };

  const declaredSize = Math.max(4096, workbookBytes.byteLength);
  writeEntry(0, 'Root Entry', 5, 1, 0xfffffffe, 0);
  writeEntry(1, streamName, 2, 0xffffffff, 2, declaredSize);
  out.set(workbookBytes, 3 * sectorSize);
  return out;
};

describe('xlsConverter (OD-1, OD-2, OD-12, OD-18)', () => {
  it('sniffs and converts upstream test.xls matching upstream test.xlsx output exactly (OD-2, OD-12, D24, D26)', async () => {
    const xlsBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.xls')));
    const xlsxBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.xlsx')));

    const xlsResult = await convert(registry(), { kind: 'bytes', bytes: xlsBytes });
    const xlsxResult = await convert(registry(), { kind: 'bytes', bytes: xlsxBytes });

    expect(xlsResult.ok).toBe(true);
    expect(xlsxResult.ok).toBe(true);
    if (!xlsResult.ok || !xlsxResult.ok) return;

    expect(xlsResult.value.markdown).toBe(xlsxResult.value.markdown);
    expect(xlsResult.value.markdown).toContain('## 09060124-b5e7-4717-9d07-3c046eb');
    expect(xlsResult.value.markdown).toContain('6ff4173b-42a5-4784-9b19-f49caff4d93d');
    expect(xlsResult.value.markdown).toContain('affc7dad-52dc-4b98-9b5d-51e65d8a8ad0');
  });

  it('decodes BIFF8 SST CONTINUE splits, NUMBER, RK, BOOLERR, LABEL, and FORMULA+STRING records (OD-12, D24)', async () => {
    const bofGlobals = biffRecord(
      0x0809,
      Uint8Array.from([0x00, 0x06, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]),
    );
    const bofSheet = biffRecord(
      0x0809,
      Uint8Array.from([0x00, 0x06, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]),
    );
    const eof = biffRecord(0x000a, new Uint8Array(0));

    // SST with 1 string ("HelloWorld") split mid-string across SST + CONTINUE (switching from 8-bit to UTF-16LE!)
    const sstHead = new Uint8Array(8 + 3 + 5);
    const shv = new DataView(sstHead.buffer);
    shv.setUint32(0, 1, true); // cstTotal
    shv.setUint32(4, 1, true); // cstUnique
    shv.setUint16(8, 10, true); // cch = 10 ("HelloWorld")
    sstHead[10] = 0x00; // compressed 8-bit for first 5 chars
    sstHead.set(encoder.encode('Hello'), 11);

    const contBody = new Uint8Array(1 + 10);
    contBody[0] = 0x01; // UTF-16LE for remaining 5 chars ("World")
    const cbv = new DataView(contBody.buffer, 1);
    const tail = 'World';
    for (let i = 0; i < tail.length; i++) cbv.setUint16(i * 2, tail.charCodeAt(i), true);

    const sstRec = biffRecord(0x00fc, sstHead);
    const contRec = biffRecord(0x003c, contBody);

    // Build placeholder BOUNDSHEET (offset patched below)
    const sheetName = 'Metrics';
    const bsBody = new Uint8Array(8 + sheetName.length);
    const bsv = new DataView(bsBody.buffer);
    bsv.setUint16(4, 0x0000, true); // worksheet
    bsBody[6] = sheetName.length;
    bsBody[7] = 0x00;
    bsBody.set(encoder.encode(sheetName), 8);

    const globalsPrefixLen =
      bofGlobals.byteLength + (4 + bsBody.byteLength) + sstRec.byteLength + contRec.byteLength + eof.byteLength;
    bsv.setUint32(0, globalsPrefixLen, true);
    const boundsheetRec = biffRecord(0x0085, bsBody);

    // Row 0: A0=LABELSST(0 -> "HelloWorld"), B0=LABEL("Val"), C0=LABEL("Ok"), D0=LABEL("Calc")
    const makeLabelSst = (row: number, col: number, idx: number): Uint8Array => {
      const b = new Uint8Array(10);
      const dv = new DataView(b.buffer);
      dv.setUint16(0, row, true);
      dv.setUint16(2, col, true);
      dv.setUint32(6, idx, true);
      return biffRecord(0x00fd, b);
    };
    const makeLabel = (row: number, col: number, text: string): Uint8Array => {
      const b = new Uint8Array(9 + text.length);
      const dv = new DataView(b.buffer);
      dv.setUint16(0, row, true);
      dv.setUint16(2, col, true);
      dv.setUint16(6, text.length, true);
      b[8] = 0x00;
      b.set(encoder.encode(text), 9);
      return biffRecord(0x0204, b);
    };
    const makeNumber = (row: number, col: number, val: number): Uint8Array => {
      const b = new Uint8Array(14);
      const dv = new DataView(b.buffer);
      dv.setUint16(0, row, true);
      dv.setUint16(2, col, true);
      dv.setFloat64(6, val, true);
      return biffRecord(0x0203, b);
    };
    const makeRkIntDiv100 = (row: number, col: number, scaledInt: number): Uint8Array => {
      const b = new Uint8Array(10);
      const dv = new DataView(b.buffer);
      dv.setUint16(0, row, true);
      dv.setUint16(2, col, true);
      dv.setUint32(6, ((scaledInt << 2) | 0x03) >>> 0, true);
      return biffRecord(0x027e, b);
    };
    const makeBoolErr = (row: number, col: number, val: number, isErr: number): Uint8Array => {
      const b = new Uint8Array(8);
      const dv = new DataView(b.buffer);
      dv.setUint16(0, row, true);
      dv.setUint16(2, col, true);
      b[6] = val;
      b[7] = isErr;
      return biffRecord(0x0205, b);
    };
    const makeFormulaString = (row: number, col: number, text: string): Uint8Array => {
      const f = new Uint8Array(20);
      const fv = new DataView(f.buffer);
      fv.setUint16(0, row, true);
      fv.setUint16(2, col, true);
      f[6] = 0x00; // string follows
      fv.setUint16(12, 0xffff, true);
      const s = new Uint8Array(3 + text.length);
      const sv = new DataView(s.buffer);
      sv.setUint16(0, text.length, true);
      s[2] = 0x00;
      s.set(encoder.encode(text), 3);
      return concatBytes([biffRecord(0x0006, f), biffRecord(0x0207, s)]);
    };

    const workbook = concatBytes([
      bofGlobals,
      boundsheetRec,
      sstRec,
      contRec,
      eof,
      bofSheet,
      makeLabelSst(0, 0, 0),
      makeLabel(0, 1, 'Price'),
      makeLabel(0, 2, 'Flag'),
      makeLabel(0, 3, 'Formula'),
      makeNumber(1, 0, 3.5),
      makeRkIntDiv100(1, 1, 1999),
      makeBoolErr(1, 2, 1, 0),
      makeFormulaString(1, 3, 'computed|ok'),
      eof,
    ]);

    const oleBytes = wrapWorkbookInOle2(workbook);
    const result = await convert(registry(), { kind: 'bytes', bytes: oleBytes });

    expect(result).toEqual({
      ok: true,
      value: {
        markdown: [
          '## Metrics',
          '| HelloWorld | Price | Flag | Formula |',
          '| --- | --- | --- | --- |',
          '| 3.5 | 19.99 | TRUE | computed\\|ok |',
        ].join('\n'),
        warnings: [],
      },
    });
  });

  it('refuses non-OLE2 bytes, OLE2 containers missing Workbook, and corrupt BIFF streams immediately without fallback (OD-18, D19, I5)', async () => {
    const genericFallback: Converter = {
      name: ConverterName('GenericXlsFallback'),
      priority: 'generic',
      extensions: ['.xls'],
      mediaTypes: [],
      match: () => true,
      convert: async () => ok({ markdown: 'SHOULD NOT RUN', warnings: [] }),
    };

    const notOle = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: encoder.encode('Not a valid XLS workbook'),
      streamInfo: { extension: '.xls', charset: 'utf-8' },
    });
    expect(notOle).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (XLS: invalid XLS: invalid OLE2 container)',
        attempts: [{ converterName: ConverterName('XLS'), message: 'invalid XLS: invalid OLE2 container' }],
      },
    });

    const missingWorkbook = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: wrapWorkbookInOle2(new Uint8Array(4096), 'OtherStream'),
      streamInfo: { extension: '.xls' },
    });
    expect(missingWorkbook).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (XLS: invalid XLS: missing Workbook stream)',
        attempts: [{ converterName: ConverterName('XLS'), message: 'invalid XLS: missing Workbook stream' }],
      },
    });

    const badBiff = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: wrapWorkbookInOle2(new Uint8Array(4096), 'Workbook'),
      streamInfo: { extension: '.xls' },
    });
    expect(badBiff).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (XLS: invalid XLS: invalid BIFF workbook header)',
        attempts: [{ converterName: ConverterName('XLS'), message: 'invalid XLS: invalid BIFF workbook header' }],
      },
    });
  });
});
