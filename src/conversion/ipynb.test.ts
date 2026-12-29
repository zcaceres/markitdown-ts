import { describe, expect, it } from 'vitest';
import { ConverterName } from '../shared/types.ts';
import { ipynbConverter } from './ipynb.ts';
import type { ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { convert } from './verbs.ts';

const encoder = new TextEncoder();

const registry = (): ConverterRegistry => ({
  converters: [ipynbConverter, plainTextConverter],
});

describe('ipynbConverter (CC-12, CC-17, D16, D18, D19)', () => {
  it('converts a notebook with metadata title, kernel language, raw cells, and omitted outputs (CC-12, D16)', async () => {
    const notebook = {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {
        title: 'Analysis Report',
        kernelspec: { language: 'typescript' },
      },
      cells: [
        { cell_type: 'markdown', source: ['# Ignored Heading'] },
        {
          cell_type: 'code',
          source: ['const x = 1;\n', 'console.log(x);'],
          outputs: [{ output_type: 'stream', text: ['1\n'] }],
        },
        { cell_type: 'raw', source: ['raw note'] },
      ],
    };

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(JSON.stringify(notebook)),
      streamInfo: { extension: '.ipynb' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Analysis Report',
        markdown: '# Ignored Heading\n\n```typescript\nconst x = 1;\nconsole.log(x);\n```\n\n```\nraw note\n```',
        warnings: [],
      },
    });
  });

  it('strips UTF-8 BOM, accepts string cell sources, resolves H1 title fallback, and defaults code fence to python (CC-12, D16)', async () => {
    const notebook = {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        { cell_type: 'markdown', source: 'Intro\n# BOM Title\nDetails' },
        { cell_type: 'code', source: 'print(1)' },
      ],
    };
    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode(JSON.stringify(notebook))]);

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: bomBytes,
      streamInfo: { extension: '.ipynb' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'BOM Title',
        markdown: 'Intro\n# BOM Title\nDetails\n\n```python\nprint(1)\n```',
        warnings: [],
      },
    });
  });

  it('sniffs Jupyter Notebooks submitted with generic application/json while letting plain JSON fall through to Plain Text (CC-12, D19)', async () => {
    const notebookJson = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [{ cell_type: 'code', source: ['x = 42'] }],
    });

    const nbResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(notebookJson),
      streamInfo: { mediaType: 'application/json' },
    });
    expect(nbResult).toEqual({
      ok: true,
      value: {
        markdown: '```python\nx = 42\n```',
        warnings: [],
      },
    });

    const plainJson = '{"hello":"world"}';
    const jsonResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(plainJson),
      streamInfo: { mediaType: 'application/json' },
    });
    expect(jsonResult).toEqual({
      ok: true,
      value: {
        markdown: plainJson,
        warnings: [],
      },
    });
  });

  it('refuses malformed .ipynb without falling back to Plain Text even when charset is provided (CC-17, D19)', async () => {
    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('{not valid json'),
      streamInfo: { extension: '.ipynb', charset: 'utf-8' },
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (Ipynb: invalid Jupyter notebook: invalid JSON)',
        attempts: [{ converterName: ConverterName('Ipynb'), message: 'invalid Jupyter notebook: invalid JSON' }],
      },
    });
  });

  it('refuses .ipynb with non-object root or non-array cells without falling back to Plain Text (CC-17, D19)', async () => {
    const nonObject = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('[1, 2, 3]'),
      streamInfo: { mediaType: 'application/x-ipynb+json', charset: 'utf-8' },
    });
    expect(nonObject).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (Ipynb: invalid Jupyter notebook: root must be a JSON object)',
        attempts: [
          { converterName: ConverterName('Ipynb'), message: 'invalid Jupyter notebook: root must be a JSON object' },
        ],
      },
    });

    const badCells = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('{"nbformat":4,"cells":"not-an-array"}'),
      streamInfo: { extension: '.ipynb' },
    });
    expect(badCells).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (Ipynb: invalid Jupyter notebook: cells must be an array)',
        attempts: [
          { converterName: ConverterName('Ipynb'), message: 'invalid Jupyter notebook: cells must be an array' },
        ],
      },
    });
  });

  it('lets non-notebook generic JSON mentioning nbformat and nbformat_minor in string values fall through to Plain Text (CC-12, D19)', async () => {
    const payload = '{"docs":"Jupyter uses nbformat and nbformat_minor keys"}';
    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(payload),
      streamInfo: { extension: '.json' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        markdown: payload,
        warnings: [],
      },
    });
  });

  it('stops dispatch immediately on malformed .ipynb before conflicting binary-sniffed guesses (CC-17, D19, I5)', async () => {
    let pdfCalls = 0;
    const mockPdf = {
      name: ConverterName('MockPdf'),
      priority: 'specific' as const,
      extensions: ['.pdf'],
      mediaTypes: ['application/pdf'],
      match: (input: { readonly streamInfo: { readonly extension?: string; readonly mediaType?: string } }) =>
        input.streamInfo.extension === '.pdf' || input.streamInfo.mediaType === 'application/pdf',
      convert: async () => {
        pdfCalls += 1;
        return { ok: true as const, value: { markdown: 'Sniffed PDF', warnings: [] } };
      },
    };

    const result = await convert(
      { converters: [ipynbConverter, mockPdf, plainTextConverter] },
      {
        kind: 'bytes',
        bytes: encoder.encode('%PDF-1.7\n'),
        streamInfo: { extension: '.ipynb' },
      },
    );

    expect(pdfCalls).toBe(0);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (Ipynb: invalid Jupyter notebook: invalid JSON)',
        attempts: [{ converterName: ConverterName('Ipynb'), message: 'invalid Jupyter notebook: invalid JSON' }],
      },
    });
  });

  it('does not hijack .jsonl or non-application/json media types as Jupyter notebooks (CC-12, D15, D19)', async () => {
    const payload = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      cells: [{ cell_type: 'code', source: ['x=1'] }],
    });

    const jsonlResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(payload),
      streamInfo: { extension: '.jsonl' },
    });
    expect(jsonlResult).toEqual({
      ok: true,
      value: {
        markdown: payload,
        warnings: [],
      },
    });

    expect(
      ipynbConverter.match({
        bytes: encoder.encode('{invalid'),
        streamInfo: { mediaType: 'application/x-ipynb+json-extra' },
        options: {},
      }),
    ).toBe(false);
  });
});
