import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import { htmlToMarkdown } from './html.ts';
import type { ConversionResult, Converter, ConverterFailure, ConverterInput } from './nouns.ts';
import { baseMediaType, decodeBytes } from './plain-text.ts';
import {
  collectNamespaces,
  elementTextRaw,
  findChild,
  findChildren,
  localTagName,
  parseXml,
  type XmlElement,
} from './xml.ts';
import { type GuardedZipArchive, openGuardedZip, type ZipGuardError } from './zip-guard.ts';

const PPTX_EXTENSIONS: readonly string[] = ['.pptx'];
const PPTX_MEDIA_TYPES: readonly string[] = [
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];

const OFFICE_REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SVG_BLIP_NS = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';

const CATEGORY_CHART_TAGS: ReadonlySet<string> = new Set([
  'barchart',
  'bar3dchart',
  'linechart',
  'line3dchart',
  'piechart',
  'pie3dchart',
  'doughnutchart',
  'areachart',
  'area3dchart',
  'radarchart',
  'ofpiechart',
]);

const XY_CHART_TAGS: ReadonlySet<string> = new Set(['scatterchart', 'bubblechart']);

const SHAPE_TAGS: ReadonlySet<string> = new Set(['sp', 'pic', 'graphicframe', 'grpsp', 'cxnsp']);

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const bytesToBase64 = (bytes: Uint8Array): string => {
  const len = bytes.byteLength;
  if (len === 0) return '';
  let out = '';
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const triple = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out +=
      (BASE64_ALPHABET[(triple >>> 18) & 63] ?? '') +
      (BASE64_ALPHABET[(triple >>> 12) & 63] ?? '') +
      (BASE64_ALPHABET[(triple >>> 6) & 63] ?? '') +
      (BASE64_ALPHABET[triple & 63] ?? '');
  }
  const remaining = len - i;
  if (remaining === 1) {
    const b0 = bytes[i] ?? 0;
    out += `${BASE64_ALPHABET[(b0 >>> 2) & 63] ?? ''}${BASE64_ALPHABET[(b0 << 4) & 63] ?? ''}==`;
  } else if (remaining === 2) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    out +=
      (BASE64_ALPHABET[(b0 >>> 2) & 63] ?? '') +
      (BASE64_ALPHABET[((b0 << 4) | (b1 >>> 4)) & 63] ?? '') +
      (BASE64_ALPHABET[(b1 << 2) & 63] ?? '') +
      '=';
  }
  return out;
};

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const matchesPptxHint = (input: ConverterInput): boolean => {
  const ext = input.streamInfo.extension;
  if (ext !== undefined && PPTX_EXTENSIONS.includes(normalizeExtension(ext))) {
    return true;
  }
  const mediaType = baseMediaType(input.streamInfo.mediaType);
  return mediaType !== undefined && PPTX_MEDIA_TYPES.includes(mediaType);
};

const mapZipError = (error: ZipGuardError): ConverterFailure => {
  if (error.kind === 'resource_limit_exceeded') {
    return { kind: 'resource_limit_exceeded', message: error.message };
  }
  return { kind: 'conversion_failed', message: `invalid PPTX: ${error.message}`, stopFallback: true };
};

const pptxInvalid = (reason: string): ConverterFailure => ({
  kind: 'conversion_failed',
  message: `invalid PPTX: ${reason}`,
  stopFallback: true,
});

const stripBom = (text: string): string => (text.startsWith('\ufeff') ? text.slice(1) : text);

const extractXmlEncoding = (bytes: Uint8Array): string | undefined => {
  const prefix = new TextDecoder('iso-8859-1').decode(bytes.subarray(0, 256));
  const match = /<\?xml[^>]+encoding\s*=\s*["']([^"']+)["']/i.exec(prefix);
  return match?.[1]?.trim();
};

const decodeXmlBytes = (bytes: Uint8Array): string => {
  const declared = extractXmlEncoding(bytes);
  const decoded = decodeBytes(bytes, declared);
  if (!decoded.ok) {
    return stripBom(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
  }
  return stripBom(decoded.value);
};

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const escapeChartCell = (text: string): string =>
  text
    .replace(/(?<!\\)(\\*)\|/g, (_match, backslashes: string) => `${backslashes}${backslashes}\\|`)
    .replace(/\r\n|\r|\n/g, ' ')
    .trim();

const getAttr = (element: XmlElement, localName: string): string | undefined => {
  const target = localName.toLowerCase();
  for (const [key, value] of element.attrs) {
    const colonIdx = key.indexOf(':');
    const local = (colonIdx === -1 ? key : key.slice(colonIdx + 1)).toLowerCase();
    if (local === target) return value;
  }
  return undefined;
};

const getUnprefixedAttr = (element: XmlElement, name: string): string | undefined => {
  const target = name.toLowerCase();
  for (const [key, value] of element.attrs) {
    if (!key.includes(':') && key.toLowerCase() === target) return value;
  }
  return undefined;
};

/** Resolve an OOXML relationships-namespace attribute (e.g. `r:id`, `r:embed`) without matching unprefixed `id`. */
const getRelAttr = (
  element: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  localName: string,
): string | undefined => {
  const elNs = collectNamespaces(element, namespaces);
  const target = localName.toLowerCase();
  let fallback: string | undefined;
  for (const [key, value] of element.attrs) {
    const colonIdx = key.indexOf(':');
    if (colonIdx === -1) continue;
    const prefix = key.slice(0, colonIdx);
    const local = key.slice(colonIdx + 1).toLowerCase();
    if (local !== target) continue;
    const uri = elNs.get(prefix);
    if (uri === OFFICE_REL_NS) return value;
    if (uri === undefined && prefix.toLowerCase() === 'r') {
      fallback = value;
    }
  }
  return fallback;
};

const normalizePosixPath = (rawPath: string): string | undefined => {
  const normalizedSlashes = rawPath.replaceAll('\\', '/');
  const stripped = normalizedSlashes.replace(/^\/+/, '');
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
  return resolved.length > 0 ? resolved.join('/') : undefined;
};

const relsPathFor = (partPath: string): string => {
  const slashIdx = partPath.lastIndexOf('/');
  if (slashIdx === -1) return `_rels/${partPath}.rels`;
  const dir = partPath.slice(0, slashIdx);
  const file = partPath.slice(slashIdx + 1);
  return `${dir}/_rels/${file}.rels`;
};

const tryDecodeUriComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const resolvePartTarget = (basePartPath: string, target: string): string | undefined => {
  const trimmed = target.trim();
  if (trimmed === '' || URI_SCHEME_RE.test(trimmed)) return undefined;
  const withoutQuery = (trimmed.split('#')[0] ?? '').split('?')[0] ?? '';
  if (withoutQuery === '') return undefined;
  const decoded = tryDecodeUriComponent(withoutQuery);
  if (decoded === '' || URI_SCHEME_RE.test(decoded)) return undefined;
  if (decoded.startsWith('/')) {
    return normalizePosixPath(decoded.slice(1));
  }
  const slashIdx = basePartPath.lastIndexOf('/');
  const baseDir = slashIdx === -1 ? '' : basePartPath.slice(0, slashIdx);
  const combined = baseDir === '' ? decoded : `${baseDir}/${decoded}`;
  return normalizePosixPath(combined);
};

type ParsedRelationship = {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
};

const parseRelationships = (
  archive: GuardedZipArchive,
  partPath: string,
): Result<ReadonlyMap<string, ParsedRelationship>, ConverterFailure> => {
  const relsEntry = archive.readEntryCaseInsensitive(relsPathFor(partPath));
  if (!relsEntry.ok) return err(mapZipError(relsEntry.error));
  if (relsEntry.value === undefined) return ok(new Map());

  const parsed = parseXml(decodeXmlBytes(relsEntry.value));
  if (!parsed.ok) return err(pptxInvalid(`malformed XML in ${relsPathFor(partPath)}`));

  const rels = new Map<string, ParsedRelationship>();
  for (const child of findChildren(parsed.value, 'relationship')) {
    const id = getUnprefixedAttr(child, 'Id');
    const type = getUnprefixedAttr(child, 'Type') ?? '';
    const target = getUnprefixedAttr(child, 'Target') ?? '';
    const mode = getUnprefixedAttr(child, 'TargetMode')?.trim().toLowerCase();
    if (id !== undefined && id !== '') {
      rels.set(id, { id, type, target, external: mode === 'external' });
    }
  }
  return ok(rels);
};

const inferImageMediaType = (path: string, contentTypes: ReadonlyMap<string, string>): string => {
  const normalized = path.toLowerCase();
  const override = contentTypes.get(`/${normalized}`);
  if (override !== undefined) return override;
  const dotIdx = normalized.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = normalized.slice(dotIdx + 1);
    const byExt = contentTypes.get(`.${ext}`);
    if (byExt !== undefined) return byExt;
  }
  if (normalized.endsWith('.svg')) return 'image/svg+xml';
  if (normalized.endsWith('.png')) return 'image/png';
  if (normalized.endsWith('.jpg') || normalized.endsWith('.jpeg')) return 'image/jpeg';
  if (normalized.endsWith('.gif')) return 'image/gif';
  if (normalized.endsWith('.webp')) return 'image/webp';
  if (normalized.endsWith('.bmp')) return 'image/bmp';
  if (normalized.endsWith('.tif') || normalized.endsWith('.tiff')) return 'image/tiff';
  return 'application/octet-stream';
};

const parseContentTypes = (archive: GuardedZipArchive): Result<ReadonlyMap<string, string>, ConverterFailure> => {
  const entry = archive.readEntryCaseInsensitive('[Content_Types].xml');
  if (!entry.ok) return err(mapZipError(entry.error));
  if (entry.value === undefined) return ok(new Map());

  const parsed = parseXml(decodeXmlBytes(entry.value));
  if (!parsed.ok) return ok(new Map());

  const types = new Map<string, string>();
  for (const def of findChildren(parsed.value, 'default')) {
    const ext = getUnprefixedAttr(def, 'Extension')?.trim().toLowerCase();
    const ct = getUnprefixedAttr(def, 'ContentType')?.trim();
    if (ext !== undefined && ext !== '' && ct !== undefined && ct !== '') {
      types.set(`.${ext}`, ct);
    }
  }
  for (const ov of findChildren(parsed.value, 'override')) {
    const rawPart = getUnprefixedAttr(ov, 'PartName')?.trim();
    const ct = getUnprefixedAttr(ov, 'ContentType')?.trim();
    if (rawPart !== undefined && rawPart !== '' && ct !== undefined && ct !== '') {
      const part = tryDecodeUriComponent(rawPart).toLowerCase();
      types.set(part.startsWith('/') ? part : `/${part}`, ct);
    }
  }
  return ok(types);
};

const extractParagraphText = (p: XmlElement): string => {
  let out = '';
  for (const child of p.children) {
    if (child.kind !== 'element') continue;
    const tag = localTagName(child.element.tag);
    if (tag === 'r' || tag === 'fld') {
      for (const runChild of child.element.children) {
        if (runChild.kind === 'element' && localTagName(runChild.element.tag) === 't') {
          out += elementTextRaw(runChild.element);
        }
      }
    } else if (tag === 'br') {
      out += '\n';
    } else if (tag === 'tab') {
      out += '\t';
    }
  }
  return out;
};

const extractTextBody = (txBody: XmlElement | undefined): string => {
  if (txBody === undefined) return '';
  const paragraphs = findChildren(txBody, 'p');
  if (paragraphs.length === 0) return '';
  return paragraphs.map(extractParagraphText).join('\n');
};

const getShapeOffset = (shape: XmlElement): { readonly top: number; readonly left: number } => {
  const tag = localTagName(shape.tag);
  let xfrm: XmlElement | undefined;
  if (tag === 'graphicframe') {
    xfrm = findChild(shape, 'xfrm');
  } else if (tag === 'grpsp') {
    const grpSpPr = findChild(shape, 'grpsppr');
    xfrm = grpSpPr !== undefined ? findChild(grpSpPr, 'xfrm') : undefined;
  } else {
    const spPr = findChild(shape, 'sppr');
    xfrm = spPr !== undefined ? findChild(spPr, 'xfrm') : undefined;
  }

  const off = xfrm !== undefined ? findChild(xfrm, 'off') : undefined;
  if (off === undefined) {
    return { top: Number.NEGATIVE_INFINITY, left: Number.NEGATIVE_INFINITY };
  }

  const rawY = getUnprefixedAttr(off, 'y');
  const rawX = getUnprefixedAttr(off, 'x');
  const parsedY = rawY !== undefined ? Number.parseInt(rawY, 10) : Number.NaN;
  const parsedX = rawX !== undefined ? Number.parseInt(rawX, 10) : Number.NaN;
  return {
    top: Number.isNaN(parsedY) ? Number.NEGATIVE_INFINITY : parsedY,
    left: Number.isNaN(parsedX) ? Number.NEGATIVE_INFINITY : parsedX,
  };
};

const sortShapesVisually = (container: XmlElement): readonly XmlElement[] => {
  const indexed: { readonly shape: XmlElement; readonly top: number; readonly left: number; readonly order: number }[] =
    [];
  let order = 0;
  for (const child of container.children) {
    if (child.kind !== 'element') continue;
    if (!SHAPE_TAGS.has(localTagName(child.element.tag))) continue;
    const { top, left } = getShapeOffset(child.element);
    indexed.push({ shape: child.element, top, left, order });
    order++;
  }
  indexed.sort((a, b) => {
    if (a.top !== b.top) return a.top < b.top ? -1 : 1;
    if (a.left !== b.left) return a.left < b.left ? -1 : 1;
    return a.order - b.order;
  });
  return indexed.map((entry) => entry.shape);
};

const getPlaceholderType = (shape: XmlElement): string | undefined => {
  const nvSpPr = findChild(shape, 'nvsppr');
  const nvPr = nvSpPr !== undefined ? findChild(nvSpPr, 'nvpr') : undefined;
  const ph = nvPr !== undefined ? findChild(nvPr, 'ph') : undefined;
  return ph !== undefined ? getUnprefixedAttr(ph, 'type')?.trim().toLowerCase() : undefined;
};

const findSlideTitleShape = (spTree: XmlElement): XmlElement | undefined => {
  for (const child of spTree.children) {
    if (child.kind !== 'element') continue;
    if (localTagName(child.element.tag) !== 'sp') continue;
    const phType = getPlaceholderType(child.element);
    if (phType === 'title' || phType === 'ctrtitle') {
      return child.element;
    }
  }
  return undefined;
};

const findCNvPr = (shape: XmlElement): XmlElement | undefined => {
  const nv =
    findChild(shape, 'nvpicpr') ??
    findChild(shape, 'nvsppr') ??
    findChild(shape, 'nvgraphicframepr') ??
    findChild(shape, 'nvgrpsppr');
  return nv !== undefined ? findChild(nv, 'cnvpr') : undefined;
};

const sanitizeAltText = (raw: string): string =>
  raw
    .replace(/[\r\n[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const findSvgBlipEmbedId = (element: XmlElement, namespaces: ReadonlyMap<string, string>): string | undefined => {
  const currentNs = collectNamespaces(element, namespaces);
  for (const child of element.children) {
    if (child.kind !== 'element') continue;
    const el = child.element;
    const elNs = collectNamespaces(el, currentNs);
    if (localTagName(el.tag) === 'svgblip') {
      const colonIdx = el.tag.indexOf(':');
      const prefix = colonIdx === -1 ? '' : el.tag.slice(0, colonIdx);
      if (elNs.get(prefix) === SVG_BLIP_NS) {
        const embedId = getRelAttr(el, elNs, 'embed');
        if (embedId !== undefined && embedId !== '') {
          return embedId;
        }
      }
    }
    const nested = findSvgBlipEmbedId(el, elNs);
    if (nested !== undefined) return nested;
  }
  return undefined;
};

const renderPicture = (
  shape: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  archive: GuardedZipArchive,
  slidePath: string,
  slideRels: ReadonlyMap<string, ParsedRelationship>,
  contentTypes: ReadonlyMap<string, string>,
  keepDataUris: boolean,
): Result<string, ConverterFailure> => {
  const blipFill = findChild(shape, 'blipfill');
  const blip = blipFill !== undefined ? findChild(blipFill, 'blip') : undefined;
  if (blip === undefined) return ok('');

  const shapeNs = collectNamespaces(shape, namespaces);
  const blipFillNs = blipFill !== undefined ? collectNamespaces(blipFill, shapeNs) : shapeNs;
  const blipNs = collectNamespaces(blip, blipFillNs);

  // Resolve embedded raster blip first; fall back to namespace-aware <*:svgBlip>.
  // Strictly ignore r:link and TargetMode="External" relationships (OD-15, D23).
  let embedId = getRelAttr(blip, blipNs, 'embed');
  if (embedId === undefined || embedId === '') {
    embedId = findSvgBlipEmbedId(blip, blipNs);
  }
  if (embedId === undefined || embedId === '') {
    return ok('');
  }

  const rel = slideRels.get(embedId);
  if (rel === undefined || rel.external) {
    return ok('');
  }

  const imagePath = resolvePartTarget(slidePath, rel.target);
  if (imagePath === undefined) {
    return ok('');
  }

  const cNvPr = findCNvPr(shape);
  const name = cNvPr !== undefined ? (getUnprefixedAttr(cNvPr, 'name') ?? '') : '';
  const descr = cNvPr !== undefined ? (getUnprefixedAttr(cNvPr, 'descr') ?? '') : '';
  const altText = sanitizeAltText(descr.trim() !== '' ? descr : name);

  if (keepDataUris) {
    const imgEntry = archive.readEntryCaseInsensitive(imagePath);
    if (!imgEntry.ok) return err(mapZipError(imgEntry.error));
    if (imgEntry.value === undefined) return ok('');
    const mime = inferImageMediaType(imagePath, contentTypes);
    return ok(`\n![${altText}](data:${mime};base64,${bytesToBase64(imgEntry.value)})\n`);
  }

  // Verify the target exists inside the archive without decoding/base64-encoding its bytes.
  const hasEntry =
    archive.entries.has(imagePath) ||
    archive.entryNames.some((entryName) => entryName.toLowerCase() === imagePath.toLowerCase());
  if (!hasEntry) return ok('');

  const filenameBase = name.replace(/\W/g, '') || 'Image';
  return ok(`\n![${altText}](${filenameBase}.jpg)\n`);
};

const renderTable = (tbl: XmlElement): string => {
  const rows = findChildren(tbl, 'tr');
  if (rows.length === 0) return '';

  const htmlRows: string[] = [];
  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx];
    if (row === undefined) continue;
    const cellTag = rowIdx === 0 ? 'th' : 'td';
    const cells = findChildren(row, 'tc');
    const htmlCells = cells.map((cell) => {
      const txBody = findChild(cell, 'txbody');
      const text = extractTextBody(txBody);
      return `<${cellTag}>${escapeHtml(text)}</${cellTag}>`;
    });
    htmlRows.push(`<tr>${htmlCells.join('')}</tr>`);
  }

  const md = htmlToMarkdown(`<table>${htmlRows.join('')}</table>`).markdown.trim();
  return md !== '' ? `\n${md}\n` : '';
};

const MAX_CHART_POINTS = 10_000;

const extractPointCache = (cacheEl: XmlElement): readonly string[] => {
  const ptCountEl = findChild(cacheEl, 'ptcount');
  const rawDeclared = ptCountEl !== undefined ? Number.parseInt(getAttr(ptCountEl, 'val') ?? '', 10) : Number.NaN;
  const pts = findChildren(cacheEl, 'pt');

  const entries: { readonly idx: number; readonly val: string }[] = [];
  let maxIdx = -1;
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    if (pt === undefined) continue;
    const rawIdx = getUnprefixedAttr(pt, 'idx');
    const parsedIdx = rawIdx !== undefined ? Number.parseInt(rawIdx, 10) : i;
    const idx = Number.isNaN(parsedIdx) || parsedIdx < 0 ? i : parsedIdx;
    if (idx >= MAX_CHART_POINTS) continue;
    const v = findChild(pt, 'v');
    const val = v !== undefined ? elementTextRaw(v) : '';
    entries.push({ idx, val });
    if (idx > maxIdx) maxIdx = idx;
  }

  const boundedDeclared =
    Number.isNaN(rawDeclared) || rawDeclared < 0 ? 0 : Math.min(rawDeclared, Math.max(maxIdx + 1, entries.length));
  const size = Math.min(MAX_CHART_POINTS, Math.max(boundedDeclared, maxIdx + 1));
  const out = new Array<string>(size).fill('');
  for (const entry of entries) {
    out[entry.idx] = entry.val;
  }
  return out;
};

const extractDataPoints = (container: XmlElement | undefined): readonly string[] => {
  if (container === undefined) return [];

  const strRef = findChild(container, 'strref');
  const strCache = strRef !== undefined ? findChild(strRef, 'strcache') : undefined;
  if (strCache !== undefined) return extractPointCache(strCache);

  const strLit = findChild(container, 'strlit');
  if (strLit !== undefined) return extractPointCache(strLit);

  const numRef = findChild(container, 'numref');
  const numCache = numRef !== undefined ? findChild(numRef, 'numcache') : undefined;
  if (numCache !== undefined) return extractPointCache(numCache);

  const numLit = findChild(container, 'numlit');
  if (numLit !== undefined) return extractPointCache(numLit);

  const multiRef = findChild(container, 'multilvlstrref');
  const multiCache = multiRef !== undefined ? findChild(multiRef, 'multilvlstrcache') : undefined;
  if (multiCache !== undefined) {
    const levels = findChildren(multiCache, 'lvl');
    if (levels.length === 0) return [];
    const parsedLevels = levels.map(extractPointCache);
    const len = parsedLevels.reduce((max, lvl) => Math.max(max, lvl.length), 0);
    const combined: string[] = [];
    for (let i = 0; i < len; i++) {
      const parts = parsedLevels
        .map((lvl) => lvl[i] ?? '')
        .filter((part) => part.trim() !== '')
        .reverse();
      combined.push(parts.join(' '));
    }
    return combined;
  }

  return [];
};

const extractChartTitle = (chartEl: XmlElement): string => {
  const titleEl = findChild(chartEl, 'title');
  if (titleEl === undefined) return '';
  const tx = findChild(titleEl, 'tx');
  if (tx === undefined) return '';

  const rich = findChild(tx, 'rich');
  if (rich !== undefined) {
    return extractTextBody(rich).replace(/\s+/g, ' ').trim();
  }

  const strRef = findChild(tx, 'strref');
  const strCache = strRef !== undefined ? findChild(strRef, 'strcache') : undefined;
  if (strCache !== undefined) {
    return extractPointCache(strCache)
      .filter((part) => part.trim() !== '')
      .join(' ')
      .trim();
  }

  const v = findChild(tx, 'v');
  return v !== undefined ? elementTextRaw(v).trim() : '';
};

const extractSeriesName = (ser: XmlElement, fallbackIndex: number): string => {
  const tx = findChild(ser, 'tx');
  if (tx !== undefined) {
    const strRef = findChild(tx, 'strref');
    const strCache = strRef !== undefined ? findChild(strRef, 'strcache') : undefined;
    if (strCache !== undefined) {
      const joined = extractPointCache(strCache)
        .filter((part) => part.trim() !== '')
        .join(' ')
        .trim();
      if (joined !== '') return joined;
    }
    const v = findChild(tx, 'v');
    if (v !== undefined) {
      const text = elementTextRaw(v).trim();
      if (text !== '') return text;
    }
  }
  return `Series ${fallbackIndex + 1}`;
};

const UNSUPPORTED_CHART_MD = '\n\n[unsupported chart]\n\n';

const renderChartXml = (xml: string): string => {
  const parsed = parseXml(xml);
  if (!parsed.ok) return UNSUPPORTED_CHART_MD;

  const chartEl = findChild(parsed.value, 'chart');
  const plotArea = chartEl !== undefined ? findChild(chartEl, 'plotarea') : undefined;
  if (chartEl === undefined || plotArea === undefined) return UNSUPPORTED_CHART_MD;

  let plotEl: XmlElement | undefined;
  let isXy = false;
  for (const child of plotArea.children) {
    if (child.kind !== 'element') continue;
    const tag = localTagName(child.element.tag);
    if (CATEGORY_CHART_TAGS.has(tag)) {
      plotEl = child.element;
      isXy = false;
      break;
    }
    if (XY_CHART_TAGS.has(tag)) {
      plotEl = child.element;
      isXy = true;
      break;
    }
  }

  if (plotEl === undefined) return UNSUPPORTED_CHART_MD;

  const seriesElements = findChildren(plotEl, 'ser');
  if (seriesElements.length === 0) return UNSUPPORTED_CHART_MD;

  let categories: readonly string[] = [];
  const seriesData: { readonly name: string; readonly values: readonly string[] }[] = [];

  for (let i = 0; i < seriesElements.length; i++) {
    const ser = seriesElements[i];
    if (ser === undefined) continue;
    if (categories.length === 0) {
      const catEl = findChild(ser, isXy ? 'xval' : 'cat');
      const extractedCats = extractDataPoints(catEl);
      if (extractedCats.length > 0) {
        categories = extractedCats;
      }
    }
    const valEl = findChild(ser, isXy ? 'yval' : 'val');
    const values = extractDataPoints(valEl);
    seriesData.push({ name: extractSeriesName(ser, i), values });
  }

  const rowCount = seriesData.reduce((max, s) => Math.max(max, s.values.length), categories.length);
  if (rowCount === 0) return UNSUPPORTED_CHART_MD;

  const title = extractChartTitle(chartEl);
  const heading = title !== '' ? `### Chart: ${title}` : '### Chart';
  const header = `| Category | ${seriesData.map((s) => escapeChartCell(s.name)).join(' | ')} |`;
  const separator = `|---${seriesData.map(() => '|---').join('')}|`;

  const bodyLines: string[] = [];
  for (let rowIdx = 0; rowIdx < rowCount; rowIdx++) {
    const category = escapeChartCell(categories[rowIdx] ?? '');
    const values = seriesData.map((s) => escapeChartCell(s.values[rowIdx] ?? ''));
    bodyLines.push(`| ${category} | ${values.join(' | ')} |`);
  }

  return `\n\n${heading}\n\n${header}\n${separator}\n${bodyLines.join('\n')}\n`;
};

const renderGraphicFrame = (
  shape: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  archive: GuardedZipArchive,
  slidePath: string,
  slideRels: ReadonlyMap<string, ParsedRelationship>,
): Result<string, ConverterFailure> => {
  const graphic = findChild(shape, 'graphic');
  const graphicData = graphic !== undefined ? findChild(graphic, 'graphicdata') : undefined;
  if (graphicData === undefined) return ok('');

  const tbl = findChild(graphicData, 'tbl');
  if (tbl !== undefined) {
    return ok(renderTable(tbl));
  }

  const chartRef = findChild(graphicData, 'chart');
  if (chartRef !== undefined) {
    const shapeNs = collectNamespaces(shape, namespaces);
    const graphicNs = graphic !== undefined ? collectNamespaces(graphic, shapeNs) : shapeNs;
    const dataNs = collectNamespaces(graphicData, graphicNs);
    const chartNs = collectNamespaces(chartRef, dataNs);

    const rId = getRelAttr(chartRef, chartNs, 'id');
    if (rId === undefined) return ok(UNSUPPORTED_CHART_MD);
    const rel = slideRels.get(rId);
    if (rel === undefined || rel.external) return ok(UNSUPPORTED_CHART_MD);
    const chartPath = resolvePartTarget(slidePath, rel.target);
    if (chartPath === undefined) return ok(UNSUPPORTED_CHART_MD);

    const chartEntry = archive.readEntryCaseInsensitive(chartPath);
    if (!chartEntry.ok) return err(mapZipError(chartEntry.error));
    if (chartEntry.value === undefined) return ok(UNSUPPORTED_CHART_MD);

    return ok(renderChartXml(decodeXmlBytes(chartEntry.value)));
  }

  return ok('');
};

type SlideRenderContext = {
  readonly archive: GuardedZipArchive;
  readonly slidePath: string;
  readonly slideRels: ReadonlyMap<string, ParsedRelationship>;
  readonly contentTypes: ReadonlyMap<string, string>;
  readonly titleShape: XmlElement | undefined;
  readonly keepDataUris: boolean;
};

const renderShapes = (
  container: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  ctx: SlideRenderContext,
): Result<string, ConverterFailure> => {
  const containerNs = collectNamespaces(container, namespaces);
  const shapes = sortShapesVisually(container);
  let out = '';

  for (const shape of shapes) {
    const tag = localTagName(shape.tag);
    if (tag === 'grpsp') {
      const nested = renderShapes(shape, containerNs, ctx);
      if (!nested.ok) return nested;
      out += nested.value;
      continue;
    }

    if (tag === 'pic') {
      const pic = renderPicture(
        shape,
        containerNs,
        ctx.archive,
        ctx.slidePath,
        ctx.slideRels,
        ctx.contentTypes,
        ctx.keepDataUris,
      );
      if (!pic.ok) return pic;
      out += pic.value;
      continue;
    }

    if (tag === 'graphicframe') {
      const frame = renderGraphicFrame(shape, containerNs, ctx.archive, ctx.slidePath, ctx.slideRels);
      if (!frame.ok) return frame;
      out += frame.value;
      continue;
    }

    if (tag === 'sp') {
      const blipFill = findChild(shape, 'blipfill');
      if (blipFill !== undefined && findChild(blipFill, 'blip') !== undefined) {
        const pic = renderPicture(
          shape,
          containerNs,
          ctx.archive,
          ctx.slidePath,
          ctx.slideRels,
          ctx.contentTypes,
          ctx.keepDataUris,
        );
        if (!pic.ok) return pic;
        out += pic.value;
      }

      const txBody = findChild(shape, 'txbody');
      const text = extractTextBody(txBody);
      if (text.trim() !== '') {
        if (shape === ctx.titleShape) {
          out += `# ${text.trimStart()}\n`;
        } else {
          out += `${text}\n`;
        }
      }
    }
  }

  return ok(out);
};

const renderSpeakerNotes = (
  archive: GuardedZipArchive,
  slidePath: string,
  slideRels: ReadonlyMap<string, ParsedRelationship>,
): Result<string, ConverterFailure> => {
  let notesRel: ParsedRelationship | undefined;
  for (const rel of slideRels.values()) {
    if (!rel.external && rel.type.toLowerCase().endsWith('/notesslide')) {
      notesRel = rel;
      break;
    }
  }
  if (notesRel === undefined) return ok('');

  const notesPath = resolvePartTarget(slidePath, notesRel.target);
  if (notesPath === undefined) return ok('');

  const notesEntry = archive.readEntryCaseInsensitive(notesPath);
  if (!notesEntry.ok) return err(mapZipError(notesEntry.error));
  if (notesEntry.value === undefined) return ok('');

  const parsed = parseXml(decodeXmlBytes(notesEntry.value));
  if (!parsed.ok) return err(pptxInvalid(`malformed XML in ${notesPath}`));

  const cSld = findChild(parsed.value, 'csld');
  const spTree = cSld !== undefined ? findChild(cSld, 'sptree') : undefined;
  if (spTree === undefined) return ok('');

  const parts: string[] = [];
  for (const child of spTree.children) {
    if (child.kind !== 'element') continue;
    if (localTagName(child.element.tag) !== 'sp') continue;
    if (getPlaceholderType(child.element) !== 'body') continue;
    const text = extractTextBody(findChild(child.element, 'txbody'));
    if (text.trim() !== '') {
      parts.push(text);
    }
  }

  const combined = parts.join('\n');
  if (combined.trim() === '') return ok('');
  return ok(`\n\n### Notes:\n${combined}\n`);
};

/** Built-in PPTX converter aligned with upstream microsoft/markitdown v0.1.10 (OD-1, OD-2, OD-13, OD-14, OD-15, OD-17, OD-18, D1, D6, D10, D19, D23, D24, I1, I3, I5). */
export const pptxConverter: Converter = {
  name: ConverterName('PPTX'),
  priority: 'specific',
  extensions: PPTX_EXTENSIONS,
  mediaTypes: PPTX_MEDIA_TYPES,
  match: matchesPptxHint,
  convert: async (input: ConverterInput): Promise<Result<ConversionResult, ConverterFailure>> => {
    const zipResult = openGuardedZip(input.bytes, input.options.archiveLimits);
    if (!zipResult.ok) {
      return err(mapZipError(zipResult.error));
    }
    const archive = zipResult.value;

    const presPath = 'ppt/presentation.xml';
    const presEntry = archive.readEntryCaseInsensitive(presPath);
    if (!presEntry.ok) return err(mapZipError(presEntry.error));
    if (presEntry.value === undefined) return err(pptxInvalid('missing ppt/presentation.xml'));

    const presXml = parseXml(decodeXmlBytes(presEntry.value));
    if (!presXml.ok) return err(pptxInvalid('malformed XML in ppt/presentation.xml'));

    const presRelsResult = parseRelationships(archive, presPath);
    if (!presRelsResult.ok) return presRelsResult;
    const presRels = presRelsResult.value;

    const contentTypesResult = parseContentTypes(archive);
    if (!contentTypesResult.ok) return contentTypesResult;
    const contentTypes = contentTypesResult.value;

    const presNs = collectNamespaces(presXml.value, new Map());
    const sldIdLst = findChild(presXml.value, 'sldidlst');
    const slidePaths: string[] = [];

    if (sldIdLst !== undefined) {
      const lstNs = collectNamespaces(sldIdLst, presNs);
      for (const sldId of findChildren(sldIdLst, 'sldid')) {
        const rId = getRelAttr(sldId, lstNs, 'id');
        if (rId === undefined) continue;
        const rel = presRels.get(rId);
        if (rel === undefined || rel.external) continue;
        const resolved = resolvePartTarget(presPath, rel.target);
        if (resolved !== undefined) {
          slidePaths.push(resolved);
        }
      }
    }

    const keepDataUris = input.options.keepDataUris === true;
    let mdContent = '';
    let slideNumber = 0;

    for (const slidePath of slidePaths) {
      const slideEntry = archive.readEntryCaseInsensitive(slidePath);
      if (!slideEntry.ok) return err(mapZipError(slideEntry.error));
      if (slideEntry.value === undefined) continue;

      const slideXml = parseXml(decodeXmlBytes(slideEntry.value));
      if (!slideXml.ok) return err(pptxInvalid(`malformed XML in ${slidePath}`));

      slideNumber++;
      mdContent += `\n\n<!-- Slide number: ${slideNumber} -->\n`;

      const slideRelsResult = parseRelationships(archive, slidePath);
      if (!slideRelsResult.ok) return slideRelsResult;
      const slideRels = slideRelsResult.value;

      const slideNs = collectNamespaces(slideXml.value, new Map());
      const cSld = findChild(slideXml.value, 'csld');
      const spTree = cSld !== undefined ? findChild(cSld, 'sptree') : undefined;

      if (spTree !== undefined) {
        const cSldNs = cSld !== undefined ? collectNamespaces(cSld, slideNs) : slideNs;
        const titleShape = findSlideTitleShape(spTree);
        const bodyResult = renderShapes(spTree, cSldNs, {
          archive,
          slidePath,
          slideRels,
          contentTypes,
          titleShape,
          keepDataUris,
        });
        if (!bodyResult.ok) return bodyResult;
        mdContent += bodyResult.value;
      }

      const notesResult = renderSpeakerNotes(archive, slidePath, slideRels);
      if (!notesResult.ok) return notesResult;
      mdContent += notesResult.value;
    }

    return ok({
      markdown: mdContent.trim(),
      warnings: [],
    });
  },
};
