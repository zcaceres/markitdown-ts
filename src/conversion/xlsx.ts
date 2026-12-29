import { ConverterName, err, ok, type Result } from '../shared/types.ts';
import type { ConversionResult, Converter, ConverterFailure, ConverterInput } from './nouns.ts';
import { baseMediaType, decodeBytes } from './plain-text.ts';
import { elementTextRaw, findChild, findChildren, localTagName, parseXml, type XmlElement } from './xml.ts';
import { openGuardedZip, type ZipGuardError } from './zip-guard.ts';

const XLSX_EXTENSIONS: readonly string[] = ['.xlsx'];
const XLSX_MEDIA_TYPES: readonly string[] = ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];

export type SpreadsheetSheet = {
  readonly name: string;
  readonly rows: readonly (readonly string[])[];
};

const escapeTableCell = (text: string): string =>
  text
    .replace(/(?<!\\)(\\*)\|/g, (_match, backslashes: string) => `${backslashes}${backslashes}\\|`)
    .replace(/\r\n|\r|\n/g, ' ')
    .trim();

/** Format parsed spreadsheet sheets into upstream-aligned `## <Sheet>` GFM tables (OD-11, OD-12, D10, D24). */
export const formatSheetsMarkdown = (sheets: readonly SpreadsheetSheet[]): string => {
  const sections: string[] = [];

  for (const sheet of sheets) {
    const cleanedRows: string[][] = [];
    for (const row of sheet.rows) {
      const cells = row.map((cell) => escapeTableCell(cell));
      while (cells.length > 0 && cells[cells.length - 1] === '') {
        cells.pop();
      }
      if (cells.length > 0) {
        cleanedRows.push(cells);
      }
    }

    if (cleanedRows.length === 0) {
      sections.push(`## ${sheet.name}`);
      continue;
    }

    const maxCols = cleanedRows.reduce((max, row) => Math.max(max, row.length), 0);
    if (maxCols === 0) {
      sections.push(`## ${sheet.name}`);
      continue;
    }

    const padRow = (row: readonly string[]): string[] => {
      const padded = [...row];
      while (padded.length < maxCols) padded.push('');
      return padded;
    };

    const header = padRow(cleanedRows[0] ?? []);
    const separator = Array.from({ length: maxCols }, () => '---');
    const lines = [
      `## ${sheet.name}`,
      `| ${header.join(' | ')} |`,
      `| ${separator.join(' | ')} |`,
      ...cleanedRows.slice(1).map((row) => `| ${padRow(row).join(' | ')} |`),
    ];
    sections.push(lines.join('\n'));
  }

  return sections.join('\n\n');
};

const XML_SPAN_OR_SHEET_VIEW =
  /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<(?:[A-Za-z0-9_-]+:)?sheetView(?=[\s/>])[^>]*>/g;
const ATTR_OR_SHOW_ZEROES = /"[^"]*"|'[^']*'|(?<=[\s])showZeroes(\s*=)/g;

/** Repair legacy misspelled `showZeroes` attributes inside `<sheetView>` start tags only (OD-11, D24). */
export const repairSheetViewShowZeroes = (xml: string): string =>
  xml.replace(XML_SPAN_OR_SHEET_VIEW, (match) => {
    if (match.startsWith('<![CDATA[') || match.startsWith('<!--')) {
      return match;
    }
    return match.replace(ATTR_OR_SHOW_ZEROES, (part, eq: string | undefined) =>
      eq !== undefined ? `showZeros${eq}` : part,
    );
  });

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const matchesXlsxHint = (input: ConverterInput): boolean => {
  const ext = input.streamInfo.extension;
  if (ext !== undefined && XLSX_EXTENSIONS.includes(normalizeExtension(ext))) {
    return true;
  }
  const mediaType = baseMediaType(input.streamInfo.mediaType);
  return mediaType !== undefined && XLSX_MEDIA_TYPES.includes(mediaType);
};

const mapZipError = (error: ZipGuardError): ConverterFailure => {
  if (error.kind === 'resource_limit_exceeded') {
    return { kind: 'resource_limit_exceeded', message: error.message };
  }
  return { kind: 'conversion_failed', message: `invalid XLSX: ${error.message}`, stopFallback: true };
};

const xlsxInvalid = (reason: string): ConverterFailure => ({
  kind: 'conversion_failed',
  message: `invalid XLSX: ${reason}`,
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

const getAttr = (element: XmlElement, localName: string): string | undefined => {
  const target = localName.toLowerCase();
  for (const [key, value] of element.attrs) {
    const colonIdx = key.indexOf(':');
    const local = (colonIdx === -1 ? key : key.slice(colonIdx + 1)).toLowerCase();
    if (local === target) return value;
  }
  return undefined;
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

const resolveXlTarget = (target: string): string | undefined => {
  const trimmed = target.trim();
  if (trimmed === '' || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return undefined;
  const combined = trimmed.startsWith('/') ? trimmed.slice(1) : `xl/${trimmed}`;
  return normalizePosixPath(combined);
};

const extractRichText = (container: XmlElement): string => {
  let out = '';
  const walk = (node: XmlElement): void => {
    for (const child of node.children) {
      if (child.kind !== 'element') continue;
      const local = localTagName(child.element.tag);
      if (local === 'rph' || local === 'phoneticpr') continue;
      if (local === 't') {
        out += elementTextRaw(child.element);
      } else {
        walk(child.element);
      }
    }
  };
  walk(container);
  return out;
};

const parseSharedStrings = (root: XmlElement): readonly string[] => {
  const strings: string[] = [];
  for (const si of findChildren(root, 'si')) {
    strings.push(extractRichText(si));
  }
  return strings;
};

type XlRelationship = {
  readonly target: string;
  readonly external: boolean;
};

const parseRelationships = (root: XmlElement): ReadonlyMap<string, XlRelationship> => {
  const rels = new Map<string, XlRelationship>();
  for (const rel of findChildren(root, 'Relationship')) {
    const id = rel.attrs.get('Id')?.trim();
    const target = rel.attrs.get('Target')?.trim();
    const mode = rel.attrs.get('TargetMode')?.trim().toLowerCase();
    if (id !== undefined && id !== '' && target !== undefined && target !== '') {
      rels.set(id, { target, external: mode === 'external' });
    }
  }
  return rels;
};

const columnLettersToIndex = (letters: string): number | undefined => {
  if (letters === '' || !/^[A-Za-z]+$/.test(letters)) return undefined;
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.toUpperCase().charCodeAt(i) - 64;
    col = col * 26 + code;
  }
  return col - 1;
};

const parseCellColumn = (ref: string | undefined, fallbackCol: number): number => {
  if (ref === undefined || ref === '') return fallbackCol;
  const match = /^([A-Za-z]+)\d+$/.exec(ref.trim());
  const col = match?.[1] !== undefined ? columnLettersToIndex(match[1]) : undefined;
  return col ?? fallbackCol;
};

const formatNumericString = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed === '-0') return '0';
  return trimmed;
};

const parseWorksheetRows = (root: XmlElement, sharedStrings: readonly string[]): readonly (readonly string[])[] => {
  const sheetData = findChild(root, 'sheetData');
  if (sheetData === undefined) return [];

  const rows: string[][] = [];
  for (const rowEl of findChildren(sheetData, 'row')) {
    const rowCells: string[] = [];
    let nextCol = 0;

    for (const cellEl of findChildren(rowEl, 'c')) {
      const ref = cellEl.attrs.get('r');
      const colIdx = parseCellColumn(ref, nextCol);
      nextCol = colIdx + 1;

      const cellType = (cellEl.attrs.get('t') ?? '').trim();
      let value = '';

      if (cellType === 's') {
        const vEl = findChild(cellEl, 'v');
        const idxRaw = vEl !== undefined ? elementTextRaw(vEl).trim() : '';
        if (/^\d+$/.test(idxRaw)) {
          value = sharedStrings[Number.parseInt(idxRaw, 10)] ?? '';
        }
      } else if (cellType === 'inlineStr') {
        const isEl = findChild(cellEl, 'is');
        if (isEl !== undefined) {
          value = extractRichText(isEl);
        }
      } else if (cellType === 'b') {
        const vEl = findChild(cellEl, 'v');
        const raw = vEl !== undefined ? elementTextRaw(vEl).trim().toLowerCase() : '';
        if (raw === '1' || raw === 'true') value = 'TRUE';
        else if (raw === '0' || raw === 'false') value = 'FALSE';
      } else if (cellType === 'str' || cellType === 'e') {
        const vEl = findChild(cellEl, 'v');
        value = vEl !== undefined ? elementTextRaw(vEl) : '';
      } else {
        const vEl = findChild(cellEl, 'v');
        value = vEl !== undefined ? formatNumericString(elementTextRaw(vEl)) : '';
      }

      if (colIdx >= 0 && colIdx < 16_384) {
        while (rowCells.length <= colIdx) rowCells.push('');
        rowCells[colIdx] = value;
      }
    }

    if (rowCells.some((cell) => cell.trim() !== '')) {
      rows.push(rowCells);
    }
  }

  return rows;
};

/** Built-in pure universal XLSX converter over openGuardedZip and xml.ts (OD-1, OD-2, OD-11, OD-17, OD-18, D1, D10, D19, D23, D24, I1). */
export const xlsxConverter: Converter = {
  name: ConverterName('XLSX'),
  priority: 'specific',
  extensions: XLSX_EXTENSIONS,
  mediaTypes: XLSX_MEDIA_TYPES,
  match: matchesXlsxHint,
  convert: async (input: ConverterInput): Promise<Result<ConversionResult, ConverterFailure>> => {
    const opened = openGuardedZip(input.bytes, input.options.archiveLimits);
    if (!opened.ok) {
      return err(mapZipError(opened.error));
    }
    const archive = opened.value;

    const wbRead = archive.readEntryCaseInsensitive('xl/workbook.xml');
    if (!wbRead.ok) {
      return err(mapZipError(wbRead.error));
    }
    if (wbRead.value === undefined) {
      return err(xlsxInvalid('missing xl/workbook.xml'));
    }

    const wbXml = parseXml(decodeXmlBytes(wbRead.value));
    if (!wbXml.ok) {
      return err(xlsxInvalid('malformed xl/workbook.xml'));
    }

    const relsRead = archive.readEntryCaseInsensitive('xl/_rels/workbook.xml.rels');
    if (!relsRead.ok) {
      return err(mapZipError(relsRead.error));
    }
    const relsParsed = relsRead.value !== undefined ? parseXml(decodeXmlBytes(relsRead.value)) : undefined;
    const rels = relsParsed?.ok ? parseRelationships(relsParsed.value) : new Map<string, XlRelationship>();

    const sstRead = archive.readEntryCaseInsensitive('xl/sharedStrings.xml');
    if (!sstRead.ok) {
      return err(mapZipError(sstRead.error));
    }
    const sstParsed = sstRead.value !== undefined ? parseXml(decodeXmlBytes(sstRead.value)) : undefined;
    const sharedStrings = sstParsed?.ok ? parseSharedStrings(sstParsed.value) : [];

    const sheetsContainer = findChild(wbXml.value, 'sheets');
    const sheetElements = sheetsContainer !== undefined ? findChildren(sheetsContainer, 'sheet') : [];

    const sheets: SpreadsheetSheet[] = [];
    for (let i = 0; i < sheetElements.length; i++) {
      const sheetEl = sheetElements[i];
      if (sheetEl === undefined) continue;
      const name = sheetEl.attrs.get('name')?.trim() || `Sheet${i + 1}`;
      const relId = getAttr(sheetEl, 'id')?.trim();
      const rel = relId !== undefined && relId !== '' ? rels.get(relId) : undefined;
      if (rel?.external) continue;
      const resolvedPath = rel !== undefined ? resolveXlTarget(rel.target) : `xl/worksheets/sheet${i + 1}.xml`;
      if (resolvedPath === undefined) continue;

      const sheetRead = archive.readEntryCaseInsensitive(resolvedPath);
      if (!sheetRead.ok) {
        return err(mapZipError(sheetRead.error));
      }
      if (sheetRead.value === undefined) {
        return err(xlsxInvalid(`missing worksheet "${name}"`));
      }

      const rawSheetText = decodeXmlBytes(sheetRead.value);
      const repairedText = rawSheetText.includes('showZeroes') ? repairSheetViewShowZeroes(rawSheetText) : rawSheetText;
      const sheetXml = parseXml(repairedText);
      if (!sheetXml.ok) {
        return err(xlsxInvalid(`malformed worksheet "${name}"`));
      }

      const rows = parseWorksheetRows(sheetXml.value, sharedStrings);
      sheets.push({ name, rows });
    }

    return ok({
      markdown: formatSheetsMarkdown(sheets),
      warnings: [],
    });
  },
};
