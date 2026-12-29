# Office Documents: Plan

This document holds the journey's durable Architecture map (sources, shape, bounded contexts, and external systems).
Acceptance criteria live in [acceptance-criteria.md](acceptance-criteria.md), and decisions (`D#`), invariants (`I#`),
and open questions (`U#`) live in [`REQUIREMENTS.md`](../../../REQUIREMENTS.md). The journey's Slice queue and active
Slice specs are managed according to the project's **Work-tracking backend** section in `AGENTS.md`.

## Sources

External designs, flows, tickets, and documents referenced during this journey's design session.

- [Legacy Office converters](../../../legacy/src/converters/): archived TypeScript implementations (`docx.ts`,
  `xlsx.ts`, `pptx.ts`, `epub.ts`, `outlook-msg.ts`, and `legacy/src/converter-utils/docx/`).
- [microsoft/markitdown v0.1.10 converters](https://github.com/microsoft/markitdown/tree/v0.1.10/packages/markitdown/src/markitdown/converters):
  upstream Python `_docx_converter.py`, `_xlsx_converter.py`, `_pptx_converter.py`, `_epub_converter.py`,
  `_outlook_msg_converter.py`, `_archive.py`, `converter_utils/docx/`, and `tests/test_module_vectors.py`.

## Shape

A **Library Caller** submits bytes or a stream carrying a structured local document (EPUB, DOCX, XLSX, XLS, PPTX, or
Outlook MSG) with optional **Stream Info** hints and **Resource Limits** (`archiveLimits`) or DOCX `styleMap` options.
When hints are absent or generic, container-aware sniffing inspects ZIP or OLE2 headers to identify the exact format.
ZIP-based converters open and read entries exclusively through the shared pure-JS archive guard enforcing `D6`/`D23`
limits, while OLE2-based converters parse Compound File Binary streams purely over `Uint8Array`. Matching converters
render upstream v0.1.10-aligned Markdown (reusing the pure HTML-to-Markdown and XML parsers where applicable), pass
output through system-wide normalization (`D10`), and return a typed `Result` with zero external I/O (`I1`).

## Contexts, verbs and queries

Where this journey lives in the codebase (following `AGENTS.md`). This journey extends the existing `src/conversion/`
bounded context with shared container utilities (pure ZIP archive guard and pure OLE2/CFB reader), container-aware
sniffing, and six built-in `specific`-priority converters.

| Context | Nouns | Verbs | Queries | Harness commands |
|---|---|---|---|---|
| `src/conversion/` | `SourceInput`, `StreamInfo`, `Converter`, `ConverterRegistry`, `ConversionOptions`, `ArchiveLimits`, `ConversionResult`, `ConversionWarning`, `ConversionError` | `convert`, `registerConverter` | `supportedFormats` | `convert`, `register-converter`, `supported-formats` |

## External systems

`office-documents` performs no external I/O inside `src/conversion/` (`I1`). In the harness shell (`cli/`), `convert`
accepts `--fixture <name>` to load binary test fixtures from `fixtures/upstream/` into a `Uint8Array` before calling
the pure `convert` verb.

| System | What we need from it | World commands |
|---|---|---|
| clock | the time (harness baseline) | `clock advance <duration>`, `clock set <time>` |

## Slices

Each slice delivers one capability wired through every layer (harness commands, verbs, ports, and mocks) with an
executable scenario. The first slice is a minimal end-to-end path a user would recognize; each subsequent slice adds
one capability from unmet criteria or findings from running the journey. Each slice has a spec under `specs/` while in
progress and a scenario in `scenarios/office-documents/`.

### Done

1. **Shared archive guard and EPUB:** Pure universal ZIP reader and bounded RFC 1951 DEFLATE inflater enforcing
   configurable `D6`/`D23` `archiveLimits` (STORED/DEFLATED allowlist, member/total byte caps, entry count, compression
   ratio with grace bytes), ZIP container sniffing honoring `mimetype` and OOXML markers (`D26`), shared XXE-safe pure
   XML parser (`xml.ts`), built-in EPUB converter (Dublin Core metadata with nested child XML text, percent-encoded
   UTF-8 and `../` spine path resolution, `keepDataUris`, `D19`/`I5` immediate refusal), harness `--fixture` and
   archive-limit flags, and upstream `test.epub` parity (`D22`). Covers OD-1 (EPUB), OD-2 (EPUB), OD-3, OD-4, OD-5,
   OD-17, OD-18 (EPUB). ([runbook](runbook.md), `scenarios/office-documents/01-archive-guard-and-epub.txt`)
2. **DOCX with OMML math and comments:** Pure universal DOCX converter (`docx.ts`) and OMML-to-LaTeX converter
   (`omml.ts`) over `openGuardedZip` (`D6`/`D23`) and `xml.ts`: headings, nested lists, tables with table-safe OMML
   escaping, `<u>` underline preservation with caller `styleMap` overrides ahead of `"u => u"`, `w:dstrike`
   normalization, inline `$...$` and block `$$...$$` OMML math, caller-enabled Word comments (`"comment-reference => "`),
   embedded image data-URI truncation and `keepDataUris`, strict CVE-2025-11849 external `r:link` / `TargetMode="External"`
   blocking, ASCII ZIP filename casing tolerance, resilient `word/styles.xml` parsing, `D19`/`I5` immediate refusal,
   harness `--style-map` flag, and upstream `test.docx`, `equations.docx`, `rlink.docx`, and `test_with_comment.docx`
   parity (`D22`, `D24`). Covers OD-1 (DOCX), OD-2 (DOCX), OD-6, OD-7, OD-8, OD-9, OD-10, OD-17 (DOCX), OD-18 (DOCX).
   ([runbook](runbook.md), `scenarios/office-documents/02-docx-and-omml.txt`)
3. **XLSX and XLS spreadsheets:** Pure universal OLE2/CFB container reader (`ole2.ts`: v3/v4 sectors, DIFAT, FAT,
   Mini-FAT, hierarchical paths, bounds/cycle guards) and OLE2 sniffing (`D26`), pure universal XLSX converter
   (`xlsx.ts`) over `openGuardedZip` (`D6`/`D23`) and `xml.ts` with CDATA/comment/quote-safe `<sheetView showZeroes>`
   repair and external-relationship blocking, pure universal BIFF8 XLS converter (`xls.ts`: `BOUNDSHEET`, `SST` +
   `CONTINUE`, `LABELSST`, `LABEL`, `RSTRING`, `NUMBER`, `RK`, `MULRK`, `BOOLERR`, `FORMULA`+`STRING`), `D19`/`I5`
   immediate refusal, and upstream `test.xlsx` and `test.xls` parity (`D22`, `D24`). Covers OD-1 (XLSX/XLS), OD-2
   (XLSX/XLS), OD-11, OD-12, OD-17 (XLSX), OD-18 (XLSX/XLS).
   ([runbook](runbook.md), `scenarios/office-documents/03-xlsx-and-xls.txt`)
4. **PPTX presentations:** Pure universal PPTX converter (`pptx.ts`) over `openGuardedZip` (`D6`/`D23`), `xml.ts`, and
   `htmlToMarkdown`: `<p:sldIdLst>` slide ordering, visual `(top, left)` shape sorting recursing into `<p:grpSp>`
   groups, title `# ` headings and body text omitting empty runs without `"None"`, `.rels` speaker notes from
   `<p:ph type="body"/>`, `<a:tbl>` tables, bounded multi-series category/XY `### Chart` tables with
   `[unsupported chart]` fallback, raster and namespace-aware `<*:svgBlip>` SVG-only images with placeholder filenames
   or `keepDataUris` (`D10`), percent-encoded OPC relationship target decoding with external/traversal blocking (`D23`),
   `D19`/`I5` immediate refusal, and upstream `test.pptx`, `pptx_empty_title_run.pptx`, `pptx_empty_body_run.pptx`,
   `pptx_notes_empty_run.pptx`, `pptx_notes_missing_body_frame.pptx`, and `test_svg_no_fallback.pptx` parity
   (`D22`, `D24`). Covers OD-1 (PPTX), OD-2 (PPTX), OD-13, OD-14, OD-15, OD-17 (PPTX), OD-18 (PPTX).
   ([runbook](runbook.md), `scenarios/office-documents/04-pptx-presentations.txt`)
5. **Outlook MSG and full Office parity:** Pure universal OLE2/MAPI Outlook MSG converter (`outlook-msg.ts`) over
   `openOle2` (`D1`, `I1`): Unicode (`001F`) property decoding with ANSI (`001E`) codepage decoding via
   `PR_MESSAGE_CODEPAGE` / `PR_INTERNET_CPID` (`D18`, `D25`, including UTF-16 `1200`/`1201`, ISO-2022-JP `50221`/`50222`
   SO/SI normalization, trailing NUL stripping, and graceful UTF-8/Windows-1252 fallback), OLE2 container sniffing
   (`D26`), immediate terminal `conversion_failed` refusal on corrupt OLE2 containers, corrupt MAPI property streams, or
   missing `__properties_version1.0` (`D19`, `I5`), and upstream `test_outlook_msg.msg` parity across Node 22 and Bun
   (`D22`). Covers OD-1 (MSG), OD-2 (MSG), OD-16, OD-18 (MSG).
   ([runbook](runbook.md), `scenarios/office-documents/05-outlook-msg.txt`)

### Next

All planned slices for `office-documents` are complete.

## Deferred

All `office-documents` criteria (`OD-1` through `OD-18`) are `Done`. Non-v0.1.10 extensions and email fields
(`.xlsm`, `.xlsb`, `.ods`, and MSG `Cc`/`Date`, HTML/RTF bodies, and attachments) are intentionally excluded per
`D24`/`D25`.
