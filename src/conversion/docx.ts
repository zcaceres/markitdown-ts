import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import { htmlToMarkdown } from './html.ts';
import type { ConversionResult, ConversionWarning, Converter, ConverterFailure, ConverterInput } from './nouns.ts';
import { isOmmlElement, ommlToLatex } from './omml.ts';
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

const DOCX_EXTENSIONS: readonly string[] = ['.docx'];
const DOCX_MEDIA_TYPES: readonly string[] = ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'];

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

const matchesDocxHint = (input: ConverterInput): boolean => {
  const ext = input.streamInfo.extension;
  if (ext !== undefined && DOCX_EXTENSIONS.includes(normalizeExtension(ext))) {
    return true;
  }
  const mediaType = baseMediaType(input.streamInfo.mediaType);
  return mediaType !== undefined && DOCX_MEDIA_TYPES.includes(mediaType);
};

const mapZipError = (error: ZipGuardError): ConverterFailure => {
  if (error.kind === 'resource_limit_exceeded') {
    return { kind: 'resource_limit_exceeded', message: error.message };
  }
  return { kind: 'conversion_failed', message: `invalid DOCX: ${error.message}`, stopFallback: true };
};

const docxInvalid = (reason: string): ConverterFailure => ({
  kind: 'conversion_failed',
  message: `invalid DOCX: ${reason}`,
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

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const getAttr = (element: XmlElement, localName: string): string | undefined => {
  const target = localName.toLowerCase();
  for (const [key, value] of element.attrs) {
    const colonIdx = key.indexOf(':');
    const local = (colonIdx === -1 ? key : key.slice(colonIdx + 1)).toLowerCase();
    if (local === target) return value;
  }
  return undefined;
};

/** Resolve an OOXML relationships-namespaced attribute (e.g. r:id, r:embed), ignoring unprefixed collisions (#3). */
const getRelAttr = (
  element: XmlElement,
  localName: string,
  namespaces: ReadonlyMap<string, string>,
): string | undefined => {
  const target = localName.toLowerCase();
  let prefixFallback: string | undefined;
  for (const [key, value] of element.attrs) {
    const colonIdx = key.indexOf(':');
    if (colonIdx === -1) continue;
    const prefix = key.slice(0, colonIdx);
    const local = key.slice(colonIdx + 1).toLowerCase();
    if (local !== target) continue;
    if (namespaces.get(prefix) === REL_NS) {
      return value;
    }
    if (prefix.toLowerCase() === 'r' && prefixFallback === undefined) {
      prefixFallback = value;
    }
  }
  return prefixFallback;
};

const isToggleEnabled = (propElement: XmlElement | undefined): boolean => {
  if (propElement === undefined) return false;
  const val = getAttr(propElement, 'val')?.trim().toLowerCase();
  if (val === undefined || val === '') return true;
  return val !== '0' && val !== 'false' && val !== 'none' && val !== 'off';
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
  return resolved.join('/');
};

const resolveWordTarget = (target: string): string | undefined => {
  const trimmed = target.trim();
  if (trimmed === '') return undefined;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return undefined;
  const withoutQuery = (trimmed.split('#')[0] ?? '').split('?')[0] ?? '';
  if (withoutQuery === '') return undefined;
  const combined = withoutQuery.startsWith('/') ? withoutQuery.slice(1) : `word/${withoutQuery}`;
  return normalizePosixPath(combined);
};

const inferImageMediaType = (path: string): string => {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.tif') || lower.endsWith('.tiff')) return 'image/tiff';
  return 'application/octet-stream';
};

type StyleDefinition = {
  readonly styleId: string;
  readonly type: string;
  readonly name?: string;
  readonly basedOn?: string;
  readonly outlineLvl?: number;
  readonly numId?: string;
  readonly ilvl?: number;
};

const parseStylesXml = (root: XmlElement): ReadonlyMap<string, StyleDefinition> => {
  const styles = new Map<string, StyleDefinition>();
  for (const styleEl of findChildren(root, 'style')) {
    const styleId = getAttr(styleEl, 'styleId')?.trim();
    if (styleId === undefined || styleId === '') continue;
    const rawType = getAttr(styleEl, 'type')?.trim();
    const type = rawType !== undefined && rawType !== '' ? rawType : 'paragraph';
    const nameEl = findChild(styleEl, 'name');
    const name = nameEl !== undefined ? getAttr(nameEl, 'val')?.trim() : undefined;
    const basedOnEl = findChild(styleEl, 'basedOn');
    const basedOn = basedOnEl !== undefined ? getAttr(basedOnEl, 'val')?.trim() : undefined;

    let outlineLvl: number | undefined;
    let numId: string | undefined;
    let ilvl: number | undefined;

    const pPr = findChild(styleEl, 'pPr');
    if (pPr !== undefined) {
      const outlineEl = findChild(pPr, 'outlineLvl');
      const outlineVal = outlineEl !== undefined ? getAttr(outlineEl, 'val')?.trim() : undefined;
      if (outlineVal !== undefined && /^\d+$/.test(outlineVal)) {
        outlineLvl = Number.parseInt(outlineVal, 10);
      }
      const numPr = findChild(pPr, 'numPr');
      if (numPr !== undefined) {
        const numIdEl = findChild(numPr, 'numId');
        const numIdVal = numIdEl !== undefined ? getAttr(numIdEl, 'val')?.trim() : undefined;
        if (numIdVal !== undefined && numIdVal !== '') numId = numIdVal;
        const ilvlEl = findChild(numPr, 'ilvl');
        const ilvlVal = ilvlEl !== undefined ? getAttr(ilvlEl, 'val')?.trim() : undefined;
        if (ilvlVal !== undefined && /^\d+$/.test(ilvlVal)) {
          ilvl = Number.parseInt(ilvlVal, 10);
        }
      }
    }

    styles.set(styleId, {
      styleId,
      type,
      ...(name !== undefined && name !== '' ? { name } : {}),
      ...(basedOn !== undefined && basedOn !== '' ? { basedOn } : {}),
      ...(outlineLvl !== undefined ? { outlineLvl } : {}),
      ...(numId !== undefined ? { numId } : {}),
      ...(ilvl !== undefined ? { ilvl } : {}),
    });
  }
  return styles;
};

type NumberingInfo = {
  readonly isOrdered: (numId: string, ilvl: number) => boolean;
};

const UNORDERED_NUM_FMTS = new Set(['bullet', 'none']);

const parseNumberingXml = (root: XmlElement): NumberingInfo => {
  const abstractFormats = new Map<string, Map<number, string>>();
  for (const abs of findChildren(root, 'abstractNum')) {
    const absId = getAttr(abs, 'abstractNumId')?.trim();
    if (absId === undefined || absId === '') continue;
    const levels = new Map<number, string>();
    for (const lvl of findChildren(abs, 'lvl')) {
      const ilvlRaw = getAttr(lvl, 'ilvl')?.trim();
      if (ilvlRaw === undefined || !/^\d+$/.test(ilvlRaw)) continue;
      const fmtEl = findChild(lvl, 'numFmt');
      const fmt = fmtEl !== undefined ? getAttr(fmtEl, 'val')?.trim().toLowerCase() : undefined;
      if (fmt !== undefined && fmt !== '') {
        levels.set(Number.parseInt(ilvlRaw, 10), fmt);
      }
    }
    abstractFormats.set(absId, levels);
  }

  const numToAbstract = new Map<string, string>();
  const numOverrides = new Map<string, Map<number, string>>();
  for (const num of findChildren(root, 'num')) {
    const numId = getAttr(num, 'numId')?.trim();
    if (numId === undefined || numId === '') continue;
    const absRef = findChild(num, 'abstractNumId');
    const absId = absRef !== undefined ? getAttr(absRef, 'val')?.trim() : undefined;
    if (absId !== undefined && absId !== '') {
      numToAbstract.set(numId, absId);
    }
    const overrides = new Map<number, string>();
    for (const ov of findChildren(num, 'lvlOverride')) {
      const lvl = findChild(ov, 'lvl');
      if (lvl === undefined) continue;
      const ilvlRaw = getAttr(lvl, 'ilvl')?.trim() ?? getAttr(ov, 'ilvl')?.trim();
      if (ilvlRaw === undefined || !/^\d+$/.test(ilvlRaw)) continue;
      const fmtEl = findChild(lvl, 'numFmt');
      const fmt = fmtEl !== undefined ? getAttr(fmtEl, 'val')?.trim().toLowerCase() : undefined;
      if (fmt !== undefined && fmt !== '') {
        overrides.set(Number.parseInt(ilvlRaw, 10), fmt);
      }
    }
    if (overrides.size > 0) {
      numOverrides.set(numId, overrides);
    }
  }

  return {
    isOrdered: (numId: string, ilvl: number): boolean => {
      const overrideFmt = numOverrides.get(numId)?.get(ilvl);
      if (overrideFmt !== undefined) return !UNORDERED_NUM_FMTS.has(overrideFmt);
      const absId = numToAbstract.get(numId);
      if (absId === undefined) return false;
      const fmt = abstractFormats.get(absId)?.get(ilvl);
      if (fmt === undefined) return false;
      return !UNORDERED_NUM_FMTS.has(fmt);
    },
  };
};

type RelationshipEntry = {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
};

const parseRelationshipsXml = (root: XmlElement): ReadonlyMap<string, RelationshipEntry> => {
  const rels = new Map<string, RelationshipEntry>();
  for (const rel of findChildren(root, 'Relationship')) {
    const id = rel.attrs.get('Id')?.trim();
    const target = rel.attrs.get('Target')?.trim();
    if (id === undefined || id === '' || target === undefined || target === '') continue;
    const type = rel.attrs.get('Type')?.trim() ?? '';
    const mode = rel.attrs.get('TargetMode')?.trim().toLowerCase();
    rels.set(id, { id, type, target, external: mode === 'external' });
  }
  return rels;
};

type NoteMap = ReadonlyMap<string, XmlElement>;

const parseNotesXml = (root: XmlElement, itemTag: string, skipSpecialTypes: boolean): NoteMap => {
  const notes = new Map<string, XmlElement>();
  for (const item of findChildren(root, itemTag)) {
    const id = getAttr(item, 'id')?.trim();
    if (id === undefined || id === '') continue;
    if (skipSpecialTypes) {
      const noteType = getAttr(item, 'type')?.trim().toLowerCase();
      if (noteType === 'separator' || noteType === 'continuationseparator' || noteType === 'continuationnotice') {
        continue;
      }
    }
    notes.set(id, item);
  }
  return notes;
};

type InlineTarget =
  | { readonly kind: 'tag'; readonly tag: string }
  | { readonly kind: 'unwrap' }
  | { readonly kind: 'ignore' };

type BlockTarget =
  | { readonly kind: 'tag'; readonly tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'p' | 'blockquote' | 'pre' }
  | { readonly kind: 'ignore' };

type ParsedStyleMap = {
  readonly underline: InlineTarget;
  readonly bold: InlineTarget;
  readonly italic: InlineTarget;
  readonly strike: InlineTarget;
  readonly commentReference: InlineTarget;
  readonly paragraphRules: ReadonlyMap<string, BlockTarget>;
  readonly runRules: ReadonlyMap<string, InlineTarget>;
};

const ALLOWED_INLINE_TAGS = new Set([
  'u',
  'em',
  'i',
  'strong',
  'b',
  's',
  'del',
  'strike',
  'code',
  'sup',
  'sub',
  'span',
]);
type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
type BlockTag = HeadingTag | 'p' | 'blockquote' | 'pre';

const HEADING_TAGS: readonly HeadingTag[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const ALLOWED_BLOCK_TAGS: ReadonlyMap<string, BlockTag> = new Map<string, BlockTag>([
  ['h1', 'h1'],
  ['h2', 'h2'],
  ['h3', 'h3'],
  ['h4', 'h4'],
  ['h5', 'h5'],
  ['h6', 'h6'],
  ['p', 'p'],
  ['blockquote', 'blockquote'],
  ['pre', 'pre'],
]);

const parseInlineTarget = (raw: string): InlineTarget => {
  const cleaned = raw.trim();
  if (cleaned === '!') return { kind: 'ignore' };
  if (cleaned === '') return { kind: 'unwrap' };
  const baseTag = (cleaned.split(/[:.\s>]/)[0] ?? '').toLowerCase();
  if (ALLOWED_INLINE_TAGS.has(baseTag)) {
    return { kind: 'tag', tag: baseTag };
  }
  return { kind: 'unwrap' };
};

const parseBlockTarget = (raw: string): BlockTarget | undefined => {
  const cleaned = raw.trim();
  if (cleaned === '!') return { kind: 'ignore' };
  if (cleaned === '') return { kind: 'tag', tag: 'p' };
  const baseTag = (cleaned.split(/[:.\s>]/)[0] ?? '').toLowerCase();
  const tag = ALLOWED_BLOCK_TAGS.get(baseTag);
  if (tag !== undefined) {
    return { kind: 'tag', tag };
  }
  return undefined;
};

const parseStyleMap = (styleMapInput: string | readonly string[] | undefined): ParsedStyleMap => {
  const lines: string[] = [];
  if (typeof styleMapInput === 'string') {
    lines.push(...styleMapInput.split(/\r?\n/));
  } else if (styleMapInput !== undefined) {
    for (const entry of styleMapInput) {
      lines.push(...entry.split(/\r?\n/));
    }
  }

  let underline: InlineTarget | undefined;
  let bold: InlineTarget | undefined;
  let italic: InlineTarget | undefined;
  let strike: InlineTarget | undefined;
  let commentReference: InlineTarget | undefined;
  const paragraphRules = new Map<string, BlockTarget>();
  const runRules = new Map<string, InlineTarget>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const arrowIdx = line.indexOf('=>');
    if (arrowIdx === -1) continue;

    const lhs = line.slice(0, arrowIdx).trim();
    const rhs = line.slice(arrowIdx + 2).trim();
    const lhsLower = lhs.toLowerCase();

    if (lhsLower === 'u' && underline === undefined) {
      underline = parseInlineTarget(rhs);
      continue;
    }
    if (lhsLower === 'b' && bold === undefined) {
      bold = parseInlineTarget(rhs);
      continue;
    }
    if (lhsLower === 'i' && italic === undefined) {
      italic = parseInlineTarget(rhs);
      continue;
    }
    if (lhsLower === 'strike' && strike === undefined) {
      strike = parseInlineTarget(rhs);
      continue;
    }
    if (lhsLower === 'comment-reference' && commentReference === undefined) {
      commentReference = parseInlineTarget(rhs);
      continue;
    }

    const pMatch = /^p\[style-name\s*=\s*(['"])(.+?)\1\]$/i.exec(lhs);
    if (pMatch?.[2] !== undefined) {
      const key = pMatch[2].trim().toLowerCase();
      if (!paragraphRules.has(key)) {
        const target = parseBlockTarget(rhs);
        if (target !== undefined) paragraphRules.set(key, target);
      }
      continue;
    }

    const rMatch = /^r\[style-name\s*=\s*(['"])(.+?)\1\]$/i.exec(lhs);
    if (rMatch?.[2] !== undefined) {
      const key = rMatch[2].trim().toLowerCase();
      if (!runRules.has(key)) {
        runRules.set(key, parseInlineTarget(rhs));
      }
    }
  }

  return {
    underline: underline ?? { kind: 'tag', tag: 'u' },
    bold: bold ?? { kind: 'tag', tag: 'strong' },
    italic: italic ?? { kind: 'tag', tag: 'em' },
    strike: strike ?? { kind: 'tag', tag: 's' },
    commentReference: commentReference ?? { kind: 'ignore' },
    paragraphRules,
    runRules,
  };
};

const matchBuiltInBlockTag = (nameOrId: string): HeadingTag | 'blockquote' | undefined => {
  const lower = nameOrId.trim().toLowerCase();
  const headingMatch = /^heading\s*([1-6])$/.exec(lower);
  if (headingMatch?.[1] !== undefined) {
    return HEADING_TAGS[Number.parseInt(headingMatch[1], 10) - 1];
  }
  if (lower === 'title') return 'h1';
  if (lower === 'subtitle') return 'h2';
  if (lower === 'quote' || lower === 'intense quote' || lower === 'blockquote') return 'blockquote';
  return undefined;
};

type ResolvedParagraphStyle = {
  readonly blockTarget: BlockTarget;
  readonly numId?: string;
  readonly ilvl?: number;
};

const resolveParagraphStyle = (
  pPr: XmlElement | undefined,
  styles: ReadonlyMap<string, StyleDefinition>,
  styleMap: ParsedStyleMap,
): ResolvedParagraphStyle => {
  const pStyleEl = pPr !== undefined ? findChild(pPr, 'pStyle') : undefined;
  const styleId = pStyleEl !== undefined ? getAttr(pStyleEl, 'val')?.trim() : undefined;

  let directNumId: string | undefined;
  let directIlvl: number | undefined;
  let directOutlineLvl: number | undefined;

  if (pPr !== undefined) {
    const numPr = findChild(pPr, 'numPr');
    if (numPr !== undefined) {
      const numIdEl = findChild(numPr, 'numId');
      const numIdVal = numIdEl !== undefined ? getAttr(numIdEl, 'val')?.trim() : undefined;
      if (numIdVal !== undefined && numIdVal !== '') directNumId = numIdVal;
      const ilvlEl = findChild(numPr, 'ilvl');
      const ilvlVal = ilvlEl !== undefined ? getAttr(ilvlEl, 'val')?.trim() : undefined;
      if (ilvlVal !== undefined && /^\d+$/.test(ilvlVal)) {
        directIlvl = Number.parseInt(ilvlVal, 10);
      }
    }
    const outlineEl = findChild(pPr, 'outlineLvl');
    const outlineVal = outlineEl !== undefined ? getAttr(outlineEl, 'val')?.trim() : undefined;
    if (outlineVal !== undefined && /^\d+$/.test(outlineVal)) {
      directOutlineLvl = Number.parseInt(outlineVal, 10);
    }
  }

  const namesChain: string[] = [];
  let inheritedNumId: string | undefined;
  let inheritedIlvl: number | undefined;
  let inheritedOutlineLvl: number | undefined;

  if (styleId !== undefined && styleId !== '') {
    const visited = new Set<string>();
    let currentId: string | undefined = styleId;
    while (currentId !== undefined && !visited.has(currentId)) {
      visited.add(currentId);
      const def = styles.get(currentId);
      if (def === undefined) {
        namesChain.push(currentId);
        break;
      }
      if (def.name !== undefined) namesChain.push(def.name);
      namesChain.push(def.styleId);
      if (inheritedNumId === undefined && def.numId !== undefined) inheritedNumId = def.numId;
      if (inheritedIlvl === undefined && def.ilvl !== undefined) inheritedIlvl = def.ilvl;
      if (inheritedOutlineLvl === undefined && def.outlineLvl !== undefined) inheritedOutlineLvl = def.outlineLvl;
      currentId = def.basedOn;
    }
  }

  const resolvedNumId = directNumId ?? inheritedNumId;
  const effectiveNumId = resolvedNumId !== undefined && resolvedNumId !== '0' ? resolvedNumId : undefined;
  const effectiveIlvl = effectiveNumId !== undefined ? (directIlvl ?? inheritedIlvl ?? 0) : undefined;

  // Caller styleMap rules take precedence over built-in heading/quote mappings
  for (const candidate of namesChain) {
    const custom = styleMap.paragraphRules.get(candidate.toLowerCase());
    if (custom !== undefined) {
      return {
        blockTarget: custom,
        ...(effectiveNumId !== undefined ? { numId: effectiveNumId } : {}),
        ...(effectiveIlvl !== undefined ? { ilvl: effectiveIlvl } : {}),
      };
    }
  }

  for (const candidate of namesChain) {
    const builtIn = matchBuiltInBlockTag(candidate);
    if (builtIn !== undefined) {
      return {
        blockTarget: { kind: 'tag', tag: builtIn },
        ...(effectiveNumId !== undefined ? { numId: effectiveNumId } : {}),
        ...(effectiveIlvl !== undefined ? { ilvl: effectiveIlvl } : {}),
      };
    }
  }

  const outlineLvl = directOutlineLvl ?? inheritedOutlineLvl;
  const outlineHeading = outlineLvl !== undefined ? HEADING_TAGS[outlineLvl] : undefined;
  if (outlineHeading !== undefined) {
    return {
      blockTarget: { kind: 'tag', tag: outlineHeading },
      ...(effectiveNumId !== undefined ? { numId: effectiveNumId } : {}),
      ...(effectiveIlvl !== undefined ? { ilvl: effectiveIlvl } : {}),
    };
  }

  return {
    blockTarget: { kind: 'tag', tag: 'p' },
    ...(effectiveNumId !== undefined ? { numId: effectiveNumId } : {}),
    ...(effectiveIlvl !== undefined ? { ilvl: effectiveIlvl } : {}),
  };
};

type DocxRenderContext = {
  readonly archive: GuardedZipArchive;
  readonly styles: ReadonlyMap<string, StyleDefinition>;
  readonly numbering: NumberingInfo;
  readonly rels: ReadonlyMap<string, RelationshipEntry>;
  readonly comments: NoteMap;
  readonly footnotes: NoteMap;
  readonly endnotes: NoteMap;
  readonly styleMap: ParsedStyleMap;
  readonly referencedComments: string[];
  readonly referencedCommentSet: Set<string>;
  readonly referencedFootnotes: string[];
  readonly referencedFootnoteSet: Set<string>;
  readonly referencedEndnotes: string[];
  readonly referencedEndnoteSet: Set<string>;
  readonly mathTokens: string[];
  readonly mathSentinel: string;
  readonly imageCache: Map<string, string | null>;
  tableDepth: number;
  fatalError?: ConverterFailure;
};

const sanitizeMathForTableCell = (latex: string): string =>
  latex
    .replace(/(?<!\\)(\\*)\|/g, (_match, backslashes: string) => `${backslashes}${backslashes}\\|`)
    .replace(/\r\n|\r|\n/g, ' ');

const addMathToken = (ctx: DocxRenderContext, latexWrapped: string): string => {
  const index = ctx.mathTokens.length;
  ctx.mathTokens.push(ctx.tableDepth > 0 ? sanitizeMathForTableCell(latexWrapped) : latexWrapped);
  return `${ctx.mathSentinel}${index}${ctx.mathSentinel}`;
};

const resolveEmbeddedImageHtml = (ctx: DocxRenderContext, relId: string, altText: string): string => {
  const rel = ctx.rels.get(relId);
  if (rel === undefined || rel.external) return '';

  const resolvedPath = resolveWordTarget(rel.target);
  if (resolvedPath === undefined) return '';

  const cached = ctx.imageCache.get(resolvedPath);
  if (cached !== undefined) {
    if (cached === null) return '';
    return `<img alt="${escapeHtml(altText)}" src="${cached}">`;
  }

  const read = ctx.archive.readEntryCaseInsensitive(resolvedPath);
  if (!read.ok) {
    if (read.error.kind === 'resource_limit_exceeded') {
      ctx.fatalError = mapZipError(read.error);
    }
    ctx.imageCache.set(resolvedPath, null);
    return '';
  }
  if (read.value === undefined) {
    ctx.imageCache.set(resolvedPath, null);
    return '';
  }

  const mime = inferImageMediaType(resolvedPath);
  const dataUri = `data:${mime};base64,${bytesToBase64(read.value)}`;
  ctx.imageCache.set(resolvedPath, dataUri);
  return `<img alt="${escapeHtml(altText)}" src="${dataUri}">`;
};

const extractDrawingImages = (
  element: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  ctx: DocxRenderContext,
): string => {
  let out = '';
  let altText = '';

  const walk = (node: XmlElement, ns: ReadonlyMap<string, string>): void => {
    if (ctx.fatalError !== undefined) return;
    const nodeNs = collectNamespaces(node, ns);
    const local = localTagName(node.tag);
    if (local === 'docpr' || local === 'cnvpr') {
      const descr = node.attrs.get('descr')?.trim();
      const title = node.attrs.get('title')?.trim();
      const name = node.attrs.get('name')?.trim();
      if (altText === '' && descr !== undefined && descr !== '') {
        altText = descr;
      } else if (altText === '' && title !== undefined && title !== '') {
        altText = title;
      } else if (altText === '' && name !== undefined && name !== '') {
        altText = name;
      }
    } else if (local === 'blip') {
      // Strictly read r:embed only; never follow r:link external references (CVE-2025-11849, OD-9, D24)
      const embedId = getRelAttr(node, 'embed', nodeNs)?.trim();
      if (embedId !== undefined && embedId !== '') {
        out += resolveEmbeddedImageHtml(ctx, embedId, altText);
      }
      return;
    } else if (local === 'imagedata') {
      const relId = getRelAttr(node, 'id', nodeNs)?.trim();
      if (relId !== undefined && relId !== '') {
        out += resolveEmbeddedImageHtml(ctx, relId, altText);
      }
      return;
    }

    for (const child of node.children) {
      if (child.kind === 'element') {
        walk(child.element, nodeNs);
      }
    }
  };

  walk(element, namespaces);
  return out;
};

type RunStyleKey = {
  readonly tags: readonly string[];
  readonly ignore: boolean;
};

const resolveRunStyle = (rPr: XmlElement | undefined, ctx: DocxRenderContext): RunStyleKey => {
  if (rPr === undefined) return { tags: [], ignore: false };

  const tags: string[] = [];
  const applyTarget = (target: InlineTarget): boolean => {
    if (target.kind === 'ignore') return true;
    if (target.kind === 'tag') tags.push(target.tag);
    return false;
  };

  const rStyleEl = findChild(rPr, 'rStyle');
  const rStyleId = rStyleEl !== undefined ? getAttr(rStyleEl, 'val')?.trim() : undefined;
  if (rStyleId !== undefined && rStyleId !== '') {
    const def = ctx.styles.get(rStyleId);
    const candidates = [def?.name, rStyleId].filter((v): v is string => v !== undefined && v !== '');
    for (const candidate of candidates) {
      const custom = ctx.styleMap.runRules.get(candidate.toLowerCase());
      if (custom !== undefined) {
        if (applyTarget(custom)) return { tags: [], ignore: true };
        break;
      }
    }
  }

  if (isToggleEnabled(findChild(rPr, 'b'))) {
    if (applyTarget(ctx.styleMap.bold)) return { tags: [], ignore: true };
  }
  if (isToggleEnabled(findChild(rPr, 'i'))) {
    if (applyTarget(ctx.styleMap.italic)) return { tags: [], ignore: true };
  }
  if (isToggleEnabled(findChild(rPr, 'u'))) {
    if (applyTarget(ctx.styleMap.underline)) return { tags: [], ignore: true };
  }
  if (isToggleEnabled(findChild(rPr, 'strike')) || isToggleEnabled(findChild(rPr, 'dstrike'))) {
    if (applyTarget(ctx.styleMap.strike)) return { tags: [], ignore: true };
  }

  return { tags, ignore: false };
};

const wrapWithTags = (innerHtml: string, tags: readonly string[]): string => {
  if (innerHtml === '' || tags.length === 0) return innerHtml;
  let out = innerHtml;
  for (let i = tags.length - 1; i >= 0; i--) {
    const tag = tags[i];
    if (tag !== undefined) {
      out = `<${tag}>${out}</${tag}>`;
    }
  }
  return out;
};

type InlineSegment = {
  readonly tags: readonly string[];
  readonly html: string;
};

const sameTagList = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const flushSegments = (segments: readonly InlineSegment[]): string => {
  let out = '';
  let i = 0;
  while (i < segments.length) {
    const first = segments[i];
    if (first === undefined) break;
    let combined = first.html;
    let j = i + 1;
    while (j < segments.length) {
      const next = segments[j];
      if (next === undefined || !sameTagList(first.tags, next.tags)) break;
      combined += next.html;
      j++;
    }
    out += wrapWithTags(combined, first.tags);
    i = j;
  }
  return out;
};

const renderInlineChildren = (
  parent: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  ctx: DocxRenderContext,
): string => {
  const elNamespaces = collectNamespaces(parent, namespaces);
  const segments: InlineSegment[] = [];

  for (const child of parent.children) {
    if (ctx.fatalError !== undefined) return '';
    if (child.kind !== 'element') continue;
    const el = child.element;
    const local = localTagName(el.tag);

    if (isOmmlElement(el, elNamespaces)) {
      if (local === 'omathpara') {
        const equations: string[] = [];
        const paraNs = collectNamespaces(el, elNamespaces);
        for (const mathChild of el.children) {
          if (mathChild.kind !== 'element') continue;
          if (isOmmlElement(mathChild.element, paraNs) && localTagName(mathChild.element.tag) === 'omath') {
            const latex = ommlToLatex(mathChild.element, paraNs).trim();
            if (latex !== '') equations.push(addMathToken(ctx, `$$${latex}$$`));
          }
        }
        if (equations.length > 0) {
          segments.push({ tags: [], html: equations.join(' ') });
        }
        continue;
      }
      if (local === 'omath') {
        const latex = ommlToLatex(el, elNamespaces).trim();
        if (latex !== '') {
          segments.push({ tags: [], html: addMathToken(ctx, `$${latex}$`) });
        }
        continue;
      }
    }

    switch (local) {
      case 'ppr':
      case 'del':
      case 'bookmarkstart':
      case 'bookmarkend':
      case 'prooferr':
      case 'commentrangestart':
      case 'commentrangeend':
        break;
      case 'r': {
        const rPr = findChild(el, 'rPr');
        const style = resolveRunStyle(rPr, ctx);
        if (style.ignore) break;

        let runHtml = '';
        for (const rChild of el.children) {
          if (ctx.fatalError !== undefined) return '';
          if (rChild.kind !== 'element') continue;
          const rc = rChild.element;
          const rcLocal = localTagName(rc.tag);
          if (rcLocal === 't') {
            runHtml += escapeHtml(elementTextRaw(rc));
          } else if (rcLocal === 'br' || rcLocal === 'cr') {
            runHtml += '<br>';
          } else if (rcLocal === 'tab') {
            runHtml += ' ';
          } else if (rcLocal === 'drawing' || rcLocal === 'pict') {
            runHtml += extractDrawingImages(rc, collectNamespaces(el, elNamespaces), ctx);
          } else if (rcLocal === 'commentreference') {
            const commentId = getAttr(rc, 'id')?.trim();
            if (commentId !== undefined && commentId !== '' && ctx.styleMap.commentReference.kind !== 'ignore') {
              if (!ctx.referencedCommentSet.has(commentId)) {
                ctx.referencedCommentSet.add(commentId);
                ctx.referencedComments.push(commentId);
              }
              if (ctx.styleMap.commentReference.kind === 'tag') {
                const refNum = ctx.referencedComments.indexOf(commentId) + 1;
                const tag = ctx.styleMap.commentReference.tag;
                runHtml += `<${tag}>[${refNum}]</${tag}>`;
              }
            }
          } else if (rcLocal === 'footnotereference') {
            const fnId = getAttr(rc, 'id')?.trim();
            if (fnId !== undefined && fnId !== '' && ctx.footnotes.has(fnId)) {
              if (!ctx.referencedFootnoteSet.has(fnId)) {
                ctx.referencedFootnoteSet.add(fnId);
                ctx.referencedFootnotes.push(fnId);
              }
            }
          } else if (rcLocal === 'endnotereference') {
            const enId = getAttr(rc, 'id')?.trim();
            if (enId !== undefined && enId !== '' && ctx.endnotes.has(enId)) {
              if (!ctx.referencedEndnoteSet.has(enId)) {
                ctx.referencedEndnoteSet.add(enId);
                ctx.referencedEndnotes.push(enId);
              }
            }
          }
        }

        if (runHtml !== '') {
          segments.push({ tags: style.tags, html: runHtml });
        }
        break;
      }
      case 'hyperlink': {
        const hyperlinkNs = collectNamespaces(el, elNamespaces);
        const inner = renderInlineChildren(el, hyperlinkNs, ctx);
        if (inner === '') break;
        const rId = getRelAttr(el, 'id', hyperlinkNs)?.trim();
        const anchor = getAttr(el, 'anchor')?.trim();
        const rel = rId !== undefined && rId !== '' ? ctx.rels.get(rId) : undefined;
        const href = rel !== undefined ? rel.target : anchor !== undefined && anchor !== '' ? `#${anchor}` : '';
        if (href !== '') {
          segments.push({ tags: [], html: `<a href="${escapeHtml(href)}">${inner}</a>` });
        } else {
          segments.push({ tags: [], html: inner });
        }
        break;
      }
      case 'ins':
      case 'smarttag':
      case 'fldsimple': {
        const inner = renderInlineChildren(el, elNamespaces, ctx);
        if (inner !== '') segments.push({ tags: [], html: inner });
        break;
      }
      case 'sdt': {
        const content = findChild(el, 'sdtContent');
        if (content !== undefined) {
          const inner = renderInlineChildren(content, collectNamespaces(el, elNamespaces), ctx);
          if (inner !== '') segments.push({ tags: [], html: inner });
        }
        break;
      }
      default:
        break;
    }
  }

  return flushSegments(segments);
};

const renderTableElement = (
  tableEl: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  ctx: DocxRenderContext,
): string => {
  const tblNs = collectNamespaces(tableEl, namespaces);
  const rowsHtml: string[] = [];

  for (const rowEl of findChildren(tableEl, 'tr')) {
    if (ctx.fatalError !== undefined) return '';
    const rowNs = collectNamespaces(rowEl, tblNs);
    const trPr = findChild(rowEl, 'trPr');
    const isHeaderRow = trPr !== undefined && findChild(trPr, 'tblHeader') !== undefined;
    const cellTag = isHeaderRow ? 'th' : 'td';
    const cellsHtml: string[] = [];

    for (const cellEl of findChildren(rowEl, 'tc')) {
      if (ctx.fatalError !== undefined) return '';
      const cellNs = collectNamespaces(cellEl, rowNs);
      ctx.tableDepth++;
      const cellInner = renderBlockContainer(cellEl, cellNs, ctx);
      ctx.tableDepth--;
      cellsHtml.push(`<${cellTag}>${cellInner}</${cellTag}>`);

      const tcPr = findChild(cellEl, 'tcPr');
      const gridSpanEl = tcPr !== undefined ? findChild(tcPr, 'gridSpan') : undefined;
      const spanVal = gridSpanEl !== undefined ? getAttr(gridSpanEl, 'val')?.trim() : undefined;
      if (spanVal !== undefined && /^\d+$/.test(spanVal)) {
        const span = Math.min(Number.parseInt(spanVal, 10), 64);
        for (let extra = 1; extra < span; extra++) {
          cellsHtml.push(`<${cellTag}></${cellTag}>`);
        }
      }
    }

    if (cellsHtml.length > 0) {
      rowsHtml.push(`<tr>${cellsHtml.join('')}</tr>`);
    }
  }

  if (rowsHtml.length === 0) return '';
  return `<table>${rowsHtml.join('')}</table>`;
};

type ListFrame = {
  readonly ordered: boolean;
  readonly ilvl: number;
  hasOpenLi: boolean;
};

const renderBlockContainer = (
  container: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  ctx: DocxRenderContext,
): string => {
  const containerNs = collectNamespaces(container, namespaces);
  const parts: string[] = [];
  const listStack: ListFrame[] = [];

  const popListFrame = (): void => {
    const top = listStack.pop();
    if (top === undefined) return;
    if (top.hasOpenLi) {
      parts.push('</li>');
    }
    parts.push(top.ordered ? '</ol>' : '</ul>');
  };

  const closeListsDownTo = (targetLength: number): void => {
    while (listStack.length > targetLength) {
      popListFrame();
    }
  };

  const processBlocks = (parent: XmlElement, parentNs: ReadonlyMap<string, string>): void => {
    for (const child of parent.children) {
      if (ctx.fatalError !== undefined) return;
      if (child.kind !== 'element') continue;
      const el = child.element;
      const local = localTagName(el.tag);

      if (local === 'sdt') {
        const content = findChild(el, 'sdtContent');
        if (content !== undefined) {
          processBlocks(content, collectNamespaces(el, parentNs));
        }
        continue;
      }

      if (local === 'tbl') {
        closeListsDownTo(0);
        const tableHtml = renderTableElement(el, parentNs, ctx);
        if (tableHtml !== '') parts.push(tableHtml);
        continue;
      }

      if (local !== 'p') continue;

      const pPr = findChild(el, 'pPr');
      const style = resolveParagraphStyle(pPr, ctx.styles, ctx.styleMap);
      if (style.blockTarget.kind === 'ignore') {
        continue;
      }

      const inner = renderInlineChildren(el, parentNs, ctx);
      if (inner.trim() === '') continue;

      const isExplicitHeading =
        style.blockTarget.kind === 'tag' && style.blockTarget.tag !== 'p' && style.blockTarget.tag !== 'blockquote';

      if (style.numId !== undefined && !isExplicitHeading) {
        const ilvl = style.ilvl ?? 0;
        const ordered = ctx.numbering.isOrdered(style.numId, ilvl);

        while (listStack.length > 0) {
          const top = listStack[listStack.length - 1];
          if (top === undefined) break;
          if (top.ilvl > ilvl || (top.ilvl === ilvl && top.ordered !== ordered)) {
            popListFrame();
          } else {
            break;
          }
        }

        const currentTop = listStack[listStack.length - 1];
        if (currentTop === undefined) {
          listStack.push({ ordered, ilvl, hasOpenLi: false });
          parts.push(ordered ? '<ol>' : '<ul>');
        } else if (currentTop.ilvl < ilvl) {
          if (!currentTop.hasOpenLi) {
            parts.push('<li>');
            currentTop.hasOpenLi = true;
          }
          listStack.push({ ordered, ilvl, hasOpenLi: false });
          parts.push(ordered ? '<ol>' : '<ul>');
        } else if (currentTop.hasOpenLi) {
          parts.push('</li>');
          currentTop.hasOpenLi = false;
        }

        const activeFrame = listStack[listStack.length - 1];
        parts.push(`<li>${inner}`);
        if (activeFrame !== undefined) {
          activeFrame.hasOpenLi = true;
        }
        continue;
      }

      closeListsDownTo(0);
      const tag = style.blockTarget.tag;
      parts.push(`<${tag}>${inner}</${tag}>`);
    }
  };

  processBlocks(container, containerNs);
  closeListsDownTo(0);
  return parts.join('');
};

const readOptionalXml = (
  archive: GuardedZipArchive,
  entryName: string,
): Result<XmlElement | undefined, ConverterFailure> => {
  const read = archive.readEntryCaseInsensitive(entryName);
  if (!read.ok) {
    if (read.error.kind === 'resource_limit_exceeded') {
      return err(mapZipError(read.error));
    }
    return ok(undefined);
  }
  if (read.value === undefined) return ok(undefined);
  const parsed = parseXml(decodeXmlBytes(read.value));
  return ok(parsed.ok ? parsed.value : undefined);
};

const pickMathSentinel = (documentXmlText: string): string => {
  let nonce = 0;
  let candidate = '\uE000MDMATH\uE001';
  while (documentXmlText.includes(candidate)) {
    nonce++;
    candidate = `\uE000MDMATH${nonce}\uE001`;
  }
  return candidate;
};

/** Built-in pure universal DOCX converter with OMML math, styleMap, and archive guards (OD-1, OD-2, OD-6..OD-10, OD-17, OD-18, D1, D10, D19, D23, D24, I1). */
export const docxConverter: Converter = {
  name: ConverterName('DOCX'),
  priority: 'specific',
  extensions: DOCX_EXTENSIONS,
  mediaTypes: DOCX_MEDIA_TYPES,
  match: matchesDocxHint,
  convert: async (input: ConverterInput): Promise<Result<ConversionResult, ConverterFailure>> => {
    const opened = openGuardedZip(input.bytes, input.options.archiveLimits);
    if (!opened.ok) {
      return err(mapZipError(opened.error));
    }
    const archive = opened.value;

    const docRead = archive.readEntryCaseInsensitive('word/document.xml');
    if (!docRead.ok) {
      return err(mapZipError(docRead.error));
    }
    if (docRead.value === undefined) {
      return err(docxInvalid('missing word/document.xml'));
    }

    const docText = decodeXmlBytes(docRead.value);
    const docXml = parseXml(docText);
    if (!docXml.ok) {
      return err(docxInvalid('malformed word/document.xml'));
    }

    const stylesXml = readOptionalXml(archive, 'word/styles.xml');
    if (!stylesXml.ok) return stylesXml;
    const numberingXml = readOptionalXml(archive, 'word/numbering.xml');
    if (!numberingXml.ok) return numberingXml;
    const relsXml = readOptionalXml(archive, 'word/_rels/document.xml.rels');
    if (!relsXml.ok) return relsXml;
    const commentsXml = readOptionalXml(archive, 'word/comments.xml');
    if (!commentsXml.ok) return commentsXml;
    const footnotesXml = readOptionalXml(archive, 'word/footnotes.xml');
    if (!footnotesXml.ok) return footnotesXml;
    const endnotesXml = readOptionalXml(archive, 'word/endnotes.xml');
    if (!endnotesXml.ok) return endnotesXml;

    const styles = stylesXml.value !== undefined ? parseStylesXml(stylesXml.value) : new Map<string, StyleDefinition>();
    const numbering =
      numberingXml.value !== undefined ? parseNumberingXml(numberingXml.value) : { isOrdered: () => false };
    const rels =
      relsXml.value !== undefined ? parseRelationshipsXml(relsXml.value) : new Map<string, RelationshipEntry>();
    const comments = commentsXml.value !== undefined ? parseNotesXml(commentsXml.value, 'comment', false) : new Map();
    const footnotes =
      footnotesXml.value !== undefined ? parseNotesXml(footnotesXml.value, 'footnote', true) : new Map();
    const endnotes = endnotesXml.value !== undefined ? parseNotesXml(endnotesXml.value, 'endnote', true) : new Map();
    const styleMap = parseStyleMap(input.options.styleMap);

    const ctx: DocxRenderContext = {
      archive,
      styles,
      numbering,
      rels,
      comments,
      footnotes,
      endnotes,
      styleMap,
      referencedComments: [],
      referencedCommentSet: new Set(),
      referencedFootnotes: [],
      referencedFootnoteSet: new Set(),
      referencedEndnotes: [],
      referencedEndnoteSet: new Set(),
      mathTokens: [],
      mathSentinel: pickMathSentinel(docText),
      imageCache: new Map(),
      tableDepth: 0,
    };

    const docNamespaces = collectNamespaces(docXml.value, new Map());
    const bodyEl = findChild(docXml.value, 'body') ?? docXml.value;
    let html = renderBlockContainer(bodyEl, docNamespaces, ctx);
    if (ctx.fatalError !== undefined) {
      return err(ctx.fatalError);
    }

    if (ctx.referencedFootnotes.length > 0 && footnotesXml.value !== undefined) {
      const fnNs = collectNamespaces(footnotesXml.value, new Map());
      const items: string[] = [];
      for (const id of ctx.referencedFootnotes) {
        const noteEl = ctx.footnotes.get(id);
        if (noteEl === undefined) continue;
        const noteHtml = renderBlockContainer(noteEl, fnNs, ctx);
        if (ctx.fatalError !== undefined) return err(ctx.fatalError);
        if (noteHtml !== '') items.push(noteHtml);
      }
      if (items.length > 0) html += items.join('');
    }

    if (ctx.referencedEndnotes.length > 0 && endnotesXml.value !== undefined) {
      const enNs = collectNamespaces(endnotesXml.value, new Map());
      const items: string[] = [];
      for (const id of ctx.referencedEndnotes) {
        const noteEl = ctx.endnotes.get(id);
        if (noteEl === undefined) continue;
        const noteHtml = renderBlockContainer(noteEl, enNs, ctx);
        if (ctx.fatalError !== undefined) return err(ctx.fatalError);
        if (noteHtml !== '') items.push(noteHtml);
      }
      if (items.length > 0) html += items.join('');
    }

    if (ctx.referencedComments.length > 0 && commentsXml.value !== undefined) {
      const cmNs = collectNamespaces(commentsXml.value, new Map());
      const items: string[] = [];
      for (const id of ctx.referencedComments) {
        const commentEl = ctx.comments.get(id);
        if (commentEl === undefined) continue;
        const commentHtml = renderBlockContainer(commentEl, cmNs, ctx);
        if (ctx.fatalError !== undefined) return err(ctx.fatalError);
        if (commentHtml !== '') items.push(commentHtml);
      }
      if (items.length > 0) html += items.join('');
    }

    const converted = htmlToMarkdown(html, input.options);
    let markdown = converted.markdown;
    if (ctx.mathTokens.length > 0) {
      for (let i = 0; i < ctx.mathTokens.length; i++) {
        const token = `${ctx.mathSentinel}${i}${ctx.mathSentinel}`;
        const replacement = ctx.mathTokens[i] ?? '';
        markdown = markdown.replaceAll(token, () => replacement);
      }
    }

    const warnings: readonly ConversionWarning[] = converted.warnings;
    return ok({
      markdown,
      warnings,
    });
  },
};
