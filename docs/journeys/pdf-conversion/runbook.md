# Runbook: PDF Conversion

This runbook covers manual checks that require a person (visual inspection, a real sandbox, or a judgment call).
Everything that can be automated belongs in the scenarios listed below.

## Before you start

- [ ] Install dependencies with `bun install`.

```bash
bun install
bun run harness        # interactive; type help
```

All harness state resets to default built-in fixtures and the default universal PDF extractor when you run `reset`.

## Scenarios

| Scenario | Shows |
|---|---|
| `scenarios/pdf-conversion/01-core-pdf-limits-and-refusals.txt` | Built-in PDF `Supported Formats`, hintless PDF byte and stream sniffing, ZIP-prefixed input exclusion even with `.pdf` or `application/pdf` hints, plain-text/multi-page and image-only scanned PDF conversion, swappable `PdfExtractor` port, `PdfLimits` validation, incremental stream and byte/char/output limit refusals without fallback, and corrupt or password-encrypted PDF immediate refusals [PD-1, PD-2, PD-3, PD-4, PD-5, PD-6, PD-11, PD-12, PD-13] |
| `scenarios/pdf-conversion/02-form-tables-and-mixed-layout.txt` | Borderless and form Markdown pipe tables interleaved with prose, mixed form+plain page retention, whole-document prose fallback when zero pages have forms, non-limit structured-extraction and empty-structured fallback, pre-padding table output-limit refusal, and shared structured/fallback character budget enforcement [PD-7, PD-8, PD-9, PD-12] |
| `scenarios/pdf-conversion/03-masterformat-and-full-parity.txt` | Standalone MasterFormat partial-numbering line merging across zero or more blank or whitespace-only lines on plain and fallback outputs while preserving surrounding paragraphs, non-matching numbering, and trailing orphan markers [PD-10] |

```bash
bun run harness run scenarios/pdf-conversion      # Node.js >= 22
bun run harness:bun run scenarios/pdf-conversion  # Bun cross-runtime check (D1)
bun run parity                                    # Upstream v0.1.10 fixture parity on Node 22 (D22)
bun run parity:bun                                # Upstream v0.1.10 fixture parity on Bun (D18, D22)
```

## By hand

- [ ] Run `bun run benchmark` in an environment with Python `markitdown==0.1.10` installed to inspect side-by-side output similarity and median/p95 latency across synced PDF fixtures in `fixtures/upstream/` (`D22`).
