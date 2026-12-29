# Office Documents: Acceptance Criteria

This journey covers pure, universal conversion of structured local document formats (EPUB, DOCX with OMML math,
XLSX/XLS, PPTX, and Outlook MSG) for **Library Caller**. It starts when a caller inspects supported formats or submits
document bytes or a stream with optional hints and options, and ends when the engine returns a normalized **Conversion
Result** or a typed **Conversion Error** with zero external I/O. Currently implemented as the harness ([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for **Library Caller** in
Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)` suffixes. Keep internal
file paths, code identifiers, test-runner commands, and unverifiable aesthetic prose out of scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@OD-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Inspect supported formats and sniff binary containers:** Library Caller sees the built-in Office, EPUB, and
   Outlook MSG formats in Supported Formats, and hintless ZIP or OLE2 Source Inputs resolve to their matching format
   automatically.
2. **Convert EPUB publications:** Library Caller converts an EPUB Source Input into Dublin Core metadata headers and
   normalized Markdown chapters in spine order under archive limits.
3. **Convert DOCX documents with math and comments:** Library Caller converts a DOCX Source Input into normalized
   Markdown preserving structure, underlines, strikethroughs, OMML equations, optional style-mapped comments, and safe
   image handling.
4. **Convert XLSX and XLS spreadsheets:** Library Caller converts XLSX and legacy XLS Source Inputs into per-sheet
   Markdown headings and GFM tables with legacy XLSX attribute repair.
5. **Convert PPTX presentations:** Library Caller converts a PPTX Source Input into numbered slide sections with
   visually ordered shapes, grouped content, tables, charts, SVG and raster images, and non-empty speaker notes.
6. **Convert Outlook MSG emails and enforce container failures:** Library Caller converts Outlook MSG Source Inputs
   into structured email Markdown, while archive-limit breaches and corrupt or incomplete containers fail immediately
   without fallback.

## 1. Inspect supported formats and sniff binary containers

```gherkin
@OD-1 @D2 @D8
Scenario: Query built-in supported formats including Office, EPUB, and Outlook MSG
  Given a Converter Registry initialized with the built-in converters
  When Library Caller queries Supported Formats
  Then Supported Formats includes the file extensions and media types for EPUB, DOCX, XLSX, XLS, PPTX, and Outlook MSG

@OD-2 @D8 @D26
Scenario: Sniff an EPUB Source Input without extension or media-type hints
  Given a byte or stream Source Input containing a valid EPUB container with no extension or media-type hint
  When Library Caller converts the Source Input
  Then the engine identifies the container as EPUB and converts it into Markdown

@OD-2 @D8 @D26
Scenario: Sniff a DOCX Source Input without extension or media-type hints
  Given a byte Source Input containing a valid DOCX container with no extension or media-type hint
  When Library Caller converts the Source Input
  Then the engine identifies the container as DOCX and converts it into Markdown

@OD-2 @D8 @D26
Scenario: Sniff an XLSX Source Input without extension or media-type hints
  Given a byte Source Input containing a valid XLSX container with no extension or media-type hint
  When Library Caller converts the Source Input
  Then the engine identifies the container as XLSX and converts it into Markdown

@OD-2 @D8 @D26
Scenario: Sniff a PPTX Source Input without extension or media-type hints
  Given a byte Source Input containing a valid PPTX container with no extension or media-type hint
  When Library Caller converts the Source Input
  Then the engine identifies the container as PPTX and converts it into Markdown

@OD-2 @D8 @D26
Scenario: Sniff a legacy XLS Source Input without extension or media-type hints
  Given a byte Source Input containing a valid OLE2 XLS workbook with no extension or media-type hint
  When Library Caller converts the Source Input
  Then the engine identifies the container as XLS and converts it into Markdown

@OD-2 @D8 @D25 @D26
Scenario: Sniff an Outlook MSG Source Input without extension or media-type hints
  Given a byte Source Input containing a valid OLE2 Outlook MSG container with no extension or media-type hint
  When Library Caller converts the Source Input
  Then the engine identifies the container as Outlook MSG and converts it into Markdown
```

## 2. Convert EPUB publications

```gherkin
@OD-3 @D1 @D10 @D24 @I1
Scenario: Convert an EPUB with Dublin Core metadata and ordered spine chapters
  Given a valid EPUB Source Input containing Dublin Core metadata fields and multiple spine chapters
  When Library Caller converts the Source Input
  Then the Conversion Result sets the book title, prepends the non-empty Dublin Core metadata header lines in canonical order, and renders each spine chapter as normalized Markdown

@OD-3 @D24
Scenario: Extract Dublin Core metadata text from nested child XML elements inside an EPUB package
  Given a valid EPUB Source Input whose Dublin Core metadata elements contain nested child markup
  When Library Caller converts the Source Input
  Then the Conversion Result extracts the flattened metadata text without dropping numeric or nested fields

@OD-4 @D24
Scenario: Resolve percent-encoded UTF-8 and parent-relative chapter paths in an EPUB spine
  Given a valid EPUB Source Input whose manifest chapter references use percent-encoded characters or parent-relative directory segments
  When Library Caller converts the Source Input
  Then the Conversion Result resolves each chapter cleanly and includes its converted Markdown

@OD-5 @D10 @D24
Scenario: Truncate inline data image URIs in EPUB chapters by default
  Given an EPUB Source Input containing a chapter with an inline base64 data image URI
  When Library Caller converts the Source Input without data-URI preservation enabled
  Then the Conversion Result truncates the inline data URI payload while keeping the media-type prefix

@OD-5 @D10 @D24
Scenario: Preserve inline data image URIs in EPUB chapters when requested
  Given an EPUB Source Input containing a chapter with an inline base64 data image URI
  When Library Caller converts the Source Input with data-URI preservation enabled
  Then the Conversion Result retains the full inline data URI
```

## 3. Convert DOCX documents with math and comments

```gherkin
@OD-6 @D1 @D10 @D24 @I1
Scenario: Convert a DOCX document preserving structure, underlines, and double strikethroughs
  Given a valid DOCX Source Input containing headings, lists, tables, underlined text, and double-strikethrough text
  When Library Caller converts the Source Input
  Then the Conversion Result contains normalized Markdown with headings, tables, underlined text wrapped in underline tags, and double-strikethrough text formatted as strikethrough

@OD-7 @D24
Scenario: Convert inline and block Office Math equations inside a DOCX document
  Given a valid DOCX Source Input containing both inline and display Office Math equations
  When Library Caller converts the Source Input
  Then the Conversion Result renders inline equations in single dollar delimiters and display equations in double dollar delimiters

@OD-8 @D24
Scenario: Expose Word comments when requested via caller style mapping
  Given a valid DOCX Source Input containing Word comments
  When Library Caller converts the Source Input with a caller style mapping that includes comment references
  Then the Conversion Result includes the comment text in the normalized Markdown

@OD-8 @D24
Scenario: Override default DOCX underline rendering via caller style mapping
  Given a valid DOCX Source Input containing underlined text
  When Library Caller converts the Source Input with a caller style mapping that overrides underline formatting
  Then the caller style mapping takes precedence over default underline preservation

@OD-9 @D10 @D24
Scenario: Truncate embedded DOCX image data URIs by default
  Given a valid DOCX Source Input containing an embedded image
  When Library Caller converts the Source Input without data-URI preservation enabled
  Then the Conversion Result truncates the embedded image data URI payload while keeping the media-type prefix

@OD-9 @D10 @D24
Scenario: Preserve embedded DOCX image data URIs when requested
  Given a valid DOCX Source Input containing an embedded image
  When Library Caller converts the Source Input with data-URI preservation enabled
  Then the Conversion Result retains the full embedded image data URI

@OD-9 @D24 @I1
Scenario: Refuse to read external linked resources referenced from a DOCX container
  Given a DOCX Source Input containing an external file relationship link
  When Library Caller converts the Source Input with data-URI preservation enabled
  Then the Conversion Result never reads or embeds external file contents

@OD-10 @D24
Scenario: Tolerate ASCII ZIP filename casing mismatches in a DOCX container
  Given a DOCX Source Input whose archive headers differ only in ASCII case
  When Library Caller converts the Source Input
  Then the engine repairs the casing mismatch and returns the converted Markdown

@OD-10 @D24
Scenario: Tolerate incomplete style entries in a DOCX container
  Given a DOCX Source Input whose style definitions omit required attributes
  When Library Caller converts the Source Input
  Then the engine skips or defaults incomplete style definitions and returns the converted Markdown
```

## 4. Convert XLSX and XLS spreadsheets

```gherkin
@OD-11 @D1 @D10 @D24 @I1
Scenario: Convert a multi-sheet XLSX workbook into per-sheet Markdown tables
  Given a valid XLSX Source Input containing one or more worksheets
  When Library Caller converts the Source Input
  Then the Conversion Result emits a level-2 sheet heading followed by a Markdown table for each worksheet in workbook order

@OD-11 @D24
Scenario: Repair legacy misspelled sheet-view zero-display attributes in an XLSX workbook
  Given an XLSX Source Input containing a worksheet view using the legacy misspelled zero-display attribute
  When Library Caller converts the Source Input
  Then the engine repairs the attribute without altering cell values and returns the converted Markdown tables

@OD-12 @D1 @D10 @D24 @I1
Scenario: Convert a legacy binary XLS workbook into per-sheet Markdown tables
  Given a valid legacy binary XLS Source Input containing one or more worksheets
  When Library Caller converts the Source Input
  Then the Conversion Result emits a level-2 sheet heading followed by a Markdown table for each worksheet in workbook order
```

## 5. Convert PPTX presentations

```gherkin
@OD-13 @D1 @D10 @D24 @I1
Scenario: Convert a PPTX presentation with slide markers, visual shape ordering, grouped shapes, tables, and speaker notes
  Given a valid PPTX Source Input with multiple slides, grouped shapes, tables, and non-empty speaker notes
  When Library Caller converts the Source Input
  Then the Conversion Result emits slides in presentation order with numbered slide comments, titles, visually sorted text and grouped shapes, Markdown tables, and speaker notes sections

@OD-13 @D24
Scenario: Omit empty slide title runs in a PPTX presentation
  Given a valid PPTX Source Input containing a slide title shape with empty text runs
  When Library Caller converts the Source Input
  Then the Conversion Result preserves surrounding slide content without emitting bare headings or placeholder null text

@OD-13 @D24
Scenario: Omit empty slide body runs in a PPTX presentation
  Given a valid PPTX Source Input containing a slide body shape with empty text runs
  When Library Caller converts the Source Input
  Then the Conversion Result preserves surrounding slide content without emitting placeholder null text

@OD-13 @D24
Scenario: Omit empty or missing speaker notes in a PPTX presentation
  Given a valid PPTX Source Input containing empty speaker notes runs or a missing speaker notes body frame
  When Library Caller converts the Source Input
  Then the Conversion Result preserves surrounding slide content without emitting empty notes sections or placeholder null text

@OD-14 @D24
Scenario: Render supported PPTX charts as Markdown tables
  Given a valid PPTX Source Input containing a chart with categories and series values
  When Library Caller converts the Source Input
  Then the Conversion Result renders a chart heading and Markdown table containing the chart's categories and series values

@OD-14 @D24
Scenario: Emit an unsupported-chart placeholder for unrenderable PPTX chart types
  Given a valid PPTX Source Input containing a chart whose plot type cannot be rendered as a table
  When Library Caller converts the Source Input
  Then the Conversion Result emits the unsupported-chart placeholder and continues converting the rest of the presentation

@OD-15 @D10 @D24
Scenario: Render raster and SVG-only PPTX images with placeholder filenames by default
  Given a valid PPTX Source Input containing raster images and SVG-only images without raster fallbacks
  When Library Caller converts the Source Input without data-URI preservation enabled
  Then the Conversion Result emits Markdown images using sanitized alt text and placeholder filenames without base64 payloads

@OD-15 @D10 @D24
Scenario: Embed raster and SVG-only PPTX images as data URIs when requested
  Given a valid PPTX Source Input containing raster images and SVG-only images without raster fallbacks
  When Library Caller converts the Source Input with data-URI preservation enabled
  Then the Conversion Result embeds both raster and SVG images as base64 data URIs
```

## 6. Convert Outlook MSG emails and enforce container failures

```gherkin
@OD-16 @D1 @D10 @D25 @I1
Scenario: Convert a Unicode Outlook MSG email into structured Markdown
  Given a valid Outlook MSG Source Input with Unicode sender, recipient, subject, and plain-text body properties
  When Library Caller converts the Source Input
  Then the Conversion Result sets the subject as title and emits the email heading, non-empty sender, recipient, and subject lines, and the content section with the body text

@OD-16 @D25
Scenario: Convert an ANSI Outlook MSG email using declared message and internet codepages
  Given a valid Outlook MSG Source Input whose sender, recipient, subject, or body are stored as ANSI streams with Windows codepage metadata and trailing NUL bytes
  When Library Caller converts the Source Input
  Then the Conversion Result decodes each field using the declared codepage, strips trailing NUL bytes, and emits clean Unicode Markdown

@OD-16 @D18 @D25
Scenario: Fall back gracefully when an ANSI Outlook MSG codepage is absent, unknown, unsupported, or contradicted
  Given a valid Outlook MSG Source Input with ANSI fields whose declared Windows codepage is absent, unknown, unsupported by the host runtime, or contradicted by the stream bytes
  When Library Caller converts the Source Input
  Then the Conversion Result falls back to strict UTF-8 and then Windows-1252 without failing with an invalid-input Conversion Error

@OD-17 @D5 @D6 @D23 @I2 @I3 @I5
Scenario: Refuse a ZIP-based Office or EPUB container exceeding the configured member byte limit
  Given a ZIP-based Office or EPUB Source Input whose uncompressed member size exceeds configured Resource Limits
  And a lower-priority generic Converter also matches the Source Input
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a resource-limit Conversion Error without invoking the lower-priority Converter

@OD-17 @D5 @D6 @D23 @I2 @I3 @I5
Scenario: Refuse a ZIP-based Office or EPUB container exceeding the configured total byte limit
  Given a ZIP-based Office or EPUB Source Input whose total uncompressed size exceeds configured Resource Limits
  And a lower-priority generic Converter also matches the Source Input
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a resource-limit Conversion Error without invoking the lower-priority Converter

@OD-17 @D5 @D6 @D23 @I2 @I3 @I5
Scenario: Refuse a ZIP-based Office or EPUB container exceeding the configured entry count limit
  Given a ZIP-based Office or EPUB Source Input whose entry count exceeds configured Resource Limits
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a resource-limit Conversion Error without throwing

@OD-17 @D5 @D6 @D23 @I2 @I3 @I5
Scenario: Refuse a ZIP-based Office or EPUB container exceeding the configured compression ratio limit
  Given a ZIP-based Office or EPUB Source Input whose compression ratio exceeds configured Resource Limits
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a resource-limit Conversion Error without throwing

@OD-17 @D5 @D6 @D23 @I2 @I3 @I5
Scenario: Refuse a ZIP-based Office or EPUB container using a disallowed compression method
  Given a ZIP-based Office or EPUB Source Input containing an entry compressed with a method outside STORED and DEFLATED
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a resource-limit Conversion Error without throwing

@OD-18 @D5 @D19 @I2 @I5
Scenario: Refuse a corrupt or structurally incomplete declared Office or EPUB container without fallback
  Given a Source Input explicitly declared as EPUB, DOCX, XLSX, XLS, or PPTX that is corrupt or missing required container parts
  And a lower-priority Converter or Plain Text fallback would otherwise accept the Source Input
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a conversion-failure Conversion Error without falling back

@OD-18 @D5 @D19 @D25 @I2 @I5
Scenario: Refuse an OLE2 container declared as Outlook MSG when required MAPI properties are absent
  Given a non-MSG OLE2 Source Input explicitly declared with an Outlook MSG extension or media type
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a conversion-failure Conversion Error instead of returning an empty email template
```
