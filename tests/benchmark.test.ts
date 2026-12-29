import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatComparisonTable,
  formatStandaloneTable,
  type PythonBenchResult,
  type PythonSpawnFn,
  parseArgs,
  parsePythonBenchOutput,
  runPythonBenchmark,
  type TsBenchEntry,
} from '../scripts/benchmark.ts';
import { CORE_UPSTREAM_VECTORS } from '../scripts/upstream-vectors.ts';

describe('benchmark CLI argument parsing (D22)', () => {
  it('returns default iterations and python binary when no arguments are passed', () => {
    expect(parseArgs([])).toEqual({
      ok: true,
      value: { iterations: 15, pythonBin: 'python3' },
    });
  });

  it('accepts valid spaced and =value forms for --iterations and --python', () => {
    expect(parseArgs(['--iterations', '5', '--python', '/usr/bin/python3'])).toEqual({
      ok: true,
      value: { iterations: 5, pythonBin: '/usr/bin/python3' },
    });
    expect(parseArgs(['--iterations=3', '--python=/opt/venv/bin/python'])).toEqual({
      ok: true,
      value: { iterations: 3, pythonBin: '/opt/venv/bin/python' },
    });
  });

  it('rejects zero, negative, fractional, non-numeric, missing, empty, and unknown CLI flags', () => {
    const invalidCases: readonly (readonly string[])[] = [
      ['--iterations', '0'],
      ['--iterations', '-1'],
      ['--iterations', '2.9'],
      ['--iterations', '2abc'],
      ['--iterations'],
      ['--iterations=0'],
      ['--iterations=2.5'],
      ['--iterations', '--python', '/nonexistent'],
      ['--python'],
      ['--python', ''],
      ['--python', '   '],
      ['--python='],
      ['--python', '--iterations', '5'],
      ['--unknown-flag'],
      ['--iterations', '5', 'unexpected-positional'],
    ];

    for (const args of invalidCases) {
      const parsed = parseArgs(args);
      expect(parsed.ok, `expected failure for ${JSON.stringify(args)}`).toBe(false);
    }
  });

  it('exits non-zero with usage error when invoked with malformed flags', () => {
    const res = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', 'scripts/benchmark.ts', '--iterations', '0', '--unknown-flag'],
      { encoding: 'utf8' },
    );
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Error:');
    expect(res.stderr).toContain('Usage:');
  });
});

describe('Python benchmark subprocess handling (D22)', () => {
  it('isolates single-fixture warmup errors and noisy stdout without aborting remaining fixtures', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'markitdown-py-bench-'));
    try {
      writeFileSync(
        join(tempDir, 'markitdown.py'),
        [
          '__version__ = "0.1.10-test"',
          'print("UserWarning: noisy import warning to stdout")',
          'class StreamInfo:',
          '    def __init__(self, mimetype=None, extension=None, charset=None, url=None):',
          '        self.mimetype = mimetype',
          '        self.extension = extension',
          '        self.charset = charset',
          '        self.url = url',
          'class _Result:',
          '    def __init__(self, markdown):',
          '        self.markdown = markdown',
          'class MarkItDown:',
          '    def convert_stream(self, stream, stream_info=None):',
          '        print("noisy convert_stream stdout message")',
          '        if stream_info and stream_info.mimetype == "text/csv":',
          '            raise RuntimeError("simulated single-fixture error")',
          '        return _Result("ok")',
        ].join('\n'),
      );

      const warnings: string[] = [];
      const result = runPythonBenchmark('python3', 1, {
        env: { ...process.env, PYTHONPATH: tempDir },
        warn: (msg) => warnings.push(msg),
      });

      expect(warnings).toEqual([]);
      expect(result).toBeDefined();
      expect(result?.version).toBe('0.1.10-test');
      expect(result?.byFile.get('test_mskanji.csv')?.ok).toBe(false);
      expect(result?.byFile.get('test_mskanji.csv')?.error).toContain('simulated single-fixture error');
      expect(result?.byFile.get('test_blog.html')?.ok).toBe(true);
      expect(result?.byFile.get('test.json')?.ok).toBe(true);
      const expectedConvertibleCount = CORE_UPSTREAM_VECTORS.filter((vector) => !vector.expectUnsupported).length;
      expect(result?.byFile.size).toBe(expectedConvertibleCount);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('degrades cleanly without throwing when spawn fails with nullish stderr or returns invalid stdout JSON', () => {
    const warnings: string[] = [];
    let call = 0;
    const failingSpawn: PythonSpawnFn = () => {
      call += 1;
      if (call === 1) return { status: 0, stdout: '0.1.10\n', stderr: '' };
      return { status: null, error: new Error('spawn ENOENT') };
    };

    expect(
      runPythonBenchmark('python3', 1, { spawn: failingSpawn, warn: (msg) => warnings.push(msg) }),
    ).toBeUndefined();
    expect(warnings[0]).toContain('spawn ENOENT');

    const badJsonWarnings: string[] = [];
    let call2 = 0;
    const badJsonSpawn: PythonSpawnFn = () => {
      call2 += 1;
      if (call2 === 1) return { status: 0, stdout: '0.1.10\n', stderr: '' };
      return { status: 0, stdout: 'UserWarning: not json', stderr: '' };
    };

    expect(
      runPythonBenchmark('python3', 1, { spawn: badJsonSpawn, warn: (msg) => badJsonWarnings.push(msg) }),
    ).toBeUndefined();
    expect(badJsonWarnings[0]).toContain('invalid JSON');

    expect(parsePythonBenchOutput('{"version": 123}').ok).toBe(false);
    expect(parsePythonBenchOutput(undefined).ok).toBe(false);
  });
});

describe('benchmark table formatting (D22)', () => {
  const sampleTs: TsBenchEntry = {
    filename: 'test.json',
    bytes: 229,
    ok: true,
    skippedCjk: false,
    markdown: '{"ok":true}',
    medianMs: 0.25,
    p95Ms: 0.4,
    mbPerSec: 0.9,
    vectorsPass: true,
  };
  const skippedTs: TsBenchEntry = {
    filename: 'test_mskanji.csv',
    bytes: 70,
    ok: false,
    skippedCjk: true,
    medianMs: 0,
    p95Ms: 0,
    mbPerSec: 0,
    vectorsPass: true,
  };
  const samplePy: PythonBenchResult = {
    version: '0.1.10',
    byFile: new Map([
      [
        'test.json',
        {
          filename: 'test.json',
          ok: true,
          markdown: '{"ok":true}',
          medianMs: 2.5,
          p95Ms: 3.1,
          vectorsPass: true,
        },
      ],
      [
        'test_mskanji.csv',
        {
          filename: 'test_mskanji.csv',
          ok: true,
          markdown: '| a |',
          medianMs: 1.2,
          p95Ms: 1.8,
          vectorsPass: true,
        },
      ],
    ]),
  };

  it('includes TS p95 and Py p95 columns in comparison mode and omits the Shift_JIS legend when no fixture is skipped', () => {
    const table = formatComparisonTable([sampleTs], samplePy);
    expect(table).toContain('TS med');
    expect(table).toContain('TS p95');
    expect(table).toContain('Py med');
    expect(table).toContain('Py p95');
    expect(table).toContain('0.40ms');
    expect(table).toContain('3.10ms');
    expect(table).not.toContain('Host runtime lacks Shift_JIS ICU tables');
  });

  it('renders a Shift_JIS footnote legend whenever a fixture is marked n/a* in comparison or standalone mode', () => {
    const comparison = formatComparisonTable([sampleTs, skippedTs], samplePy);
    expect(comparison).toContain('n/a*');
    expect(comparison).toContain('* Host runtime lacks Shift_JIS ICU tables (refused as D18 invalid_input)');

    const standalone = formatStandaloneTable([sampleTs, skippedTs]);
    expect(standalone).toContain('n/a*');
    expect(standalone).toContain('* Host runtime lacks Shift_JIS ICU tables (refused as D18 invalid_input)');

    const standaloneNoSkip = formatStandaloneTable([sampleTs]);
    expect(standaloneNoSkip).not.toContain('Host runtime lacks Shift_JIS ICU tables');
  });
});
