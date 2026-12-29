import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ConverterName, ok } from '../shared/types.ts';
import type { Converter, ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { pptxConverter } from './pptx.ts';
import { convert } from './verbs.ts';

const encoder = new TextEncoder();

const buildZip = (
  entries: readonly { readonly name: string; readonly content: string | Uint8Array; readonly method?: number }[],
): Uint8Array => {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const raw = typeof entry.content === 'string' ? encoder.encode(entry.content) : entry.content;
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
  converters: [...extra, pptxConverter, plainTextConverter],
});

const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const C_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const SVG_NS = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';

const readUpstream = (filename: string): Uint8Array =>
  new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', filename)));

const presentationXml = (rIds: readonly string[]): string =>
  `<p:presentation xmlns:p="${P_NS}" xmlns:r="${R_NS}"><p:sldIdLst>${rIds
    .map((rId, idx) => `<p:sldId id="${256 + idx}" r:id="${rId}"/>`)
    .join('')}</p:sldIdLst></p:presentation>`;

const relsXml = (
  rels: readonly { readonly id: string; readonly type: string; readonly target: string; readonly external?: boolean }[],
): string =>
  `<Relationships xmlns="${PKG_REL_NS}">${rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"${
          r.external ? ' TargetMode="External"' : ''
        }/>`,
    )
    .join('')}</Relationships>`;

const slideXml = (shapesXml: string): string =>
  `<p:sld xmlns:p="${P_NS}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapesXml}</p:spTree></p:cSld></p:sld>`;

describe('pptxConverter (OD-1, OD-2, OD-13, OD-14, OD-15, OD-17, OD-18)', () => {
  it('sniffs and converts upstream test.pptx with default placeholder image filenames and with keepDataUris (OD-2, OD-13, OD-14, OD-15, D10, D24, D26)', async () => {
    const bytes = readUpstream('test.pptx');
    const defaultRes = await convert(registry(), { kind: 'bytes', bytes });
    expect(defaultRes.ok).toBe(true);
    if (!defaultRes.ok) return;

    expect(defaultRes.value.markdown).toContain('<!-- Slide number: 1 -->');
    expect(defaultRes.value.markdown).toContain(
      'AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversation',
    );
    expect(defaultRes.value.markdown).toContain('2cdda5c8-e50e-4db4-b5f0-9722a649f455');
    expect(defaultRes.value.markdown).toContain('04191ea8-5c73-4215-a1d3-1cfb43aaaf12');
    expect(defaultRes.value.markdown).toContain('44bf7d06-5e7a-4a40-a2e1-a2e42ef28c8a');
    expect(defaultRes.value.markdown).toContain('1b92870d-e3b5-4e65-8153-919f4ff45592');
    expect(defaultRes.value.markdown).toContain('### Chart: a3f6004b-6f4f-4ea8-bee3-3741f4dc385f');
    expect(defaultRes.value.markdown).toContain('2003');
    expect(defaultRes.value.markdown).toContain('![This phrase of the caption is Human-written.](Picture4.jpg)');
    expect(defaultRes.value.markdown).not.toContain('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQE');

    const dataUriRes = await convert(registry(), { kind: 'bytes', bytes }, { keepDataUris: true });
    expect(dataUriRes.ok).toBe(true);
    if (!dataUriRes.ok) return;

    expect(dataUriRes.value.markdown).toContain('![This phrase of the caption is Human-written.]');
    expect(dataUriRes.value.markdown).toContain('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQE');
    expect(dataUriRes.value.markdown).not.toContain('![This phrase of the caption is Human-written.](Picture4.jpg)');
  });

  it('omits empty titles, empty body runs, empty notes, and missing notes body frames without emitting None (OD-13, D24)', async () => {
    const emptyTitle = await convert(registry(), { kind: 'bytes', bytes: readUpstream('pptx_empty_title_run.pptx') });
    expect(emptyTitle.ok).toBe(true);
    if (emptyTitle.ok) {
      expect(emptyTitle.value.markdown).toContain('Preserved body text');
      expect(emptyTitle.value.markdown).toContain('Text after empty shape');
      expect(emptyTitle.value.markdown).toContain('### Notes:\nPreserved speaker notes');
      expect(emptyTitle.value.markdown).not.toContain('Preserved slide title');
      expect(emptyTitle.value.markdown).not.toContain('None');
    }

    const emptyBody = await convert(registry(), { kind: 'bytes', bytes: readUpstream('pptx_empty_body_run.pptx') });
    expect(emptyBody.ok).toBe(true);
    if (emptyBody.ok) {
      expect(emptyBody.value.markdown).toContain('# Preserved slide title');
      expect(emptyBody.value.markdown).toContain('Text after empty shape');
      expect(emptyBody.value.markdown).toContain('### Notes:\nPreserved speaker notes');
      expect(emptyBody.value.markdown).not.toContain('Preserved body text');
      expect(emptyBody.value.markdown).not.toContain('None');
    }

    const emptyNotes = await convert(registry(), { kind: 'bytes', bytes: readUpstream('pptx_notes_empty_run.pptx') });
    expect(emptyNotes.ok).toBe(true);
    if (emptyNotes.ok) {
      expect(emptyNotes.value.markdown).toContain('# Preserved slide title');
      expect(emptyNotes.value.markdown).toContain('Preserved body text');
      expect(emptyNotes.value.markdown).not.toContain('### Notes:');
      expect(emptyNotes.value.markdown).not.toContain('None');
    }

    const missingNotesFrame = await convert(registry(), {
      kind: 'bytes',
      bytes: readUpstream('pptx_notes_missing_body_frame.pptx'),
    });
    expect(missingNotesFrame.ok).toBe(true);
    if (missingNotesFrame.ok) {
      expect(missingNotesFrame.value.markdown).toContain('# Preserved slide title');
      expect(missingNotesFrame.value.markdown).toContain('Preserved body text');
      expect(missingNotesFrame.value.markdown).not.toContain('### Notes:');
      expect(missingNotesFrame.value.markdown).not.toContain('None');
    }
  });

  it('resolves SVG-only pictures without raster fallback via namespace-aware svgBlip (OD-15, D10, D24)', async () => {
    const bytes = readUpstream('test_svg_no_fallback.pptx');
    const defaultRes = await convert(registry(), { kind: 'bytes', bytes });
    expect(defaultRes).toEqual({
      ok: true,
      value: {
        markdown: '<!-- Slide number: 1 -->\n\n![Red square SVG](Picture1.jpg)',
        warnings: [],
      },
    });

    const dataUriRes = await convert(registry(), { kind: 'bytes', bytes }, { keepDataUris: true });
    expect(dataUriRes).toEqual({
      ok: true,
      value: {
        markdown:
          '<!-- Slide number: 1 -->\n\n![Red square SVG](data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCI+PHJlY3Qgd2lkdGg9IjEwIiBoZWlnaHQ9IjEwIiBmaWxsPSJyZWQiLz48L3N2Zz4=)',
        warnings: [],
      },
    });
  });

  it('follows p:sldIdLst order, sorts shapes visually by (top, left), recurses into p:grpSp groups, and extracts only body speaker notes (OD-13, D24)', async () => {
    const slideA = slideXml(`
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Bottom"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="100" y="500"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>Bottom text</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="5" name="Group 1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr><a:xfrm><a:off x="200" y="300"/></a:xfrm></p:grpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="6" name="Right"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="400" y="100"/></a:xfrm></p:spPr>
          <p:txBody><a:bodyPr/><a:p><a:r><a:t>Group right</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="7" name="Left"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="100" y="100"/></a:xfrm></p:spPr>
          <p:txBody><a:bodyPr/><a:p><a:r><a:t>Group left</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:grpSp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>  First Slide</a:t></a:r></a:p></p:txBody>
      </p:sp>
    `);

    const slideB = slideXml(`
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>Second Slide</a:t></a:r></a:p></p:txBody>
      </p:sp>
    `);

    const notesA = `<p:notes xmlns:p="${P_NS}" xmlns:a="${A_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Ignored sldImg</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Speaker cue</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="4" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:notes>`;

    // Archive lists slide2 before slide1, while sldIdLst orders rIdFirst (slide2) before rIdSecond (slide1)
    const bytes = buildZip([
      { name: 'ppt/slides/slide1.xml', content: slideB },
      { name: 'ppt/slides/slide2.xml', content: slideA },
      {
        name: 'ppt/slides/_rels/slide2.xml.rels',
        content: relsXml([
          {
            id: 'rIdNotes',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
            target: '../notesSlides/notesSlide1.xml',
          },
        ]),
      },
      { name: 'ppt/notesSlides/notesSlide1.xml', content: notesA },
      { name: 'ppt/presentation.xml', content: presentationXml(['rIdFirst', 'rIdSecond']) },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content: relsXml([
          {
            id: 'rIdFirst',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'slides/slide2.xml',
          },
          {
            id: 'rIdSecond',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'slides/slide1.xml',
          },
        ]),
      },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result).toEqual({
      ok: true,
      value: {
        markdown: [
          '<!-- Slide number: 1 -->',
          '# First Slide',
          'Group left',
          'Group right',
          'Bottom text',
          '',
          '### Notes:',
          'Speaker cue',
          '',
          '<!-- Slide number: 2 -->',
          '# Second Slide',
        ].join('\n'),
        warnings: [],
      },
    });
  });

  it('renders tables, multi-series charts (with and without title), scatter charts, and [unsupported chart] fallbacks (OD-13, OD-14, D24)', async () => {
    const tableSlide = slideXml(`
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="2" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="100"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>Metric</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>Value</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>A|B</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>Line 1</a:t></a:r></a:p><a:p><a:r><a:t>Line 2</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="3" name="Chart 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="200"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="${C_NS}" xmlns:r="${R_NS}" r:id="rIdChart1"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="4" name="Chart 2"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="300"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="${C_NS}" xmlns:r="${R_NS}" r:id="rIdChart2"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="5" name="Chart 3"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="400"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="${C_NS}" xmlns:r="${R_NS}" r:id="rIdChart3"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="6" name="Chart 4"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="500"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="${C_NS}" xmlns:r="${R_NS}" r:id="rIdChart4"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    `);

    const multiSeriesChart = `<c:chartSpace xmlns:c="${C_NS}" xmlns:a="${A_NS}"><c:chart>
      <c:title><c:tx><c:rich><a:p><a:r><a:t>Revenue</a:t></a:r></a:p></c:rich></c:tx></c:title>
      <c:plotArea><c:barChart>
        <c:ser>
          <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>North|East</c:v></c:pt><c:pt idx="1"><c:v>South</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
        <c:ser>
          <c:tx><c:v>Q2</c:v></c:tx>
          <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>15</c:v></c:pt><c:pt idx="1"><c:v>25</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart></c:plotArea>
    </c:chart></c:chartSpace>`;

    const untitledScatterChart = `<c:chartSpace xmlns:c="${C_NS}" xmlns:a="${A_NS}"><c:chart>
      <c:plotArea><c:scatterChart>
        <c:ser>
          <c:tx><c:v>Trend</c:v></c:tx>
          <c:xVal><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt></c:numLit></c:xVal>
          <c:yVal><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>3.5</c:v></c:pt><c:pt idx="1"><c:v>7</c:v></c:pt></c:numLit></c:yVal>
        </c:ser>
      </c:scatterChart></c:plotArea>
    </c:chart></c:chartSpace>`;

    const surfaceChart = `<c:chartSpace xmlns:c="${C_NS}"><c:chart><c:plotArea><c:surfaceChart/></c:plotArea></c:chart></c:chartSpace>`;

    const bytes = buildZip([
      { name: 'ppt/presentation.xml', content: presentationXml(['rId1']) },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content: relsXml([
          {
            id: 'rId1',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'slides/slide1.xml',
          },
        ]),
      },
      { name: 'ppt/slides/slide1.xml', content: tableSlide },
      {
        name: 'ppt/slides/_rels/slide1.xml.rels',
        content: relsXml([
          {
            id: 'rIdChart1',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
            target: '../charts/chart1.xml',
          },
          {
            id: 'rIdChart2',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
            target: '../charts/chart2.xml',
          },
          {
            id: 'rIdChart3',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
            target: '../charts/chart3.xml',
          },
          {
            id: 'rIdChart4',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
            target: '../charts/chart4.xml',
          },
        ]),
      },
      { name: 'ppt/charts/chart1.xml', content: multiSeriesChart },
      { name: 'ppt/charts/chart2.xml', content: untitledScatterChart },
      { name: 'ppt/charts/chart3.xml', content: surfaceChart },
      { name: 'ppt/charts/chart4.xml', content: '<c:chartSpace><broken' },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.markdown).toContain('| Metric | Value |');
    expect(result.value.markdown).toContain('| A\\|B | Line 1 Line 2 |');
    expect(result.value.markdown).toContain(
      '### Chart: Revenue\n\n| Category | Q1 | Q2 |\n|---|---|---|\n| North\\|East | 10 | 15 |\n| South | 20 | 25 |',
    );
    expect(result.value.markdown).toContain('### Chart\n\n| Category | Trend |\n|---|---|\n| 1 | 3.5 |\n| 2 | 7 |');
    expect(result.value.markdown.match(/\[unsupported chart\]/g)).toHaveLength(2);
  });

  it('blocks external relationships and r:link targets, sanitizes alt text, and resolves arbitrary svgBlip namespace prefixes (OD-15, D23, D24)', async () => {
    const svgBytes = encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>');

    const slide = slideXml(`
      <p:pic>
        <p:nvPicPr><p:cNvPr id="2" name="Diagram [1]" descr="Line 1&#10;[Bracket]&#13;Line 2"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><custom:svgBlip xmlns:custom="${SVG_NS}" r:embed="rIdSvg"/></a:ext></a:extLst></a:blip></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="100"/></a:xfrm></p:spPr>
      </p:pic>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="3" name="Linked Pic" descr="External linked"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:link="rIdExternalImg"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="200"/></a:xfrm></p:spPr>
      </p:pic>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="4" name="External Embed" descr="External target"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdExternalTarget"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="300"/></a:xfrm></p:spPr>
      </p:pic>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="5" name="Fake SVG NS" descr="Wrong NS"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip><a:extLst><a:ext uri="{0}"><asvg:svgBlip xmlns:asvg="http://example.com/not-svg" r:embed="rIdSvg"/></a:ext></a:extLst></a:blip></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="400"/></a:xfrm></p:spPr>
      </p:pic>
    `);

    const bytes = buildZip([
      { name: 'ppt/presentation.xml', content: presentationXml(['rIdSlide1', 'rIdExternalSlide']) },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content: relsXml([
          {
            id: 'rIdSlide1',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'slides/slide1.xml',
          },
          {
            id: 'rIdExternalSlide',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'https://evil.example/slide2.xml',
            external: true,
          },
        ]),
      },
      { name: 'ppt/slides/slide1.xml', content: slide },
      // Decoy local slide2.xml must never be read when rIdExternalSlide is TargetMode="External"
      {
        name: 'ppt/slides/slide2.xml',
        content: slideXml('<p:sp><p:txBody><a:p><a:r><a:t>DECOY_SLIDE</a:t></a:r></a:p></p:txBody></p:sp>'),
      },
      {
        name: 'ppt/slides/_rels/slide1.xml.rels',
        content: relsXml([
          {
            id: 'rIdSvg',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
            target: '../media/diagram.svg',
          },
          {
            id: 'rIdExternalImg',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
            target: 'https://evil.example/secret.png',
            external: true,
          },
          {
            id: 'rIdExternalTarget',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
            target: 'https://evil.example/embed.png',
            external: true,
          },
          {
            id: 'rIdExternalNotes',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
            target: 'https://evil.example/notes.xml',
            external: true,
          },
        ]),
      },
      { name: 'ppt/media/diagram.svg', content: svgBytes },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes }, { keepDataUris: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.markdown).toContain('![Line 1 Bracket Line 2](data:image/svg+xml;base64,');
    expect(result.value.markdown).not.toContain('DECOY_SLIDE');
    expect(result.value.markdown).not.toContain('evil.example');
    expect(result.value.markdown).not.toContain('External linked');
    expect(result.value.markdown).not.toContain('External target');
    expect(result.value.markdown).not.toContain('Wrong NS');
  });

  it('refuses PPTX archives exceeding archiveLimits immediately without falling back to generic converters (OD-17, D6, D23, I3, I5)', async () => {
    let fallbackCalled = false;
    const genericFallback: Converter = {
      name: ConverterName('GenericFallback'),
      priority: 'generic',
      extensions: ['.pptx'],
      mediaTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
      match: () => true,
      convert: async () => {
        fallbackCalled = true;
        return ok({ markdown: 'fallback', warnings: [] });
      },
    };

    const result = await convert(
      registry([genericFallback]),
      {
        kind: 'bytes',
        bytes: readUpstream('test_svg_no_fallback.pptx'),
        streamInfo: { extension: '.pptx' },
      },
      { archiveLimits: { maxMemberBytes: 200 } },
    );

    expect(fallbackCalled).toBe(false);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'resource_limit_exceeded',
        message: 'archive member exceeds maxMemberBytes limit (200 bytes)',
      },
    });
  });

  it('refuses corrupt ZIPs, missing presentation.xml, malformed presentation.xml, and malformed slide XML immediately without fallback (OD-18, D19, I5)', async () => {
    let fallbackCalled = false;
    const genericFallback: Converter = {
      name: ConverterName('GenericFallback'),
      priority: 'generic',
      extensions: ['.pptx'],
      mediaTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
      match: () => true,
      convert: async () => {
        fallbackCalled = true;
        return ok({ markdown: 'fallback', warnings: [] });
      },
    };

    const corruptRes = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: encoder.encode('Not a valid PPTX archive'),
      streamInfo: { extension: '.pptx', charset: 'utf-8' },
    });
    expect(fallbackCalled).toBe(false);
    expect(corruptRes).toEqual({
      ok: false,
      error: {
        kind: 'conversion_failed',
        message: 'conversion failed (PPTX: invalid PPTX: invalid ZIP archive)',
        attempts: [{ converterName: ConverterName('PPTX'), message: 'invalid PPTX: invalid ZIP archive' }],
      },
    });

    const missingPresZip = buildZip([{ name: 'ppt/slides/slide1.xml', content: slideXml('') }]);
    const missingPresRes = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: missingPresZip,
      streamInfo: { extension: '.pptx' },
    });
    expect(fallbackCalled).toBe(false);
    expect(missingPresRes.ok).toBe(false);
    if (!missingPresRes.ok) {
      expect(missingPresRes.error.kind).toBe('conversion_failed');
      expect(missingPresRes.error.message).toContain('missing ppt/presentation.xml');
    }

    const badPresZip = buildZip([{ name: 'ppt/presentation.xml', content: '<p:presentation><unclosed' }]);
    const badPresRes = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: badPresZip,
      streamInfo: { extension: '.pptx' },
    });
    expect(fallbackCalled).toBe(false);
    expect(badPresRes.ok).toBe(false);
    if (!badPresRes.ok) {
      expect(badPresRes.error.kind).toBe('conversion_failed');
      expect(badPresRes.error.message).toContain('malformed XML');
    }

    const badSlideZip = buildZip([
      { name: 'ppt/presentation.xml', content: presentationXml(['rId1']) },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content: relsXml([
          {
            id: 'rId1',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'slides/slide1.xml',
          },
        ]),
      },
      { name: 'ppt/slides/slide1.xml', content: '<p:sld><broken' },
    ]);
    const badSlideRes = await convert(registry([genericFallback]), {
      kind: 'bytes',
      bytes: badSlideZip,
      streamInfo: { extension: '.pptx' },
    });
    expect(fallbackCalled).toBe(false);
    expect(badSlideRes.ok).toBe(false);
    if (!badSlideRes.ok) {
      expect(badSlideRes.error.kind).toBe('conversion_failed');
      expect(badSlideRes.error.message).toContain('malformed XML');
    }
  });

  it('bounds crafted huge chart ptCount and out-of-range pt idx safely without OOM (OD-14, D23)', async () => {
    const slide = slideXml(`
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="2" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="${C_NS}" xmlns:r="${R_NS}" r:id="rIdChart"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    `);
    const craftedChart = `<c:chartSpace xmlns:c="${C_NS}"><c:chart><c:plotArea><c:barChart><c:ser>
      <c:tx><c:v>Safe</c:v></c:tx>
      <c:cat><c:strLit><c:ptCount val="2147483647"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="999999999"><c:v>Huge</c:v></c:pt></c:strLit></c:cat>
      <c:val><c:numLit><c:ptCount val="2147483647"/><c:pt idx="0"><c:v>42</c:v></c:pt></c:numLit></c:val>
    </c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;

    const bytes = buildZip([
      { name: 'ppt/presentation.xml', content: presentationXml(['rId1']) },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content: relsXml([
          {
            id: 'rId1',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'slides/slide1.xml',
          },
        ]),
      },
      { name: 'ppt/slides/slide1.xml', content: slide },
      {
        name: 'ppt/slides/_rels/slide1.xml.rels',
        content: relsXml([
          {
            id: 'rIdChart',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
            target: '../charts/chart1.xml',
          },
        ]),
      },
      { name: 'ppt/charts/chart1.xml', content: craftedChart },
    ]);

    const result = await convert(registry(), { kind: 'bytes', bytes });
    expect(result).toEqual({
      ok: true,
      value: {
        markdown: '<!-- Slide number: 1 -->\n\n### Chart\n\n| Category | Safe |\n|---|---|\n| A | 42 |',
        warnings: [],
      },
    });
  });

  it('decodes percent-encoded OPC relationship targets for slides, charts, images, and notes while blocking encoded traversal (OD-13, OD-14, OD-15, D23)', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const slide = slideXml(`
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>Encoded Slide</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="3" name="Photo 1" descr="My photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="0" y="100"/></a:xfrm></p:spPr>
      </p:pic>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="4" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="200"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="${C_NS}" xmlns:r="${R_NS}" r:id="rIdChart"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    `);

    const chart = `<c:chartSpace xmlns:c="${C_NS}"><c:chart><c:plotArea><c:barChart><c:ser>
      <c:tx><c:v>Q1</c:v></c:tx>
      <c:cat><c:strLit><c:pt idx="0"><c:v>Café</c:v></c:pt></c:strLit></c:cat>
      <c:val><c:numLit><c:pt idx="0"><c:v>7</c:v></c:pt></c:numLit></c:val>
    </c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;

    const notes = `<p:notes xmlns:p="${P_NS}" xmlns:a="${A_NS}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Encoded notes</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:notes>`;

    const literalPercentSlide = slideXml(`
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>100% literal</a:t></a:r></a:p></p:txBody>
      </p:sp>
    `);

    const bytes = buildZip([
      {
        name: 'ppt/presentation.xml',
        content: presentationXml(['rIdSlide', 'rIdTraversal', 'rIdEncodedScheme', 'rIdLiteralPercent']),
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content: relsXml([
          {
            id: 'rIdSlide',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'slides/slide%20caf%C3%A9.xml',
          },
          {
            id: 'rIdTraversal',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: '%2e%2e%2f%2e%2e%2fsecret.xml',
          },
          {
            id: 'rIdEncodedScheme',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'https%3A%2F%2Fevil.example%2Fslide.xml',
          },
          {
            id: 'rIdLiteralPercent',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
            target: 'slides/100%_slide.xml',
          },
        ]),
      },
      { name: 'ppt/slides/slide café.xml', content: slide },
      { name: 'ppt/slides/100%_slide.xml', content: literalPercentSlide },
      {
        name: 'ppt/slides/_rels/slide café.xml.rels',
        content: relsXml([
          {
            id: 'rIdImg',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
            target: '../media/my%20photo.png',
          },
          {
            id: 'rIdChart',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
            target: '../charts/sales%20chart.xml',
          },
          {
            id: 'rIdNotes',
            type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
            target: '../notesSlides/notes%201.xml',
          },
        ]),
      },
      { name: 'ppt/media/my photo.png', content: pngBytes },
      { name: 'ppt/charts/sales chart.xml', content: chart },
      { name: 'ppt/notesSlides/notes 1.xml', content: notes },
      {
        name: 'secret.xml',
        content: slideXml('<p:sp><p:txBody><a:p><a:r><a:t>SECRET_LEAK</a:t></a:r></a:p></p:txBody></p:sp>'),
      },
    ]);

    const defaultRes = await convert(registry(), { kind: 'bytes', bytes });
    expect(defaultRes).toEqual({
      ok: true,
      value: {
        markdown: [
          '<!-- Slide number: 1 -->',
          '# Encoded Slide',
          '',
          '![My photo](Photo1.jpg)',
          '',
          '### Chart',
          '',
          '| Category | Q1 |',
          '|---|---|',
          '| Café | 7 |',
          '',
          '### Notes:',
          'Encoded notes',
          '',
          '<!-- Slide number: 2 -->',
          '100% literal',
        ].join('\n'),
        warnings: [],
      },
    });

    const dataUriRes = await convert(registry(), { kind: 'bytes', bytes }, { keepDataUris: true });
    expect(dataUriRes.ok).toBe(true);
    if (!dataUriRes.ok) return;
    expect(dataUriRes.value.markdown).toContain('![My photo](data:image/png;base64,iVBORw0KGgo=)');
    expect(dataUriRes.value.markdown).not.toContain('SECRET_LEAK');
  });
});
