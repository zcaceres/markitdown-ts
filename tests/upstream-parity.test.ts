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
