# Runbook: Core Conversion

This runbook covers manual checks that require a person (visual inspection, a browser, a real sandbox, or a judgment
call). Everything that can be automated belongs in the scenarios listed below.

## Before you start

- [ ] Install dependencies with `bun install`.

```bash
bun install
bun run harness        # interactive; type help
```

All harness state resets to default built-in fixtures when you run `reset`.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/core-conversion/01-engine-and-plain-text.txt` | Built-in `Supported Formats`, extension/media-type derivation, UTF-8/Windows-1252/config/charset-only Plain Text conversion with normalization, stream input, and typed unsupported/invalid-charset refusals [CC-1, CC-6, CC-7, CC-10, CC-15, CC-16] |
| `scenarios/core-conversion/02-custom-converters-and-dispatch.txt` | Custom converter registration, derived `Supported Formats` updates, LIFO priority ordering, binary signature sniffing, non-terminal fallback, multi-attempt failure reporting, and terminal-error short-circuiting [CC-2, CC-3, CC-4, CC-5, CC-8, CC-9, CC-17, CC-18] |
| `scenarios/core-conversion/03-csv-and-ipynb.txt` | Built-in CSV tables (standard, ragged-row padding, escaped pipes and newlines) and Jupyter Notebooks (metadata/H1 title, UTF-8 BOM, string/array cells, kernel language fence, omitted outputs, JSON sniffing, malformed `.ipynb` refusal) [CC-11, CC-12, CC-17] |
| `scenarios/core-conversion/04-html-and-rss.txt` | Built-in HTML conversion (title extraction, script/style removal, unsafe link stripping, headerless table promotion, inline `data:` URI truncation and `--keep-data-uris`, deep-nesting fallback warning) and RSS/Atom feeds (RSS, Atom, generic XML sniffing, non-feed XML fallthrough, malformed feed immediate refusal) [CC-13, CC-14, CC-17] |
| `scenarios/core-conversion/05-upstream-parity-and-benchmark.txt` | Upstream v0.1.10 cross-runtime edge cases (`ascii` charset on JSON/notebooks, late non-ASCII UTF-8 text, prefixed Atom namespace sniffing, and binary refusal) [CC-10, CC-12, CC-14, CC-15] |

```bash
bun run harness run scenarios/core-conversion      # Node.js >= 22
bun run harness:bun run scenarios/core-conversion  # Bun cross-runtime check (D1)
bun run parity                                     # Upstream v0.1.10 fixture vector parity on Node 22 (D22)
bun run parity:bun                                 # Upstream v0.1.10 fixture vector parity on Bun (D18, D22)
```

## By hand

- [ ] Run `bun run benchmark` in an environment with Python `markitdown==0.1.10` installed to compare output similarity and median/p95 conversion latency against upstream Python across `fixtures/upstream/` (`D22`).
