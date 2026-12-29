import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import { htmlToMarkdown } from './html.ts';
import type { ConversionOptions, ConversionWarning, Converter, ConverterInput } from './nouns.ts';
import { baseMediaType, decodeBytes } from './plain-text.ts';
import {
  collectNamespaces,
  elementText,
  findChild,
  findChildByNamespace,
  findChildren,
  localTagName,
  parseXml,
  type XmlElement,
  type XmlNode,
} from './xml.ts';

const PRECISE_EXTENSIONS: readonly string[] = ['.rss', '.atom'];
const PRECISE_MEDIA_TYPES: readonly string[] = ['application/rss+xml', 'application/atom+xml'];
const PRECISE_MATCH_MEDIA_TYPES: readonly string[] = [
  'application/rss',
  'application/rss+xml',
  'application/atom',
  'application/atom+xml',
];
const GENERIC_XML_EXTENSIONS: readonly string[] = ['.xml'];
const GENERIC_XML_MEDIA_TYPES: readonly string[] = ['application/xml', 'text/xml'];

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const isPreciseFeedHint = (input: ConverterInput): boolean => {
  const extension = input.streamInfo.extension;
  if (extension !== undefined && PRECISE_EXTENSIONS.includes(normalizeExtension(extension))) {
    return true;
  }

  const mediaType = baseMediaType(input.streamInfo.mediaType);
  if (mediaType !== undefined && PRECISE_MATCH_MEDIA_TYPES.includes(mediaType)) {
    return true;
  }

  return false;
};

const isGenericXmlHint = (input: ConverterInput): boolean => {
  const extension = input.streamInfo.extension;
  if (extension !== undefined && GENERIC_XML_EXTENSIONS.includes(normalizeExtension(extension))) {
    return true;
  }

  const mediaType = baseMediaType(input.streamInfo.mediaType);
  if (mediaType !== undefined && GENERIC_XML_MEDIA_TYPES.includes(mediaType)) {
    return true;
  }

  return false;
};

const VOID_HTML_TAGS = new Set([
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

const escapeHtmlText = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const escapeHtmlAttr = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const serializeXmlNodeAsHtml = (node: XmlNode): string => {
  if (node.kind === 'text') return escapeHtmlText(node.text);

  const el = node.element;
  const tag = localTagName(el.tag);
  let attrs = '';
  for (const [key, value] of el.attrs) {
    const lowerKey = key.toLowerCase();
    if (lowerKey === 'xmlns' || lowerKey.startsWith('xmlns:')) continue;
    attrs += ` ${lowerKey}="${escapeHtmlAttr(value)}"`;
  }

  if (VOID_HTML_TAGS.has(tag)) {
    return `<${tag}${attrs}>`;
  }
  const inner = el.children.map(serializeXmlNodeAsHtml).join('');
  return `<${tag}${attrs}>${inner}</${tag}>`;
};

const RSS_CONTENT_NS = 'http://purl.org/rss/1.0/modules/content/';
const DUBLIN_CORE_NS = 'http://purl.org/dc/elements/1.1/';

const elementHtml = (element: XmlElement): string | undefined => {
  const isXhtml =
    (element.attrs.get('type') ?? '').trim().toLowerCase() === 'xhtml' ||
    element.children.some((node) => node.kind === 'element');

  if (isXhtml) {
    const serialized = element.children.map(serializeXmlNodeAsHtml).join('').trim();
    return serialized === '' ? undefined : serialized;
  }

  const text = elementText(element);
  return text === '' ? undefined : text;
};

const childText = (parent: XmlElement, name: string): string | undefined => {
  const child = findChild(parent, name);
  if (child === undefined) return undefined;
  const text = elementText(child);
  return text === '' ? undefined : text;
};

const childHtml = (parent: XmlElement, name: string): string | undefined => {
  const child = findChild(parent, name);
  return child === undefined ? undefined : elementHtml(child);
};

const isAtomFeedElement = (root: XmlElement, precise: boolean): boolean => {
  if (localTagName(root.tag) !== 'feed') return false;
  if (precise) return true;
  const colonIdx = root.tag.indexOf(':');
  if (colonIdx !== 0) {
    const xmlnsAttr = colonIdx === -1 ? 'xmlns' : `xmlns:${root.tag.slice(0, colonIdx)}`;
    const xmlns = root.attrs.get(xmlnsAttr) ?? '';
    if (xmlns.toLowerCase().includes('atom')) {
      return true;
    }
  }
  return findChild(root, 'entry') !== undefined;
};

const isRssFeedElement = (root: XmlElement, precise: boolean): boolean => {
  if (localTagName(root.tag) !== 'rss') return false;
  if (precise) return true;
  return findChild(root, 'channel') !== undefined;
};

const looksLikeFeedXml = (input: ConverterInput): boolean => {
  const decoded = decodeBytes(input.bytes, input.streamInfo.charset);
  if (!decoded.ok) return false;
  const text = decoded.value.startsWith('\ufeff') ? decoded.value.slice(1) : decoded.value;
  if (!text.includes('<rss') && !text.includes('<feed') && !text.includes(':rss') && !text.includes(':feed')) {
    return false;
  }
  const parsed = parseXml(text);
  if (!parsed.ok) return false;
  return isRssFeedElement(parsed.value, false) || isAtomFeedElement(parsed.value, false);
};

const matchesRss = (input: ConverterInput): boolean => {
  if (isPreciseFeedHint(input)) return true;
  if (!isGenericXmlHint(input)) return false;
  return looksLikeFeedXml(input);
};

const renderHtmlFragment = (
  raw: string,
  options: ConversionOptions,
  warnings: ConversionWarning[],
): string | undefined => {
  const converted = htmlToMarkdown(raw, options);
  warnings.push(...converted.warnings);
  return converted.markdown === '' ? undefined : converted.markdown;
};

const formatFeedBlock = (headerLines: readonly string[], bodyParts: readonly string[]): string => {
  const lines = [...headerLines];
  const firstBody = bodyParts[0];
  if (firstBody !== undefined) {
    lines.push(firstBody);
  }
  const firstSection = lines.join('\n');
  const restBody = bodyParts.slice(1);
  if (restBody.length === 0) return firstSection;
  return firstSection === '' ? restBody.join('\n\n') : `${firstSection}\n\n${restBody.join('\n\n')}`;
};

const renderRssFeed = (
  root: XmlElement,
  options: ConversionOptions,
): Result<
  { readonly markdown: string; readonly title?: string; readonly warnings: readonly ConversionWarning[] },
  string
> => {
  const channel = findChild(root, 'channel');
  if (channel === undefined) {
    return err('missing channel element in RSS feed');
  }

  const warnings: ConversionWarning[] = [];
  const channelTitle = childText(channel, 'title');
  const channelDescRaw = childHtml(channel, 'description');
  const channelDesc = channelDescRaw !== undefined ? renderHtmlFragment(channelDescRaw, options, warnings) : undefined;

  const blocks: string[] = [];
  const headerLines: string[] = [];
  if (channelTitle !== undefined) headerLines.push(`# ${channelTitle}`);
  if (channelDesc !== undefined) headerLines.push(channelDesc);
  if (headerLines.length > 0) blocks.push(headerLines.join('\n'));

  const rootNamespaces = collectNamespaces(root, new Map());
  const channelNamespaces = collectNamespaces(channel, rootNamespaces);

  for (const item of findChildren(channel, 'item')) {
    const itemNamespaces = collectNamespaces(item, channelNamespaces);
    const itemTitle = childText(item, 'title');
    const dcDateEl = findChildByNamespace(item, itemNamespaces, DUBLIN_CORE_NS, 'date', 'dc:date');
    const dcDate = dcDateEl !== undefined ? elementText(dcDateEl) : '';
    const pubDate = childText(item, 'pubDate') ?? (dcDate !== '' ? dcDate : undefined);
    const descRaw = childHtml(item, 'description');
    const contentEl = findChildByNamespace(item, itemNamespaces, RSS_CONTENT_NS, 'encoded', 'content:encoded');
    const contentRaw = contentEl !== undefined ? elementHtml(contentEl) : undefined;

    const itemHeader: string[] = [];
    if (itemTitle !== undefined) itemHeader.push(`## ${itemTitle}`);
    if (pubDate !== undefined) itemHeader.push(`Published on: ${pubDate}`);

    const bodyParts: string[] = [];
    if (descRaw !== undefined) {
      const rendered = renderHtmlFragment(descRaw, options, warnings);
      if (rendered !== undefined) bodyParts.push(rendered);
    }
    if (contentRaw !== undefined) {
      const rendered = renderHtmlFragment(contentRaw, options, warnings);
      if (rendered !== undefined) bodyParts.push(rendered);
    }

    const block = formatFeedBlock(itemHeader, bodyParts);
    if (block !== '') blocks.push(block);
  }

  return ok({
    markdown: blocks.join('\n\n'),
    ...(channelTitle !== undefined ? { title: channelTitle } : {}),
    warnings,
  });
};

const renderAtomFeed = (
  root: XmlElement,
  options: ConversionOptions,
): { readonly markdown: string; readonly title?: string; readonly warnings: readonly ConversionWarning[] } => {
  const warnings: ConversionWarning[] = [];
  const feedTitle = childText(root, 'title');
  const subtitleRaw = childHtml(root, 'subtitle');
  const subtitle = subtitleRaw !== undefined ? renderHtmlFragment(subtitleRaw, options, warnings) : undefined;

  const blocks: string[] = [];
  const headerLines: string[] = [];
  if (feedTitle !== undefined) headerLines.push(`# ${feedTitle}`);
  if (subtitle !== undefined) headerLines.push(subtitle);
  if (headerLines.length > 0) blocks.push(headerLines.join('\n'));

  for (const entry of findChildren(root, 'entry')) {
    const entryTitle = childText(entry, 'title');
    const updated = childText(entry, 'updated') ?? childText(entry, 'published');
    const summaryRaw = childHtml(entry, 'summary');
    const contentRaw = childHtml(entry, 'content');

    const entryHeader: string[] = [];
    if (entryTitle !== undefined) entryHeader.push(`## ${entryTitle}`);
    if (updated !== undefined) entryHeader.push(`Updated on: ${updated}`);

    const bodyParts: string[] = [];
    if (summaryRaw !== undefined) {
      const rendered = renderHtmlFragment(summaryRaw, options, warnings);
      if (rendered !== undefined) bodyParts.push(rendered);
    }
    if (contentRaw !== undefined) {
      const rendered = renderHtmlFragment(contentRaw, options, warnings);
      if (rendered !== undefined) bodyParts.push(rendered);
    }

    const block = formatFeedBlock(entryHeader, bodyParts);
    if (block !== '') blocks.push(block);
  }

  return {
    markdown: blocks.join('\n\n'),
    ...(feedTitle !== undefined ? { title: feedTitle } : {}),
    warnings,
  };
};

/** Built-in RSS and Atom feed converter (CC-14, CC-17, D1, D10, D17, D18, D19, I1, I5). */
export const rssConverter: Converter = {
  name: ConverterName('RSS'),
  priority: 'specific',
  extensions: PRECISE_EXTENSIONS,
  mediaTypes: PRECISE_MEDIA_TYPES,
  match: matchesRss,
  convert: async (input) => {
    const precise = isPreciseFeedHint(input);
    const fail = (detail: string) =>
      err({
        kind: 'conversion_failed' as const,
        message: `invalid RSS/Atom feed: ${detail}`,
        ...(precise ? { stopFallback: true as const } : {}),
      });

    const decoded = decodeBytes(input.bytes, input.streamInfo.charset);
    if (!decoded.ok) return decoded;

    const text = decoded.value.startsWith('\ufeff') ? decoded.value.slice(1) : decoded.value;
    const parsed = parseXml(text);
    if (!parsed.ok) {
      return fail(parsed.error);
    }

    const root = parsed.value;
    const rootName = localTagName(root.tag);
    if (rootName === 'rss') {
      const rendered = renderRssFeed(root, input.options);
      if (!rendered.ok) return fail(rendered.error);
      return ok(rendered.value);
    }
    if (rootName === 'feed') {
      return ok(renderAtomFeed(root, input.options));
    }

    return fail('expected rss or feed root element');
  },
};
