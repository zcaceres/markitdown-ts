import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ConverterName, ok } from '../shared/types.ts';
import { docxConverter } from './docx.ts';
import type { Converter, ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { convert } from './verbs.ts';

const encoder = new TextEncoder();

const buildZip = (
  entries: readonly {
    readonly name: string;
    readonly localName?: string;
    readonly content: string | Uint8Array;
    readonly method?: number;
  }[],
): Uint8Array => {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cdNameBytes = encoder.encode(entry.name);
    const localNameBytes = encoder.encode(entry.localName ?? entry.name);
    const raw = typeof entry.content === 'string' ? encoder.encode(entry.content) : entry.content;
    const method = entry.method ?? 8;
    const compressed = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;

    const local = new Uint8Array(30 + localNameBytes.byteLength + compressed.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compressed.byteLength, true);
    lv.setUint32(22, raw.byteLength, true);
    lv.setUint16(26, localNameBytes.byteLength, true);
    local.set(localNameBytes, 30);
    local.set(compressed, 30 + localNameBytes.byteLength);
    localParts.push(local);

    const cd = new Uint8Array(46 + cdNameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, compressed.byteLength, true);
    cv.setUint32(24, raw.byteLength, true);
    cv.setUint16(28, cdNameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(cdNameBytes, 46);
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

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const M_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

const wrapDocument = (bodyXml: string): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:m="${M_NS}" xmlns:a="${A_NS}" xmlns:wp="${WP_NS}" xmlns:pic="${PIC_NS}">
  <w:body>${bodyXml}</w:body>
</w:document>`;

const registry = (extra: readonly Converter[] = []): ConverterRegistry => ({
  converters: [...extra, docxConverter, plainTextConverter],
});

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

describe('docxConverter (OD-1, OD-2, OD-6, OD-7, OD-8, OD-9, OD-10, OD-17, OD-18)', () => {
  it('converts headings, paragraphs, unordered and ordered lists, tables, underline, and double-strikethrough (OD-6, D24)', async () => {
    const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="${W_NS}">
  <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 2"/></w:style>
  <w:style w:type="paragraph" w:styleId="CustomLead"><w:name w:val="Custom Lead"/></w:style>
</w:styles>`;

    const numberingXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="${W_NS}">
  <w:abstractNum w:abstractNumId="10">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="20">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="20"/></w:num>
</w:numbering>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
</Relationships>`;

    const docXml = wrapDocument(`
      <w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>Main Heading</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="2"/></w:pPr><w:r><w:t>Sub Heading</w:t></w:r></w:p>
      <w:p>
        <w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r>
        <w:r><w:t xml:space="preserve"> </w:t></w:r>
        <w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r>
        <w:r><w:t xml:space="preserve"> </w:t></w:r>
        <w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>underlined</w:t></w:r>
        <w:r><w:t xml:space="preserve"> </w:t></w:r>
        <w:r><w:rPr><w:dstrike/></w:rPr><w:t>double-struck</w:t></w:r>
        <w:r><w:t xml:space="preserve"> </w:t></w:r>
        <w:hyperlink r:id="rId1"><w:r><w:t>Link</w:t></w:r></w:hyperlink>
      </w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Bullet one</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Bullet two</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Step one</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Step two</w:t></w:r></w:p>
      <w:tbl>
        <w:tr><w:tc><w:p><w:r><w:t>Col A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Col B</w:t></w:r></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr>
      </w:tbl>
      <w:p><w:pPr><w:pStyle w:val="CustomLead"/></w:pPr><w:r><w:t>Lead Paragraph</w:t></w:r></w:p>
    `);

    const bytes = buildZip([
      { name: 'word/document.xml', content: docXml },
      { name: 'word/styles.xml', content: stylesXml },
      { name: 'word/numbering.xml', content: numberingXml },
      { name: 'word/_rels/document.xml.rels', content: relsXml },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.markdown).toContain('# Main Heading');
    expect(result.value.markdown).toContain('## Sub Heading');
    expect(result.value.markdown).toContain(
      '**Bold** *italic* <u>underlined</u> ~~double-struck~~ [Link](https://example.com)',
    );
    expect(result.value.markdown).toContain('* Bullet one\n* Bullet two');
    expect(result.value.markdown).toContain('1. Step one\n2. Step two');
    expect(result.value.markdown).toContain('| Col A | Col B |\n| --- | --- |\n| 1 | 2 |');
    expect(result.value.markdown).toContain('Lead Paragraph');

    const overridden = await convert(
      registry(),
      { kind: 'bytes', bytes },
      { styleMap: ['u => em', "p[style-name='Custom Lead'] => h3"] },
    );
    expect(overridden.ok).toBe(true);
    if (!overridden.ok) return;
    expect(overridden.value.markdown).toContain('*underlined*');
    expect(overridden.value.markdown).not.toContain('<u>underlined</u>');
    expect(overridden.value.markdown).toContain('### Lead Paragraph');
  });

  it('converts upstream equations.docx inline and display OMML equations without mangling LaTeX (OD-7, D24)', async () => {
    const bytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'equations.docx')));
    const result = await convert(registry(), { kind: 'bytes', bytes, streamInfo: { extension: '.docx' } });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.markdown).toBe(
      [
        'For $m=1$,',
        '$$sin\u2061θ=\\frac{mλ}{a}=\\frac{(1)\\left(550×10^{-6} mm\\right)}{2.5 mm}=2.2×10^{-4}$$',
        'The angle is $θ=sin^{-1}\u2061\\left(2.2×10^{-4}\\right)=2.2×10^{-4}rad$.',
        'From Eq. 36.1.3,',
        '$$\\frac{a}{λ}=\\frac{m}{sin\u2061θ}=\\frac{1}{sin\u206145.0^{∘}}=1.41.$$',
      ].join('\n\n'),
    );
  });

  it('omits Word comments by default and renders them when styleMap maps comment-reference (OD-8, D24)', async () => {
    const bytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test_with_comment.docx')));

    const withoutComments = await convert(registry(), { kind: 'bytes', bytes });
    expect(withoutComments.ok).toBe(true);
    if (!withoutComments.ok) return;
    expect(withoutComments.value.markdown).not.toContain('This is a test comment. 12df-321a');
    expect(withoutComments.value.markdown).not.toContain('Yet another comment in the doc. 55yiyi-asd09');

    const withComments = await convert(registry(), { kind: 'bytes', bytes }, { styleMap: 'comment-reference => ' });
    expect(withComments.ok).toBe(true);
    if (!withComments.ok) return;
    expect(withComments.value.markdown).toContain('This is a test comment. 12df-321a');
    expect(withComments.value.markdown).toContain('Yet another comment in the doc. 55yiyi-asd09');
  });

  it('truncates embedded image data URIs by default, preserves them with keepDataUris, and blocks external r:link and TargetMode=External images (OD-9, D10, D24)', async () => {
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdEmbed" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pixel.png"/>
  <Relationship Id="rIdExternal" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="file:///etc/passwd" TargetMode="External"/>
</Relationships>`;

    const docXml = wrapDocument(`
      <w:p>
        <w:r><w:t>Before image</w:t></w:r>
        <w:r>
          <w:drawing>
            <wp:inline>
              <a:graphic><a:graphicData>
                <pic:pic>
                  <pic:nvPicPr><pic:cNvPr id="1" name="Pixel" descr="Embedded Pixel"/></pic:nvPicPr>
                  <pic:blipFill><a:blip r:embed="rIdEmbed"/></pic:blipFill>
                </pic:pic>
              </a:graphicData></a:graphic>
            </wp:inline>
          </w:drawing>
        </w:r>
        <w:r>
          <w:drawing>
            <wp:inline>
              <a:graphic><a:graphicData>
                <pic:pic>
                  <pic:nvPicPr><pic:cNvPr id="2" name="Leak" descr="External"/></pic:nvPicPr>
                  <pic:blipFill><a:blip r:link="rIdExternal" r:embed="rIdExternal"/></pic:blipFill>
                </pic:pic>
              </a:graphicData></a:graphic>
            </wp:inline>
          </w:drawing>
        </w:r>
      </w:p>
    `);

    const bytes = buildZip([
      { name: 'word/document.xml', content: docXml },
      { name: 'word/_rels/document.xml.rels', content: relsXml },
      { name: 'word/media/pixel.png', content: PNG_1X1 },
    ]);

    const truncated = await convert(registry(), { kind: 'bytes', bytes });
    expect(truncated.ok).toBe(true);
    if (!truncated.ok) return;
    expect(truncated.value.markdown).toContain('![Embedded Pixel](data:image/png;base64...)');
    expect(truncated.value.markdown).not.toContain('iVBORw0KGgo');
    expect(truncated.value.markdown).not.toContain('/etc/passwd');

    const preserved = await convert(registry(), { kind: 'bytes', bytes }, { keepDataUris: true });
    expect(preserved.ok).toBe(true);
    if (!preserved.ok) return;
    expect(preserved.value.markdown).toContain('![Embedded Pixel](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)');
    expect(preserved.value.markdown).not.toContain('/etc/passwd');

    // Verify upstream rlink.docx also converts cleanly with hintless sniffing and keepDataUris
    const rlinkBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'rlink.docx')));
    const rlinkResult = await convert(registry(), { kind: 'bytes', bytes: rlinkBytes }, { keepDataUris: true });
    expect(rlinkResult).toEqual({
      ok: true,
      value: {
        markdown: 'Testing Linked Images',
        warnings: [],
      },
    });
  });

  it('tolerates ASCII-only ZIP filename casing mismatches and malformed word/styles.xml entries (OD-10, D24)', async () => {
    const malformedStylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="${W_NS}">
  <w:style w:type="paragraph"><w:name w:val="Missing StyleId Should Be Skipped"/></w:style>
  <w:style w:styleId="H1NoType"><w:name w:val="heading 1"/></w:style>
</w:styles>`;

    const docXml = wrapDocument(`
      <w:p><w:pPr><w:pStyle w:val="H1NoType"/></w:pPr><w:r><w:t>Resilient Heading</w:t></w:r></w:p>
      <w:p><w:r><w:t>Body still converts cleanly.</w:t></w:r></w:p>
    `);

    const bytes = buildZip([
      { name: 'WORD/DOCUMENT.XML', localName: 'word/document.xml', content: docXml },
      { name: 'Word/Styles.XML', localName: 'WORD/STYLES.XML', content: malformedStylesXml },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result).toEqual({
      ok: true,
      value: {
        markdown: '# Resilient Heading\n\nBody still converts cleanly.',
        warnings: [],
      },
    });
  });

  it('stops immediately with resource_limit_exceeded when archiveLimits are exceeded without falling back (OD-17, D6, D23, I3, I5)', async () => {
    const genericFallback: Converter = {
      name: ConverterName('GenericDocxFallback'),
      priority: 'generic',
      extensions: ['.docx'],
      mediaTypes: [],
      match: () => true,
      convert: async () => ok({ markdown: 'SHOULD NOT RUN', warnings: [] }),
    };

    const bytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'rlink.docx')));
    const result = await convert(
      registry([genericFallback]),
      { kind: 'bytes', bytes, streamInfo: { extension: '.docx' } },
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

  it('refuses corrupt ZIP, missing word/document.xml, and malformed word/document.xml immediately without fallback (OD-18, D19, I5)', async () => {
    const genericFallback: Converter = {
      name: ConverterName('GenericDocxFallback'),
      priority: 'generic',
      extensions: ['.docx'],
      mediaTypes: [],
      match: () => true,
      convert: async () => ok({ markdown: 'SHOULD NOT RUN', warnings: [] }),
    };

    const corruptZip = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: encoder.encode('Not a valid DOCX archive'),
      streamInfo: { extension: '.docx', charset: 'utf-8' },
    });
    expect(corruptZip).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (DOCX: invalid DOCX: invalid ZIP archive)',
        attempts: [{ converterName: ConverterName('DOCX'), message: 'invalid DOCX: invalid ZIP archive' }],
      },
    });

    const missingDocument = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: buildZip([{ name: '[Content_Types].xml', content: '<Types/>' }]),
      streamInfo: { extension: '.docx' },
    });
    expect(missingDocument).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (DOCX: invalid DOCX: missing word/document.xml)',
        attempts: [{ converterName: ConverterName('DOCX'), message: 'invalid DOCX: missing word/document.xml' }],
      },
    });

    const malformedDocument = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: buildZip([{ name: 'word/document.xml', content: '<w:document><w:body><w:p></w:document>' }]),
      streamInfo: { extension: '.docx' },
    });
    expect(malformedDocument).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (DOCX: invalid DOCX: malformed word/document.xml)',
        attempts: [{ converterName: ConverterName('DOCX'), message: 'invalid DOCX: malformed word/document.xml' }],
      },
    });
  });

  it('preserves nested list levels (ilvl >= 1) and escapes OMML pipes inside DOCX table cells (OD-6, OD-7, D10, D24)', async () => {
    const numberingXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="${W_NS}">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
    <w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

    const docXml = wrapDocument(`
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Top 1</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Nested A</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Nested B</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Top 2</w:t></w:r></w:p>
      <w:tbl>
        <w:tr>
          <w:tc><w:p><w:r><w:t>Expr</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Meaning</w:t></w:r></w:p></w:tc>
        </w:tr>
        <w:tr>
          <w:tc><w:p><m:oMath><m:r><m:t>|x|</m:t></m:r></m:oMath></w:p></w:tc>
          <w:tc><w:p><w:r><w:t>Absolute value</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `);

    const bytes = buildZip([
      { name: 'word/document.xml', content: docXml },
      { name: 'word/numbering.xml', content: numberingXml },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.markdown).toContain('* Top 1');
    expect(result.value.markdown).toContain('  1. Nested A');
    expect(result.value.markdown).toContain('  2. Nested B');
    expect(result.value.markdown).toContain('* Top 2');
    expect(result.value.markdown).toContain('| Expr | Meaning |\n| --- | --- |\n| $\\|x\\|$ | Absolute value |');
  });

  it('resolves relationship-namespaced r:id and r:embed attributes even when unprefixed attributes precede them (OD-9, D10, D24)', async () => {
    const pngBytes = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
</Relationships>`;

    const docXml = wrapDocument(`
      <w:p>
        <w:r><w:t>VML:</w:t></w:r>
        <w:r>
          <w:pict xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
            <v:shape><v:imagedata id="Picture1" r:id="rId1" o:title="Logo"/></v:shape>
          </w:pict>
        </w:r>
      </w:p>
      <w:p>
        <w:hyperlink id="h1" r:id="rId2"><w:r><w:t>Docs</w:t></w:r></w:hyperlink>
      </w:p>
      <w:p>
        <w:r><w:t>Blip:</w:t></w:r>
        <w:r>
          <w:drawing>
            <wp:inline>
              <a:graphic><a:graphicData>
                <pic:pic>
                  <pic:nvPicPr><pic:cNvPr id="1" name="Blip" descr="Blip Image"/></pic:nvPicPr>
                  <pic:blipFill><a:blip embed="notARelId" r:embed="rId1"/></pic:blipFill>
                </pic:pic>
              </a:graphicData></a:graphic>
            </wp:inline>
          </w:drawing>
        </w:r>
      </w:p>
    `);

    const bytes = buildZip([
      { name: 'word/document.xml', content: docXml },
      { name: 'word/_rels/document.xml.rels', content: relsXml },
      { name: 'word/media/logo.png', content: pngBytes },
    ]);

    const truncated = await convert(registry(), { kind: 'bytes', bytes });
    expect(truncated.ok).toBe(true);
    if (!truncated.ok) return;
    expect(truncated.value.markdown).toMatch(/VML:!\[[^\]]*\]\(data:image\/png;base64\.\.\.\)/);
    expect(truncated.value.markdown).toContain('[Docs](https://example.com)');
    expect(truncated.value.markdown).toContain('Blip:![Blip Image](data:image/png;base64...)');

    const preserved = await convert(registry(), { kind: 'bytes', bytes }, { keepDataUris: true });
    expect(preserved.ok).toBe(true);
    if (!preserved.ok) return;
    expect(preserved.value.markdown).toMatch(/VML:!\[[^\]]*\]\(data:image\/png;base64,iVBORw0KGgoAAAANSUhEUg==\)/);
    expect(preserved.value.markdown).toContain('Blip:![Blip Image](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)');
  });
});
