import { describe, expect, it } from 'vitest';
import { csvConverter } from './csv.ts';
import type { ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { convert } from './verbs.ts';

const encoder = new TextEncoder();

const registry = (): ConverterRegistry => ({
  converters: [csvConverter, plainTextConverter],
});

describe('csvConverter (CC-11, D10, D14, D18)', () => {
  it('converts a standard CSV into a Markdown table', async () => {
    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('Name,Role\r\nAlice,Engineer\r\nBob,Designer\r\n'),
      streamInfo: { extension: '.csv' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        markdown: '| Name | Role |\n| --- | --- |\n| Alice | Engineer |\n| Bob | Designer |',
        warnings: [],
      },
    });
  });

  it('pads ragged rows and header to the widest row without dropping columns (D14)', async () => {
    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('A,B\n1,2,3\n4'),
      streamInfo: { mediaType: 'text/csv' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        markdown: '| A | B |  |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 |  |  |',
        warnings: [],
      },
    });
  });

  it('escapes pipes, preceding backslashes, and embedded newlines inside quoted cells (D14)', async () => {
    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('Col1,Col2,Col3\n"a|b","c\\|d","line1\r\nline2\nline3"\n"he said ""hi""",x,y'),
      streamInfo: { extension: '.csv' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        markdown:
          '| Col1 | Col2 | Col3 |\n| --- | --- | --- |\n| a\\|b | c\\\\\\|d | line1 line2 line3 |\n| he said "hi" | x | y |',
        warnings: [],
      },
    });
  });

  it('strips leading UTF-8 BOM, trims outer blank rows, and handles empty CSVs', async () => {
    const bomCsv = new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode('\nHeader1,Header2\n\nVal1,Val2\n\n')]);
    const withBom = await convert(registry(), {
      kind: 'bytes',
      bytes: bomCsv,
      streamInfo: { extension: '.csv' },
    });
    expect(withBom).toEqual({
      ok: true,
      value: {
        markdown: '| Header1 | Header2 |\n| --- | --- |\n| Val1 | Val2 |',
        warnings: [],
      },
    });

    const empty = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('\n\r\n'),
      streamInfo: { extension: '.csv' },
    });
    expect(empty).toEqual({
      ok: true,
      value: { markdown: '', warnings: [] },
    });
  });

  it('honors explicit charset hints and rejects unrecognized charsets (D18)', async () => {
    // "Name,City\n1,café" in Windows-1252
    const win1252Bytes = Uint8Array.from([...encoder.encode('Name,City\n1,caf'), 0xe9]);
    const decoded = await convert(registry(), {
      kind: 'bytes',
      bytes: win1252Bytes,
      streamInfo: { extension: '.csv', charset: 'windows-1252' },
    });
    expect(decoded).toEqual({
      ok: true,
      value: {
        markdown: '| Name | City |\n| --- | --- |\n| 1 | café |',
        warnings: [],
      },
    });

    const badCharset = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('a,b\n1,2'),
      streamInfo: { extension: '.csv', charset: 'bogus-999' },
    });
    expect(badCharset).toEqual({
      ok: false,
      error: {
        kind: 'invalid_input',
        message: 'unrecognized character encoding "bogus-999"',
      },
    });
  });

  it('does not misclassify unrelated CSV-prefixed media types such as text/csv-schema or application/csvm+json (CC-11)', async () => {
    const schema = 'version 1.1\n@totalColumns 2';
    const schemaResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(schema),
      streamInfo: { mediaType: 'text/csv-schema' },
    });
    expect(schemaResult).toEqual({
      ok: true,
      value: {
        markdown: schema,
        warnings: [],
      },
    });

    const csvmResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('{"tables":[]}'),
      streamInfo: { mediaType: 'application/csvm+json' },
    });
    expect(csvmResult).toEqual({
      ok: false,
      error: {
        kind: 'unsupported_format',
        message: 'no converter matched the source input',
      },
    });
  });

  it('normalizes the cp932 charset alias to WHATWG windows-31j on runtimes with Shift_JIS support (CC-11, CC-16, D18)', async () => {
    // Shift_JIS bytes for "名前\n東京"
    const cp932Bytes = Uint8Array.from([0x96, 0xbc, 0x91, 0x4f, 0x0a, 0x93, 0x8c, 0x8b, 0x9e]);
    let supportsShiftJis = true;
    try {
      new TextDecoder('windows-31j');
    } catch {
      supportsShiftJis = false;
    }

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: cp932Bytes,
      streamInfo: { extension: '.csv', charset: 'CP932' },
    });

    if (supportsShiftJis) {
      expect(result).toEqual({
        ok: true,
        value: {
          markdown: '| 名前 |\n| --- |\n| 東京 |',
          warnings: [],
        },
      });
    } else {
      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'invalid_input',
          message: 'unrecognized character encoding "CP932"',
        },
      });
    }
  });
});
