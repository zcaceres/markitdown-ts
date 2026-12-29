import { describe, expect, it } from 'vitest';
import { htmlConverter, htmlToMarkdown } from './html.ts';
import type { ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { convert } from './verbs.ts';

const encoder = new TextEncoder();

const registry = (): ConverterRegistry => ({
  converters: [htmlConverter, plainTextConverter],
});

describe('htmlConverter (CC-13, D10, D17, D18)', () => {
  it('extracts title, omits script and style blocks, preserves safe links, and strips unsafe link schemes (CC-13, D17)', async () => {
    const html = [
      '<html>',
      '<head><title>Sample Page</title><style>body{color:red}</style><script>alert(1)</script></head>',
      '<body>',
      '<h1>Welcome</h1>',
      '<p>Visit <a href="https://example.com" title="Ex">Example</a>, <a href="/docs">Docs</a>, ',
      '<a href="javascript:alert(1)">Click here</a>, or <a href="data:text/html,hi">Data Link</a>.</p>',
      '</body>',
      '</html>',
    ].join('');

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(html),
      streamInfo: { extension: '.html' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Sample Page',
        markdown: '# Welcome\n\nVisit [Example](https://example.com "Ex"), [Docs](/docs), Click here, or Data Link.',
        warnings: [],
      },
    });
  });

  it('promotes the first row of a headerless HTML table and escapes cell pipes and newlines (CC-13, D17)', async () => {
    const html = '<table><tr><td>Name</td><td>Notes</td></tr><tr><td><p>Ada</p></td><td>a|b<br>line2</td></tr></table>';

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(html),
      streamInfo: { extension: '.htm' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        markdown: '| Name | Notes |\n| --- | --- |\n| Ada | a\\|b line2 |',
        warnings: [],
      },
    });
  });

  it('truncates inline data image URIs by default and preserves them when keepDataUris is enabled (CC-13, D10, D17)', async () => {
    const html = '<p><img alt="Logo" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="></p>';

    const truncated = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(html),
      streamInfo: { mediaType: 'text/html' },
    });
    expect(truncated).toEqual({
      ok: true,
      value: {
        markdown: '![Logo](data:image/png;base64...)',
        warnings: [],
      },
    });

    const preserved = await convert(
      registry(),
      {
        kind: 'bytes',
        bytes: encoder.encode(html),
        streamInfo: { mediaType: 'text/html' },
      },
      { keepDataUris: true },
    );
    expect(preserved).toEqual({
      ok: true,
      value: {
        markdown: '![Logo](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)',
        warnings: [],
      },
    });
  });

  it('falls back to plain-text extraction with a structured warning when HTML nesting exceeds safe depth (CC-13, D17)', async () => {
    const depth = 135;
    const html = `<html><head><title>Deep Doc</title><script>ignored()</script></head><body>${'<div>'.repeat(depth)}Deep &amp; safe text${'</div>'.repeat(depth)}</body></html>`;

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(html),
      streamInfo: { extension: '.html' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Deep Doc',
        markdown: 'Deep & safe text',
        warnings: [
          {
            code: 'html_nesting_fallback',
            message: 'HTML nesting exceeded safe depth (128); fell back to plain-text extraction',
          },
        ],
      },
    });
  });

  it('sanitizes whitespace-closing tags, template blocks, script-embedded tokens, and unclosed scripts or comments during deep-nesting fallback (CC-13, D17)', async () => {
    const depth = 135;
    const html = [
      '<!-- <title>Commented Title</title> -->',
      '<script>var s = "<title>Script Title</title><!--";</script >',
      '<title>Deep Title</title >',
      '<style>body{color:red}</style >',
      '<template>LEAK_TPL</template>',
      '<div>'.repeat(depth),
      'Visible text',
      '</div>'.repeat(depth),
      '<script>LEAK_UNCLOSED',
      '<!-- secret comment',
    ].join('');

    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode(html),
      streamInfo: { extension: '.html' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Deep Title',
        markdown: 'Visible text',
        warnings: [
          {
            code: 'html_nesting_fallback',
            message: 'HTML nesting exceeded safe depth (128); fell back to plain-text extraction',
          },
        ],
      },
    });
  });

  it('extracts title without leaking title text into Markdown when <title> appears outside <head> or inside <body> (CC-13, D17)', async () => {
    const bodyless = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<title>My Page</title><p>Hello</p>'),
      streamInfo: { extension: '.html' },
    });
    expect(bodyless).toEqual({
      ok: true,
      value: {
        title: 'My Page',
        markdown: 'Hello',
        warnings: [],
      },
    });

    const inBody = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<html><body><title>My Page</title><p>Hello</p></body></html>'),
      streamInfo: { extension: '.html' },
    });
    expect(inBody).toEqual({
      ok: true,
      value: {
        title: 'My Page',
        markdown: 'Hello',
        warnings: [],
      },
    });
  });

  it('converts lists, blockquotes, code blocks, inline formatting, and entities cleanly via htmlToMarkdown (CC-13, D17)', () => {
    const html = [
      '<h2>Features</h2>',
      '<ul><li><strong>Bold</strong> and <em>italic</em></li><li><code>const x = 1;</code></li></ul>',
      '<ol start="3"><li>Third</li><li>Fourth</li></ol>',
      '<blockquote><p>Quoted &mdash; text</p></blockquote>',
      '<pre><code class="language-ts">const y = 2;\n</code></pre>',
    ].join('');

    const output = htmlToMarkdown(html);

    expect(output.warnings).toEqual([]);
    expect(output.markdown).toContain('## Features');
    expect(output.markdown).toContain('* **Bold** and *italic*');
    expect(output.markdown).toContain('* `const x = 1;`');
    expect(output.markdown).toContain('3. Third');
    expect(output.markdown).toContain('4. Fourth');
    expect(output.markdown).toContain('> Quoted — text');
    expect(output.markdown).toContain('```ts\nconst y = 2;\n```');
  });

  it('returns invalid_input when HTML carries an unrecognized character encoding hint (CC-16, D18)', async () => {
    const result = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<p>Hello</p>'),
      streamInfo: { extension: '.html', charset: 'not-a-real-charset' },
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'invalid_input',
        message: 'unrecognized character encoding "not-a-real-charset"',
      },
    });
  });

  it('does not misclassify unrelated HTML/XHTML-prefixed media types such as application/xhtml-voice+xml or text/html-sandboxed (CC-13)', async () => {
    const xhtmlVoice = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<vxml><form><block>Hello</block></form></vxml>'),
      streamInfo: { mediaType: 'application/xhtml-voice+xml' },
    });
    expect(xhtmlVoice).toEqual({
      ok: false,
      error: {
        kind: 'unsupported_format',
        message: 'no converter matched the source input',
      },
    });

    const sandboxed = await convert(registry(), {
      kind: 'bytes',
      bytes: encoder.encode('<p>Hi</p>'),
      streamInfo: { mediaType: 'text/html-sandboxed' },
    });
    expect(sandboxed).toEqual({
      ok: true,
      value: {
        markdown: '<p>Hi</p>',
        warnings: [],
      },
    });
  });

  it('preserves non-empty <u> underline tags while passing whitespace-only underlines through unwrapped (OD-6, D24)', () => {
    const output = htmlToMarkdown('<p>See <u>important</u> and<u> spaced </u>text, plus empty<u>   </u>underline.</p>');

    expect(output).toEqual({
      markdown: 'See <u>important</u> and <u>spaced</u> text, plus empty underline.',
      warnings: [],
    });
  });
});
