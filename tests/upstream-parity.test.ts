import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CORE_UPSTREAM_VECTORS,
  hostSupportsShiftJis,
  UpstreamManifestSchema,
  validateUpstreamManifest,
} from '../scripts/upstream-vectors.ts';
import { convert } from '../src/conversion/verbs.ts';
import { createDefaultRegistry } from '../src/integrations/registry/mock.ts';

const FIXTURES_DIR = join(process.cwd(), 'fixtures', 'upstream');

const readFixtureBytes = (filename: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES_DIR, filename)));

describe('upstream microsoft/markitdown v0.1.10 fixture parity (D18, D22)', () => {
  it('matches every fixture digest and 1-to-1 vector coverage in fixtures/upstream/MANIFEST.json', () => {
    const rawManifest: unknown = JSON.parse(readFileSync(join(FIXTURES_DIR, 'MANIFEST.json'), 'utf8'));
    expect(validateUpstreamManifest(rawManifest, CORE_UPSTREAM_VECTORS, readFixtureBytes)).toEqual([]);
  });

  it('rejects wrong ref, duplicate manifest entries, and missing or unexpected vector filenames', () => {
    const realManifest = UpstreamManifestSchema.parse(
      JSON.parse(readFileSync(join(FIXTURES_DIR, 'MANIFEST.json'), 'utf8')),
    );
    const duplicateEntry = realManifest.files.find((file) => file.filename === 'test.json');
    expect(duplicateEntry).toBeDefined();
    if (duplicateEntry === undefined) return;

    const tampered = {
      ...realManifest,
      ref: 'v0.1.9',
      files: [
        ...realManifest.files.filter((file) => file.filename !== 'test_blog.html'),
        duplicateEntry,
        {
          filename: 'extra.txt',
          bytes: 0,
          sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        },
      ],
    };

    const failures = validateUpstreamManifest(tampered, CORE_UPSTREAM_VECTORS, (filename) =>
      filename === 'extra.txt' ? new Uint8Array() : readFixtureBytes(filename),
    );
    expect(failures).toEqual(
      expect.arrayContaining([
        expect.stringContaining('v0.1.9'),
        expect.stringContaining('duplicate entry for "test.json"'),
        expect.stringContaining('missing vector fixture "test_blog.html"'),
        expect.stringContaining('unexpected fixture "extra.txt"'),
      ]),
    );
  });

  for (const vector of CORE_UPSTREAM_VECTORS) {
    it(`satisfies upstream vector for ${vector.filename}`, async () => {
      const bytes = new Uint8Array(readFileSync(join(FIXTURES_DIR, vector.filename)));
      const result = await convert(
        createDefaultRegistry(),
        {
          kind: 'bytes',
          bytes,
          streamInfo: {
            ...(vector.mediaType !== undefined ? { mediaType: vector.mediaType } : {}),
            ...(vector.extension !== undefined ? { extension: vector.extension } : {}),
            ...(vector.charset !== undefined ? { charset: vector.charset } : {}),
            ...(vector.url !== undefined ? { url: vector.url } : {}),
          },
        },
        {
          ...(vector.keepDataUris !== undefined ? { keepDataUris: vector.keepDataUris } : {}),
          ...(vector.styleMap !== undefined ? { styleMap: vector.styleMap } : {}),
        },
      );

      if (vector.expectUnsupported) {
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.kind).toBe('unsupported_format');
        }
        return;
      }

      if (vector.requiresShiftJisIcu && !hostSupportsShiftJis()) {
        expect(result).toEqual({
          ok: false,
          error: {
            kind: 'invalid_input',
            message: `unrecognized character encoding "${vector.charset ?? ''}"`,
          },
        });
        return;
      }

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      for (const expected of vector.mustInclude) {
        expect(result.value.markdown).toContain(expected);
      }
      for (const forbidden of vector.mustNotInclude) {
        expect(result.value.markdown).not.toContain(forbidden);
      }
    });
  }

  it('satisfies upstream DATA_URI_TEST_VECTORS for test.docx with keepDataUris enabled (OD-9, D10, D22)', async () => {
    const bytes = readFixtureBytes('test.docx');
    const result = await convert(
      createDefaultRegistry(),
      {
        kind: 'bytes',
        bytes,
        streamInfo: {
          mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
      },
      { keepDataUris: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.markdown).toContain('314b0a30-5b04-470b-b9f7-eed2c2bec74a');
    expect(result.value.markdown).toContain('49e168b7-d2ae-407f-a055-2167576f39a1');
    expect(result.value.markdown).toContain('## d666f1f7-46cb-42bd-9a39-9a39cf2a509f');
    expect(result.value.markdown).toContain('# Abstract');
    expect(result.value.markdown).toContain('# Introduction');
    expect(result.value.markdown).toContain('AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversation');
    expect(result.value.markdown).toContain('data:image/png;base64,iVBORw0KGgoAAAANSU');
    expect(result.value.markdown).not.toContain('data:image/png;base64...');
  });

  it('emits inline and display LaTeX delimiters for upstream equations.docx (OD-7, D22, D24)', async () => {
    const bytes = readFixtureBytes('equations.docx');
    const result = await convert(createDefaultRegistry(), {
      kind: 'bytes',
      bytes,
      streamInfo: {
        mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.markdown).toContain('$m=1$');
    expect(result.value.markdown).toMatch(/\$\$(.+?)\$\$/);
  });

  it('returns empty Markdown for image-only scanned PDF MEDRPT-2024-PAT-3847_medical_report_scan.pdf without OCR (PD-5, D12, D22, D28)', async () => {
    const bytes = readFixtureBytes('MEDRPT-2024-PAT-3847_medical_report_scan.pdf');
    const result = await convert(createDefaultRegistry(), {
      kind: 'bytes',
      bytes,
      streamInfo: { mediaType: 'application/pdf' },
    });
    expect(result).toEqual({
      ok: true,
      value: {
        markdown: '',
        warnings: [],
      },
    });
  });

  it('preserves borderless table positions and exact SKU-8847 count without duplication in SPARSE-2024-INV-1234_borderless_table.pdf (PD-7, D22, D28)', async () => {
    const bytes = readFixtureBytes('SPARSE-2024-INV-1234_borderless_table.pdf');
    const result = await convert(createDefaultRegistry(), {
      kind: 'bytes',
      bytes,
      streamInfo: { mediaType: 'application/pdf' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const md = result.value.markdown;
    const skuCount = md.split('SKU-8847').length - 1;
    expect(skuCount).toBe(3);

    const headerPos = md.indexOf('Prepared By: Sarah Martinez');
    const firstTablePos = md.indexOf('| Product Code');
    const variancePos = md.indexOf('Variance Analysis:');
    const extendedPos = md.indexOf('Extended Inventory Review:');
    const secondTablePos = md.indexOf('Category', extendedPos);
    const recsPos = md.indexOf('Recommendations:');

    expect(headerPos).toBeGreaterThan(-1);
    expect(firstTablePos).toBeGreaterThan(headerPos);
    expect(variancePos).toBeGreaterThan(firstTablePos);
    expect(extendedPos).toBeGreaterThan(variancePos);
    expect(secondTablePos).toBeGreaterThan(extendedPos);
    expect(recsPos).toBeGreaterThan(secondTablePos);
  });

  it('renders multipage invoice cells in aligned pipe columns and keeps receipt and academic PDFs table-free (PD-7, PD-8, D22, D28)', async () => {
    const registry = createDefaultRegistry();

    const invoice = await convert(registry, {
      kind: 'bytes',
      bytes: readFixtureBytes('REPAIR-2022-INV-001_multipage.pdf'),
      streamInfo: { mediaType: 'application/pdf' },
    });
    expect(invoice.ok).toBe(true);
    if (invoice.ok) {
      expect(invoice.value.markdown).toMatch(/\| Insured name\s*\|/);
      expect(invoice.value.markdown).toMatch(/\| Gabriel Diaz\s*\|/);
      expect(invoice.value.markdown).toMatch(/\| Year\s*\|/);
      expect(invoice.value.markdown).toMatch(/\| 2022\s*\|/);
      expect(invoice.value.markdown).toContain('Bruce Wayne');
      expect(invoice.value.markdown).toContain('211,522');
    }

    const receipt = await convert(registry, {
      kind: 'bytes',
      bytes: readFixtureBytes('RECEIPT-2024-TXN-98765_retail_purchase.pdf'),
      streamInfo: { mediaType: 'application/pdf' },
    });
    expect(receipt.ok).toBe(true);
    if (receipt.ok) {
      const pipeRows = receipt.value.markdown
        .split('\n')
        .filter((line) => line.trim().startsWith('|') && line.trim().endsWith('|'));
      expect(pipeRows).toEqual([]);
    }

    const paper = await convert(registry, {
      kind: 'bytes',
      bytes: readFixtureBytes('test.pdf'),
      streamInfo: { mediaType: 'application/pdf' },
    });
    expect(paper.ok).toBe(true);
    if (paper.ok) {
      expect(paper.value.markdown).not.toContain('|');
      expect(paper.value.markdown).toContain('Large language models');
      expect(paper.value.markdown).toContain('multi-agent');
    }
  });

  it('emits consistent column counts across every Markdown pipe table in all 10 synced upstream PDFs (PD-7, D22, D28)', async () => {
    const registry = createDefaultRegistry();
    const pdfVectors = CORE_UPSTREAM_VECTORS.filter((v) => v.filename.endsWith('.pdf'));
    expect(pdfVectors.length).toBe(10);

    for (const vector of pdfVectors) {
      const result = await convert(registry, {
        kind: 'bytes',
        bytes: readFixtureBytes(vector.filename),
        streamInfo: { mediaType: 'application/pdf' },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;

      const lines = result.value.markdown.split('\n');
      let currentTableCols: number | undefined;
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
          const cols = trimmed.split('|').length - 2;
          if (currentTableCols === undefined) {
            currentTableCols = cols;
          } else {
            expect(cols, `${vector.filename}: inconsistent table column count on "${trimmed}"`).toBe(currentTableCols);
          }
        } else {
          currentTableCols = undefined;
        }
      }
    }
  });

  it('merges MasterFormat partial numbering without isolated markers in masterformat_partial_numbering.pdf (PD-10, D22, D28)', async () => {
    const result = await convert(createDefaultRegistry(), {
      kind: 'bytes',
      bytes: readFixtureBytes('masterformat_partial_numbering.pdf'),
      streamInfo: { mediaType: 'application/pdf' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const md = result.value.markdown;
    expect(md.trim().length).toBeGreaterThan(100);

    const isolatedMarkers = md
      .split('\n')
      .map((line) => line.replace(/\|/g, '').trim())
      .filter((cleaned) => /^\.\d+$/.test(cleaned));
    expect(isolatedMarkers).toEqual([]);

    expect(md).toMatch(/\.1\s+The intent/);
    expect(md).toMatch(/\.2\s+Available information/);

    const mergedMatches = md.match(/\.\d+\s+[A-Za-z]/g) ?? [];
    expect(mergedMatches.length).toBeGreaterThanOrEqual(2);
  });

  it('preserves full namespaced <ns3:encoded> article bodies in upstream test_rss.xml (CC-14, D17)', async () => {
    const bytes = readFixtureBytes('test_rss.xml');
    const result = await convert(createDefaultRegistry(), {
      kind: 'bytes',
      bytes,
      streamInfo: { mediaType: 'text/xml', charset: 'utf-8' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.markdown).toContain('### **Copilot momentum**');
    expect(result.value.markdown).toContain('Zero Day Quest');
  });

  it('satisfies upstream DATA_URI_TEST_VECTORS for test.pptx with keepDataUris enabled (OD-15, D10, D22)', async () => {
    const bytes = readFixtureBytes('test.pptx');
    const result = await convert(
      createDefaultRegistry(),
      {
        kind: 'bytes',
        bytes,
        streamInfo: {
          mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        },
      },
      { keepDataUris: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.markdown).toContain('2cdda5c8-e50e-4db4-b5f0-9722a649f455');
    expect(result.value.markdown).toContain('04191ea8-5c73-4215-a1d3-1cfb43aaaf12');
    expect(result.value.markdown).toContain('44bf7d06-5e7a-4a40-a2e1-a2e42ef28c8a');
    expect(result.value.markdown).toContain('1b92870d-e3b5-4e65-8153-919f4ff45592');
    expect(result.value.markdown).toContain('AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversation');
    expect(result.value.markdown).toContain('a3f6004b-6f4f-4ea8-bee3-3741f4dc385f');
    expect(result.value.markdown).toContain('2003');
    expect(result.value.markdown).toContain('![This phrase of the caption is Human-written.]');
    expect(result.value.markdown).toContain('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQE');
    expect(result.value.markdown).not.toContain('![This phrase of the caption is Human-written.](Picture4.jpg)');
  });

  it('embeds SVG data URI for upstream test_svg_no_fallback.pptx with keepDataUris enabled (OD-15, D10, D22)', async () => {
    const bytes = readFixtureBytes('test_svg_no_fallback.pptx');
    const result = await convert(
      createDefaultRegistry(),
      {
        kind: 'bytes',
        bytes,
        streamInfo: {
          mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        },
      },
      { keepDataUris: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.markdown).toContain(
      '![Red square SVG](data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCI+PHJlY3Qgd2lkdGg9IjEwIiBoZWlnaHQ9IjEwIiBmaWxsPSJyZWQiLz48L3N2Zz4=)',
    );
    expect(result.value.markdown).not.toContain('![Red square SVG](Picture1.jpg)');
  });
});
