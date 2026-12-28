import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convert } from '../src/conversion/verbs.ts';
import { createDefaultRegistry } from '../src/integrations/registry/mock.ts';
import { CORE_UPSTREAM_VECTORS, hostSupportsShiftJis, validateUpstreamManifest } from './upstream-vectors.ts';

const FIXTURES_DIR = join(process.cwd(), 'fixtures', 'upstream');

const detectRuntime = (): string => {
  const bunVersion = process.versions.bun;
  if (bunVersion !== undefined) return `Bun ${bunVersion}`;
  return `Node ${process.version}`;
};

const verifyManifest = (): string[] => {
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(readFileSync(join(FIXTURES_DIR, 'MANIFEST.json'), 'utf8'));
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return [`unable to read or parse MANIFEST.json (${detail})`];
  }

  return validateUpstreamManifest(
    rawManifest,
    CORE_UPSTREAM_VECTORS,
    (filename) => new Uint8Array(readFileSync(join(FIXTURES_DIR, filename))),
  );
};

const run = async (): Promise<void> => {
  const runtime = detectRuntime();
  const shiftJisSupported = hostSupportsShiftJis();
  const registry = createDefaultRegistry();

  console.log(`Upstream v0.1.10 parity (${runtime}, Shift_JIS ICU: ${shiftJisSupported ? 'yes' : 'no'})`);

  const failures = verifyManifest();
  for (const vector of CORE_UPSTREAM_VECTORS) {
    const bytes = new Uint8Array(readFileSync(join(FIXTURES_DIR, vector.filename)));
    const start = performance.now();
    const result = await convert(
      registry,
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
    const elapsedMs = (performance.now() - start).toFixed(2);

    if (vector.expectUnsupported) {
      if (result.ok || result.error.kind !== 'unsupported_format') {
        failures.push(`${vector.filename}: expected unsupported_format`);
        console.log(`  FAIL  ${vector.filename} (${elapsedMs} ms) — expected unsupported_format`);
      } else {
        console.log(`  PASS  ${vector.filename} (${elapsedMs} ms) — refused as unsupported_format`);
      }
      continue;
    }

    if (vector.requiresShiftJisIcu && !shiftJisSupported) {
      const expectedMessage = `unrecognized character encoding "${vector.charset ?? ''}"`;
      if (result.ok || result.error.kind !== 'invalid_input' || result.error.message !== expectedMessage) {
        failures.push(`${vector.filename}: expected invalid_input (${expectedMessage}) on non-CJK host`);
        console.log(`  FAIL  ${vector.filename} (${elapsedMs} ms) — unexpected non-CJK result`);
      } else {
        console.log(`  PASS  ${vector.filename} (${elapsedMs} ms) — D18 invalid_input on non-CJK host`);
      }
      continue;
    }

    if (!result.ok) {
      failures.push(`${vector.filename}: ${result.error.kind}: ${result.error.message}`);
      console.log(`  FAIL  ${vector.filename} (${elapsedMs} ms) — ${result.error.kind}: ${result.error.message}`);
      continue;
    }

    const missing = vector.mustInclude.filter((item) => !result.value.markdown.includes(item));
    const forbidden = vector.mustNotInclude.filter((item) => result.value.markdown.includes(item));
    if (missing.length > 0 || forbidden.length > 0) {
      failures.push(`${vector.filename}: missing=${missing.length} forbidden=${forbidden.length}`);
      console.log(
        `  FAIL  ${vector.filename} (${elapsedMs} ms) — missing=${missing.length} forbidden=${forbidden.length}`,
      );
    } else {
      console.log(`  PASS  ${vector.filename} (${bytes.byteLength} B, ${elapsedMs} ms)`);
    }
  }

  if (failures.length > 0) {
    console.error(`\nParity failed (${failures.length} issues):\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
  console.log(`\nAll ${CORE_UPSTREAM_VECTORS.length} upstream v0.1.10 vectors passed.`);
};

await run();
