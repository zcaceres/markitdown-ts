import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { convert } from '../src/conversion/verbs.ts';
import { createDefaultRegistry } from '../src/integrations/registry/mock.ts';
import { err, ok, type Result } from '../src/shared/types.ts';
import { CORE_UPSTREAM_VECTORS, hostSupportsShiftJis, type UpstreamVector } from './upstream-vectors.ts';

const FIXTURES_DIR = join(process.cwd(), 'fixtures', 'upstream');

const PythonBenchEntrySchema = z.object({
  filename: z.string(),
  ok: z.boolean(),
  markdown: z.string().optional(),
  error: z.string().optional(),
  medianMs: z.number(),
  p95Ms: z.number(),
  vectorsPass: z.boolean(),
});

const PythonBenchOutputSchema = z.object({
  version: z.string(),
  results: z.array(PythonBenchEntrySchema),
});

export type PythonBenchEntry = z.infer<typeof PythonBenchEntrySchema>;

export type TsBenchEntry = {
  readonly filename: string;
  readonly bytes: number;
  readonly ok: boolean;
  readonly skippedCjk: boolean;
  readonly markdown?: string;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly mbPerSec: number;
  readonly vectorsPass: boolean;
};

export type BenchmarkArgs = {
  readonly iterations: number;
  readonly pythonBin: string;
};

const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;

const parsePositiveIterations = (raw: string): Result<number, string> => {
  if (!POSITIVE_INT_PATTERN.test(raw)) {
    return err(`invalid --iterations value "${raw}": expected a positive integer`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return err(`invalid --iterations value "${raw}": expected a positive safe integer`);
  }
  return ok(parsed);
};

export const parseArgs = (argv: readonly string[]): Result<BenchmarkArgs, string> => {
  let iterations = 15;
  let pythonBin = 'python3';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--iterations') {
      const raw = argv[++i];
      if (raw === undefined || raw.startsWith('--')) {
        return err('missing value for --iterations');
      }
      const parsed = parsePositiveIterations(raw);
      if (!parsed.ok) return parsed;
      iterations = parsed.value;
    } else if (arg.startsWith('--iterations=')) {
      const raw = arg.slice('--iterations='.length);
      const parsed = parsePositiveIterations(raw);
      if (!parsed.ok) return parsed;
      iterations = parsed.value;
    } else if (arg === '--python') {
      const raw = argv[++i];
      if (raw === undefined || raw.startsWith('--')) {
        return err('missing value for --python');
      }
      if (raw.trim() === '') {
        return err('invalid --python value: must be non-empty');
      }
      pythonBin = raw;
    } else if (arg.startsWith('--python=')) {
      const raw = arg.slice('--python='.length);
      if (raw.trim() === '') {
        return err('invalid --python value: must be non-empty');
      }
      pythonBin = raw;
    } else {
      return err(`unknown argument "${arg}"`);
    }
  }
  return ok({ iterations, pythonBin });
};

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx] ?? 0;
};

const tokenize = (text: string): Map<string, number> => {
  const counts = new Map<string, number>();
  const words = text
    .toLowerCase()
    .replace(/[`*_#|>[\]()]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0);
  for (const word of words) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
};

const diceSimilarity = (left: string, right: string): number => {
  if (left === right) return 1;
  const a = tokenize(left);
  const b = tokenize(right);
  let totalA = 0;
  let totalB = 0;
  let overlap = 0;
  for (const count of a.values()) totalA += count;
  for (const count of b.values()) totalB += count;
  if (totalA + totalB === 0) return 1;
  for (const [token, countA] of a) {
    const countB = b.get(token) ?? 0;
    overlap += Math.min(countA, countB);
  }
  return (2 * overlap) / (totalA + totalB);
};

const checkVector = (vector: UpstreamVector, markdown: string): boolean => {
  for (const expected of vector.mustInclude) {
    if (!markdown.includes(expected)) return false;
  }
  for (const forbidden of vector.mustNotInclude) {
    if (markdown.includes(forbidden)) return false;
  }
  return true;
};

const runTsBenchmark = async (iterations: number): Promise<readonly TsBenchEntry[]> => {
  const registry = createDefaultRegistry();
  const shiftJis = hostSupportsShiftJis();
  const results: TsBenchEntry[] = [];

  for (const vector of CORE_UPSTREAM_VECTORS) {
    if (vector.expectUnsupported) continue;

    const bytes = new Uint8Array(readFileSync(join(FIXTURES_DIR, vector.filename)));
    const streamInfo = {
      ...(vector.mediaType !== undefined ? { mediaType: vector.mediaType } : {}),
      ...(vector.extension !== undefined ? { extension: vector.extension } : {}),
      ...(vector.charset !== undefined ? { charset: vector.charset } : {}),
      ...(vector.url !== undefined ? { url: vector.url } : {}),
    };

    if (vector.requiresShiftJisIcu && !shiftJis) {
      results.push({
        filename: vector.filename,
        bytes: bytes.byteLength,
        ok: false,
        skippedCjk: true,
        medianMs: 0,
        p95Ms: 0,
        mbPerSec: 0,
        vectorsPass: true,
      });
      continue;
    }

    const options = {
      ...(vector.keepDataUris !== undefined ? { keepDataUris: vector.keepDataUris } : {}),
      ...(vector.styleMap !== undefined ? { styleMap: vector.styleMap } : {}),
    };

    // Warmup runs
    for (let i = 0; i < 3; i++) {
      await convert(registry, { kind: 'bytes', bytes, streamInfo }, options);
    }

    const timings: number[] = [];
    let lastMarkdown = '';
    let lastOk = false;

    for (let i = 0; i < iterations; i++) {
      const start = performance.now();
      const outcome = await convert(registry, { kind: 'bytes', bytes, streamInfo }, options);
      timings.push(performance.now() - start);
      lastOk = outcome.ok;
      if (outcome.ok) lastMarkdown = outcome.value.markdown;
    }

    timings.sort((a, b) => a - b);
    const medianMs = percentile(timings, 0.5);
    const p95Ms = percentile(timings, 0.95);
    const mbPerSec = medianMs > 0 ? bytes.byteLength / (1024 * 1024) / (medianMs / 1000) : 0;

    results.push({
      filename: vector.filename,
      bytes: bytes.byteLength,
      ok: lastOk,
      skippedCjk: false,
      ...(lastOk ? { markdown: lastMarkdown } : {}),
      medianMs,
      p95Ms,
      mbPerSec,
      vectorsPass: lastOk && checkVector(vector, lastMarkdown),
    });
  }

  return results;
};

export type PythonBenchResult = {
  readonly version: string;
  readonly byFile: ReadonlyMap<string, PythonBenchEntry>;
};

export type PythonSpawnResult = {
  readonly status: number | null;
  readonly stdout?: string | null;
  readonly stderr?: string | null;
  readonly error?: Error;
};

export type PythonSpawnFn = (
  command: string,
  args: readonly string[],
  options: { readonly encoding: 'utf8'; readonly maxBuffer?: number; readonly env?: NodeJS.ProcessEnv },
) => PythonSpawnResult;

const defaultSpawnPython: PythonSpawnFn = (command, args, options) => spawnSync(command, args, options);

export const parsePythonBenchOutput = (stdout: string | null | undefined): Result<PythonBenchResult, string> => {
  if (stdout === undefined || stdout === null || stdout.trim() === '') {
    return err('Python benchmark produced empty stdout');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return err(`Python benchmark produced invalid JSON (${detail})`);
  }

  const parsed = PythonBenchOutputSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => issue.message).join('; ');
    return err(`Python benchmark output failed schema validation (${issues})`);
  }

  const byFile = new Map<string, PythonBenchEntry>();
  for (const entry of parsed.data.results) {
    byFile.set(entry.filename, entry);
  }
  return ok({ version: parsed.data.version, byFile });
};

export const runPythonBenchmark = (
  pythonBin: string,
  iterations: number,
  options?: { readonly spawn?: PythonSpawnFn; readonly env?: NodeJS.ProcessEnv; readonly warn?: (msg: string) => void },
): PythonBenchResult | undefined => {
  const spawn = options?.spawn ?? defaultSpawnPython;
  const warn = options?.warn ?? console.warn;
  const spawnEnv = options?.env;

  const probe = spawn(pythonBin, ['-c', 'import markitdown; print(getattr(markitdown, "__version__", "unknown"))'], {
    encoding: 'utf8',
    ...(spawnEnv !== undefined ? { env: spawnEnv } : {}),
  });
  if (probe.error !== undefined || probe.status !== 0) return undefined;

  const pyScript = [
    'import io, json, math, os, sys, time',
    'real_stdout = sys.stdout',
    'sys.stdout = sys.stderr',
    'import markitdown',
    'from markitdown import MarkItDown, StreamInfo',
    'fixtures_dir = sys.argv[1]',
    'iterations = int(sys.argv[2])',
    'vectors = json.loads(sys.argv[3])',
    'md = MarkItDown()',
    'out = []',
    'for v in vectors:',
    '    with open(os.path.join(fixtures_dir, v["filename"]), "rb") as fh:',
    '        data = fh.read()',
    '    info = StreamInfo(mimetype=v.get("mediaType"), extension=v.get("extension"), charset=v.get("charset"), url=v.get("url"))',
    '    kwargs = {}',
    '    if v.get("keepDataUris") is not None:',
    '        kwargs["keep_data_uris"] = v["keepDataUris"]',
    '    if v.get("styleMap") is not None:',
    '        kwargs["style_map"] = v["styleMap"]',
    '    for _ in range(3):',
    '        try:',
    '            md.convert_stream(io.BytesIO(data), stream_info=info, **kwargs)',
    '        except Exception:',
    '            break',
    '    timings = []',
    '    text = ""',
    '    ok = True',
    '    err_msg = None',
    '    for _ in range(iterations):',
    '        t0 = time.perf_counter()',
    '        try:',
    '            res = md.convert_stream(io.BytesIO(data), stream_info=info, **kwargs)',
    '            text = res.markdown',
    '        except Exception as exc:',
    '            ok = False',
    '            err_msg = str(exc)',
    '        timings.append((time.perf_counter() - t0) * 1000.0)',
    '    timings.sort()',
    '    med = timings[max(0, math.ceil(len(timings) * 0.5) - 1)]',
    '    p95 = timings[max(0, math.ceil(len(timings) * 0.95) - 1)]',
    '    vp = ok and all(s in text for s in v["mustInclude"]) and all(s not in text for s in v["mustNotInclude"])',
    '    entry = {"filename": v["filename"], "ok": ok, "medianMs": med, "p95Ms": p95, "vectorsPass": vp}',
    '    if ok:',
    '        entry["markdown"] = text',
    '    else:',
    '        entry["error"] = err_msg or "failed"',
    '    out.append(entry)',
    'real_stdout.write(json.dumps({"version": getattr(markitdown, "__version__", "unknown"), "results": out}) + "\\n")',
  ].join('\n');

  const convertibleVectors = CORE_UPSTREAM_VECTORS.filter((v) => !v.expectUnsupported);
  const exec = spawn(
    pythonBin,
    ['-c', pyScript, FIXTURES_DIR, String(iterations), JSON.stringify(convertibleVectors)],
    {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      ...(spawnEnv !== undefined ? { env: spawnEnv } : {}),
    },
  );
  if (exec.error !== undefined || exec.status !== 0) {
    const detail = (exec.stderr ?? '').trim() || exec.error?.message || `exit status ${exec.status ?? 'null'}`;
    warn(`Warning: Python benchmark failed: ${detail}`);
    return undefined;
  }

  const parsed = parsePythonBenchOutput(exec.stdout);
  if (!parsed.ok) {
    warn(`Warning: ${parsed.error}`);
    return undefined;
  }
  return parsed.value;
};

const pad = (value: string, width: number): string => value.padEnd(width, ' ');

const SHIFT_JIS_LEGEND = '* Host runtime lacks Shift_JIS ICU tables (refused as D18 invalid_input)';

export const formatComparisonTable = (tsResults: readonly TsBenchEntry[], pyResults: PythonBenchResult): string => {
  const lines: string[] = [
    `Comparing against upstream Python markitdown ${pyResults.version}`,
    '',
    [
      pad('Fixture', 28),
      pad('Bytes', 8),
      pad('TS med', 9),
      pad('TS p95', 9),
      pad('Py med', 9),
      pad('Py p95', 9),
      pad('Speedup', 9),
      pad('Sim', 7),
      'Vectors (TS/Py)',
    ].join('  '),
    '-'.repeat(114),
  ];

  for (const ts of tsResults) {
    const py = pyResults.byFile.get(ts.filename);
    if (ts.skippedCjk) {
      lines.push(
        [
          pad(ts.filename, 28),
          pad(String(ts.bytes), 8),
          pad('n/a*', 9),
          pad('n/a*', 9),
          pad(py !== undefined ? `${py.medianMs.toFixed(2)}ms` : 'n/a', 9),
          pad(py !== undefined ? `${py.p95Ms.toFixed(2)}ms` : 'n/a', 9),
          pad('n/a', 9),
          pad('n/a', 7),
          `D18/${py?.vectorsPass ? 'PASS' : 'FAIL'}`,
        ].join('  '),
      );
      continue;
    }

    const speedup = py !== undefined && ts.medianMs > 0 ? `${(py.medianMs / ts.medianMs).toFixed(1)}x` : 'n/a';
    const sim =
      ts.markdown !== undefined && py?.markdown !== undefined
        ? `${(diceSimilarity(ts.markdown, py.markdown) * 100).toFixed(1)}%`
        : 'n/a';

    lines.push(
      [
        pad(ts.filename, 28),
        pad(String(ts.bytes), 8),
        pad(`${ts.medianMs.toFixed(2)}ms`, 9),
        pad(`${ts.p95Ms.toFixed(2)}ms`, 9),
        pad(py !== undefined ? `${py.medianMs.toFixed(2)}ms` : 'n/a', 9),
        pad(py !== undefined ? `${py.p95Ms.toFixed(2)}ms` : 'n/a', 9),
        pad(speedup, 9),
        pad(sim, 7),
        `${ts.vectorsPass ? 'PASS' : 'FAIL'}/${py?.vectorsPass ? 'PASS' : 'FAIL'}`,
      ].join('  '),
    );
  }

  if (tsResults.some((entry) => entry.skippedCjk)) {
    lines.push('', SHIFT_JIS_LEGEND);
  }
  return lines.join('\n');
};

export const formatStandaloneTable = (tsResults: readonly TsBenchEntry[]): string => {
  const lines: string[] = [
    'Python markitdown not detected — running markitdown-ts standalone.',
    'Install `pip install markitdown==0.1.10` to enable side-by-side differential comparison.',
    '',
    [pad('Fixture', 28), pad('Bytes', 8), pad('Median', 9), pad('p95', 9), pad('MB/s', 9), 'Vectors'].join('  '),
    '-'.repeat(78),
  ];

  for (const ts of tsResults) {
    if (ts.skippedCjk) {
      lines.push(
        [pad(ts.filename, 28), pad(String(ts.bytes), 8), pad('n/a*', 9), pad('n/a*', 9), pad('n/a', 9), 'D18'].join(
          '  ',
        ),
      );
      continue;
    }
    lines.push(
      [
        pad(ts.filename, 28),
        pad(String(ts.bytes), 8),
        pad(`${ts.medianMs.toFixed(2)}ms`, 9),
        pad(`${ts.p95Ms.toFixed(2)}ms`, 9),
        pad(ts.mbPerSec.toFixed(1), 9),
        ts.vectorsPass ? 'PASS' : 'FAIL',
      ].join('  '),
    );
  }

  if (tsResults.some((entry) => entry.skippedCjk)) {
    lines.push('', SHIFT_JIS_LEGEND);
  }
  return lines.join('\n');
};

const main = async (): Promise<void> => {
  const parsedArgs = parseArgs(process.argv.slice(2));
  if (!parsedArgs.ok) {
    console.error(`Error: ${parsedArgs.error}`);
    console.error('Usage: bun run benchmark [--iterations <n>] [--python <bin>]');
    process.exit(1);
  }
  const { iterations, pythonBin } = parsedArgs.value;
  const runtime = process.versions.bun !== undefined ? `Bun ${process.versions.bun}` : `Node ${process.version}`;

  console.log(`markitdown-ts Conversion Benchmark (${runtime}, ${iterations} iterations/fixture)`);
  const tsResults = await runTsBenchmark(iterations);
  const pyResults = runPythonBenchmark(pythonBin, iterations);

  if (pyResults !== undefined) {
    console.log(formatComparisonTable(tsResults, pyResults));
  } else {
    console.log(formatStandaloneTable(tsResults));
  }
};

const isMainModule = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  await main();
}
