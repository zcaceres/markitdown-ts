# Core Conversion: Acceptance Criteria

This journey covers the pure, universal conversion engine for **Library Caller** and **Converter Author**. It starts
when a caller inspects supported formats, registers a custom converter, or submits bytes or a stream for conversion,
and ends when the engine returns a normalized **Conversion Result** or a typed **Conversion Error** with zero external
I/O. Currently implemented as the harness ([plan](plan.md)).

System-wide rules and all referenced decisions (`D#`), open questions (`U#`), and invariants (`I#`) live in
[`REQUIREMENTS.md`](../../../REQUIREMENTS.md). These criteria describe observable behavior for **Library Caller** and
**Converter Author** in Terminology, citing rules in `@` tags rather than restating them or repeating inline `(D#)`
suffixes.

Each criterion consists of one or more Gherkin scenarios tagged with its id (`@CC-1`) and the decisions, questions, and
invariants it references. Keep each scenario to one `Given`/`When`/`Then` behavior, writing separate scenarios sharing
the same id for distinct cases or refusal reasons.

## Steps

1. **Inspect supported formats:** Library Caller creates a converter registry and queries derived Supported Formats.
2. **Register a custom converter:** Converter Author registers a custom converter at specific or generic priority to
   add a format or override a built-in converter.
3. **Resolve stream info and dispatch:** Library Caller submits a byte or stream Source Input with optional Stream Info
   hints, and the engine derives ordered guesses and tries matching converters in priority order.
4. **Convert built-in text formats and normalize output:** Matching built-in converters produce normalized Markdown
   with default inline data-URI truncation.
5. **Report typed failures:** When no converter matches, hints are invalid, all matching converters fail, or a terminal
   error occurs, Library Caller receives a typed Conversion Error without exceptions.

## 1. Inspect supported formats

```gherkin
@CC-1 @D2 @D8
Scenario: Query built-in supported formats from a fresh converter registry
  Given a converter registry initialized with the built-in core converters
  When Library Caller queries Supported Formats
  Then Supported Formats lists the deduplicated extensions and media types handled by the registered built-in converters

@CC-2 @D8
Scenario: Query supported formats after registering a custom converter
  Given a converter registry initialized with the built-in core converters
  And Converter Author has registered a custom Converter declaring a new file extension and media type
  When Library Caller queries Supported Formats
  Then Supported Formats includes the newly registered extension and media type alongside the built-in formats
```

## 2. Register a custom converter

```gherkin
@CC-3 @D4 @D8 @D10
Scenario: Convert a custom format using a newly registered specific converter
  Given a converter registry where Converter Author registered a custom Converter at specific priority for a custom extension
  When Library Caller converts a Source Input matching that custom extension
  Then the engine runs the custom Converter and returns its normalized Conversion Result

@CC-4 @D8
Scenario: Override a built-in converter with a later specific registration
  Given a converter registry with the built-in Plain Text Converter and a later custom Converter registered at specific priority for the same extension
  When Library Caller converts a Source Input with that extension
  Then the later custom Converter handles the Source Input ahead of the earlier Converter

@CC-5 @D8
Scenario: Run a specific converter before a generic converter
  Given a converter registry with a custom Converter registered at generic priority and a specific Converter that also matches the same Source Input
  When Library Caller converts that Source Input
  Then the specific Converter handles the Source Input before the generic Converter
```

## 3. Resolve stream info and dispatch

```gherkin
@CC-6 @D4 @D8 @I1
Scenario: Derive media type from a caller-supplied extension hint
  Given a byte Source Input carrying only a file extension hint in Stream Info
  When Library Caller converts the Source Input
  Then the engine resolves the matching media type in Stream Info and dispatches to the matching Converter

@CC-7 @D4 @D8 @I1
Scenario: Derive extension from a caller-supplied media type hint
  Given a stream Source Input carrying only a media type hint in Stream Info
  When Library Caller converts the Source Input
  Then the engine resolves the matching extension in Stream Info and dispatches to the matching Converter

@CC-7 @D8 @D18 @D20
Scenario: Extract character encoding parameter from a media type hint
  Given a Windows-1252 encoded Source Input carrying a media type hint with a charset parameter and no separate character encoding hint
  When Library Caller converts the Source Input
  Then the engine extracts the character encoding parameter into Stream Info and decodes the text accurately

@CC-7 @D20
Scenario: Prefer an explicit character encoding hint over a media type charset parameter
  Given a Source Input carrying both an explicit character encoding hint and a media type with a different charset parameter
  When Library Caller converts the Source Input
  Then the engine uses the explicit character encoding hint rather than the media type parameter

@CC-8 @D8
Scenario: Try content-sniffed guesses when caller hints disagree with content signature
  Given a Source Input whose declared extension hint disagrees with its binary content signature
  And a Converter registered for the sniffed signature
  When Library Caller converts the Source Input
  Then the engine evaluates both the hint-based guess and the content-sniffed guess so the matching Converter succeeds

@CC-9 @D8
Scenario: Fall back to a lower-priority matching converter on a non-terminal error
  Given a higher-priority Converter that matches a Source Input and fails with a non-terminal conversion error
  And a lower-priority Converter that also matches the Source Input and succeeds
  When Library Caller converts the Source Input
  Then the engine falls back to the lower-priority Converter and returns its Conversion Result

@CC-9 @D8
Scenario: Attempt each matching converter at most once across multiple Stream Info guesses
  Given a Source Input that yields both a hint-based guess and a conflicting binary-sniffed guess
  And a failing Converter whose matcher accepts both guesses
  When Library Caller converts the Source Input
  Then the engine invokes that Converter once without recording duplicate failed attempts

@CC-9 @D21 @I2
Scenario: Treat a throwing converter matcher as a non-match
  Given a higher-priority Converter whose matcher throws an unexpected exception
  And a lower-priority Converter that matches the Source Input and succeeds
  When Library Caller converts the Source Input
  Then the engine treats the throwing matcher as a non-match and returns the lower-priority Converter's Conversion Result
```

## 4. Convert built-in text formats and normalize output

```gherkin
@CC-10 @D1 @D10 @D15 @D18 @I1
Scenario: Convert UTF-8 plain text with Markdown normalization
  Given a UTF-8 plain-text Source Input containing CRLF line endings, trailing spaces, and three consecutive blank lines
  When Library Caller converts the Source Input
  Then the Conversion Result contains LF line endings, no trailing line whitespace, and at most two consecutive newlines

@CC-10 @D15 @D18
Scenario: Convert plain text using an explicit non-UTF-8 character encoding hint
  Given a Windows-1252 encoded plain-text Source Input with a matching character encoding hint in Stream Info
  When Library Caller converts the Source Input
  Then the Conversion Result contains the accurately decoded Unicode text

@CC-10 @D15
Scenario: Convert a text-configuration file by extension
  Given a YAML or TOML Source Input identified by its file extension in Stream Info
  When Library Caller converts the Source Input
  Then the Plain Text Converter handles the Source Input and returns its normalized text

@CC-10 @D15 @D18
Scenario: Convert an untyped text input matched via an explicit character encoding hint
  Given a byte Source Input with no extension or media type hint and an explicit UTF-8 character encoding hint
  When Library Caller converts the Source Input
  Then the Plain Text Converter handles the Source Input and returns its normalized text

@CC-10 @D10 @D15
Scenario: Preserve literal inline data URIs in Plain Text and Markdown inputs
  Given a Markdown Source Input containing a literal inline image data URI
  When Library Caller converts the Source Input without data-URI preservation enabled
  Then the Conversion Result preserves the literal inline data URI untouched

@CC-10 @D15 @D18
Scenario: Preserve late non-ASCII UTF-8 characters after a long ASCII prefix
  Given a UTF-8 JSON Source Input whose non-ASCII characters appear after more than eight kilobytes of ASCII text
  When Library Caller converts the Source Input
  Then the Conversion Result preserves all Unicode characters without replacement characters or mojibake

@CC-11 @D10 @D14
Scenario: Convert a standard CSV into a Markdown table
  Given a CSV Source Input with a header row and data rows
  When Library Caller converts the Source Input
  Then the Conversion Result contains a Markdown table with the header, separator row, and data rows

@CC-11 @D14
Scenario: Pad ragged CSV rows to the widest row without dropping columns
  Given a CSV Source Input where a later row has more columns than the header row
  When Library Caller converts the Source Input
  Then the Conversion Result pads shorter rows with empty cells to match the widest row and preserves all columns

@CC-11 @D14
Scenario: Escape pipe characters and embedded newlines inside CSV cells
  Given a CSV Source Input containing a quoted cell with a pipe character and an embedded newline
  When Library Caller converts the Source Input
  Then the Conversion Result escapes the pipe and replaces the embedded newline so every row remains a valid Markdown table row

@CC-11 @D14 @D18
Scenario: Decode a CP932-labeled CSV on runtimes supporting Shift_JIS
  Given a Shift_JIS encoded CSV Source Input carrying a CP932 character encoding hint in Stream Info on a host runtime with Shift_JIS support
  When Library Caller converts the Source Input
  Then the engine normalizes the CP932 alias to its WHATWG equivalent and renders the decoded Unicode Markdown table

@CC-12 @D10 @D16
Scenario: Convert a Jupyter Notebook with metadata title and kernel language
  Given a Jupyter Notebook Source Input containing notebook title metadata, a non-Python kernel language, markdown cells, code cells with execution outputs, and raw cells
  When Library Caller converts the Source Input
  Then the Conversion Result sets its title from notebook metadata, fences code cells with the kernel language, fences raw cells plainly, and omits raw execution outputs

@CC-12 @D16
Scenario: Convert a UTF-8 BOM Jupyter Notebook with string cell source and heading title fallback
  Given a Jupyter Notebook Source Input prefixed with a UTF-8 byte order mark, with no metadata title, a markdown cell starting with a level-1 heading, and a code cell whose source is a single string without kernel language metadata
  When Library Caller converts the Source Input
  Then the Conversion Result resolves its title from the level-1 heading and fences the code cell as Python

@CC-12 @D16 @D19
Scenario: Detect a Jupyter Notebook submitted with a generic JSON media type
  Given a valid Jupyter Notebook Source Input identified only as JSON in Stream Info
  When Library Caller converts the Source Input
  Then the Jupyter Notebook Converter detects and converts the notebook instead of returning raw JSON

@CC-13 @D10 @D17
Scenario: Convert HTML removing scripts, styles, and unsafe link schemes
  Given an HTML Source Input containing a page title, script and style blocks, a standard web link, and a javascript link
  When Library Caller converts the Source Input
  Then the Conversion Result extracts the page title, omits script and style text, preserves the web link, and keeps only the plain link text for the unsafe link

@CC-13 @D17
Scenario: Promote the first row of a headerless HTML table
  Given an HTML Source Input containing a table with no thead element
  When Library Caller converts the Source Input
  Then the Conversion Result renders a valid Markdown table using the first table row as the header

@CC-13 @D10 @D17
Scenario: Truncate inline data image URIs by default in HTML
  Given an HTML Source Input containing an image whose source is an inline base64 data URI
  When Library Caller converts the Source Input without data-URI preservation enabled
  Then the Conversion Result truncates the inline data URI payload while keeping the media-type prefix

@CC-13 @D10 @D17
Scenario: Preserve inline data image URIs when explicitly requested
  Given an HTML Source Input containing an image whose source is an inline base64 data URI
  When Library Caller converts the Source Input with data-URI preservation enabled
  Then the Conversion Result retains the full inline data URI

@CC-13 @D17
Scenario: Fall back to plain-text extraction with a warning on excessively nested HTML
  Given an HTML Source Input whose element nesting exceeds the safe conversion depth
  When Library Caller converts the Source Input
  Then the Conversion Result contains extracted plain text and includes a Conversion Warning noting the nesting fallback

@CC-14 @D10 @D17 @D19
Scenario: Convert an RSS feed into Markdown
  Given an RSS feed Source Input with channel title, description, and items containing HTML descriptions and publication dates
  When Library Caller converts the Source Input
  Then the Conversion Result extracts the channel title and renders each item's heading, publication date, and converted Markdown content

@CC-14 @D10 @D17 @D19
Scenario: Convert an Atom feed into Markdown
  Given an Atom feed Source Input with feed title, subtitle, and entries containing summaries, content, and update timestamps
  When Library Caller converts the Source Input
  Then the Conversion Result extracts the feed title and renders each entry's heading, update timestamp, and converted Markdown content

@CC-14 @D19
Scenario: Detect an RSS or Atom feed submitted as generic XML
  Given a valid RSS or Atom Source Input identified only with a generic XML extension or media type
  When Library Caller converts the Source Input
  Then the RSS Converter detects and converts the feed into Markdown

@CC-14 @D15 @D19
Scenario: Fall through generic non-feed XML to Plain Text
  Given a generic XML Source Input that is not an RSS or Atom feed
  When Library Caller converts the Source Input
  Then the Plain Text Converter handles the Source Input and returns its normalized XML text
```

## 5. Report typed failures

```gherkin
@CC-15 @D5 @D15 @I2
Scenario: Refuse unrecognized binary input with no matching converter
  Given a binary Source Input with no text extension, media type, or character encoding hint
  When Library Caller converts the Source Input
  Then conversion returns an unsupported-format Conversion Error without throwing

@CC-16 @D5 @D18 @I2
Scenario: Refuse an unrecognized character encoding hint
  Given a plain-text Source Input with an unrecognized character encoding hint in Stream Info
  When Library Caller converts the Source Input
  Then conversion returns an invalid-input Conversion Error without throwing

@CC-16 @D5 @D18 @D20 @I2
Scenario: Refuse an unrecognized character encoding parameter in a media type hint
  Given a plain-text Source Input whose media type hint contains an unrecognized charset parameter and no explicit character encoding hint
  When Library Caller converts the Source Input
  Then conversion returns an invalid-input Conversion Error without throwing

@CC-17 @D5 @D8 @I2
Scenario: Report all failed converter attempts when no matching converter succeeds
  Given a Source Input matched by two Converters that both fail with non-terminal conversion errors
  When Library Caller converts the Source Input
  Then conversion returns a conversion-failure Conversion Error listing both failed converter attempts without throwing

@CC-17 @D5 @D21 @I2
Scenario: Isolate an unexpected exception thrown inside a converter as a failed attempt
  Given a Source Input matched by a Converter that throws an unexpected exception during conversion
  When Library Caller converts the Source Input
  Then conversion catches the exception and returns a conversion-failure Conversion Error listing that Converter's attempt without throwing

@CC-17 @D5 @D19 @I2 @I5
Scenario: Refuse a malformed Jupyter Notebook without falling back to Plain Text or later guesses
  Given a Source Input declared as a Jupyter Notebook containing invalid JSON
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a conversion-failure Conversion Error without falling back to Plain Text or later guesses

@CC-17 @D5 @D19 @I2 @I5
Scenario: Refuse a malformed RSS or Atom feed declared with a feed format without falling back to Plain Text or later guesses
  Given a Source Input declared with a feed extension or feed media type containing invalid or channel-less XML
  When Library Caller converts the Source Input
  Then conversion stops dispatch immediately and returns a conversion-failure Conversion Error without falling back to Plain Text or later guesses

@CC-18 @D5 @D8 @I2 @I5
Scenario: Stop dispatch immediately on a terminal resource-limit error
  Given a higher-priority Converter that matches a Source Input and returns a terminal resource-limit Conversion Error
  And a lower-priority generic Converter that also matches the Source Input
  When Library Caller converts the Source Input
  Then conversion returns the resource-limit Conversion Error immediately without invoking the generic Converter or later guesses

@CC-18 @D5 @D8 @I2 @I5
Scenario: Stop dispatch immediately on a terminal configured-enrichment error
  Given a higher-priority Converter that matches a Source Input and returns a terminal configured-enrichment Conversion Error
  And a lower-priority generic Converter that also matches the Source Input
  When Library Caller converts the Source Input
  Then conversion returns the configured-enrichment Conversion Error immediately without invoking the generic Converter or later guesses

@CC-18 @D5 @D8 @I2 @I5
Scenario: Stop dispatch immediately on a terminal invalid-input error
  Given a higher-priority Converter that matches a Source Input and returns a terminal invalid-input Conversion Error
  And a lower-priority Converter that also matches the Source Input
  When Library Caller converts the Source Input
  Then conversion returns the invalid-input Conversion Error immediately without invoking the lower-priority Converter or later guesses
```
