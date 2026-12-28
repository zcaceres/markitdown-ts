import { err, ok, type Result } from '../shared/types.ts';
import { decodeHtmlEntities } from './html.ts';

const MAX_XML_NESTING_DEPTH = 256;

export type XmlElement = {
  readonly tag: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: XmlNode[];
};

export type XmlNode =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'element'; readonly element: XmlElement };

const isXmlSpace = (ch: string | undefined): boolean => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
const isXmlNameStart = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z_:]/.test(ch);
const isXmlNameChar = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9._:-]/.test(ch);

export const decodeXmlEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match) => decodeHtmlEntities(match));

/** Pure, iterative, XXE-safe XML parser (ignores DTD entity declarations, bounded nesting depth). */
export const parseXml = (source: string): Result<XmlElement, string> => {
  const len = source.length;
  let pos = 0;
  let root: XmlElement | undefined;
  const stack: XmlElement[] = [];

  const skipSpaces = (): void => {
    while (pos < len && isXmlSpace(source[pos])) pos++;
  };

  while (pos < len) {
    const current = stack[stack.length - 1];
    if (current === undefined) {
      skipSpaces();
      if (pos >= len) break;
      if (source[pos] !== '<') {
        return err('malformed XML');
      }
    }

    const lt = source.indexOf('<', pos);
    if (lt === -1) {
      const trailing = source.slice(pos);
      if (current === undefined) {
        if (trailing.trim() !== '') return err('malformed XML');
        break;
      }
      current.children.push({ kind: 'text', text: decodeXmlEntities(trailing) });
      pos = len;
      break;
    }

    if (lt > pos) {
      const textChunk = source.slice(pos, lt);
      if (current === undefined) {
        if (textChunk.trim() !== '') return err('malformed XML');
      } else {
        current.children.push({ kind: 'text', text: decodeXmlEntities(textChunk) });
      }
      pos = lt;
    }

    if (source.startsWith('<!--', pos)) {
      const end = source.indexOf('-->', pos + 4);
      if (end === -1) return err('malformed XML');
      pos = end + 3;
      continue;
    }

    if (source.startsWith('<?', pos)) {
      const end = source.indexOf('?>', pos + 2);
      if (end === -1) return err('malformed XML');
      pos = end + 2;
      continue;
    }

    if (source.startsWith('<![CDATA[', pos)) {
      if (current === undefined) return err('malformed XML');
      const end = source.indexOf(']]>', pos + 9);
      if (end === -1) return err('malformed XML');
      current.children.push({ kind: 'text', text: source.slice(pos + 9, end) });
      pos = end + 3;
      continue;
    }

    if (source.startsWith('<!DOCTYPE', pos) || source.startsWith('<!doctype', pos)) {
      if (current !== undefined) return err('malformed XML');
      pos += 9;
      let bracketDepth = 0;
      let closed = false;
      while (pos < len) {
        if (source.startsWith('<!--', pos)) {
          const commentEnd = source.indexOf('-->', pos + 4);
          if (commentEnd === -1) return err('malformed XML');
          pos = commentEnd + 3;
          continue;
        }
        if (source.startsWith('<?', pos)) {
          const piEnd = source.indexOf('?>', pos + 2);
          if (piEnd === -1) return err('malformed XML');
          pos = piEnd + 2;
          continue;
        }
        const ch = source[pos];
        if (ch === '"' || ch === "'") {
          const quoteEnd = source.indexOf(ch, pos + 1);
          if (quoteEnd === -1) return err('malformed XML');
          pos = quoteEnd + 1;
          continue;
        }
        if (ch === '[') {
          bracketDepth++;
        } else if (ch === ']') {
          if (bracketDepth > 0) bracketDepth--;
        } else if (ch === '>' && bracketDepth === 0) {
          pos++;
          closed = true;
          break;
        }
        pos++;
      }
      if (!closed) return err('malformed XML');
      continue;
    }

    if (source.startsWith('</', pos)) {
      pos += 2;
      const nameStart = pos;
      if (!isXmlNameStart(source[pos])) return err('malformed XML');
      while (pos < len && isXmlNameChar(source[pos])) pos++;
      const closeTag = source.slice(nameStart, pos);
      skipSpaces();
      if (source[pos] !== '>') return err('malformed XML');
      pos++;

      const openEl = stack.pop();
      if (openEl === undefined || openEl.tag !== closeTag) {
        return err('malformed XML');
      }
      continue;
    }

    pos += 1;
    const nameStart = pos;
    if (!isXmlNameStart(source[pos])) return err('malformed XML');
    while (pos < len && isXmlNameChar(source[pos])) pos++;
    const tag = source.slice(nameStart, pos);

    const attrs = new Map<string, string>();
    let selfClosing = false;
    let tagClosed = false;

    while (pos < len) {
      skipSpaces();
      if (pos >= len) return err('malformed XML');

      if (source[pos] === '>') {
        pos++;
        tagClosed = true;
        break;
      }
      if (source[pos] === '/' && source[pos + 1] === '>') {
        pos += 2;
        selfClosing = true;
        tagClosed = true;
        break;
      }

      const attrStart = pos;
      if (!isXmlNameStart(source[pos])) return err('malformed XML');
      while (pos < len && isXmlNameChar(source[pos])) pos++;
      const attrName = source.slice(attrStart, pos);
      skipSpaces();
      if (source[pos] !== '=') return err('malformed XML');
      pos++;
      skipSpaces();

      const quote = source[pos];
      if (quote !== '"' && quote !== "'") return err('malformed XML');
      pos++;
      const valStart = pos;
      const valEnd = source.indexOf(quote, pos);
      if (valEnd === -1) return err('malformed XML');
      const attrVal = decodeXmlEntities(source.slice(valStart, valEnd));
      attrs.set(attrName, attrVal);
      pos = valEnd + 1;
    }

    if (!tagClosed) return err('malformed XML');

    const element: XmlElement = { tag, attrs, children: [] };
    if (current === undefined) {
      if (root !== undefined) return err('malformed XML');
      root = element;
    } else {
      current.children.push({ kind: 'element', element });
    }

    if (!selfClosing) {
      stack.push(element);
      if (stack.length > MAX_XML_NESTING_DEPTH) {
        return err('malformed XML');
      }
    }
  }

  if (stack.length !== 0 || root === undefined) {
    return err('malformed XML');
  }

  return ok(root);
};

export const localTagName = (tag: string): string => {
  const colonIdx = tag.indexOf(':');
  return (colonIdx === -1 ? tag : tag.slice(colonIdx + 1)).toLowerCase();
};

export const findChild = (parent: XmlElement, name: string): XmlElement | undefined => {
  const lower = name.toLowerCase();
  for (const child of parent.children) {
    if (child.kind === 'element') {
      if (
        child.element.tag.toLowerCase() === lower ||
        (!lower.includes(':') && localTagName(child.element.tag) === lower)
      ) {
        return child.element;
      }
    }
  }
  return undefined;
};

export const findChildren = (parent: XmlElement, name: string): XmlElement[] => {
  const lower = name.toLowerCase();
  const matches: XmlElement[] = [];
  for (const child of parent.children) {
    if (child.kind === 'element') {
      if (
        child.element.tag.toLowerCase() === lower ||
        (!lower.includes(':') && localTagName(child.element.tag) === lower)
      ) {
        matches.push(child.element);
      }
    }
  }
  return matches;
};

export const elementTextRaw = (element: XmlElement): string => {
  let out = '';
  for (const child of element.children) {
    if (child.kind === 'text') {
      out += child.text;
    } else {
      out += elementTextRaw(child.element);
    }
  }
  return out;
};

export const elementText = (element: XmlElement): string => elementTextRaw(element).trim();

export const collectNamespaces = (
  element: XmlElement,
  inherited: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> => {
  let map: Map<string, string> | undefined;
  for (const [key, value] of element.attrs) {
    if (key === 'xmlns') {
      if (map === undefined) map = new Map(inherited);
      map.set('', value.trim());
    } else if (key.startsWith('xmlns:') && key.length > 6) {
      if (map === undefined) map = new Map(inherited);
      map.set(key.slice(6), value.trim());
    }
  }
  return map ?? inherited;
};

export const findChildByNamespace = (
  parent: XmlElement,
  namespaces: ReadonlyMap<string, string>,
  namespaceUri: string,
  localName: string,
  fallbackQualifiedName: string,
): XmlElement | undefined => {
  const targetLocal = localName.toLowerCase();
  const fallbackLower = fallbackQualifiedName.toLowerCase();
  for (const child of parent.children) {
    if (child.kind !== 'element') continue;
    const el = child.element;
    if (localTagName(el.tag) !== targetLocal) continue;
    const elNamespaces = collectNamespaces(el, namespaces);
    const colonIdx = el.tag.indexOf(':');
    const prefix = colonIdx === -1 ? '' : el.tag.slice(0, colonIdx);
    const resolvedUri = elNamespaces.get(prefix);
    if (resolvedUri === namespaceUri) {
      return el;
    }
    if (resolvedUri === undefined && el.tag.toLowerCase() === fallbackLower) {
      return el;
    }
  }
  return undefined;
};
