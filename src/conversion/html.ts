import { ConverterName, ok } from '../shared/types.ts';
import type { ConversionOptions, ConversionResult, Converter, ConverterInput } from './nouns.ts';
import { baseMediaType, decodeBytes } from './plain-text.ts';

export const MAX_HTML_NESTING_DEPTH = 128;

const HTML_EXTENSIONS: readonly string[] = ['.html', '.htm'];
const HTML_MEDIA_TYPES: readonly string[] = ['text/html', 'application/xhtml+xml'];

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'noscript', 'title', 'textarea']);
const SKIP_ELEMENTS = new Set(['script', 'style', 'noscript', 'template', 'head']);
const SAFE_LINK_SCHEMES = new Set(['http', 'https', 'file']);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  laquo: '«',
  raquo: '»',
  times: '×',
  divide: '÷',
  plusmn: '±',
  deg: '°',
  sect: '§',
  para: '¶',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
};

type TextNode = {
  readonly kind: 'text';
  readonly text: string;
};

type ElementNode = {
  readonly kind: 'element';
  readonly tag: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: HtmlNode[];
};

type HtmlNode = TextNode | ElementNode;

/** Decode standard HTML named and numeric character references. */
export const decodeHtmlEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16);
      if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return match;
        }
      }
      return match;
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10);
      if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return match;
        }
      }
      return match;
    }
    const named = NAMED_ENTITIES[entity] ?? NAMED_ENTITIES[entity.toLowerCase()];
    return named ?? match;
  });

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const matchesHtml = (input: ConverterInput): boolean => {
  const extension = input.streamInfo.extension;
  if (extension !== undefined && HTML_EXTENSIONS.includes(normalizeExtension(extension))) {
    return true;
  }

  const mediaType = baseMediaType(input.streamInfo.mediaType);
  if (mediaType !== undefined && HTML_MEDIA_TYPES.includes(mediaType)) {
    return true;
  }

  return false;
};

const isAsciiWhitespace = (ch: string | undefined): boolean =>
  ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

const isTagNameChar = (ch: string | undefined): boolean => ch !== undefined && /[a-zA-Z0-9:-]/.test(ch);

const parseAttributes = (
  source: string,
  start: number,
): { readonly attrs: Map<string, string>; readonly end: number; readonly selfClosing: boolean } => {
  const attrs = new Map<string, string>();
  let pos = start;
  let selfClosing = false;

  while (pos < source.length) {
    while (pos < source.length && isAsciiWhitespace(source[pos])) pos++;
    if (pos >= source.length) break;

    const ch = source[pos];
    if (ch === '>') {
      pos++;
      break;
    }
    if (ch === '/' && source[pos + 1] === '>') {
      selfClosing = true;
      pos += 2;
      break;
    }

    const nameStart = pos;
    while (
      pos < source.length &&
      !isAsciiWhitespace(source[pos]) &&
      source[pos] !== '=' &&
      source[pos] !== '>' &&
      !(source[pos] === '/' && source[pos + 1] === '>')
    ) {
      pos++;
    }
    const attrName = source.slice(nameStart, pos).toLowerCase();
    while (pos < source.length && isAsciiWhitespace(source[pos])) pos++;

    let attrValue = '';
    if (source[pos] === '=') {
      pos++;
      while (pos < source.length && isAsciiWhitespace(source[pos])) pos++;
      const quote = source[pos];
      if (quote === '"' || quote === "'") {
        pos++;
        const valStart = pos;
        const closeIdx = source.indexOf(quote, pos);
        if (closeIdx === -1) {
          attrValue = source.slice(valStart);
          pos = source.length;
        } else {
          attrValue = source.slice(valStart, closeIdx);
          pos = closeIdx + 1;
        }
      } else {
        const valStart = pos;
        while (pos < source.length && !isAsciiWhitespace(source[pos]) && source[pos] !== '>') {
          pos++;
        }
        attrValue = source.slice(valStart, pos);
      }
    }

    if (attrName !== '') {
      attrs.set(attrName, decodeHtmlEntities(attrValue));
    }
  }

  return { attrs, end: pos, selfClosing };
};

const shouldImplicitlyClose = (openTag: string, nextTag: string): boolean => {
  if (
    openTag === 'p' &&
    (nextTag === 'p' ||
      nextTag === 'div' ||
      nextTag === 'table' ||
      nextTag === 'ul' ||
      nextTag === 'ol' ||
      /^h[1-6]$/.test(nextTag))
  ) {
    return true;
  }
  if (openTag === 'li' && nextTag === 'li') return true;
  if ((openTag === 'td' || openTag === 'th') && (nextTag === 'td' || nextTag === 'th' || nextTag === 'tr')) return true;
  if (openTag === 'tr' && nextTag === 'tr') return true;
  if ((openTag === 'dt' || openTag === 'dd') && (nextTag === 'dt' || nextTag === 'dd')) return true;
  return false;
};

type ParseHtmlResult = { readonly exceededDepth: true } | { readonly exceededDepth: false; readonly root: ElementNode };

const parseHtml = (source: string): ParseHtmlResult => {
  const root: ElementNode = { kind: 'element', tag: '#document', attrs: new Map(), children: [] };
  const stack: ElementNode[] = [root];
  let pos = 0;

  const appendText = (raw: string): void => {
    if (raw === '') return;
    const current = stack[stack.length - 1];
    if (current !== undefined) {
      current.children.push({ kind: 'text', text: decodeHtmlEntities(raw) });
    }
  };

  while (pos < source.length) {
    const lt = source.indexOf('<', pos);
    if (lt === -1) {
      appendText(source.slice(pos));
      break;
    }
    if (lt > pos) {
      appendText(source.slice(pos, lt));
    }

    if (source.startsWith('<!--', lt)) {
      const endComment = source.indexOf('-->', lt + 4);
      pos = endComment === -1 ? source.length : endComment + 3;
      continue;
    }

    if (source.startsWith('<!', lt) || source.startsWith('<?', lt)) {
      const gt = source.indexOf('>', lt + 2);
      pos = gt === -1 ? source.length : gt + 1;
      continue;
    }

    if (source[lt + 1] === '/') {
      let nameEnd = lt + 2;
      while (nameEnd < source.length && isTagNameChar(source[nameEnd])) nameEnd++;
      const closeTag = source.slice(lt + 2, nameEnd).toLowerCase();
      const gt = source.indexOf('>', nameEnd);
      pos = gt === -1 ? source.length : gt + 1;

      if (closeTag !== '') {
        for (let idx = stack.length - 1; idx >= 1; idx--) {
          if (stack[idx]?.tag === closeTag) {
            stack.length = idx;
            break;
          }
        }
      }
      continue;
    }

    let nameEnd = lt + 1;
    if (!isTagNameChar(source[nameEnd])) {
      appendText('<');
      pos = lt + 1;
      continue;
    }
    while (nameEnd < source.length && isTagNameChar(source[nameEnd])) nameEnd++;
    const tagName = source.slice(lt + 1, nameEnd).toLowerCase();
    const { attrs, end, selfClosing } = parseAttributes(source, nameEnd);
    pos = end;

    while (stack.length > 1) {
      const top = stack[stack.length - 1];
      if (top !== undefined && shouldImplicitlyClose(top.tag, tagName)) {
        stack.pop();
      } else {
        break;
      }
    }

    const element: ElementNode = { kind: 'element', tag: tagName, attrs, children: [] };
    const parent = stack[stack.length - 1];
    if (parent !== undefined) {
      parent.children.push(element);
    }

    if (RAW_TEXT_ELEMENTS.has(tagName) && !selfClosing) {
      const closePattern = new RegExp(`</${tagName}\\s*>`, 'i');
      const remainder = source.slice(pos);
      const match = closePattern.exec(remainder);
      if (match === null) {
        if (tagName === 'title' || tagName === 'textarea') {
          element.children.push({ kind: 'text', text: decodeHtmlEntities(remainder) });
        }
        pos = source.length;
      } else {
        if (tagName === 'title' || tagName === 'textarea') {
          element.children.push({ kind: 'text', text: decodeHtmlEntities(remainder.slice(0, match.index)) });
        }
        pos += match.index + match[0].length;
      }
      continue;
    }

    if (!selfClosing && !VOID_ELEMENTS.has(tagName)) {
      stack.push(element);
      if (stack.length - 1 > MAX_HTML_NESTING_DEPTH) {
        return { exceededDepth: true };
      }
    }
  }

  return { exceededDepth: false, root };
};

const extractPlainTextFallback = (html: string): ConversionResult => {
  const sanitized = html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style|noscript|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
    ' ',
  );
  const titleMatch = /<title\b[^>]*>([\s\S]*?)(?:<\/title\s*>|$)/i.exec(sanitized);
  const rawTitle = titleMatch?.[1] !== undefined ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const stripped = sanitized.replace(/<title\b[^>]*>[\s\S]*?(?:<\/title\s*>|$)/gi, ' ').replace(/<[^>]+>/g, ' ');

  const text = decodeHtmlEntities(stripped)
    .replace(/[ \t\r\f]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();

  return {
    markdown: text,
    ...(rawTitle !== '' ? { title: rawTitle } : {}),
    warnings: [
      {
        code: 'html_nesting_fallback',
        message: `HTML nesting exceeded safe depth (${MAX_HTML_NESTING_DEPTH}); fell back to plain-text extraction`,
      },
    ],
  };
};

const findFirstElement = (node: ElementNode, targetTag: string): ElementNode | undefined => {
  const queue: ElementNode[] = [node];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    if (current === undefined) continue;
    if (current.tag === targetTag) return current;
    for (const child of current.children) {
      if (child.kind === 'element') queue.push(child);
    }
  }
  return undefined;
};

const extractTextContent = (node: HtmlNode): string => {
  if (node.kind === 'text') return node.text;
  if (SKIP_ELEMENTS.has(node.tag) && node.tag !== 'head') return '';
  let out = '';
  for (const child of node.children) {
    out += extractTextContent(child);
  }
  return out;
};

const isSafeLinkHref = (href: string): boolean => {
  const trimmed = href.trim();
  if (trimmed === '') return false;
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('?')
  ) {
    return true;
  }

  let sanitized = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) > 0x20) {
      sanitized += trimmed[i] ?? '';
    }
  }
  const colonIdx = sanitized.indexOf(':');
  if (colonIdx === -1) return true;

  const firstDelimiter = sanitized.search(/[/?#]/);
  if (firstDelimiter !== -1 && firstDelimiter < colonIdx) {
    return true;
  }

  const scheme = sanitized.slice(0, colonIdx).toLowerCase();
  return SAFE_LINK_SCHEMES.has(scheme);
};

const escapeTableCell = (text: string): string =>
  text
    .replace(/(?<!\\)(\\*)\|/g, (_match, backslashes: string) => `${backslashes}${backslashes}\\|`)
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();

const formatInlineWrapper = (content: string, marker: string): string => {
  if (content.trim() === '') return '';
  const leading = content.match(/^\s+/)?.[0] ?? '';
  const trailing = content.match(/\s+$/)?.[0] ?? '';
  const inner = content.trim();
  return `${leading}${marker}${inner}${marker}${trailing}`;
};

type RenderContext = {
  readonly options: ConversionOptions;
  readonly inPre: boolean;
  readonly inTableCell: boolean;
};

const renderChildren = (children: readonly HtmlNode[], ctx: RenderContext): string => {
  let out = '';
  for (const child of children) {
    out += renderNode(child, ctx);
  }
  return out;
};

const collectTableRows = (table: ElementNode): ElementNode[] => {
  const headerRows: ElementNode[] = [];
  const bodyRows: ElementNode[] = [];
  const footerRows: ElementNode[] = [];

  for (const child of table.children) {
    if (child.kind !== 'element') continue;
    if (child.tag === 'tr') {
      bodyRows.push(child);
    } else if (child.tag === 'thead') {
      for (const row of child.children) {
        if (row.kind === 'element' && row.tag === 'tr') headerRows.push(row);
      }
    } else if (child.tag === 'tbody') {
      for (const row of child.children) {
        if (row.kind === 'element' && row.tag === 'tr') bodyRows.push(row);
      }
    } else if (child.tag === 'tfoot') {
      for (const row of child.children) {
        if (row.kind === 'element' && row.tag === 'tr') footerRows.push(row);
      }
    }
  }

  return [...headerRows, ...bodyRows, ...footerRows];
};

const renderTable = (table: ElementNode, ctx: RenderContext): string => {
  const rowElements = collectTableRows(table);
  if (rowElements.length === 0) return '';

  const cellCtx: RenderContext = { ...ctx, inTableCell: true };
  const rows: string[][] = [];

  for (const rowEl of rowElements) {
    const cells: string[] = [];
    for (const child of rowEl.children) {
      if (child.kind === 'element' && (child.tag === 'th' || child.tag === 'td')) {
        cells.push(escapeTableCell(renderChildren(child.children, cellCtx)));
      }
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }

  if (rows.length === 0) return '';
  const maxCols = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (maxCols === 0) return '';

  const padRow = (row: readonly string[]): string[] => {
    const padded = [...row];
    while (padded.length < maxCols) padded.push('');
    return padded;
  };

  const header = padRow(rows[0] ?? []);
  const separator = Array.from({ length: maxCols }, () => '---');
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${separator.join(' | ')} |`,
    ...rows.slice(1).map((row) => `| ${padRow(row).join(' | ')} |`),
  ];

  return `\n\n${lines.join('\n')}\n\n`;
};

const renderList = (list: ElementNode, ctx: RenderContext): string => {
  const ordered = list.tag === 'ol';
  const startAttr = list.attrs.get('start');
  const parsedStart = startAttr !== undefined ? Number.parseInt(startAttr, 10) : 1;
  const start = Number.isNaN(parsedStart) ? 1 : parsedStart;

  const items: string[] = [];
  let index = 0;

  for (const child of list.children) {
    if (child.kind !== 'element' || child.tag !== 'li') continue;
    const raw = renderChildren(child.children, ctx).replace(/^\n+/, '').replace(/\n+$/, '');
    const prefix = ordered ? `${start + index}. ` : '* ';
    const indented = raw.replace(/\n/g, '\n  ');
    items.push(`${prefix}${indented.trimStart()}`);
    index++;
  }

  if (items.length === 0) return '';
  return `\n\n${items.join('\n')}\n\n`;
};

const extractCodeLanguage = (codeNode: ElementNode): string => {
  const className = codeNode.attrs.get('class') ?? '';
  const match = /(?:^|\s)(?:language|lang)-([a-zA-Z0-9_+-]+)/.exec(className);
  return match?.[1] ?? '';
};

const renderPre = (pre: ElementNode): string => {
  const codeChild = pre.children.find(
    (child): child is ElementNode => child.kind === 'element' && child.tag === 'code',
  );
  const language = codeChild !== undefined ? extractCodeLanguage(codeChild) : '';
  const rawText = extractTextContent(codeChild ?? pre).replace(/\r\n?/g, '\n');
  const trimmed = rawText.endsWith('\n') ? rawText.slice(0, -1) : rawText;

  let fenceLen = 3;
  for (const match of trimmed.matchAll(/`+/g)) {
    fenceLen = Math.max(fenceLen, match[0].length + 1);
  }
  const fence = '`'.repeat(fenceLen);
  return `\n\n${fence}${language}\n${trimmed}\n${fence}\n\n`;
};

const renderInlineCode = (node: ElementNode): string => {
  const text = extractTextContent(node).replace(/\r\n?/g, '\n');
  if (text === '') return '';
  let maxRun = 0;
  for (const match of text.matchAll(/`+/g)) {
    maxRun = Math.max(maxRun, match[0].length);
  }
  const fence = '`'.repeat(maxRun + 1);
  const needsPadding = text.startsWith('`') || text.endsWith('`');
  return needsPadding ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
};

const renderLink = (node: ElementNode, ctx: RenderContext): string => {
  const content = renderChildren(node.children, ctx).trim();
  if (content === '') return '';

  const href = (node.attrs.get('href') ?? '').trim();
  if (href === '' || !isSafeLinkHref(href)) {
    return content;
  }

  const title = (node.attrs.get('title') ?? '').trim();
  const titlePart = title !== '' ? ` "${title.replaceAll('"', '\\"')}"` : '';
  return `[${content}](${href}${titlePart})`;
};

const renderImage = (node: ElementNode, ctx: RenderContext): string => {
  const alt = (node.attrs.get('alt') ?? '').replace(/\r?\n/g, ' ');
  let src = (node.attrs.get('src') ?? node.attrs.get('data-src') ?? '').trim();
  if (/^data:/i.test(src) && !ctx.options.keepDataUris) {
    const commaIdx = src.indexOf(',');
    src = commaIdx === -1 ? `${src}...` : `${src.slice(0, commaIdx)}...`;
  }

  const title = (node.attrs.get('title') ?? '').trim();
  const titlePart = title !== '' ? ` "${title.replaceAll('"', '\\"')}"` : '';
  return `![${alt}](${src}${titlePart})`;
};

const renderNode = (node: HtmlNode, ctx: RenderContext): string => {
  if (node.kind === 'text') {
    if (ctx.inPre) return node.text;
    return node.text.replace(/\s+/g, ' ');
  }

  if (SKIP_ELEMENTS.has(node.tag)) return '';

  switch (node.tag) {
    case 'title':
      return '';
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const level = Number.parseInt(node.tag.slice(1), 10);
      const inner = renderChildren(node.children, ctx).trim();
      if (inner === '') return '';
      return `\n\n${'#'.repeat(level)} ${inner}\n\n`;
    }
    case 'p': {
      const inner = renderChildren(node.children, ctx).trim();
      if (inner === '') return '';
      return ctx.inTableCell ? `${inner} ` : `\n\n${inner}\n\n`;
    }
    case 'br':
      return ctx.inTableCell ? ' ' : '  \n';
    case 'hr':
      return '\n\n---\n\n';
    case 'strong':
    case 'b':
      return formatInlineWrapper(renderChildren(node.children, ctx), '**');
    case 'em':
    case 'i':
      return formatInlineWrapper(renderChildren(node.children, ctx), '*');
    case 'del':
    case 's':
    case 'strike':
      return formatInlineWrapper(renderChildren(node.children, ctx), '~~');
    case 'u': {
      const content = renderChildren(node.children, ctx);
      if (content.trim() === '') return content;
      const leading = content.match(/^\s+/)?.[0] ?? '';
      const trailing = content.match(/\s+$/)?.[0] ?? '';
      return `${leading}<u>${content.trim()}</u>${trailing}`;
    }
    case 'code':
      return ctx.inPre ? extractTextContent(node) : renderInlineCode(node);
    case 'pre':
      return renderPre(node);
    case 'blockquote': {
      const inner = renderChildren(node.children, ctx).trim();
      if (inner === '') return '';
      const quoted = inner
        .split('\n')
        .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
        .join('\n');
      return `\n\n${quoted}\n\n`;
    }
    case 'a':
      return renderLink(node, ctx);
    case 'img':
      return renderImage(node, ctx);
    case 'input':
      if ((node.attrs.get('type') ?? '').toLowerCase() === 'checkbox') {
        return node.attrs.has('checked') ? '[x] ' : '[ ] ';
      }
      return '';
    case 'ul':
    case 'ol':
      return renderList(node, ctx);
    case 'dl': {
      const inner = renderChildren(node.children, ctx).trim();
      return inner === '' ? '' : `\n\n${inner}\n\n`;
    }
    case 'dt': {
      const inner = renderChildren(node.children, ctx).trim();
      return inner === '' ? '' : `\n${inner}\n`;
    }
    case 'dd': {
      const inner = renderChildren(node.children, ctx).trim();
      return inner === '' ? '' : `:   ${inner}\n`;
    }
    case 'table':
      return renderTable(node, ctx);
    case 'div':
    case 'section':
    case 'article':
    case 'main':
    case 'header':
    case 'footer':
    case 'nav':
    case 'aside':
    case 'figure':
    case 'figcaption': {
      const inner = renderChildren(node.children, ctx).trim();
      if (inner === '') return '';
      return ctx.inTableCell ? `${inner} ` : `\n\n${inner}\n\n`;
    }
    default:
      return renderChildren(node.children, ctx);
  }
};

/** Pure HTML-to-Markdown conversion shared by htmlConverter and rssConverter (CC-13, D1, D10, D17, I1). */
export const htmlToMarkdown = (html: string, options: ConversionOptions = {}): ConversionResult => {
  const parsed = parseHtml(html);
  if (parsed.exceededDepth) {
    return extractPlainTextFallback(html);
  }

  const titleNode = findFirstElement(parsed.root, 'title');
  const titleText = titleNode !== undefined ? extractTextContent(titleNode).replace(/\s+/g, ' ').trim() : '';

  const bodyNode = findFirstElement(parsed.root, 'body');
  const contentRoot = bodyNode ?? parsed.root;

  const rawMarkdown = renderChildren(contentRoot.children, {
    options,
    inPre: false,
    inTableCell: false,
  });

  const markdown = rawMarkdown
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    markdown,
    ...(titleText !== '' ? { title: titleText } : {}),
    warnings: [],
  };
};

/** Built-in HTML converter (CC-13, D1, D10, D17, D18, I1). */
export const htmlConverter: Converter = {
  name: ConverterName('HTML'),
  priority: 'specific',
  extensions: HTML_EXTENSIONS,
  mediaTypes: HTML_MEDIA_TYPES,
  match: matchesHtml,
  convert: async (input) => {
    const decoded = decodeBytes(input.bytes, input.streamInfo.charset);
    if (!decoded.ok) return decoded;

    const text = decoded.value.startsWith('\ufeff') ? decoded.value.slice(1) : decoded.value;
    const result = htmlToMarkdown(text, input.options);
    return ok(result);
  },
};
