import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import { htmlToMarkdown } from './html.ts';
import type { ConversionResult, ConversionWarning, Converter, ConverterFailure, ConverterInput } from './nouns.ts';
import { baseMediaType, decodeBytes } from './plain-text.ts';
import {
  collectNamespaces,
  elementText,
  findChild,
  findChildren,
  localTagName,
  parseXml,
  type XmlElement,
} from './xml.ts';
import { openGuardedZip, type ZipGuardError } from './zip-guard.ts';

const EPUB_EXTENSIONS: readonly string[] = ['.epub'];
const EPUB_MEDIA_TYPES: readonly string[] = ['application/epub', 'application/epub+zip', 'application/x-epub+zip'];
const DUBLIN_CORE_NS = 'http://purl.org/dc/elements/1.1/';

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const matchesEpubHint = (input: ConverterInput): boolean => {
  const ext = input.streamInfo.extension;
  if (ext !== undefined && EPUB_EXTENSIONS.includes(normalizeExtension(ext))) {
    return true;
  }
  const mediaType = baseMediaType(input.streamInfo.mediaType);
  return mediaType !== undefined && EPUB_MEDIA_TYPES.includes(mediaType);
};

const mapZipError = (error: ZipGuardError): ConverterFailure => {
  if (error.kind === 'resource_limit_exceeded') {
    return { kind: 'resource_limit_exceeded', message: error.message };
  }
  return { kind: 'conversion_failed', message: `invalid EPUB: ${error.message}`, stopFallback: true };
};

const epubInvalid = (reason: string): ConverterFailure => ({
  kind: 'conversion_failed',
  message: `invalid EPUB: ${reason}`,
  stopFallback: true,
});

const stripBom = (text: string): string => (text.startsWith('\ufeff') ? text.slice(1) : text);

const extractXmlEncoding = (bytes: Uint8Array): string | undefined => {
  const prefix = new TextDecoder('iso-8859-1').decode(bytes.subarray(0, 256));
  const match = /<\?xml[^>]+encoding\s*=\s*["']([^"']+)["']/i.exec(prefix);
  return match?.[1]?.trim();
};

const decodeXmlOrHtmlBytes = (bytes: Uint8Array): Result<string, ConverterFailure> => {
  const declared = extractXmlEncoding(bytes);
  const decoded = decodeBytes(bytes, declared);
  if (!decoded.ok) {
    // Fall back to UTF-8 if an XML declaration carries an obscure encoding label
    return ok(stripBom(new TextDecoder('utf-8', { fatal: false }).decode(bytes)));
  }
  return ok(stripBom(decoded.value));
};

const normalizePosixPath = (rawPath: string): string | undefined => {
  const stripped = rawPath.replace(/^\/+/, '');
  const segments = stripped.split('/');
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (resolved.length === 0) return undefined;
      resolved.pop();
    } else {
      resolved.push(segment);
    }
  }
  return resolved.join('/');
};

const stripUriSuffix = (href: string): string => (href.split('#')[0] ?? '').split('?')[0] ?? '';

const resolveRelativePath = (baseDir: string, pathPart: string): string | undefined => {
  if (pathPart === '') return undefined;
  const combined = baseDir === '' || pathPart.startsWith('/') ? pathPart : `${baseDir}/${pathPart}`;
  return normalizePosixPath(combined);
};

const tryDecodeUriComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

type EpubMetadata = {
  readonly title?: string;
  readonly authors: readonly string[];
  readonly language?: string;
  readonly publisher?: string;
  readonly date?: string;
  readonly description?: string;
  readonly identifier?: string;
};

const extractMetadata = (packageRoot: XmlElement): EpubMetadata => {
  const pkgNs = collectNamespaces(packageRoot, new Map());
  const metadataEl = findChild(packageRoot, 'metadata');
  if (metadataEl === undefined) return { authors: [] };

  const metaNs = collectNamespaces(metadataEl, pkgNs);
  let title: string | undefined;
  const authors: string[] = [];
  let language: string | undefined;
  let publisher: string | undefined;
  let date: string | undefined;
  let description: string | undefined;
  let identifier: string | undefined;

  for (const child of metadataEl.children) {
    if (child.kind !== 'element') continue;
    const el = child.element;
    const elNs = collectNamespaces(el, metaNs);
    const colonIdx = el.tag.indexOf(':');
    const prefix = colonIdx === -1 ? '' : el.tag.slice(0, colonIdx);
    const resolvedUri = elNs.get(prefix);
    const isDc = resolvedUri === DUBLIN_CORE_NS || (resolvedUri === undefined && prefix.toLowerCase() === 'dc');
    if (!isDc) continue;

    const local = localTagName(el.tag);
    const text = elementText(el).replace(/\s+/g, ' ').trim();
    if (text === '') continue;

    switch (local) {
      case 'title':
        if (title === undefined) title = text;
        break;
      case 'creator':
        authors.push(text);
        break;
      case 'language':
        if (language === undefined) language = text;
        break;
      case 'publisher':
        if (publisher === undefined) publisher = text;
        break;
      case 'date':
        if (date === undefined) date = text;
        break;
      case 'description':
        if (description === undefined) description = text;
        break;
      case 'identifier':
        if (identifier === undefined) identifier = text;
        break;
      default:
        break;
    }
  }

  return {
    ...(title !== undefined ? { title } : {}),
    authors,
    ...(language !== undefined ? { language } : {}),
    ...(publisher !== undefined ? { publisher } : {}),
    ...(date !== undefined ? { date } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(identifier !== undefined ? { identifier } : {}),
  };
};

const formatMetadataHeader = (metadata: EpubMetadata): string => {
  const lines: string[] = [];
  if (metadata.title !== undefined) lines.push(`**Title:** ${metadata.title}`);
  if (metadata.authors.length > 0) lines.push(`**Authors:** ${metadata.authors.join(', ')}`);
  if (metadata.language !== undefined) lines.push(`**Language:** ${metadata.language}`);
  if (metadata.publisher !== undefined) lines.push(`**Publisher:** ${metadata.publisher}`);
  if (metadata.date !== undefined) lines.push(`**Date:** ${metadata.date}`);
  if (metadata.description !== undefined) lines.push(`**Description:** ${metadata.description}`);
  if (metadata.identifier !== undefined) lines.push(`**Identifier:** ${metadata.identifier}`);
  return lines.join('\n');
};

/** Built-in pure universal EPUB converter (OD-1..OD-5, OD-17, OD-18, D1, D10, D19, D23, D24, I1). */
export const epubConverter: Converter = {
  name: ConverterName('EPUB'),
  priority: 'specific',
  extensions: EPUB_EXTENSIONS,
  mediaTypes: EPUB_MEDIA_TYPES,
  match: matchesEpubHint,
  convert: async (input: ConverterInput): Promise<Result<ConversionResult, ConverterFailure>> => {
    const opened = openGuardedZip(input.bytes, input.options.archiveLimits);
    if (!opened.ok) {
      return err(mapZipError(opened.error));
    }
    const archive = opened.value;

    const containerRead = archive.readEntryCaseInsensitive('META-INF/container.xml');
    if (!containerRead.ok) {
      return err(mapZipError(containerRead.error));
    }
    if (containerRead.value === undefined) {
      return err(epubInvalid('missing META-INF/container.xml'));
    }

    const containerText = decodeXmlOrHtmlBytes(containerRead.value);
    if (!containerText.ok) return containerText;
    const containerXml = parseXml(containerText.value);
    if (!containerXml.ok) {
      return err(epubInvalid('malformed META-INF/container.xml'));
    }

    const rootfiles = findChild(containerXml.value, 'rootfiles');
    const rootfile = rootfiles !== undefined ? findChild(rootfiles, 'rootfile') : undefined;
    const fullPathRaw = rootfile?.attrs.get('full-path')?.trim();
    if (fullPathRaw === undefined || fullPathRaw === '') {
      return err(epubInvalid('missing rootfile full-path in META-INF/container.xml'));
    }

    const opfPath = normalizePosixPath(fullPathRaw);
    if (opfPath === undefined || opfPath === '') {
      return err(epubInvalid('invalid OPF path in META-INF/container.xml'));
    }

    const opfRead = archive.readEntryCaseInsensitive(opfPath);
    if (!opfRead.ok) {
      return err(mapZipError(opfRead.error));
    }
    if (opfRead.value === undefined) {
      return err(epubInvalid(`missing OPF package "${opfPath}"`));
    }

    const opfText = decodeXmlOrHtmlBytes(opfRead.value);
    if (!opfText.ok) return opfText;
    const opfXml = parseXml(opfText.value);
    if (!opfXml.ok) {
      return err(epubInvalid('malformed OPF package XML'));
    }

    const packageRoot = opfXml.value;
    const metadata = extractMetadata(packageRoot);
    const metadataBlock = formatMetadataHeader(metadata);

    const manifestEl = findChild(packageRoot, 'manifest');
    const manifest = new Map<string, string>();
    if (manifestEl !== undefined) {
      for (const item of findChildren(manifestEl, 'item')) {
        const id = item.attrs.get('id')?.trim();
        const href = item.attrs.get('href')?.trim();
        if (id !== undefined && id !== '' && href !== undefined && href !== '') {
          manifest.set(id, href);
        }
      }
    }

    const opfSlash = opfPath.lastIndexOf('/');
    const opfDir = opfSlash === -1 ? '' : opfPath.slice(0, opfSlash);

    const sections: string[] = [];
    if (metadataBlock !== '') {
      sections.push(metadataBlock);
    }
    const warnings: ConversionWarning[] = [];

    const spineEl = findChild(packageRoot, 'spine');
    if (spineEl !== undefined) {
      for (const itemref of findChildren(spineEl, 'itemref')) {
        const idref = itemref.attrs.get('idref')?.trim();
        if (idref === undefined || idref === '') continue;
        const href = manifest.get(idref);
        if (href === undefined) continue;

        const rawHref = stripUriSuffix(href);
        const decodedPath = resolveRelativePath(opfDir, tryDecodeUriComponent(rawHref));
        const rawPath = resolveRelativePath(opfDir, rawHref);

        const targetPath =
          decodedPath !== undefined && archive.entries.has(decodedPath)
            ? decodedPath
            : rawPath !== undefined && archive.entries.has(rawPath)
              ? rawPath
              : undefined;
        if (targetPath === undefined) continue;

        const chapterRead = archive.readEntry(targetPath);
        if (!chapterRead.ok) {
          return err(mapZipError(chapterRead.error));
        }

        const chapterText = decodeXmlOrHtmlBytes(chapterRead.value);
        if (!chapterText.ok) return chapterText;

        const converted = htmlToMarkdown(chapterText.value, input.options);
        warnings.push(...converted.warnings);
        const trimmed = converted.markdown.trim();
        if (trimmed !== '') {
          sections.push(trimmed);
        }
      }
    }

    return ok({
      markdown: sections.join('\n\n'),
      ...(metadata.title !== undefined ? { title: metadata.title } : {}),
      warnings,
    });
  },
};
