import { describe, expect, it } from 'vitest';
import type { ConverterRegistry } from './nouns.ts';
import { plainTextConverter } from './plain-text.ts';
import { rssConverter } from './rss.ts';
import { convert } from './verbs.ts';
import { elementText, findChild, parseXml } from './xml.ts';

const encoder = new TextEncoder();

describe('parseXml DOCTYPE handling (CC-14, OD-3, OD-6, OD-11, OD-13)', () => {
  it('skips brackets and closing angles inside quoted literals, comments, and PIs within a DOCTYPE declaration', () => {
    const cases: readonly string[] = [
      '<!DOCTYPE html [ <!ENTITY x "a]b"> ]><html><body>ok</body></html>',
      "<!DOCTYPE html [ <!ENTITY x 'a[b'> ]><html><body>ok</body></html>",
      '<!DOCTYPE html [ <!-- ] --> ]><html><body>ok</body></html>',
      '<!DOCTYPE html [ <!-- [ --> ]><html><body>ok</body></html>',
      '<!DOCTYPE html [ <?pi ] ?> ]><html><body>ok</body></html>',
      '<!DOCTYPE html SYSTEM "http://example.com/a>b.dtd"><html><body>ok</body></html>',
    ];

    for (const xml of cases) {
      const parsed = parseXml(xml);
      expect(parsed.ok, xml).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.value.tag).toBe('html');
      const body = findChild(parsed.value, 'body');
      expect(body).toBeDefined();
      if (body !== undefined) {
        expect(elementText(body)).toBe('ok');
      }
    }
  });

  it('rejects malformed XML with unterminated quotes, comments, or PIs inside a DOCTYPE declaration', () => {
    expect(parseXml('<!DOCTYPE html [ <!ENTITY x "unterminated ]><html></html>').ok).toBe(false);
    expect(parseXml('<!DOCTYPE html [ <!-- unterminated ]><html></html>').ok).toBe(false);
    expect(parseXml('<!DOCTYPE html [ <?pi unterminated ]><html></html>').ok).toBe(false);
  });

  it('converts an RSS feed whose DOCTYPE internal subset contains brackets inside quotes or comments (CC-14)', async () => {
    const rss = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE rss [ <!ENTITY x "a]b"> <!-- ] --> ]>',
      '<rss version="2.0">',
      '<channel>',
      '<title>Tech News</title>',
      '<description>Daily updates</description>',
      '</channel>',
      '</rss>',
    ].join('');

    const registry: ConverterRegistry = {
      converters: [rssConverter, plainTextConverter],
    };

    const result = await convert(registry, {
      kind: 'bytes',
      bytes: encoder.encode(rss),
      streamInfo: { extension: '.rss' },
    });

    expect(result).toEqual({
      ok: true,
      value: {
        title: 'Tech News',
        markdown: '# Tech News\nDaily updates',
        warnings: [],
      },
    });
  });
});
