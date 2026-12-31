# PDF Conversion: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy PDF converter](../../../legacy/src/converters/pdf.ts): archived TypeScript port of form/table word
  clustering and MasterFormat partial-numbering cleanup.
- [microsoft/markitdown v0.1.10 PDF modules](https://github.com/microsoft/markitdown/tree/v0.1.10/packages/markitdown/src/markitdown):
  upstream Python `converters/_pdf_converter.py`, `_pdf_limits.py`, `tests/test_pdf.py`, `tests/_test_vectors.py`, and
  the 10 `.pdf` fixtures under `tests/test_files/`.

## Shape

A **Library Caller** submits bytes or a stream carrying a PDF with optional **Stream Info** hints, **Resource Limits**
(`pdfLimits`), or a custom `PdfExtractor` implementation. During `convertStream`, inputs recognized as PDF (by `.pdf`,
`application/pdf`, or `application/x-pdf` hint or a leading `%PDF-` header, while excluding ZIP magic signatures
`PK\x03\x04`, `PK\x05\x06`, and `PK\x07\x08`) enforce `maxInputBytes` incrementally as chunks arrive (`D29`). The pure
PDF converter validates `pdfLimits`, invokes the `PdfExtractor` port (defaulting to a universal serverless PDF.js
adapter in `src/integrations/pdf/` with zero filesystem or runtime-specific I/O per `D1`, `D27`, and `I1`), enforces
per-page, total, and output character budgets across structured and fallback extraction (`D6`, `D29`, `I3`, `I5`),
applies upstream v0.1.10 adaptive X-column table/form clustering, mixed-page prose preservation, and MasterFormat
partial-numbering cleanup (`D28`), normalizes Markdown (`D10`), and returns a typed `Result` (`D5`, `I2`).

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). This journey extends the existing `src/conversion/`
bounded context with PDF limit nouns, the `PdfExtractor` port, incremental stream PDF byte-budget acquisition, and the
built-in `specific`-priority PDF converter, backed by a universal serverless PDF.js adapter and an in-memory test mock
under `src/integrations/pdf/`.

| Context | Nouns | Verbs | Queries | Harness commands |
|---|---|---|---|---|
| `src/conversion/` | `SourceInput`, `StreamInfo`, `Converter`, `ConverterRegistry`, `ConversionOptions`, `PdfLimits`, `ConversionResult`, `ConversionWarning`, `ConversionError` | `convert`, `registerConverter` | `supportedFormats` | `convert`, `register-converter`, `supported-formats` |

## External systems

`pdf-conversion` performs zero direct filesystem, subprocess, or network I/O (`I1`). Low-level PDF binary parsing runs
behind the `PdfExtractor` port (`src/conversion/ports.ts`) with the default universal serverless PDF.js adapter in
`src/integrations/pdf/serverless-pdfjs.ts` and a controllable harness mock wrapper in `src/integrations/pdf/mock.ts` so
scenarios can deterministically simulate extractor failures, encrypted PDFs, custom extractors, and large character
budgets without committing multi-megabyte binary fixtures.

| System | What we need from it | World commands |
|---|---|---|
| clock | the time (harness baseline) | `clock advance <duration>`, `clock set <time>` |
| pdf-extractor | low-level PDF page word and plain-text extraction behind `PdfExtractor` (`D27`) | `pdf-extractor reset`, `pdf-extractor mock-pages <json>`, `pdf-extractor mock-fallback <text>`, `pdf-extractor fail-next <kind> <message>`, `pdf-extractor fail-structured-next <message> <fallback-text>` |

## Slices

Each slice delivers one capability wired through every layer (harness commands, verbs, ports, and mocks) with an
executable scenario. The first slice is a minimal end-to-end path a user would recognize; each subsequent slice adds
one capability from unmet criteria or findings from running the journey. Each slice has a spec under `specs/` while in
progress and a scenario in `scenarios/pdf-conversion/`.

### Done

1. **Core PDF text extraction, limits, and refusals:** Built-in `PDF` converter (`specific` priority), `PdfExtractor`
   port and default universal serverless PDF.js adapter (`D1`, `D27`, `I1`), `PdfLimits` validation and enforcement
   (including incremental `convertStream` input-byte guarding and terminal `resource_limit_exceeded` without fallback),
   ZIP-signature exclusion even with PDF hints, terminal `conversion_failed` on corrupt or password-encrypted PDFs
   (`D19`, `D29`, `I3`, `I5`), plain-text, multi-page, and scanned PDF extraction (`test.pdf`, `pdf_cleanup_plain.pdf`,
   `MEDRPT-2024-PAT-3847_medical_report_scan.pdf`), and harness `--pdf-max-*` flags plus `pdf-extractor` world commands.
   Covers PD-1, PD-2, PD-3, PD-4, PD-5, PD-6, PD-11, PD-12 (byte, stream, per-page, total, and text output caps), PD-13.
   ([runbook](runbook.md), `scenarios/pdf-conversion/01-core-pdf-limits-and-refusals.txt`)
2. **Dual-engine form, borderless-table, and mixed-page layout:** Pure word-geometry adaptive X-column table/form
   extractor (`extractFormPage`), aligned Markdown pipe tables interleaved with prose, two-stage pre-allocation and
   pre-padding output-limit checks, mixed form and plain page preservation (`formPageCount === 0` prose fallback),
   non-limit and empty-structured `'plain'` fallback sharing `PdfCharacterBudget`, `pdfplumber`-compatible PDF.js word
   span grouping, `pdf-extractor mock-fallback` / `fail-structured-next` world commands, and upstream parity across
   `pdf_cleanup_form.pdf`, `pdf_cleanup_mixed.pdf`, `SPARSE-2024-INV-1234_borderless_table.pdf`,
   `REPAIR-2022-INV-001_multipage.pdf`, `RECEIPT-2024-TXN-98765_retail_purchase.pdf`, and
   `movie-theater-booking-2024.pdf` on Node 22 and Bun (`D22`, `D27`, `D28`, `D29`). Covers PD-7, PD-8, PD-9, PD-12.
   ([runbook](runbook.md), `scenarios/pdf-conversion/02-form-tables-and-mixed-layout.txt`)
3. **MasterFormat partial-numbering cleanup and full upstream parity:** Pure `mergePartialNumberingLines` post-processing
   applied across all successful PDF extraction paths (`D28`), standalone `.1`/`.2`/`.10` merging across zero or more
   blank or whitespace-only lines while preserving surrounding paragraphs, non-matching numbering, and trailing orphans,
   plus `masterformat_partial_numbering.pdf` completing all 10/10 upstream v0.1.10 PDF fixtures in CI parity across
   Node 22 and Bun and `bun run benchmark` (`D22`). Covers PD-10, D22.
   ([runbook](runbook.md), `scenarios/pdf-conversion/03-masterformat-and-full-parity.txt`)

### Next

All planned slices for `pdf-conversion` are complete.

## Deferred

- **Password-protected PDF decryption:** Supplying caller passwords to decrypt encrypted PDFs is deferred (matching
  upstream `microsoft/markitdown` v0.1.10, which refuses encrypted PDFs).
- **Non-text PDF metadata structures:** Interactive AcroForm widget values not drawn into page text streams, PDF
  annotations/comments, and raw PDF outline/bookmark trees are deferred.
