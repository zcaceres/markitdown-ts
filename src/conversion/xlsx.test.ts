import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ConverterName, ok } from '../shared/types.ts';
import type { Converter, ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { convert } from './verbs.ts';
import { repairSheetViewShowZeroes, xlsxConverter } from './xlsx.ts';

const encoder = new TextEncoder();

const buildZip = (
  entries: readonly { readonly name: string; readonly content: string; readonly method?: number }[],
): Uint8Array => {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const raw = encoder.encode(entry.content);
    const method = entry.method ?? 8;
    const compressed = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;

    const local = new Uint8Array(30 + nameBytes.byteLength + compressed.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compressed.byteLength, true);
    lv.setUint32(22, raw.byteLength, true);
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
    cv.setUint32(24, raw.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.byteLength;
  }

  const cdOffset = offset;
  const cdSize = cdParts.reduce((sum, p) => sum + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const out = new Uint8Array(cdOffset + cdSize + 22);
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

const registry = (extra: readonly Converter[] = []): ConverterRegistry => ({
  converters: [...extra, xlsxConverter, plainTextConverter],
});

const SS_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

describe('xlsxConverter (OD-1, OD-2, OD-11, OD-17, OD-18)', () => {
  it('sniffs and converts upstream test.xlsx into per-sheet Markdown tables in workbook order (OD-2, OD-11, D24, D26)', async () => {
    const bytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.xlsx')));
    const result = await convert(registry(), { kind: 'bytes', bytes });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.markdown).toContain('## Sheet1\n| Alpha | Beta | Gamma | Delta |');
    expect(result.value.markdown).toContain('| 58 | 6ff4173b-42a5-4784-9b19-f49caff4d93d | 22 | 9 |');
    expect(result.value.markdown).toContain('## 09060124-b5e7-4717-9d07-3c046eb\n| ColA | ColB | ColC | ColD |');
    expect(result.value.markdown).toContain('| 13 | 14 | 15 | affc7dad-52dc-4b98-9b5d-51e65d8a8ad0 |');
  });

  it('handles shared rich-text strings, inlineStr, booleans, formulas, errors, sparse columns, and pipe/newline escaping (OD-11, D10, D24)', async () => {
    const workbookXml = `<workbook xmlns="${SS_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const relsXml = `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
    const sstXml = `<sst xmlns="${SS_NS}"><si><r><t>Rich </t></r><r><t>Header</t></r><rPh sb="0" eb="1"><t>IGNORED</t></rPh></si><si><t>a|b\nc</t></si></sst>`;
    const sheetXml = `<worksheet xmlns="${SS_NS}"><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>ColC</t></is></c><c r="D1" t="str"><v>Flag</v></c></row>
      <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>42.5</v></c><c r="C2" t="e"><v>#N/A</v></c><c r="D2" t="b"><v>1</v></c></row>
      <row r="3"><c r="A3" t="b"><v>0</v></c></row>
    </sheetData></worksheet>`;

    const bytes = buildZip([
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: relsXml },
      { name: 'xl/sharedStrings.xml', content: sstXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result).toEqual({
      ok: true,
      value: {
        markdown: [
          '## Data',
          '| Rich Header |  | ColC | Flag |',
          '| --- | --- | --- | --- |',
          '| a\\|b c | 42.5 | #N/A | TRUE |',
          '| FALSE |  |  |  |',
        ].join('\n'),
        warnings: [],
      },
    });
  });

  it('repairs legacy <sheetView showZeroes> attributes without mutating cell values (OD-11, D24)', async () => {
    const rawSheet =
      '<worksheet><sheetViews><sheetView workbookViewId="0" showZeroes="1"/></sheetViews><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>showZeroes</t></is></c></row></sheetData></worksheet>';
    const repaired = repairSheetViewShowZeroes(rawSheet);
    expect(repaired).toContain('<sheetView workbookViewId="0" showZeros="1"/>');
    expect(repaired).toContain('<t>showZeroes</t>');

    const bytes = buildZip([
      {
        name: 'xl/workbook.xml',
        content: `<workbook xmlns="${SS_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="Zeros" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content: `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content: `<worksheet xmlns="${SS_NS}"><sheetViews><sheetView workbookViewId="0" showZeroes="1"/></sheetViews><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Key</t></is></c><c r="B1" t="inlineStr"><is><t>Value</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>showZeroes</t></is></c><c r="B2"><v>0</v></c></row></sheetData></worksheet>`,
      },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result).toEqual({
      ok: true,
      value: {
        markdown: '## Zeros\n| Key | Value |\n| --- | --- |\n| showZeroes | 0 |',
        warnings: [],
      },
    });
  });

  it('stops immediately with resource_limit_exceeded when archiveLimits are exceeded without falling back (OD-17, D6, D23, I3, I5)', async () => {
    const genericFallback: Converter = {
      name: ConverterName('GenericXlsxFallback'),
      priority: 'generic',
      extensions: ['.xlsx'],
      mediaTypes: [],
      match: () => true,
      convert: async () => ok({ markdown: 'SHOULD NOT RUN', warnings: [] }),
    };

    const bytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.xlsx')));
    const result = await convert(
      registry([genericFallback]),
      { kind: 'bytes', bytes, streamInfo: { extension: '.xlsx' } },
      { archiveLimits: { maxMemberBytes: 200 } },
    );

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'resource_limit_exceeded',
        message: 'archive member exceeds maxMemberBytes limit (200 bytes)',
      },
    });
  });

  it('refuses corrupt ZIP, missing xl/workbook.xml, and malformed worksheet XML immediately without fallback (OD-18, D19, I5)', async () => {
    const genericFallback: Converter = {
      name: ConverterName('GenericXlsxFallback'),
      priority: 'generic',
      extensions: ['.xlsx'],
      mediaTypes: [],
      match: () => true,
      convert: async () => ok({ markdown: 'SHOULD NOT RUN', warnings: [] }),
    };

    const corrupt = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: encoder.encode('Not a valid XLSX archive'),
      streamInfo: { extension: '.xlsx', charset: 'utf-8' },
    });
    expect(corrupt).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (XLSX: invalid XLSX: invalid ZIP archive)',
        attempts: [{ converterName: ConverterName('XLSX'), message: 'invalid XLSX: invalid ZIP archive' }],
      },
    });

    const missingWorkbook = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: buildZip([{ name: '[Content_Types].xml', content: '<Types/>' }]),
      streamInfo: { extension: '.xlsx' },
    });
    expect(missingWorkbook).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (XLSX: invalid XLSX: missing xl/workbook.xml)',
        attempts: [{ converterName: ConverterName('XLSX'), message: 'invalid XLSX: missing xl/workbook.xml' }],
      },
    });

    const malformedSheet = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: buildZip([
        {
          name: 'xl/workbook.xml',
          content: `<workbook xmlns="${SS_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="Broken" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        },
        {
          name: 'xl/_rels/workbook.xml.rels',
          content: `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
        },
        {
          name: 'xl/worksheets/sheet1.xml',
          content: '<worksheet><sheetData><row></worksheet>',
        },
      ]),
      streamInfo: { extension: '.xlsx' },
    });
    expect(malformedSheet).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (XLSX: invalid XLSX: malformed worksheet "Broken")',
        attempts: [{ converterName: ConverterName('XLSX'), message: 'invalid XLSX: malformed worksheet "Broken"' }],
      },
    });
  });

  it('does not mutate CDATA or commented cell text during showZeroes repair and skips TargetMode=External worksheet relationships (OD-11, D24)', async () => {
    const rawWithCdata =
      '<worksheet><!-- <sheetView showZeroes="1"/> --><sheetViews><sheetView workbookViewId="0" showZeroes="1"/></sheetViews><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t><![CDATA[<sheetView showZeroes="1">]]></t></is></c></row></sheetData></worksheet>';
    const repaired = repairSheetViewShowZeroes(rawWithCdata);
    expect(repaired).toContain('<!-- <sheetView showZeroes="1"/> -->');
    expect(repaired).toContain('<sheetView workbookViewId="0" showZeros="1"/>');
    expect(repaired).toContain('<![CDATA[<sheetView showZeroes="1">]]>');

    const bytes = buildZip([
      {
        name: 'xl/workbook.xml',
        content: `<workbook xmlns="${SS_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="ExtSheet" sheetId="1" r:id="rId1"/><sheet name="RealSheet" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content: `<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="file:///etc/passwd" TargetMode="External"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content: `<worksheet xmlns="${SS_NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>DECOY_SHEET1</t></is></c></row></sheetData></worksheet>`,
      },
      {
        name: 'xl/worksheets/sheet2.xml',
        content: `<worksheet xmlns="${SS_NS}"><sheetViews><sheetView workbookViewId="0" showZeroes="1"/></sheetViews><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t><![CDATA[<sheetView showZeroes="1">]]></t></is></c></row></sheetData></worksheet>`,
      },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result).toEqual({
      ok: true,
      value: {
        markdown: '## RealSheet\n| <sheetView showZeroes="1"> |\n| --- |',
        warnings: [],
      },
    });
  });
});
