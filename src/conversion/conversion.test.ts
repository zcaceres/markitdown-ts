import { describe, expect, it } from 'vitest';
import { ConverterName, err, ok } from '../shared/types.ts';
import { csvConverter } from './csv.ts';
import { docxConverter } from './docx.ts';
import { epubConverter } from './epub.ts';
import { htmlConverter } from './html.ts';
import { ipynbConverter } from './ipynb.ts';
import type { Converter, ConverterRegistry, SourceInput } from './nouns.ts';
import { outlookMsgConverter } from './outlook-msg.ts';
import { plainTextConverter } from './plain-text.ts';
import { pptxConverter } from './pptx.ts';
import { supportedFormats } from './queries.ts';
import { rssConverter } from './rss.ts';
import { convert, registerConverter } from './verbs.ts';
import { xlsConverter } from './xls.ts';
import { xlsxConverter } from './xlsx.ts';

const encoder = new TextEncoder();

const defaultRegistry = (): ConverterRegistry => ({
  converters: [
    docxConverter,
    pptxConverter,
    xlsxConverter,
    xlsConverter,
    epubConverter,
    outlookMsgConverter,
    csvConverter,
    htmlConverter,
    ipynbConverter,
    rssConverter,
    plainTextConverter,
  ],
});

const streamOf = (chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });

describe('supportedFormats (CC-1)', () => {
  it('returns sorted, deduplicated built-in extensions and media types', () => {
    const formats = supportedFormats(defaultRegistry());

    expect(formats).toEqual({
      extensions: [
        '.atom',
        '.cfg',
        '.conf',
        '.csv',
        '.docx',
        '.env',
        '.epub',
        '.htm',
        '.html',
        '.ini',
        '.ipynb',
        '.json',
        '.jsonl',
        '.log',
        '.markdown',
        '.md',
        '.msg',
        '.pptx',
        '.rss',
        '.text',
        '.toml',
        '.txt',
        '.xls',
        '.xlsx',
        '.xml',
        '.yaml',
        '.yml',
      ],
      mediaTypes: [
        'application/atom+xml',
        'application/csv',
        'application/epub',
        'application/epub+zip',
        'application/excel',
        'application/json',
        'application/markdown',
        'application/rss+xml',
        'application/vnd.ms-excel',
        'application/vnd.ms-outlook',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/x-epub+zip',
        'application/x-ipynb+json',
        'application/xhtml+xml',
        'application/xml',
        'text/*',
        'text/csv',
        'text/html',
      ],
    });
  });
});

describe('convert — stream info derivation (CC-6, CC-7)', () => {
  it('derives media type from a caller-supplied extension hint on bytes', async () => {
    let seenMime: string | undefined;
    const spyRegistry: ConverterRegistry = {
      converters: [
        {
          ...plainTextConverter,
          match: (input) => {
            seenMime = input.streamInfo.mediaType;
            return plainTextConverter.match(input);
          },
        },
      ],
    };

    const input: SourceInput = {
      kind: 'bytes',
      bytes: encoder.encode('hello'),
      streamInfo: { extension: '.json' },
    };

    const result = await convert(spyRegistry, input);

    expect(result).toEqual({
      ok: true,
      value: { markdown: 'hello', warnings: [] },
    });
    expect(seenMime).toBe('application/json');
  });

  it('derives extension from a caller-supplied media type hint on a stream', async () => {
    let seenExtension: string | undefined;
    const spyRegistry: ConverterRegistry = {
      converters: [
        {
          ...plainTextConverter,
          match: (input) => {
            seenExtension = input.streamInfo.extension;
            return plainTextConverter.match(input);
          },
        },
      ],
    };

    const input: SourceInput = {
      kind: 'stream',
      stream: streamOf([encoder.encode('Streamed '), encoder.encode('text')]),
      streamInfo: { mediaType: 'text/plain' },
    };

    const result = await convert(spyRegistry, input);

    expect(result).toEqual({
      ok: true,
      value: { markdown: 'Streamed text', warnings: [] },
    });
    expect(seenExtension).toBe('.txt');
  });

  it('derives .csv from application/csv so a custom .csv converter overrides built-in CSV (CC-4, CC-7)', async () => {
    const customCsv: Converter = {
      name: ConverterName('CustomCsv'),
      priority: 'specific',
      extensions: ['.csv'],
      mediaTypes: [],
      match: (input) => input.streamInfo.extension === '.csv',
      convert: async (input) => ok({ markdown: `CustomCSV: ${new TextDecoder().decode(input.bytes)}`, warnings: [] }),
    };

    const registered = registerConverter(defaultRegistry(), customCsv);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const result = await convert(registered.value, {
      kind: 'bytes',
      bytes: encoder.encode('a,b\n1,2'),
      streamInfo: { mediaType: 'application/csv' },
    });

    expect(result).toEqual({
      ok: true,
      value: { markdown: 'CustomCSV: a,b\n1,2', warnings: [] },
    });
  });

  it('derives .html from application/xhtml+xml so a custom .html converter overrides built-in HTML (CC-4, CC-7)', async () => {
    const customHtml: Converter = {
      name: ConverterName('CustomHtml'),
      priority: 'specific',
      extensions: ['.html'],
      mediaTypes: [],
      match: (input) => input.streamInfo.extension === '.html',
      convert: async () => ok({ markdown: 'CustomHTML', warnings: [] }),
    };

    const registered = registerConverter(defaultRegistry(), customHtml);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const result = await convert(registered.value, {
      kind: 'bytes',
      bytes: encoder.encode('<p>hi</p>'),
      streamInfo: { mediaType: 'application/xhtml+xml' },
    });

    expect(result).toEqual({
      ok: true,
      value: { markdown: 'CustomHTML', warnings: [] },
    });
  });
});

describe('convert — Plain Text and normalization (CC-10, D10, D15, D18)', () => {
  it('normalizes CRLF endings, trailing line whitespace, and 3+ consecutive newlines', async () => {
    const input: SourceInput = {
      kind: 'bytes',
      bytes: encoder.encode('Hello world  \r\n\r\n\r\n\r\nSecond line \t\r\nThird line   '),
      streamInfo: { extension: '.txt' },
    };

    const result = await convert(defaultRegistry(), input);

    expect(result).toEqual({
      ok: true,
      value: {
        markdown: 'Hello world\n\nSecond line\nThird line',
        warnings: [],
      },
    });
  });

  it('decodes Windows-1252 and UTF-16LE plain text using explicit character encoding hints', async () => {
    // "café" in Windows-1252 and "Hi" in UTF-16LE
    const win1252Bytes = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);
    const utf16leBytes = Uint8Array.from([0x48, 0x00, 0x69, 0x00]);

    const win1252Result = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: win1252Bytes,
      streamInfo: { extension: '.txt', charset: 'windows-1252' },
    });
    const utf16leResult = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: utf16leBytes,
      streamInfo: { extension: '.txt', charset: 'utf-16le' },
    });

    expect(win1252Result).toEqual({
      ok: true,
      value: {
        markdown: 'café',
        warnings: [],
      },
    });
    expect(utf16leResult).toEqual({
      ok: true,
      value: {
        markdown: 'Hi',
        warnings: [],
      },
    });
  });

  it('converts text-configuration files such as YAML and TOML by extension', async () => {
    const yamlResult = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: encoder.encode('name: markitdown\nversion: 1'),
      streamInfo: { extension: '.YAML' },
    });
    const tomlResult = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: encoder.encode('[pkg]\nname = "markitdown"'),
      streamInfo: { extension: '.toml' },
    });

    expect(yamlResult).toEqual({
      ok: true,
      value: { markdown: 'name: markitdown\nversion: 1', warnings: [] },
    });
    expect(tomlResult).toEqual({
      ok: true,
      value: { markdown: '[pkg]\nname = "markitdown"', warnings: [] },
    });
  });

  it('converts untyped bytes when an explicit character encoding hint is provided', async () => {
    const result = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: encoder.encode('Bare text with charset'),
      streamInfo: { charset: 'utf-8' },
    });

    expect(result).toEqual({
      ok: true,
      value: { markdown: 'Bare text with charset', warnings: [] },
    });
  });
});

describe('convert — typed refusals (CC-15, CC-16, D5, D15, D18, I2)', () => {
  it('returns unsupported_format for unknown binary bytes with no text hints', async () => {
    const result = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: Uint8Array.from([0xff, 0x00, 0xfe, 0x01]),
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'unsupported_format',
        message: 'no converter matched the source input',
      },
    });
  });

  it('returns invalid_input for an unrecognized character encoding hint without throwing', async () => {
    const result = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: encoder.encode('Hello'),
      streamInfo: { extension: '.txt', charset: 'bogus-999' },
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'invalid_input',
        message: 'unrecognized character encoding "bogus-999"',
      },
    });
  });

  it('derives missing extension or media type when the counterpart hint is blank (CC-6, CC-7)', async () => {
    let seenFromBlankExt: { extension?: string; mediaType?: string } | undefined;
    let seenFromBlankMime: { extension?: string; mediaType?: string } | undefined;

    const spyRegistry = (capture: (info: { extension?: string; mediaType?: string }) => void): ConverterRegistry => ({
      converters: [
        {
          ...plainTextConverter,
          match: (input) => {
            capture(input.streamInfo);
            return plainTextConverter.match(input);
          },
        },
      ],
    });

    const res1 = await convert(
      spyRegistry((info) => {
        seenFromBlankExt = info;
      }),
      {
        kind: 'bytes',
        bytes: encoder.encode('hello'),
        streamInfo: { extension: '   ', mediaType: 'text/plain' },
      },
    );
    const res2 = await convert(
      spyRegistry((info) => {
        seenFromBlankMime = info;
      }),
      {
        kind: 'bytes',
        bytes: encoder.encode('hello'),
        streamInfo: { extension: '.txt', mediaType: '  ' },
      },
    );

    expect(res1.ok).toBe(true);
    expect(seenFromBlankExt?.extension).toBe('.txt');
    expect(seenFromBlankExt?.mediaType).toBe('text/plain');

    expect(res2.ok).toBe(true);
    expect(seenFromBlankMime?.extension).toBe('.txt');
    expect(seenFromBlankMime?.mediaType).toBe('text/plain');
  });

  it('returns io_failure without throwing when reading an errored stream (D5, I2)', async () => {
    const brokenStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('stream read aborted'));
      },
    });

    const result = await convert(defaultRegistry(), {
      kind: 'stream',
      stream: brokenStream,
      streamInfo: { mediaType: 'text/plain' },
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'io_failure',
        message: 'failed to read source stream: stream read aborted',
      },
    });
  });

  it('returns invalid_input without throwing when given an already-locked stream (D5, I2)', async () => {
    const lockedStream = streamOf([encoder.encode('hello')]);
    const reader = lockedStream.getReader();

    try {
      const result = await convert(defaultRegistry(), {
        kind: 'stream',
        stream: lockedStream,
        streamInfo: { mediaType: 'text/plain' },
      });

      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'invalid_input',
          message: 'source stream is already locked',
        },
      });
    } finally {
      reader.releaseLock();
    }
  });
});

describe('convert — media type charset parameter and Plain Text data URI scope (CC-7, CC-10, CC-16, D10, D20)', () => {
  it('extracts charset parameter from mediaType (including quoted and uppercase forms) when charset is omitted', async () => {
    const win1252Bytes = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);

    const unquoted = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: win1252Bytes,
      streamInfo: { mediaType: 'text/plain; charset=windows-1252' },
    });
    const quoted = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: win1252Bytes,
      streamInfo: { mediaType: 'TEXT/PLAIN; format=flowed; CHARSET="windows-1252"' },
    });

    expect(unquoted).toEqual({
      ok: true,
      value: { markdown: 'café', warnings: [] },
    });
    expect(quoted).toEqual({
      ok: true,
      value: { markdown: 'café', warnings: [] },
    });
  });

  it('prefers an explicit charset hint over a media type charset parameter', async () => {
    const win1252Bytes = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);

    const result = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: win1252Bytes,
      streamInfo: {
        mediaType: 'text/plain; charset=bogus-999',
        charset: 'windows-1252',
      },
    });

    expect(result).toEqual({
      ok: true,
      value: { markdown: 'café', warnings: [] },
    });
  });

  it('returns invalid_input when a media type charset parameter is unrecognized', async () => {
    const result = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: encoder.encode('Hello'),
      streamInfo: { mediaType: 'text/plain; charset=bogus-999' },
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'invalid_input',
        message: 'unrecognized character encoding "bogus-999"',
      },
    });
  });

  it('preserves literal inline data URIs in Plain Text and Markdown inputs (D10)', async () => {
    const raw = '![img](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk)';
    const result = await convert(defaultRegistry(), {
      kind: 'bytes',
      bytes: encoder.encode(raw),
      streamInfo: { extension: '.md' },
    });

    expect(result).toEqual({
      ok: true,
      value: { markdown: raw, warnings: [] },
    });
  });
});

const makeExtConverter = (
  name: string,
  priority: 'specific' | 'generic',
  extension: string,
  run: Converter['convert'],
  mediaTypes: readonly string[] = [],
): Converter => ({
  name: ConverterName(name),
  priority,
  extensions: [extension],
  mediaTypes,
  match: (input) => input.streamInfo.extension === extension,
  convert: run,
});

describe('registerConverter and priority dispatch (CC-2, CC-3, CC-4, CC-5, D4, D8, D10)', () => {
  it('rejects a converter with a blank name without mutating the registry', () => {
    const base = defaultRegistry();
    const invalid = makeExtConverter('   ', 'specific', '.myext', async () => ok({ markdown: 'x', warnings: [] }));

    const registered = registerConverter(base, invalid);

    expect(registered).toEqual({
      ok: false,
      error: {
        kind: 'invalid_input',
        message: 'converter name must not be empty',
      },
    });
  });

  it('adds newly registered extensions and media types to supportedFormats and normalizes custom output (CC-2, CC-3)', async () => {
    const custom = makeExtConverter(
      'CustomFmt',
      'specific',
      '.myext',
      async (input) => ok({ markdown: `Custom: ${new TextDecoder().decode(input.bytes)}`, warnings: [] }),
      ['application/x-myext'],
    );
    const registered = registerConverter(defaultRegistry(), custom);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const formats = supportedFormats(registered.value);
    expect(formats.extensions).toContain('.myext');
    expect(formats.mediaTypes).toContain('application/x-myext');

    const result = await convert(registered.value, {
      kind: 'bytes',
      bytes: encoder.encode('hello  \r\n\r\n\r\nworld '),
      streamInfo: { extension: '.myext' },
    });
    expect(result).toEqual({
      ok: true,
      value: { markdown: 'Custom: hello\n\nworld', warnings: [] },
    });
  });

  it('tries later specific registrations ahead of earlier specific and built-in converters (CC-4)', async () => {
    const first = makeExtConverter('FirstTxt', 'specific', '.txt', async () =>
      ok({ markdown: 'from first', warnings: [] }),
    );
    const second = makeExtConverter('SecondTxt', 'specific', '.txt', async () =>
      ok({ markdown: 'from second', warnings: [] }),
    );

    const step1 = registerConverter(defaultRegistry(), first);
    expect(step1.ok).toBe(true);
    if (!step1.ok) return;
    const step2 = registerConverter(step1.value, second);
    expect(step2.ok).toBe(true);
    if (!step2.ok) return;

    const result = await convert(step2.value, {
      kind: 'bytes',
      bytes: encoder.encode('hi'),
      streamInfo: { extension: '.txt' },
    });
    expect(result).toEqual({
      ok: true,
      value: { markdown: 'from second', warnings: [] },
    });
  });

  it('runs a matching specific converter before a generic converter even if generic was registered later (CC-5)', async () => {
    const specific = makeExtConverter('SpecificDemo', 'specific', '.demo', async () =>
      ok({ markdown: 'specific', warnings: [] }),
    );
    const generic = makeExtConverter('GenericDemo', 'generic', '.demo', async () =>
      ok({ markdown: 'generic', warnings: [] }),
    );

    const step1 = registerConverter(defaultRegistry(), specific);
    expect(step1.ok).toBe(true);
    if (!step1.ok) return;
    const step2 = registerConverter(step1.value, generic);
    expect(step2.ok).toBe(true);
    if (!step2.ok) return;

    const result = await convert(step2.value, {
      kind: 'bytes',
      bytes: encoder.encode('demo'),
      streamInfo: { extension: '.demo' },
    });
    expect(result).toEqual({
      ok: true,
      value: { markdown: 'specific', warnings: [] },
    });
  });
});

describe('multi-guess sniffing, fallback, and terminal short-circuiting (CC-8, CC-9, CC-17, CC-18, D8, I5)', () => {
  it('tries content-sniffed guess when caller extension hint disagrees with binary signature (CC-8)', async () => {
    const pdfConverter: Converter = {
      name: ConverterName('MockPdf'),
      priority: 'specific',
      extensions: ['.pdf'],
      mediaTypes: ['application/pdf'],
      match: (input) => input.streamInfo.extension === '.pdf' || input.streamInfo.mediaType === 'application/pdf',
      convert: async () => ok({ markdown: 'Sniffed PDF', warnings: [] }),
    };

    const registered = registerConverter(defaultRegistry(), pdfConverter);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const result = await convert(registered.value, {
      kind: 'bytes',
      bytes: encoder.encode('%PDF-1.7\n'),
      streamInfo: { extension: '.unknown' },
    });

    expect(result).toEqual({
      ok: true,
      value: { markdown: 'Sniffed PDF', warnings: [] },
    });
  });

  it('falls back to a lower-priority matching converter on a non-terminal error (CC-9)', async () => {
    const flaky = makeExtConverter('FlakyTxt', 'specific', '.txt', async () =>
      err({ kind: 'conversion_failed', message: 'parser crashed' }),
    );

    const registered = registerConverter(defaultRegistry(), flaky);
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const result = await convert(registered.value, {
      kind: 'bytes',
      bytes: encoder.encode('fallback ok'),
      streamInfo: { extension: '.txt' },
    });

    expect(result).toEqual({
      ok: true,
      value: { markdown: 'fallback ok', warnings: [] },
    });
  });

  it('reports all failed converter attempts in dispatch order when none succeeds (CC-17)', async () => {
    const badOne = makeExtConverter('BadOne', 'specific', '.broken', async () =>
      err({ kind: 'conversion_failed', message: 'first failure' }),
    );
    const badTwo = makeExtConverter('BadTwo', 'specific', '.broken', async () =>
      err({ kind: 'conversion_failed', message: 'second failure' }),
    );

    const step1 = registerConverter(defaultRegistry(), badOne);
    expect(step1.ok).toBe(true);
    if (!step1.ok) return;
    const step2 = registerConverter(step1.value, badTwo);
    expect(step2.ok).toBe(true);
    if (!step2.ok) return;

    const result = await convert(step2.value, {
      kind: 'bytes',
      bytes: encoder.encode('payload'),
      streamInfo: { extension: '.broken' },
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (BadTwo: second failure; BadOne: first failure)',
        attempts: [
          { converterName: ConverterName('BadTwo'), message: 'second failure' },
          { converterName: ConverterName('BadOne'), message: 'first failure' },
        ],
      },
    });
  });

  it('stops dispatch immediately on terminal resource-limit and enrichment errors without invoking generic converters (CC-18, I5)', async () => {
    let genericCalled = false;
    const spyPlain: Converter = {
      ...plainTextConverter,
      convert: async (input) => {
        genericCalled = true;
        return plainTextConverter.convert(input);
      },
    };
    const limitTrip = makeExtConverter('LimitTrip', 'specific', '.txt', async () =>
      err({ kind: 'resource_limit_exceeded', message: 'archive limit exceeded' }),
    );
    const enrichmentTrip = makeExtConverter('LlmTrip', 'specific', '.txt', async () =>
      err({ kind: 'enrichment_failed', message: 'vision llm request failed' }),
    );

    const withLimit = registerConverter({ converters: [spyPlain] }, limitTrip);
    expect(withLimit.ok).toBe(true);
    if (!withLimit.ok) return;

    const limitResult = await convert(withLimit.value, {
      kind: 'bytes',
      bytes: encoder.encode('hello'),
      streamInfo: { extension: '.txt' },
    });
    expect(limitResult).toEqual({
      ok: false,
      error: { kind: 'resource_limit_exceeded', message: 'archive limit exceeded' },
    });
    expect(genericCalled).toBe(false);

    const withEnrichment = registerConverter({ converters: [spyPlain] }, enrichmentTrip);
    expect(withEnrichment.ok).toBe(true);
    if (!withEnrichment.ok) return;

    const enrichmentResult = await convert(withEnrichment.value, {
      kind: 'bytes',
      bytes: encoder.encode('hello'),
      streamInfo: { extension: '.txt' },
    });
    expect(enrichmentResult).toEqual({
      ok: false,
      error: { kind: 'enrichment_failed', message: 'vision llm request failed' },
    });
    expect(genericCalled).toBe(false);
  });

  it('treats synonymous extensions resolving to the same media type (.jpeg and .jpg) as compatible without duplicate attempts (CC-8, D8)', async () => {
    let calls = 0;
    const failJpeg: Converter = {
      name: ConverterName('FailJpeg'),
      priority: 'specific',
      extensions: ['.jpg', '.jpeg'],
      mediaTypes: ['image/jpeg'],
      match: (input) => input.streamInfo.mediaType === 'image/jpeg',
      convert: async () => {
        calls++;
        return err({ kind: 'conversion_failed', message: 'corrupt jpeg' });
      },
    };

    const result = await convert(
      { converters: [failJpeg] },
      {
        kind: 'bytes',
        bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]),
        streamInfo: { extension: '.jpeg' },
      },
    );

    expect(calls).toBe(1);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (FailJpeg: corrupt jpeg)',
        attempts: [{ converterName: ConverterName('FailJpeg'), message: 'corrupt jpeg' }],
      },
    });
  });

  it('merges compatible no-hint binary signatures into a single sniffed guess (CC-8, D8)', async () => {
    let seenInfo: { extension?: string; mediaType?: string } | undefined;
    const pdfConverter: Converter = {
      name: ConverterName('PdfOnly'),
      priority: 'specific',
      extensions: ['.pdf'],
      mediaTypes: ['application/pdf'],
      match: (input) => {
        seenInfo = input.streamInfo;
        return input.streamInfo.mediaType === 'application/pdf';
      },
      convert: async () => ok({ markdown: 'PDF content', warnings: [] }),
    };

    const result = await convert(
      { converters: [pdfConverter] },
      {
        kind: 'bytes',
        bytes: encoder.encode('%PDF-1.7\n'),
      },
    );

    expect(result).toEqual({ ok: true, value: { markdown: 'PDF content', warnings: [] } });
    expect(seenInfo).toEqual({ extension: '.pdf', mediaType: 'application/pdf' });
  });

  it('runs each failing converter at most once across conflicting guesses and bare fallback, and omits caller charset on conflicting binary guesses (CC-9, D8)', async () => {
    const seenCharsetsOnSniffed: Array<string | undefined> = [];
    let wildcardCalls = 0;

    const wildcardFail: Converter = {
      name: ConverterName('AppWildFail'),
      priority: 'specific',
      extensions: [],
      mediaTypes: ['application/*'],
      match: (input) => (input.streamInfo.mediaType ?? '').startsWith('application/'),
      convert: async () => {
        wildcardCalls++;
        return err({ kind: 'conversion_failed', message: 'app fail' });
      },
    };

    const pdfSpy: Converter = {
      name: ConverterName('PdfSpy'),
      priority: 'specific',
      extensions: ['.pdf'],
      mediaTypes: ['application/pdf'],
      match: (input) => {
        if (input.streamInfo.mediaType === 'application/pdf') {
          seenCharsetsOnSniffed.push(input.streamInfo.charset);
        }
        return false;
      },
      convert: async () => ok({ markdown: 'unused', warnings: [] }),
    };

    const result = await convert(
      { converters: [wildcardFail, pdfSpy] },
      {
        kind: 'bytes',
        bytes: encoder.encode('%PDF-1.7\n'),
        streamInfo: { mediaType: 'application/octet-stream', charset: 'utf-8' },
      },
    );

    expect(wildcardCalls).toBe(1);
    expect(seenCharsetsOnSniffed).toEqual([undefined]);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (AppWildFail: app fail)',
        attempts: [{ converterName: ConverterName('AppWildFail'), message: 'app fail' }],
      },
    });
  });

  it('isolates unexpected exceptions thrown in custom match() and convert() callbacks (CC-9, CC-17, D21, I2)', async () => {
    const throwingMatch: Converter = {
      name: ConverterName('BrokenMatch'),
      priority: 'specific',
      extensions: ['.txt'],
      mediaTypes: [],
      match: () => {
        throw new Error('match exploded');
      },
      convert: async () => ok({ markdown: 'never', warnings: [] }),
    };

    const matchFallback = await convert(
      { converters: [throwingMatch, plainTextConverter] },
      {
        kind: 'bytes',
        bytes: encoder.encode('still works'),
        streamInfo: { extension: '.txt' },
      },
    );
    expect(matchFallback).toEqual({
      ok: true,
      value: { markdown: 'still works', warnings: [] },
    });

    const throwingConvert = makeExtConverter('BrokenConvert', 'specific', '.broken', async () => {
      throw new Error('convert exploded');
    });

    const convertFailure = await convert(
      { converters: [throwingConvert] },
      {
        kind: 'bytes',
        bytes: encoder.encode('payload'),
        streamInfo: { extension: '.broken' },
      },
    );
    expect(convertFailure).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (BrokenConvert: convert exploded)',
        attempts: [{ converterName: ConverterName('BrokenConvert'), message: 'convert exploded' }],
      },
    });
  });

  it('stops dispatch before later guesses and bare fallback on terminal invalid_input errors (CC-18, D8, I5)', async () => {
    let laterCalled = false;
    const invalidFirst = makeExtConverter('InvalidFirst', 'specific', '.unknown', async () =>
      err({ kind: 'invalid_input', message: 'bad option' }),
    );
    const pdfSecond: Converter = {
      name: ConverterName('PdfSecond'),
      priority: 'specific',
      extensions: ['.pdf'],
      mediaTypes: ['application/pdf'],
      match: (input) => input.streamInfo.mediaType === 'application/pdf',
      convert: async () => {
        laterCalled = true;
        return ok({ markdown: 'pdf', warnings: [] });
      },
    };
    const bareCatchAll: Converter = {
      name: ConverterName('BareCatchAll'),
      priority: 'generic',
      extensions: [],
      mediaTypes: [],
      match: () => true,
      convert: async () => {
        laterCalled = true;
        return ok({ markdown: 'bare', warnings: [] });
      },
    };

    const result = await convert(
      { converters: [invalidFirst, pdfSecond, bareCatchAll] },
      {
        kind: 'bytes',
        bytes: encoder.encode('%PDF-1.7\n'),
        streamInfo: { extension: '.unknown' },
      },
    );

    expect(result).toEqual({
      ok: false,
      error: { kind: 'invalid_input', message: 'bad option' },
    });
    expect(laterCalled).toBe(false);
  });

  it('ignores bare dot extensions in supportedFormats and Stream Info normalization (CC-2, CC-6)', async () => {
    const dotConverter: Converter = {
      name: ConverterName('DotExt'),
      priority: 'specific',
      extensions: ['.', '  .  ', '.ok'],
      mediaTypes: [],
      match: () => false,
      convert: async () => ok({ markdown: '', warnings: [] }),
    };

    expect(supportedFormats({ converters: [dotConverter] })).toEqual({
      extensions: ['.ok'],
      mediaTypes: [],
    });

    let seenExtension: string | undefined;
    const spy: Converter = {
      ...plainTextConverter,
      match: (input) => {
        seenExtension = input.streamInfo.extension;
        return plainTextConverter.match(input);
      },
    };

    const result = await convert(
      { converters: [spy] },
      {
        kind: 'bytes',
        bytes: encoder.encode('hello'),
        streamInfo: { extension: '.', mediaType: 'text/plain' },
      },
    );

    expect(result.ok).toBe(true);
    expect(seenExtension).toBe('.txt');
  });
});
