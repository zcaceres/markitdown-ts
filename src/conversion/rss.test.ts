import { describe, expect, it } from 'vitest';
import { ConverterName } from '../shared/types.ts';
import type { ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { rssConverter } from './rss.ts';
import { convert } from './verbs.ts';

const encoder = new TextEncoder();

const registry = (): ConverterRegistry => ({
  converters: [rssConverter, plainTextConverter],
});

describe('rssConverter (CC-14, CC-17, D10, D17, D18, D19, I5)', () => {
  it('converts an RSS feed with channel metadata, HTML description, CDATA content:encoded, and pubDate (CC-14, D10, D17)', async () => {
    const rss = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
      '<channel>',
      '<title>Tech News</title>',
      '<description>Daily updates</description>',
      '<item>',
      '<title>Release 1.0</title>',
      '<pubDate>Mon, 25 Dec 2026 10:00:00 GMT</pubDate>',
      '<description>&lt;p&gt;Read the &lt;strong&gt;notes&lt;/strong&gt;.&lt;/p&gt;</description>',
      '<content:encoded><![CDATA[<p><img alt="Chart" src="data:image/png;base64,AAAA=="></p>]]></content:encoded>',
      '</item>',
      '</channel>',
      '</rss>',
    ].join('');

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(rss),
      streamInfo: { extension: '.rss' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Tech News',
        markdown: [
          '# Tech News',
          'Daily updates',
          '',
          '## Release 1.0',
          'Published on: Mon, 25 Dec 2026 10:00:00 GMT',
          'Read the **notes**.',
          '',
          '![Chart](data:image/png;base64...)',
        ].join('\n'),
        warnings: [],
      },
    });

    const keepData = await convert(
      registry(),
      {
        kind: 'bytes',
        bytes: encoder.encode(rss),
        streamInfo: { extension: '.rss' },
      },
      { keepDataUris: true },
    );
    expect(keepData.ok).toBe(true);
    if (keepData.ok) {
      expect(keepData.value.markdown).toContain('![Chart](data:image/png;base64,AAAA==)');
    }
  });

  it('converts an Atom feed with subtitle, summaries, HTML content, and update timestamps (CC-14, D10, D17)', async () => {
    const atom = [
      '<feed xmlns="http://www.w3.org/2005/Atom">',
      '<title>Dev Feed</title>',
      '<subtitle>Engineering log</subtitle>',
      '<entry>',
      '<title>Shipped v2</title>',
      '<updated>2026-12-25T10:00:00Z</updated>',
      '<summary>Short summary</summary>',
      '<content type="html">&lt;p&gt;Full &lt;em&gt;body&lt;/em&gt;.&lt;/p&gt;</content>',
      '</entry>',
      '</feed>',
    ].join('');

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(atom),
      streamInfo: { extension: '.atom' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Dev Feed',
        markdown: [
          '# Dev Feed',
          'Engineering log',
          '',
          '## Shipped v2',
          'Updated on: 2026-12-25T10:00:00Z',
          'Short summary',
          '',
          'Full *body*.',
        ].join('\n'),
        warnings: [],
      },
    });
  });

  it('converts Atom XHTML title, subtitle, summary, and content while sanitizing scripts and preserving markup (CC-14, D10, D17)', async () => {
    const atom = [
      '<feed xmlns="http://www.w3.org/2005/Atom">',
      '<title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><em>Dev </em>Feed</div></title>',
      '<subtitle type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Sub <em>one</em></p><p>Sub two</p></div></subtitle>',
      '<entry>',
      '<title>Shipped v2</title>',
      '<updated>2026-12-25T10:00:00Z</updated>',
      '<summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Intro</p><p>More <em>italic</em></p></div></summary>',
      '<content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script><p>First</p><p>Second <strong>bold</strong> with <a href="https://example.com">link</a></p><p><img alt="Pic" src="data:image/png;base64,AAAA=="/></p></div></content>',
      '</entry>',
      '</feed>',
    ].join('');

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(atom),
      streamInfo: { extension: '.atom' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Dev Feed',
        markdown: [
          '# Dev Feed',
          'Sub *one*',
          '',
          'Sub two',
          '',
          '## Shipped v2',
          'Updated on: 2026-12-25T10:00:00Z',
          'Intro',
          '',
          'More *italic*',
          '',
          'First',
          '',
          'Second **bold** with [link](https://example.com)',
          '',
          '![Pic](data:image/png;base64...)',
        ].join('\n'),
        warnings: [],
      },
    });
  });

  it('sniffs RSS and Atom feeds submitted as generic XML while falling through non-feed XML to Plain Text (CC-14, D15, D19)', async () => {
    const rssXml =
      '<rss version="2.0"><channel><title>XML Feed</title><item><title>Entry One</title><description>Hello</description></item></channel></rss>';

    const feedResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(rssXml),
      streamInfo: { extension: '.xml' },
    });
    expect(feedResult).toEqual({
      ok: true,
      value: {
        title: 'XML Feed',
        markdown: '# XML Feed\n\n## Entry One\nHello',
        warnings: [],
      },
    });

    const atomXml =
      '<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom XML</title><entry><title>Note</title><summary>Brief</summary></entry></feed>';
    const atomFeedResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(atomXml),
      streamInfo: { mediaType: 'text/xml' },
    });
    expect(atomFeedResult).toEqual({
      ok: true,
      value: {
        title: 'Atom XML',
        markdown: '# Atom XML\n\n## Note\nBrief',
        warnings: [],
      },
    });

    const plainXml = '<config><mode>strict</mode></config>';
    const plainResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(plainXml),
      streamInfo: { mediaType: 'application/xml' },
    });
    expect(plainResult).toEqual({
      ok: true,
      value: {
        markdown: plainXml,
        warnings: [],
      },
    });
  });

  it('refuses malformed .rss and channel-less application/rss+xml immediately without falling back to Plain Text or later guesses (CC-17, D19, I5)', async () => {
    const malformed = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<rss><channel><title>Broken'),
      streamInfo: { extension: '.rss', charset: 'utf-8' },
    });
    expect(malformed).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (RSS: invalid RSS/Atom feed: malformed XML)',
        attempts: [{ converterName: ConverterName('RSS'), message: 'invalid RSS/Atom feed: malformed XML' }],
      },
    });

    const missingChannel = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<rss><item><title>No channel</title></item></rss>'),
      streamInfo: { mediaType: 'application/rss+xml', charset: 'utf-8' },
    });
    expect(missingChannel).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (RSS: invalid RSS/Atom feed: missing channel element in RSS feed)',
        attempts: [
          {
            converterName: ConverterName('RSS'),
            message: 'invalid RSS/Atom feed: missing channel element in RSS feed',
          },
        ],
      },
    });

    const wrongRoot = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<doc><title>Not a feed</title></doc>'),
      streamInfo: { extension: '.rss', charset: 'utf-8' },
    });
    expect(wrongRoot).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (RSS: invalid RSS/Atom feed: expected rss or feed root element)',
        attempts: [
          {
            converterName: ConverterName('RSS'),
            message: 'invalid RSS/Atom feed: expected rss or feed root element',
          },
        ],
      },
    });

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

    const mislabeledBinary = await convert(
      { converters: [rssConverter, mockPdf, plainTextConverter] },
      {
        kind: 'bytes',
        bytes: encoder.encode('%PDF-1.7\n'),
        streamInfo: { extension: '.atom' },
      },
    );
    expect(pdfCalls).toBe(0);
    expect(mislabeledBinary).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (RSS: invalid RSS/Atom feed: malformed XML)',
        attempts: [{ converterName: ConverterName('RSS'), message: 'invalid RSS/Atom feed: malformed XML' }],
      },
    });
  });

  it('does not misclassify unrelated Atom or XML media types via prefix matching (CC-14, D19, I5)', async () => {
    const atomService = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<service/>'),
      streamInfo: { mediaType: 'application/atomsvc+xml' },
    });
    expect(atomService).toEqual({
      ok: false,
      error: {
        kind: 'unsupported_format',
        message: 'no converter matched the source input',
      },
    });

    const xmlDtdWithFeed = '<rss><channel><title>T</title><item><title>I</title></item></channel></rss>';
    expect(
      rssConverter.match({
        bytes: encoder.encode(xmlDtdWithFeed),
        streamInfo: { mediaType: 'application/xml-dtd' },
        options: {},
      }),
    ).toBe(false);
  });

  it('sniffs prefixed Atom feeds declared with xmlns:* via generic .xml even without entries (CC-14, D19)', async () => {
    const prefixedAtom =
      '<a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:title>Prefixed Feed</a:title><a:subtitle>Namespace test</a:subtitle></a:feed>';
    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(prefixedAtom),
      streamInfo: { extension: '.xml' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Prefixed Feed',
        markdown: '# Prefixed Feed\nNamespace test',
        warnings: [],
      },
    });
  });

  it('only sniffs generic XML <feed> roots whose own prefix namespace is Atom and falls through non-Atom XML to Plain Text (CC-14, D15, D19)', async () => {
    const nonAtomCases = [
      {
        xml: '<feed xmlns="http://example.com/sensor" xmlns:atom="http://www.w3.org/2005/Atom"><title>Sensor Feed</title><reading>42</reading></feed>',
        streamInfo: { extension: '.xml' },
      },
      {
        xml: '<a:feed xmlns:a="http://example.com/other" xmlns:b="http://www.w3.org/2005/Atom"><a:title>Other</a:title></a:feed>',
        streamInfo: { extension: '.xml' },
      },
      {
        xml: '<a:feed xmlns="http://www.w3.org/2005/Atom" xmlns:a="http://example.com/other"><a:title>Other</a:title></a:feed>',
        streamInfo: { mediaType: 'application/xml' },
      },
      {
        xml: '<a:feed xmlns:A="http://www.w3.org/2005/Atom"><a:title>Case</a:title></a:feed>',
        streamInfo: { extension: '.xml' },
      },
    ];

    for (const { xml, streamInfo } of nonAtomCases) {
      const result = await convert(registry(), {
        kind: 'bytes',
        bytes: encoder.encode(xml),
        streamInfo,
      });
      expect(result).toEqual({
        ok: true,
        value: {
          markdown: xml,
          warnings: [],
        },
      });
    }

    const validPrefixed =
      '<A:feed xmlns="http://example.com/other" xmlns:A="http://www.w3.org/2005/Atom"><A:title>Atom Upper</A:title></A:feed>';
    const validResult = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(validPrefixed),
      streamInfo: { mediaType: 'application/xml' },
    });
    expect(validResult).toEqual({
      ok: true,
      value: {
        title: 'Atom Upper',
        markdown: '# Atom Upper',
        warnings: [],
      },
    });
  });

  it('resolves RSS content encoded and Dublin Core date elements by XML namespace URI regardless of prefix (CC-14, D17)', async () => {
    const rss = [
      '<rss xmlns:ns2="http://purl.org/dc/elements/1.1/" xmlns:ns3="http://purl.org/rss/1.0/modules/content/" xmlns:other="http://example.com/custom" version="2.0">',
      '<channel>',
      '<title>Namespaced Blog</title>',
      '<item>',
      '<title>Post One</title>',
      '<ns2:date>2026-12-25</ns2:date>',
      '<description>&lt;p&gt;Short summary.&lt;/p&gt;</description>',
      '<other:encoded>&lt;p&gt;Ignore custom namespace.&lt;/p&gt;</other:encoded>',
      '<ns3:encoded>&lt;p&gt;Full &lt;strong&gt;article body&lt;/strong&gt;.&lt;/p&gt;</ns3:encoded>',
      '</item>',
      '</channel>',
      '</rss>',
    ].join('');

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(rss),
      streamInfo: { extension: '.xml' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Namespaced Blog',
        markdown: [
          '# Namespaced Blog',
          '',
          '## Post One',
          'Published on: 2026-12-25',
          'Short summary.',
          '',
          'Full **article body**.',
        ].join('\n'),
        warnings: [],
      },
    });
  });
});
