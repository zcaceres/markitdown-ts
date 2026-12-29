import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ConverterName, ok } from '../shared/types.ts';
import { epubConverter } from './epub.ts';
import type { Converter, ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { convert } from './verbs.ts';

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
  converters: [...extra, epubConverter, plainTextConverter],
});

describe('epubConverter (OD-1, OD-2, OD-3, OD-4, OD-5, OD-17, OD-18)', () => {
  it('converts upstream test.epub with hintless binary sniffing into Dublin Core metadata and spine chapters (OD-2, OD-3, D24, D26)', async () => {
    const bytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.epub')));
    const result = await convert(registry(), { kind: 'bytes', bytes });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.title).toBe('Test EPUB Document');
    expect(result.value.warnings).toEqual([]);
    expect(result.value.markdown).toContain('**Title:** Test EPUB Document');
    expect(result.value.markdown).toContain('**Authors:** Test Author');
    expect(result.value.markdown).toContain('**Language:** en');
    expect(result.value.markdown).toContain('**Description:** A test EPUB document for MarkItDown testing');
    expect(result.value.markdown).toContain('**Identifier:** test-book-id');
    expect(result.value.markdown).toContain('# Chapter 1: Test Content');
    expect(result.value.markdown).toContain('* A bullet point');
    expect(result.value.markdown).toContain('# Chapter 2: More Content');
    expect(result.value.markdown).toContain('> This is a blockquote for testing.');
  });

  it('extracts nested child XML Dublin Core metadata and resolves percent-encoded UTF-8, literally-encoded, and parent-relative spine paths (OD-3, OD-4, D24)', async () => {
    const epub = buildZip([
      { name: 'mimetype', content: 'application/epub+zip', method: 0 },
      {
        name: 'META-INF/container.xml',
        content:
          '<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/meta/package.opf"/></rootfiles></container>',
      },
      {
        name: 'OEBPS/meta/package.opf',
        content: [
          '<opf:package xmlns:opf="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">',
          '<opf:metadata>',
          '<dc:title><span>Nested</span> <em>Title</em></dc:title>',
          '<dc:creator>Ada Lovelace</dc:creator>',
          '<dc:creator>Grace Hopper</dc:creator>',
          '<dc:publisher>Press Co</dc:publisher>',
          '<dc:date>2026</dc:date>',
          '<dc:identifier>12345</dc:identifier>',
          '</opf:metadata>',
          '<opf:manifest>',
          '<opf:item id="c1" href="../chapters/caf%C3%A9%20one.xhtml"/>',
          '<opf:item id="c2" href="../chapters/lit%20two.xhtml#section1"/>',
          '</opf:manifest>',
          '<opf:spine>',
          '<opf:itemref idref="c1"/>',
          '<opf:itemref idref="c2"/>',
          '</opf:spine>',
          '</opf:package>',
        ].join(''),
      },
      {
        name: 'OEBPS/chapters/café one.xhtml',
        content: '<html><body><h1>Café Chapter</h1><p>Percent-decoded UTF-8 path.</p></body></html>',
      },
      {
        name: 'OEBPS/chapters/lit%20two.xhtml',
        content: '<html><body><h1>Literal Path</h1><p>Literally-encoded filename.</p></body></html>',
      },
    ]);

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: epub,
      streamInfo: { extension: '.epub' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Nested Title',
        markdown: [
          '**Title:** Nested Title',
          '**Authors:** Ada Lovelace, Grace Hopper',
          '**Publisher:** Press Co',
          '**Date:** 2026',
          '**Identifier:** 12345',
          '',
          '# Café Chapter',
          '',
          'Percent-decoded UTF-8 path.',
          '',
          '# Literal Path',
          '',
          'Literally-encoded filename.',
        ].join('\n'),
        warnings: [],
      },
    });
  });

  it('truncates inline data image URIs by default in EPUB chapters and preserves them when keepDataUris is enabled (OD-5, D10, D24)', async () => {
    const epub = buildZip([
      { name: 'mimetype', content: 'application/epub+zip', method: 0 },
      {
        name: 'META-INF/container.xml',
        content: '<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>',
      },
      {
        name: 'content.opf',
        content:
          '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Art</dc:title></metadata><manifest><item id="c1" href="ch1.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>',
      },
      {
        name: 'ch1.xhtml',
        content:
          '<html><body><p><img alt="Cover" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="/></p></body></html>',
      },
    ]);

    const truncated = await convert(registry(), {
      kind: 'bytes',
      bytes: epub,
      streamInfo: { extension: '.epub' },
    });
    expect(truncated.ok).toBe(true);
    if (truncated.ok) {
      expect(truncated.value.markdown).toContain('![Cover](data:image/png;base64...)');
      expect(truncated.value.markdown).not.toContain('iVBORw0KGgo');
    }

    const preserved = await convert(
      registry(),
      {
        kind: 'bytes',
        bytes: epub,
        streamInfo: { extension: '.epub' },
      },
      { keepDataUris: true },
    );
    expect(preserved.ok).toBe(true);
    if (preserved.ok) {
      expect(preserved.value.markdown).toContain('![Cover](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)');
    }
  });

  it('stops dispatch immediately with resource_limit_exceeded when archive limits are breached (OD-17, D6, D23, I3, I5)', async () => {
    let fallbackCalled = false;
    const genericFallback: Converter = {
      name: ConverterName('GenericFallback'),
      priority: 'generic',
      extensions: ['.epub'],
      mediaTypes: ['application/epub+zip'],
      match: () => true,
      convert: async () => {
        fallbackCalled = true;
        return ok({ markdown: 'fallback', warnings: [] });
      },
    };

    const bytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.epub')));
    const result = await convert(
      registry([genericFallback]),
      { kind: 'bytes', bytes, streamInfo: { extension: '.epub' } },
      { archiveLimits: { maxMemberBytes: 200 } },
    );

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'resource_limit_exceeded',
        message: 'archive member exceeds maxMemberBytes limit (200 bytes)',
      },
    });
    expect(fallbackCalled).toBe(false);
  });

  it('stops dispatch immediately on corrupt or structurally incomplete declared EPUBs without fallback (OD-18, D19, I5)', async () => {
    const corrupt = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('not a zip'),
      streamInfo: { extension: '.epub', charset: 'utf-8' },
    });
    expect(corrupt).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (EPUB: invalid EPUB: invalid ZIP archive)',
        attempts: [{ converterName: ConverterName('EPUB'), message: 'invalid EPUB: invalid ZIP archive' }],
      },
    });

    const missingContainer = buildZip([{ name: 'hello.txt', content: 'hi' }]);
    const incomplete = await convert(registry(), {
      kind: 'bytes',
      bytes: missingContainer,
      streamInfo: { mediaType: 'application/epub+zip' },
    });
    expect(incomplete.ok).toBe(false);
    if (!incomplete.ok) {
      expect(incomplete.error.kind).toBe('conversion_failed');
      expect(incomplete.error.message).toContain('missing META-INF/container.xml');
    }
  });

  it('strips URI fragments and queries before percent-decoding spine hrefs so literal # and ? filenames resolve (OD-4, D24)', async () => {
    const epub = buildZip([
      { name: 'mimetype', content: 'application/epub+zip', method: 0 },
      {
        name: 'META-INF/container.xml',
        content: '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      },
      {
        name: 'OEBPS/content.opf',
        content: [
          '<package xmlns:dc="http://purl.org/dc/elements/1.1/">',
          '<metadata><dc:title>Special Chars</dc:title></metadata>',
          '<manifest>',
          '<item id="c1" href="chap1.xhtml#sec1"/>',
          '<item id="c2" href="part%231.xhtml"/>',
          '<item id="c3" href="why%3F.xhtml"/>',
          '</manifest>',
          '<spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine>',
          '</package>',
        ].join(''),
      },
      {
        name: 'OEBPS/chap1.xhtml',
        content: '<html><body><h1>Chapter One</h1><p>Fragment stripped.</p></body></html>',
      },
      {
        name: 'OEBPS/part#1.xhtml',
        content: '<html><body><h1>Part #1</h1><p>Hash chapter.</p></body></html>',
      },
      {
        name: 'OEBPS/why?.xhtml',
        content: '<html><body><h1>Why?</h1><p>Question chapter.</p></body></html>',
      },
    ]);

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: epub,
      streamInfo: { extension: '.epub' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Special Chars',
        markdown: [
          '**Title:** Special Chars',
          '',
          '# Chapter One',
          '',
          'Fragment stripped.',
          '',
          '# Part #1',
          '',
          'Hash chapter.',
          '',
          '# Why?',
          '',
          'Question chapter.',
        ].join('\n'),
        warnings: [],
      },
    });
  });
});
