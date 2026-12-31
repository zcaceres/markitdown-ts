# markitdown-ts Requirements

This document captures what is true across all of markitdown-ts: terminology, requirements, invariants (`I#`), decisions
(`D#`), and open questions (`U#`). Numbering is shared across all journeys, so each new decision, question, or invariant
takes the next available number regardless of which journey raised it. Everything here describes the current state of
the system; git commit history tracks how rules changed (`git log --grep D7`). Never reuse or renumber an id (when
`/dd-compact` removes resolved tombstones, a `Next ids` floor comment preserves monotonic numbering).

Each journey's user-visible behavior lives in its acceptance criteria, which reference the rules below:

- **core-conversion:** Library Caller and Converter Author convert bytes or streams through the priority-ordered converter registry (Plain Text, CSV, HTML, RSS/Atom, Jupyter Notebooks), register custom converters, and receive normalized Markdown ([acceptance criteria](docs/journeys/core-conversion/acceptance-criteria.md)).
- **office-documents:** Library Caller converts structured local document formats (DOCX with OMML math, XLSX/XLS, PPTX, EPUB, Outlook MSG) over bytes and streams ([acceptance criteria](docs/journeys/office-documents/acceptance-criteria.md)).
- **pdf-conversion:** Library Caller converts PDFs using dual-engine layout, table, form, and fallback text extraction enforced by configurable PDF limits ([acceptance criteria](docs/journeys/pdf-conversion/acceptance-criteria.md)).
- **archive-conversion:** Library Caller converts nested ZIP archives recursively under configurable archive limits with structured warnings for unconvertible members *(planned)*.
- **web-conversion:** Library Caller fetches and converts `http`, `https`, and `data` URIs and HTTP responses, including Wikipedia and Bing SERP extraction, under timeout, response-size, and optional URL policy rules *(planned)*.
- **youtube-conversion:** Library Caller converts YouTube watch pages with video metadata and caption transcripts using Clock-driven retries and structured warnings when transcripts are unavailable *(planned)*.
- **media-metadata:** Library Caller extracts image and audio metadata through ExifTool gated on version `>= 12.24` with fail-closed behavior *(planned)*.
- **vision-llm:** Library Caller enriches standalone images and PPTX slides with Vision LLM captions and enables opt-in embedded-image OCR across PDF, DOCX, PPTX, and XLSX, failing closed on LLM errors *(planned)*.
- **cli:** CLI User runs `markitdown` on local files (`convertLocal` and `file:` URIs), globs, and `stdin` with upstream flags, `--json`, `--describe`, `--quiet`, environment overrides, and semantic exit codes *(planned)*.

## Sources

Links and pointers to the briefs, documents, designs, tickets, code, and people behind these requirements. Re-read any
relevant source before making decisions on a topic it covers.

- [Legacy repository](legacy/README.md): archived TypeScript port (`markitdown-typescript` v0.1.0, `legacy/src/` and `legacy/tests/`).
- [microsoft/markitdown v0.1.10](https://github.com/microsoft/markitdown/tree/v0.1.10): latest upstream Python release (2026-12-03) and its documentation (`README.md`, `_markitdown.py`, `_archive.py`, `_pdf_limits.py`, `__main__.py`, `markitdown-ocr`, `markitdown-mcp`).

## Terminology

This section defines the domain's ubiquitous language—the concepts that actors and domain rules refer to. Leave out
internal helper names, infrastructure, scheduling, and plain persistence plumbing. Keep each entry to 1–2 plain-English
sentences defining the concept without code identifiers, file paths, or copied refusal checklists (put durable rules in
Requirements or Invariants and leaf details in code and tests). Documents, domain code, and harness commands must use
these exact words; adding or changing a domain term requires user approval and is recorded directly here (no
vocabulary-only `D#` needed). Cite relevant behavioral decisions or invariants when helpful (any legacy vocabulary-only
`D#`s are folded into Terminology during `/dd-compact`). Mark inferred, unconfirmed terms as *(proposed)*. Mark computed
nouns as *(derived)* and explain how they are calculated; derived nouns are never stored.

### Actors

- **Library Caller:** a developer or application invoking the TypeScript library programmatically to convert source inputs (D4).
- **CLI User:** a human or automated agent running the `markitdown` command-line tool in a shell or pipeline (D3).
- **Converter Author:** a developer writing and registering a custom converter against the library's converter contract (D4, D8).

### Nouns

- **Source Input:** the document bytes, stream, local file path, URI, HTTP response, or `stdin` stream submitted for conversion (D4).
- **Stream Info:** format metadata describing a source input, including media type, file extension, character encoding, filename, local path, or source URL (D8).
- **Converter:** a named format handler with a matcher predicate, priority tier, and transform that turns matching source input into Markdown (D8).
- **Converter Registry:** the ordered collection of built-in and custom converters used to match and convert source inputs and compute supported formats (D4, D8).
- **Conversion Result:** the output of a successful conversion containing normalized Markdown, an optional document title, and any structured warnings (D9, D10).
- **Conversion Warning:** a structured non-fatal notice attached to a conversion result when partial content such as an unconvertible archive member or an unavailable YouTube transcript was skipped (D9).
- **Conversion Error:** a typed refusal returned when a conversion cannot complete, categorized by failure kind (D5).
- **Resource Limits:** configurable caps governing archive expansion, PDF extraction, `stdin` input size, and HTTP fetch timeout and response size (D6, D13).
- **PDF Extractor:** a swappable low-level PDF parser port that extracts positioned page words and plain text under a character budget, defaulting to a universal serverless PDF.js adapter (D27).
- **Supported Formats** *(derived)*: the deduplicated list of file extensions and media types handled by currently registered converters, computed from the active registry rather than hardcoded separately (D3, D8).
- **Tool Description** *(derived)*: machine-readable CLI capability metadata (supported formats, flags, input and output modes, exit codes, and environment variables) computed from the active converter registry and CLI specification (D3).
- **Batch Outcome** *(derived)*: aggregate CLI batch status (`success`, `partial`, or `error`) and exit code computed from the individual conversion results in a batch run (D3, U2).

### Verbs

- **convert:** transform a source input into a normalized conversion result using the priority-ordered converter registry (D4, D8, D10).
- **register converter:** add a custom converter to a converter registry at a chosen priority tier so it participates in subsequent conversions (D4, D8).

## External Systems

Every external system this project interacts with, including time. Each system gets an in-memory mock in its integration
module (see `AGENTS.md`). When an external system owns a calculation or rule, document it here as that system's
behavior rather than as a `D#`.

| System | What we need from it | Source |
|---|---|---|
| Clock | Current time and deterministic waits for timeouts and retry backoff | Harness built-in |
| PDF Extractor | Low-level PDF binary parsing, font and CMap decoding, and positioned word and plain-text extraction under a character budget (defaulting to universal serverless PDF.js) | D1, D27, I1 |
| Local Filesystem | Reading local files, expanding glob patterns, and writing `-o` output files in the Node and Bun shell | D1, D3, D4 |
| Standard I/O and Environment | Reading `stdin` (capped per D13), writing `stdout` and `stderr`, setting exit codes, and reading `MARKITDOWN_*` variables | D3, D13 |
| HTTP Network | Fetching `http` and `https` URLs with timeout, response-byte caps, and optional caller URL policy hooks | D2, D6, D11, D13 |
| ExifTool Subprocess | Checking ExifTool version (`>= 12.24` for CVE-2021-22204) and extracting image and audio EXIF metadata in the Node and Bun shell | D1, D2, D7, I4 |
| Vision LLM Service | OpenAI-compatible multimodal chat completions for image and PPTX captioning and opt-in embedded-image OCR | D2, D7, D12, I4 |
| YouTube Transcript Service | Fetching caption tracks by video ID and preferred language list | D2, D9, U3 |

## Functional Requirements

### Conversion Engine and Extensibility

- Expose narrow, explicit library conversion entrypoints (`convertBytes` / `convertStream`, `convertLocal`, `convertUri`, `convertUrl`, and `convertResponse`) alongside a convenience `convert` dispatcher and `registerConverter` (D4).
- Match and dispatch converters in priority order (`specific` before `generic`), trying later registrations first within the same tier so custom converters override built-ins (D8).
- Resolve ordered Stream Info guesses from caller hints (including extracting a media-type `charset` parameter when no explicit `charset` is set), source metadata, content-sniffed magic bytes (including ZIP and OLE2 container markers, omitting caller `charset` on conflicting binary-sniffed guesses), and a bare fallback, running each matching converter at most once per conversion until one succeeds (D8, D20, D26).
- Return typed `Result` values from all public conversion methods, distinguishing unsupported formats, conversion failures (with attempted converter details), resource-limit breaches, invalid inputs, and I/O failures, and isolating unexpected throws from converters (D5, D21, I2).
- Stop dispatch immediately on terminal `invalid_input`, resource-limit, configured-enrichment, and malformed precise structured-format errors without falling back to lower-priority converters or later guesses (D6, D7, D8, D19, I5).
- Normalize all successful Markdown output (LF line endings, trimmed trailing whitespace per line, max two consecutive newlines), and truncate inline `data:` image URIs by default in HTML and structured image-emitting converters unless `keepDataUris` is enabled (D10).

### Supported Formats and Enrichments

- Support core local document and archive formats: Plain Text (with charset decoding), CSV, HTML, DOCX (with OMML math), XLSX and XLS, PDF (dual-engine layout/table/form extraction plus fallback), PPTX, EPUB, Jupyter Notebooks, RSS and Atom, Outlook MSG, and recursive ZIP archives (D2, D23, D24, D25, D27, D28, D29).
- Support web and URI inputs (`http`, `https`, `file`, and `data` URIs) plus specialized extractors for Wikipedia, Bing SERP, and YouTube watch pages with caption transcripts (D2, D11, U3).
- Support local media metadata extraction for images and audio via ExifTool (`>= 12.24`), Vision LLM captioning for standalone images and PPTX images when `llmClient` and `llmModel` are provided, and Vision LLM OCR over embedded images in PDF, DOCX, PPTX, and XLSX when `enableOcr` is explicitly enabled (D2, D7, D12, I4, U3).
- Fail closed whenever an explicitly configured ExifTool or Vision LLM enrichment fails (D7, I4).
- Skip unconvertible or unsupported ZIP members and unavailable YouTube transcripts while attaching structured `Conversion Warning` entries to the `Conversion Result` (D9).

### Command-Line Interface

- Provide the `markitdown` CLI supporting single files, multi-file and glob batching, URLs, and `stdin` piping (D3).
- Support upstream CLI flags (`-o`/`--output`, `-x` extension hint, `-m` media-type hint, `-c` charset hint, `--keep-data-uris`) alongside legacy extras (`--json` envelopes, `--describe` derived Tool Description, `--quiet`, `MARKITDOWN_OUTPUT_FORMAT` and `MARKITDOWN_QUIET` environment overrides, and semantic exit codes `0` through `5`) (D3, U2).
- Compute `Supported Formats` and `Tool Description` directly from the active converter registry and CLI specification so advertised formats never drift from registered converters (D3, D8).

## Non-Functional Requirements

- **Runtime portability:** Pure conversion logic uses standard JavaScript and Web primitives (`Uint8Array` and Web APIs) so byte and stream conversion runs across Node.js (`>= 22`), Bun, Deno, and browser or edge runtimes without runtime-specific APIs like `Bun.Glob` or CommonJS `require.resolve`; filesystem, subprocess, and CLI I/O are isolated in Node and Bun shell adapters (D1, I1).
- **Resource safety:** Configurable `Resource Limits` govern archive expansion (defaults: 32 MB member, 128 MB total uncompressed, 10,000 entries, depth 16, 100x compression ratio with 1 MB grace, allowlisting only STORED and DEFLATED compression), PDF extraction (defaults: 128 MB input, 100,000 chars/page, 2,000,000 total chars, 10,000,000 output chars), CLI `stdin` size (default: 500 MB), and HTTP fetch timeout and response size (defaults: 30 seconds and 128 MB); exceeding any cap fails explicitly (D6, D13, D23, D29, I3).
- **Security boundaries:** ExifTool execution is gated on reported version `>= 12.24` (CVE-2021-22204 mitigation) (I4). Remote URL fetching runs with host process privileges by default and accepts caller-supplied URL validator hooks or custom HTTP fetchers for server-side SSRF control (D11).
- **Deterministic testing:** Time-dependent behaviors (such as HTTP timeouts and YouTube transcript retries) obtain time through the `Clock` port so all scenarios execute deterministically (D1, U3).
- **Upstream parity and benchmarking:** Supported format journeys verify output fidelity against upstream `microsoft/markitdown` v0.1.10 fixtures and assertion vectors (`fixtures/upstream/`) in CI across Node.js (`>= 22`) and Bun, complemented by an on-demand differential quality and latency benchmark against Python `markitdown` v0.1.10 (D1, D18, D22).
- **Packaging:** Distributed as the `markitdown-typescript` npm package providing the `markitdown` CLI binary.

## Invariants

Conditions that must always hold regardless of how the system is used, the order of events, or what external systems
send.

**Status:** *Decided* invariants follow from a decision or requirement (listed in the Source column) or were confirmed
directly by the user. *Proposed* invariants were inferred during implementation and still need confirmation.
*Placeholder* invariants describe a temporary rule standing in for an undecided question and will change once that
question is resolved.

| # | Invariant | Source | Status |
|---|---|---|---|
| I1 | Pure conversion logic never performs direct filesystem, subprocess, or runtime-specific I/O; all I/O happens at shell boundaries through typed ports. | D1 | Decided |
| I2 | Expected conversion, validation, resource-limit, and I/O failures—as well as unexpected exceptions thrown by custom converters—are returned as typed `Result` errors rather than uncaught exceptions. | D5, D21 | Decided |
| I3 | Exceeding any configured archive, PDF, `stdin`, or HTTP resource limit always fails explicitly with a resource-limit error and never returns silently truncated output. | D6 | Decided |
| I4 | ExifTool must never be invoked if its reported version is below `12.24` (CVE-2021-22204), and any failure of an explicitly configured ExifTool or Vision LLM enrichment fails the conversion. | D7 | Decided |
| I5 | Terminal `invalid_input`, resource-limit, configured-enrichment, and malformed precise structured-format errors stop converter dispatch immediately and never fall back to lower-priority converters or later guesses. | D6, D7, D8, D19 | Decided |

## Not Yet in Scope

- **Azure Document Intelligence and Azure Content Understanding:** Cloud-hosted Azure conversion services and YAML front-matter field extraction are out of scope for now so the project stays focused on local and bring-your-own-LLM conversion.
- **Discoverable third-party plugin loader and MCP server:** Programmatic converter registration handles extensibility for now; auto-discovered external plugins (`--use-plugins` / `--list-plugins`) and a standalone `markitdown-mcp` server package are out of scope for now.
- **Audio speech transcription:** Audio conversion covers media metadata only; external speech-to-text transcription services are out of scope for now.
- **Hosted web servers, REST APIs, and GUI applications:** Following upstream `microsoft/markitdown`, this project is a library and CLI utility rather than a hosted conversion service or graphical application.

## Decision Log

### D1. Universal core with Node and Bun shell

- **Decided (2026-12-24):** Pure conversion logic runs on standard JavaScript and Web primitives (such as `Uint8Array` and standard Web APIs) so buffer conversion works across Node.js (`>= 22`), Bun, Deno, and browser or edge runtimes. Filesystem access, subprocess execution (such as ExifTool), and CLI I/O live exclusively in Node and Bun shell adapters, avoiding runtime-specific APIs like `Bun.Glob` or CommonJS `require.resolve`.

### D2. In-scope format families and local-first enrichment

- **Decided (2026-12-24):** The system supports three built-in capability groups aligned with upstream `microsoft/markitdown` v0.1.10: core local document and archive formats (Plain text, CSV, HTML, DOCX, XLSX/XLS, PDF, PPTX, EPUB, Jupyter Notebooks, RSS/Atom, Outlook MSG, ZIP), web extractors and remote URIs (`http`, `https`, `file`, `data`, Wikipedia, YouTube metadata and transcripts, Bing SERP), and local media enrichment (Image and Audio metadata via ExifTool, OpenAI-compatible Vision LLM captioning for images and PPTX, and Vision LLM OCR for embedded images). Built-in converters stay local-first with no required cloud service unless the caller supplies an LLM client.

### D3. Upstream CLI flags combined with agent-friendly extras

- **Decided (2026-12-24):** The `markitdown` CLI supports upstream flags (`-o`/`--output`, `-x` extension hint, `-m` media-type hint, `-c` charset hint, `--keep-data-uris`, and `stdin` piping) alongside legacy's agent-oriented features (multi-file and glob batching, `--json` structured output envelopes, `--describe` machine-readable metadata, `--quiet`, environment variable overrides, and semantic exit codes `0` through `5`).

### D4. Narrow conversion entrypoints alongside convenience dispatcher

- **Decided (2026-12-24):** The library exposes narrow, explicit conversion entrypoints (`convertBytes` / `convertStream`, `convertLocal`, `convertUri`, `convertUrl`, and `convertResponse`) alongside `registerConverter` and a convenience `convert` dispatcher. Separating pure byte and stream conversion from filesystem and network entrypoints lets browser, edge, and security-restricted callers allow only the I/O capabilities they intend.

### D5. Result-based public error contract

- **Decided (2026-12-24):** Every public conversion method returns a typed `Result` (carrying either the conversion result or a discriminated conversion error covering unsupported format, conversion failure, resource limit exceeded, invalid input, or I/O failure) instead of throwing expected errors. Only programmer errors may throw.

### D6. Configurable resource limits with fail-loud enforcement

- **Decided (2026-12-24):** The system enforces configurable archive limits (upstream v0.1.10 defaults: 32 MB per member, 128 MB total uncompressed, 10,000 entries, depth 16, 100x compression ratio with 1 MB grace), PDF limits (128 MB input, 100,000 characters per page, 2,000,000 total characters, 10,000,000 output characters), a CLI `stdin` byte limit, and HTTP fetch timeout and response-byte caps. Exceeding any configured limit fails the conversion explicitly with a resource-limit error instead of silently truncating.

### D7. Fail closed on configured enrichments

- **Decided (2026-12-24):** When a caller explicitly configures an optional enrichment—such as ExifTool or a Vision LLM client—any failure during that enrichment fails the conversion rather than silently returning partial Markdown. When an enrichment is not configured, conversion proceeds without it.

### D8. Priority-ordered multi-guess converter dispatch

- **Decided (2026-12-25):** Converters run in priority order (`specific` before `generic`), with later registrations tried first within the same priority tier so custom converters override built-ins. The engine evaluates stream-info guesses (explicit caller hints, content-sniffed magic bytes with caller `charset` omitted when sniffing conflicts with caller hints, and a bare fallback) running each matching converter at most once per conversion until one succeeds, while stopping immediately on terminal `invalid_input`, resource-limit, configured-enrichment, or malformed precise structured-format errors (D19) instead of falling back to lower-priority converters or later guesses.

### D9. Structured warnings for skipped archive entries and unavailable transcripts

- **Decided (2026-12-24):** When a ZIP archive contains an unsupported or unconvertible member (without violating archive limits) or a YouTube video has no available transcript, conversion continues for the remaining content and attaches structured warnings to the conversion result. Exceeding configured archive limits still fails the entire conversion.

### D10. System-wide Markdown normalization and structured data-URI truncation

- **Decided (2026-12-25):** Every successful conversion passes through a system-wide normalization step that converts CRLF line endings to LF, strips trailing whitespace on each line, and collapses three or more consecutive newlines into two. Converters that emit Markdown images from HTML or embedded media (such as HTML, RSS, DOCX, PPTX, and EPUB) truncate inline `data:` image URIs by default unless the caller enables `keepDataUris`, leaving literal Plain Text and Markdown inputs untouched.

### D11. Caller-responsible URL access with optional policy hook

- **Decided (2026-12-24):** Following upstream `microsoft/markitdown`, remote URL fetching executes with the host process's network privileges so local CLI workflows against `localhost` work out of the box. Callers running in untrusted or server-side environments can supply a custom URL validator hook or custom HTTP fetcher alongside the default timeout and response-byte caps from D6.

### D12. Explicit opt-in for embedded-image Vision LLM OCR

- **Decided (2026-12-24):** Supplying `llmClient` and `llmModel` enables Vision LLM captioning for standalone images and PPTX images (matching core upstream `microsoft/markitdown`), while running Vision LLM OCR over embedded images in PDF, DOCX, PPTX, and XLSX documents requires an explicit opt-in flag (`enableOcr`). Requiring explicit opt-in avoids unexpected LLM token costs on large documents while failing closed under D7 once enabled.

### D13. Default stdin and HTTP fetch limits

- **Decided (2026-12-24):** Default resource limits for `stdin` and HTTP fetching are 500 MB for `stdin` input, 30 seconds for HTTP fetch timeout, and 128 MB for maximum HTTP response size, all overridable through Resource Limits configuration.

### D14. CSV table padding and cell escaping

- **Decided (2026-12-24):** CSV conversion pads shorter rows to the widest row's column count so extra columns are never silently dropped, and escapes pipe characters (`|`) and embedded newlines inside table cells so the resulting Markdown table stays valid.

### D15. Plain Text accepted extensions and fallback boundary

- **Decided (2026-12-24):** The built-in Plain Text converter accepts common plain-text and text-config extensions (`.txt`, `.text`, `.md`, `.markdown`, `.json`, `.jsonl`, `.xml`, `.yaml`, `.yml`, `.toml`, `.ini`, `.cfg`, `.conf`, `.log`, `.env`), text media-type prefixes (`text/`, `application/json`, `application/xml`, `application/markdown`), and any input carrying an explicit `charset` hint. Unknown binary inputs without a text hint are refused as unsupported.

### D16. Jupyter Notebook conversion fidelity

- **Decided (2026-12-24):** Jupyter Notebook conversion strips a leading UTF-8 BOM, accepts each cell's source as either a string or a string array, resolves the document title from `metadata.title` (falling back to the first `# ` heading in a markdown cell), fences code cells using `metadata.kernelspec.language` (defaulting to `python`), wraps raw cells in plain fences, and omits raw cell execution outputs for token-efficient Markdown.

### D17. HTML sanitization, table promotion, and deep-nesting fallback

- **Decided (2026-12-24):** HTML conversion removes `<script>` and `<style>` blocks, extracts `<title>`, drops unsafe link schemes (such as `javascript:`) while keeping link text, promotes the first row of headerless HTML tables to headers, and truncates inline `data:` image URIs unless `keepDataUris` is enabled. If DOM nesting exceeds a safe depth, conversion falls back to plain-text extraction and attaches a structured `Conversion Warning`.

### D18. Host runtime WHATWG TextDecoder and strict charset validation

- **Decided (2026-12-27):** Text decoding in the pure core relies solely on the host runtime's built-in WHATWG `TextDecoder` API with zero extra decoding dependencies under D1, defaulting to UTF-8 when no charset hint is provided. Before constructing `TextDecoder`, common Python codec aliases for WHATWG-supported encodings (specifically `cp932` mapped to `windows-31j`, case-insensitively) are normalized so upstream fixtures decode seamlessly on full-ICU runtimes. Universal encodings such as UTF-8, UTF-16, ISO-8859-1, and Windows-1252 work across all target runtimes, while legacy CJK and regional tables depend on the host runtime's ICU support; supplying any caller `Stream Info` `charset` hint (including one extracted from a media type under D20) that is unsupported by the host runtime returns an invalid-input `Conversion Error` rather than silently decoding with the wrong encoding, whereas format-internal container codepages (such as Outlook MSG ANSI streams under D25) follow their format-specific fallback rules.

### D19. Precise structured-format failures stop dispatch immediately

- **Decided (2026-12-26):** Generic containers such as `.xml`, `application/json`, or `application/zip` fall through when content sniffing indicates they are not a specialized format. When a Source Input explicitly declares a precise structured format (`.ipynb`, `.rss`, `.atom`, `.docx`, `.xlsx`, `.xls`, `.pptx`, `.epub`, `.msg`, non-ZIP `.pdf`, or their specialized media types) and is corrupt, password-encrypted, or missing required container parts (such as `word/document.xml`, `xl/workbook.xml`, `ppt/presentation.xml`, `META-INF/container.xml`, or MAPI `__properties_version1.0`), dispatch stops immediately across all remaining converters and guesses—including Plain Text and conflicting binary-sniffed guesses under D8—and returns a conversion-failure `Conversion Error` (see also D29).

### D20. Extract media-type charset parameter into Stream Info

- **Decided (2026-12-26):** When a Source Input supplies a media type containing a `charset` parameter (such as `text/plain; charset=shift_jis`) and no separate `charset` hint is set, Stream Info resolution extracts that parameter (case-insensitively, stripping optional surrounding quotes) before dispatch. An explicit `charset` field always takes precedence over a media-type parameter, and any unrecognized extracted charset still returns an invalid-input `Conversion Error` under D18.

### D21. Isolate unexpected exceptions from converters

- **Decided (2026-12-25):** If a converter throws an unexpected exception while matching (`match`), dispatch treats it as a non-match so remaining converters still run. If a converter throws inside `convert`, dispatch catches the exception and records it as a non-terminal `conversion_failed` attempt so third-party converters cannot crash callers with uncaught exceptions under I2.

### D22. Upstream v0.1.10 fixture parity and differential benchmarking

- **Decided (2026-12-26):** Each format journey syncs its relevant upstream `microsoft/markitdown` v0.1.10 fixtures into `fixtures/upstream/` (with an attribution manifest) and verifies upstream `GENERAL_TEST_VECTORS` / `DATA_URI_TEST_VECTORS` assertions automatically in CI across Node.js (`>= 22`) and Bun (handling CJK runtime availability per D18). An on-demand differential benchmark script (`bun run benchmark`) compares `markitdown-ts` output similarity and latency/throughput side by side against upstream Python `markitdown` v0.1.10 without requiring Python in CI.

### D23. Uniform archive limits across ZIP-based Office and EPUB formats

- **Decided (2026-12-26):** All ZIP-based structured document converters (DOCX, XLSX, PPTX, and EPUB) read archive members through a shared archive guard enforcing configurable `Resource Limits` (defaulting to D6: 32 MB per member, 128 MB total uncompressed, 10,000 entries, depth 16, 100x compression ratio with 1 MB grace, allowlisting only STORED and DEFLATED compression), with optional per-conversion `archiveLimits` overrides. Exceeding any limit or encountering a disallowed compression method stops dispatch immediately with a terminal `resource_limit_exceeded` error under I3 and I5.

### D24. Upstream v0.1.10 formatting and safety conventions for Office and EPUB formats

- **Decided (2026-12-26):** DOCX, XLSX/XLS, PPTX, and EPUB follow upstream `microsoft/markitdown` v0.1.10 Markdown conventions and safety rules. DOCX accepts optional `styleMap` (`string` or `string[]`) layered ahead of the default `"u => u"` underline rule (so `"comment-reference => "` exposes comments and underlines render as `<u>...</u>` unless overridden), normalizes double strikethrough (`w:dstrike`) to `~~...~~`, converts OMML math to `$...$` / `$$...$$`, repairs ASCII-only ZIP filename casing mismatches, tolerates malformed styles missing `w:styleId` or `w:type`, and blocks external linked resources (CVE-2025-11849). XLSX and XLS emit `## <Sheet>` GFM tables (repairing legacy `<sheetView showZeroes>` attributes in XLSX); PPTX emits `<!-- Slide number: N -->`, sorts shapes top-to-bottom/left-to-right recursing into groups, skips empty title/notes placeholders, renders charts as `### Chart` tables with `[unsupported chart]` fallback, and supports SVG-only images; EPUB emits Dublin Core metadata headers (`**Title:**`, `**Authors:**`, `**Language:**`, `**Publisher:**`, `**Date:**`, `**Description:**`, `**Identifier:**`) followed by normalized relative/percent-encoded spine chapters.

### D25. Outlook MSG extraction, codepage decoding, and OLE2 sniffing

- **Decided (2026-12-27):** Outlook MSG conversion matches upstream `microsoft/markitdown` v0.1.10 by emitting `# Email Message`, non-empty `**From:**`, `**To:**`, and `**Subject:**` headers (setting `Subject` as the document title), and `## Content` with the plain-text body, omitting `Cc`, `Date`, HTML/RTF bodies, and attachments. It decodes Unicode (`001F`) MAPI streams first and falls back to ANSI (`001E`) streams (stripping trailing NULs) where headers prefer `PR_MESSAGE_CODEPAGE` falling back to `PR_INTERNET_CPID` and bodies prefer `PR_INTERNET_CPID` falling back to `PR_MESSAGE_CODEPAGE`; whenever a declared MSG codepage is absent, unknown, unsupported by the host runtime's `TextDecoder`, or contradicted by the stream bytes, conversion falls back gracefully to strict UTF-8 and then Windows-1252 rather than failing with `invalid_input` under D18. Hintless `.msg` inputs are detected via OLE2 containers holding both `__properties_version1.0` and `__recip_version1.0_#00000000`.

### D26. Container-aware magic-byte sniffing for Office, EPUB, and Outlook MSG

- **Decided (2026-12-26):** When a Source Input carries no extension or media-type hint (or a generic container hint such as `application/zip` or `application/octet-stream`), Stream Info resolution inspects ZIP container entries (`mimetype` / `META-INF/container.xml` for EPUB, `word/document.xml` for DOCX, `xl/workbook.xml` for XLSX, `ppt/presentation.xml` for PPTX) and OLE2 container streams (`Workbook` / `Book` for XLS, `__properties_version1.0` + `__recip_version1.0_#00000000` for Outlook MSG) so hintless binary buffers dispatch to the matching built-in converter automatically.

### D27. Universal serverless PDF extraction behind a swappable PDF extractor port

- **Decided (2026-12-29):** Low-level PDF binary parsing, font and CMap decoding, and positioned text-item extraction run behind an internal `PdfExtractor` port so pure domain code owns layout, limits, and refusals independently of the underlying parser. The default built-in adapter uses a universal serverless PDF.js build over `Uint8Array` with zero filesystem, subprocess, or runtime-specific I/O under D1 and I1, while callers and tests can inject an alternative extractor through conversion options.

### D28. Upstream v0.1.10 PDF Markdown formatting and layout conventions

- **Decided (2026-12-29):** PDF conversion follows upstream `microsoft/markitdown` v0.1.10 formatting rules. Each page runs word-based adaptive X-column form and borderless-table detection emitting aligned Markdown pipe tables alongside inline prose, falling back to whole-document plain-text extraction only when zero pages contain form or table structure (or when structured extraction fails for a non-limit reason or yields empty text). Pages join with `\n\n` without extra divider lines or inferred headings, standalone MasterFormat partial-numbering lines (such as `.1`, `.2`, `.10`) merge with the next non-blank line across zero or more blank lines, and image-only scanned PDFs without `enableOcr` (D12) succeed with empty Markdown.

### D29. PDF Resource Limits, streaming input guard, ZIP exclusion, and terminal refusals

- **Decided (2026-12-29):** PDF conversion accepts per-conversion `pdfLimits` (`maxInputBytes`, `maxCharsPerPage`, `maxTotalChars`, `maxOutputChars`, defaulting to D6) and rejects non-positive or non-integer values with `invalid_input` under D5 and I2. During `convertStream`, inputs recognized as PDF (by `.pdf`, `application/pdf`, or `application/x-pdf` hint or a leading `%PDF-` header, while excluding ZIP signatures `PK\x03\x04`, `PK\x05\x06`, and `PK\x07\x08`) enforce `maxInputBytes` incrementally as chunks arrive, whereas non-PDF inputs and ZIP-prefixed inputs are excluded from PDF matching and PDF input limits so matching archive-based converters handle them normally. Exceeding any PDF limit stops dispatch immediately with a terminal `resource_limit_exceeded` error without retrying fallback extraction (I3, I5), and corrupt or password-encrypted PDFs stop dispatch immediately with a terminal `conversion_failed` error (D19, I5).

## Undecided Questions

| # | Question | Meanwhile |
|---|---|---|
| U2 | For the CLI journey: what exact `--json` schema fields and multi-failure batch exit-code precedence should hold? | Preserve legacy JSON envelope v1 (extending with `warnings` per D9) and exit with the first failure's exit code until settled in the CLI journey. |
| U3 | For the YouTube and Vision LLM journeys: what exact retry count, backoff schedule, and embedded-image OCR render/count limits should apply? | Use 3 attempts with 2-second backoff via Clock for YouTube transcripts and upstream `markitdown-ocr` default image/render limits until settled in those journeys. |

### Resolved questions

One-line pointers so older references to a `U#` still resolve to the decision that answered it.

| # | Resolved by |
|---|---|
| U1 | D28 |
