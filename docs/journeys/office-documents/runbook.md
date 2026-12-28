# Runbook: Office Documents

This runbook covers manual checks that require a person (visual inspection, a real sandbox, or a judgment call).
Everything that can be automated belongs in the scenarios listed below.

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
| `scenarios/office-documents/01-archive-guard-and-epub.txt` | Built-in EPUB `Supported Formats`, hintless ZIP container sniffing, EPUB Dublin Core metadata and ordered spine chapters over bytes and streams, configurable `archiveLimits` refusal without fallback, and malformed EPUB immediate refusal [OD-1, OD-2, OD-3, OD-17, OD-18] |
| `scenarios/office-documents/02-docx-and-omml.txt` | Built-in DOCX `Supported Formats`, hintless DOCX sniffing with CVE-2025-11849 external-link refusal, inline `$...$` and block `$$...$$` OMML equations, default `<u>` underline preservation and repeatable `--style-map` overrides/comments, configurable `archiveLimits` refusal, and malformed DOCX immediate refusal [OD-1, OD-2, OD-6, OD-7, OD-8, OD-9, OD-17, OD-18] |
| `scenarios/office-documents/03-xlsx-and-xls.txt` | Built-in XLSX/XLS `Supported Formats`, hintless ZIP/OLE2 spreadsheet sniffing, multi-sheet GFM tables, legacy `<sheetView showZeroes>` attribute repair, configurable `archiveLimits` refusal on XLSX, and corrupt XLSX/XLS immediate refusal [OD-1, OD-2, OD-11, OD-12, OD-17, OD-18] |
| `scenarios/office-documents/04-pptx-presentations.txt` | Built-in PPTX `Supported Formats`, hintless PPTX sniffing, SVG-only images without raster fallback (placeholder vs `--keep-data-uris`), visual `(top, left)` shape sorting, grouped shapes, empty-title omission, speaker notes, supported charts and `[unsupported chart]` fallback, `archiveLimits` refusal, and corrupt PPTX immediate refusal [OD-1, OD-2, OD-13, OD-14, OD-15, OD-17, OD-18] |
| `scenarios/office-documents/05-outlook-msg.txt` | Built-in Outlook MSG `Supported Formats`, hintless OLE2 MSG sniffing, Unicode `001F` conversion with `Subject` title, ANSI `001E` decoding with separate `PR_MESSAGE_CODEPAGE` and `PR_INTERNET_CPID` codepages plus trailing NUL stripping, and immediate refusal on non-MSG OLE2 containers or corrupt bytes declared as `.msg` [OD-1, OD-2, OD-16, OD-18] |

```bash
bun run harness run scenarios/office-documents      # Node.js >= 22
bun run harness:bun run scenarios/office-documents  # Bun cross-runtime check (D1)
bun run parity                                      # Upstream v0.1.10 fixture parity on Node 22 (D22)
bun run parity:bun                                  # Upstream v0.1.10 fixture parity on Bun (D18, D22)
```

## By hand

- [ ] Run `bun run benchmark` in an environment with Python `markitdown==0.1.10` installed to inspect side-by-side output similarity and median/p95 latency across synced Office/EPUB/MSG fixtures in `fixtures/upstream/` (`D22`).
