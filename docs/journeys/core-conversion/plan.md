# Core Conversion: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy core converters](../../../legacy/src/markitdown.ts): archived converter dispatch, stream-info resolution,
  Plain Text, CSV, HTML, RSS/Atom, and Jupyter Notebook implementations (`legacy/src/converters/` and
  `legacy/src/transforms/`).
- [microsoft/markitdown v0.1.10 converters](https://github.com/microsoft/markitdown/tree/v0.1.10/packages/markitdown/src/markitdown/converters):
  upstream Python Plain Text, CSV, HTML, RSS/Atom, and Jupyter Notebook converter behavior.

## Shape

A **Library Caller** or **Converter Author** initializes an in-memory converter registry preloaded with the built-in
text converters, queries **Supported Formats** directly from that registry, optionally registers custom **Converter**
entries at `specific` or `generic` priority, and submits byte or stream **Source Input** with optional **Stream Info**
hints. The engine derives ordered Stream Info guesses, tries matching converters in priority order (LIFO within a
tier), normalizes the resulting Markdown, and returns a typed `Result` containing either a **Conversion Result** (with
optional title and **Conversion Warning** entries) or a discriminated **Conversion Error**. All work runs purely in
memory with zero external I/O.

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). Stored nouns map to types in each context's nouns
module, verbs map to functions in its verbs module, derived nouns map to functions in its queries module, and each verb
or query gets a matching harness command.

| Context | Nouns | Verbs | Queries | Harness commands |
|---|---|---|---|---|
| `src/conversion/` | `SourceInput`, `StreamInfo`, `Converter`, `ConverterRegistry`, `ConversionResult`, `ConversionWarning`, `ConversionError` | `convert`, `registerConverter` | `supportedFormats` | `convert`, `register-converter`, `supported-formats` |

## External systems

`core-conversion` performs no external I/O (I1). The harness keeps the active `ConverterRegistry` in memory alongside
the built-in clock mock so `reset` restores the registry to its default built-in converters.

| System | What we need from it | World commands |
|---|---|---|
| clock | the time (harness baseline) | `clock advance <duration>`, `clock set <time>` |

## Slices

Each slice delivers one capability wired through every layer (harness commands, verbs, ports, and mocks) with an
executable scenario. The first slice is a minimal end-to-end path a user would recognize; each subsequent slice adds
one capability from unmet criteria or findings from running the journey. Active slices keep a spec under `specs/` while
in progress and a scenario in `scenarios/core-conversion/`.

### Done

1. **Engine and Plain Text:** Pure conversion engine over bytes and streams, Stream Info derivation and media-type
   charset extraction, converter registry, `Supported Formats` query, Markdown normalization, built-in Plain Text
   converter using host-runtime WHATWG `TextDecoder`, typed `Result` errors, and harness commands (`convert`,
   `supported-formats`). Covers CC-1, CC-6, CC-7, CC-10, CC-15, CC-16. ([runbook](runbook.md),
   `scenarios/core-conversion/01-engine-and-plain-text.txt`)
2. **Custom converters and dispatch:** Pure `registerConverter` (LIFO within `specific`/`generic` tiers), multi-guess
   Stream Info resolution with binary signature sniffing, at-most-once converter attempts, converter exception isolation,
   non-terminal fallback with full attempt reporting, terminal-error short-circuiting (`invalid_input`,
   `resource_limit_exceeded`, `enrichment_failed`), and `register-converter` harness command. Covers CC-2, CC-3, CC-4,
   CC-5, CC-8, CC-9, CC-17 (multi-attempt & throwing converters), CC-18. ([runbook](runbook.md),
   `scenarios/core-conversion/02-custom-converters-and-dispatch.txt`)
3. **CSV and Jupyter Notebooks:** Built-in CSV converter (`text/csv`, `application/csv`, RFC 4180 parsing, ragged-row
   padding, pipe and embedded newline cell escaping) and Jupyter Notebook converter (UTF-8 BOM stripping, string and
   array cell sources, metadata and H1 title resolution, `kernelspec.language` code fencing, strict JSON notebook
   sniffing, malformed `.ipynb` immediate stop without fallback). Covers CC-11, CC-12, CC-17 (malformed Jupyter
   Notebook refusal). ([runbook](runbook.md), `scenarios/core-conversion/03-csv-and-ipynb.txt`)
4. **HTML and RSS/Atom:** Built-in pure HTML converter (title extraction, `<script>`/`<style>` removal, unsafe
   link-scheme stripping, headerless table promotion, inline `data:` image URI truncation/preservation with
   `--keep-data-uris`, iterative deep-nesting plain-text fallback with `html_nesting_fallback` warning) and RSS/Atom
   feed converter (RSS and Atom parsing, generic XML sniffing, non-feed XML fallthrough, malformed feed immediate stop).
   Covers CC-13, CC-14, CC-17 (malformed RSS/Atom feed refusal). ([runbook](runbook.md),
   `scenarios/core-conversion/04-html-and-rss.txt`)
5. **Upstream parity and benchmark:** Synced upstream `microsoft/markitdown` v0.1.10 core fixtures into
   `fixtures/upstream/` with a verified SHA-256 manifest, normalized the `cp932` → `windows-31j` charset alias (`D18`),
   added prefixed Atom `xmlns:*` sniffing, wired the pure-TS upstream vector parity suite across Node 22 and Bun in CI
   (`D22`), and added the on-demand Python `markitdown` v0.1.10 differential quality and latency benchmark
   (`bun run benchmark`). Covers CC-10 (late non-ASCII UTF-8), CC-11 (`cp932` alias), CC-14 (prefixed Atom namespaces),
   D18, D22. ([runbook](runbook.md), `scenarios/core-conversion/05-upstream-parity-and-benchmark.txt`)

### Next

All planned slices for `core-conversion` are complete.

## Deferred

All `core-conversion` criteria (`CC-1` through `CC-18`) are `Done`; no sub-capabilities of this journey are deferred.
