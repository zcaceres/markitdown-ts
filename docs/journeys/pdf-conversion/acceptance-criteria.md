# PDF Conversion: Acceptance Criteria

This journey covers universal PDF-to-Markdown conversion for **Library Caller**, pairing a swappable low-level PDF
extraction port (backed by a universal serverless PDF.js adapter by default) with pure domain layout, table, form,
MasterFormat cleanup, and safety logic. It starts when a caller inspects supported formats or submits PDF bytes or a
stream with optional hints and options, and ends when the engine returns a normalized **Conversion Result** or a typed
**Conversion Error** with zero direct filesystem or runtime-specific I/O. Currently implemented as the harness
([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for **Library Caller** in
Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)` suffixes. Keep internal
file paths, code identifiers, test-runner commands, and unverifiable aesthetic prose out of scenarios.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@PD-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Recognize and route PDF inputs:** Library Caller sees PDF in Supported Formats, hintless PDF bytes or streams
   route to the PDF Converter by header, and ZIP-prefixed inputs are excluded from PDF matching even with PDF hints.
2. **Extract plain-text and scanned PDFs:** Library Caller converts plain-text, multi-page, and image-only scanned PDFs
   (using either the default universal extractor or an injected extractor) into a normalized Conversion Result.
3. **Format form, borderless-table, and mixed-page layouts:** Library Caller receives aligned Markdown pipe tables for
   form and borderless tables while preserving prose on plain pages and falling back to whole-document prose only when
   no page has form structure or structured extraction fails for a non-limit reason.
4. **Clean up MasterFormat partial numbering:** Library Caller receives standalone MasterFormat partial-numbering lines
   merged onto the same line as their following text.
5. **Enforce PDF Resource Limits and terminal refusals:** Library Caller receives an invalid-input Conversion Error for
   invalid PDF limits, an immediate resource-limit Conversion Error without fallback when any byte or character cap is
   exceeded, and an immediate conversion-failure Conversion Error for corrupt or password-encrypted PDFs.

## 1. Recognize and route PDF inputs

```gherkin
@PD-1 @D2 @D8
Scenario: Query built-in supported formats including PDF
  Given a Converter Registry initialized with the built-in converters
  When Library Caller queries Supported Formats
  Then Supported Formats includes the PDF file extension and PDF media types

@PD-2 @D8 @D29
Scenario: Sniff a hintless PDF byte Source Input by its leading PDF header
  Given a byte Source Input containing a valid PDF with no extension or media-type hint
  When Library Caller converts the Source Input
  Then the engine identifies the input as PDF and returns a normalized Conversion Result

@PD-2 @D4 @D8 @D29
Scenario: Sniff a hintless PDF stream Source Input by its leading PDF header
  Given a stream Source Input containing a valid PDF with no extension or media-type hint
  When Library Caller converts the Source Input
  Then the engine identifies the input as PDF and returns a normalized Conversion Result

@PD-3 @D8 @D29
Scenario: Exclude a ZIP-prefixed Source Input from PDF matching despite a PDF extension hint
  Given a byte Source Input containing a valid EPUB ZIP archive declared with a PDF extension hint
  When Library Caller converts the Source Input
  Then the PDF Converter does not match it and the matching archive-based Converter converts it into Markdown

@PD-3 @D8 @D29
Scenario: Exclude a ZIP-prefixed Source Input from PDF matching despite a PDF media-type hint
  Given a byte Source Input containing a valid EPUB ZIP archive declared with a PDF media-type hint
  When Library Caller converts the Source Input
  Then the PDF Converter does not match it and the matching archive-based Converter converts it into Markdown
```

## 2. Extract plain-text and scanned PDFs

```gherkin
@PD-4 @D1 @D10 @D27 @D28 @I1
Scenario: Convert a plain-text single-page PDF byte Source Input into normalized Markdown
  Given a valid single-page plain-text PDF byte Source Input
  When Library Caller converts the Source Input
  Then the Conversion Result contains the extracted plain text normalized without extra page dividers or inferred headings

@PD-4 @D1 @D10 @D27 @D28 @I1
Scenario: Join multiple PDF pages with blank lines
  Given a valid multi-page plain-text PDF byte Source Input
  When Library Caller converts the Source Input
  Then the Conversion Result joins extracted page contents with blank lines in page order without divider lines

@PD-4 @D4 @D27 @D28
Scenario: Convert a plain-text PDF submitted as a stream Source Input
  Given a valid plain-text PDF submitted as a stream Source Input
  When Library Caller converts the Source Input
  Then the Conversion Result matches byte conversion of the same PDF

@PD-5 @D12 @D28
Scenario: Convert an image-only scanned PDF without OCR enabled
  Given a valid PDF Source Input containing only scanned page images and no extractable text
  When Library Caller converts the Source Input without enabling embedded-image OCR
  Then the Conversion Result succeeds with empty Markdown

@PD-6 @D27 @I1
Scenario: Convert a PDF through a caller-supplied PDF Extractor
  Given a PDF Source Input and a custom PDF Extractor supplied through conversion options
  When Library Caller converts the Source Input
  Then the PDF Converter uses the supplied PDF Extractor and returns its formatted Conversion Result
```

## 3. Format form, borderless-table, and mixed-page layouts

```gherkin
@PD-7 @D10 @D28
Scenario: Render borderless and form tables as Markdown pipe tables in reading order
  Given a valid PDF Source Input containing borderless multi-column tables interleaved with narrative prose
  When Library Caller converts the Source Input
  Then the Conversion Result emits aligned Markdown pipe tables in their document positions alongside the prose without duplicating or dropping rows

@PD-8 @D28
Scenario: Preserve form tables and plain prose pages together in a mixed PDF
  Given a valid multi-page PDF Source Input containing both form-table pages and plain-text prose pages
  When Library Caller converts the Source Input
  Then the Conversion Result renders form pages with Markdown tables and plain pages as prose instead of discarding form tables

@PD-8 @D28
Scenario: Use whole-document prose extraction when no PDF page has form structure
  Given a valid PDF Source Input whose pages contain only narrative text or receipt lines with no form tables
  When Library Caller converts the Source Input
  Then the Conversion Result preserves natural prose formatting without spurious Markdown pipe tables

@PD-9 @D28
Scenario: Fall back to plain-text extraction when structured extraction fails for a non-limit reason
  Given a valid PDF Source Input whose structured page extraction raises a non-limit failure while plain-text extraction succeeds
  When Library Caller converts the Source Input
  Then the PDF Converter falls back to plain-text extraction and returns a normalized Conversion Result

@PD-9 @D28
Scenario: Fall back to plain-text extraction when structured extraction produces empty text
  Given a valid PDF Source Input whose structured page extraction yields empty text while plain-text extraction returns text
  When Library Caller converts the Source Input
  Then the PDF Converter falls back to plain-text extraction and returns a normalized Conversion Result
```

## 4. Clean up MasterFormat partial numbering

```gherkin
@PD-10 @D10 @D28
Scenario: Merge a standalone MasterFormat partial-numbering line with the immediately following line
  Given a PDF Source Input whose extracted lines place a standalone partial-numbering marker directly above its text line
  When Library Caller converts the Source Input
  Then the Conversion Result merges the marker and text onto one line separated by a single space

@PD-10 @D10 @D28
Scenario: Merge a standalone MasterFormat partial-numbering line across intervening blank lines
  Given a PDF Source Input whose extracted lines separate a standalone partial-numbering marker from its text line with one or more blank lines
  When Library Caller converts the Source Input
  Then the Conversion Result skips the intervening blank lines and merges the marker with the next non-blank text line
```

## 5. Enforce PDF Resource Limits and terminal refusals

```gherkin
@PD-11 @D5 @D6 @D29 @I2
Scenario: Refuse a zero or negative PDF resource limit
  Given a PDF Source Input and a configured PDF resource limit set to zero or a negative number
  When Library Caller converts the Source Input
  Then the engine returns an invalid-input Conversion Error

@PD-11 @D5 @D6 @D29 @I2
Scenario: Refuse a non-integer PDF resource limit
  Given a PDF Source Input and a configured PDF resource limit set to a fractional or non-finite number
  When Library Caller converts the Source Input
  Then the engine returns an invalid-input Conversion Error

@PD-12 @D5 @D6 @D29 @I2 @I3 @I5
Scenario: Refuse a PDF byte Source Input exceeding the input byte limit without fallback
  Given a PDF byte Source Input larger than the configured PDF input byte limit and a lower-priority converter registered for PDF
  When Library Caller converts the Source Input
  Then the engine stops immediately with a resource-limit Conversion Error without invoking fallback converters

@PD-12 @D4 @D5 @D6 @D29 @I2 @I3 @I5
Scenario: Refuse a PDF stream Source Input incrementally when it exceeds the input byte limit
  Given a stream Source Input recognized as PDF whose length exceeds the configured PDF input byte limit
  When Library Caller converts the Source Input
  Then the engine stops reading as soon as the limit is exceeded and returns a resource-limit Conversion Error

@PD-12 @D6 @D29
Scenario: Allow a non-PDF stream larger than the PDF input byte limit to convert normally
  Given a plain-text stream Source Input larger than the configured PDF input byte limit
  When Library Caller converts the Source Input
  Then the PDF input byte limit is not applied and the Conversion Result succeeds

@PD-12 @D6 @D29
Scenario: Allow a ZIP-prefixed stream declared with a PDF hint larger than the PDF input byte limit to convert normally
  Given an EPUB ZIP stream Source Input declared with a PDF extension hint and larger than the configured PDF input byte limit
  When Library Caller converts the Source Input
  Then the PDF input byte limit is not applied and the matching archive-based Converter succeeds

@PD-12 @D5 @D6 @D29 @I2 @I3 @I5
Scenario: Refuse a PDF exceeding the per-page character limit without fallback
  Given a PDF Source Input whose page character count exceeds the configured per-page character limit
  When Library Caller converts the Source Input
  Then the engine stops immediately with a resource-limit Conversion Error without retrying plain-text fallback or lower-priority converters

@PD-12 @D5 @D6 @D29 @I2 @I3 @I5
Scenario: Refuse a PDF exceeding the total character limit across pages or fallback extraction
  Given a multi-page PDF Source Input whose combined character count exceeds the configured total character limit
  When Library Caller converts the Source Input
  Then the engine stops immediately with a resource-limit Conversion Error without falling back to lower-priority converters

@PD-12 @D5 @D6 @D29 @I2 @I3 @I5
Scenario: Refuse a PDF exceeding the output character limit before emitting oversized output
  Given a PDF Source Input whose formatted text or table output exceeds the configured output character limit
  When Library Caller converts the Source Input
  Then the engine stops immediately with a resource-limit Conversion Error without returning truncated output or falling back

@PD-13 @D5 @D19 @D29 @I2 @I5
Scenario: Refuse a corrupt Source Input declared as PDF immediately without fallback
  Given a corrupt non-ZIP byte Source Input explicitly declared with a PDF extension and a UTF-8 charset hint
  When Library Caller converts the Source Input
  Then the engine stops immediately with a conversion-failure Conversion Error without falling back to Plain Text or generic converters

@PD-13 @D5 @D19 @D29 @I2 @I5
Scenario: Refuse a password-encrypted PDF immediately without fallback
  Given a password-encrypted PDF Source Input and a lower-priority converter registered for PDF
  When Library Caller converts the Source Input
  Then the engine stops immediately with a conversion-failure Conversion Error without falling back to lower-priority converters
```
