import { ConverterName, ok } from '../shared/types.ts';
import type { Converter, ConverterInput } from './nouns.ts';
import { baseMediaType, decodeBytes } from './plain-text.ts';

const CSV_EXTENSIONS: readonly string[] = ['.csv'];
const CSV_MEDIA_TYPES: readonly string[] = ['application/csv', 'text/csv'];

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const matchesCsv = (input: ConverterInput): boolean => {
  const extension = input.streamInfo.extension;
  if (extension !== undefined && CSV_EXTENSIONS.includes(normalizeExtension(extension))) {
    return true;
  }

  const mediaType = baseMediaType(input.streamInfo.mediaType);
  if (mediaType !== undefined && CSV_MEDIA_TYPES.includes(mediaType)) {
    return true;
  }

  return false;
};

/** RFC 4180 CSV parser handling quoted fields, doubled quotes, and embedded line breaks. */
const parseCsvRecords = (text: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let atFieldStart = true;
  let hasRowContent = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === undefined) continue;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      hasRowContent = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      atFieldStart = true;
      hasRowContent = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i++;
      }
      if (hasRowContent) {
        row.push(field);
        rows.push(row);
      } else {
        rows.push([]);
      }
      row = [];
      field = '';
      atFieldStart = true;
      hasRowContent = false;
    } else {
      field += ch;
      atFieldStart = false;
      hasRowContent = true;
    }
  }

  if (hasRowContent) {
    row.push(field);
    rows.push(row);
  }

  return rows;
};

const isEmptyRow = (row: readonly string[]): boolean => row.length === 0;

const trimOuterBlankRows = (rows: readonly string[][]): string[][] => {
  let start = 0;
  while (start < rows.length && isEmptyRow(rows[start] ?? [])) {
    start++;
  }
  if (start === rows.length) return [];

  const headerRow = rows[start];
  if (headerRow === undefined) return [];

  let bodyStart = start + 1;
  while (bodyStart < rows.length && isEmptyRow(rows[bodyStart] ?? [])) {
    bodyStart++;
  }

  let end = rows.length;
  while (end > bodyStart && isEmptyRow(rows[end - 1] ?? [])) {
    end--;
  }

  return [headerRow, ...rows.slice(bodyStart, end)].map((r) => [...r]);
};

const escapeTableCell = (value: string): string =>
  value.replace(/(?<!\\)(\\*)\|/g, (_match, slashes: string) => `${slashes}${slashes}\\|`).replace(/\r\n|\n|\r/g, ' ');

/** Built-in CSV converter producing GFM Markdown tables (CC-11, D14, D18). */
export const csvConverter: Converter = {
  name: ConverterName('CSV'),
  priority: 'specific',
  extensions: CSV_EXTENSIONS,
  mediaTypes: CSV_MEDIA_TYPES,
  match: matchesCsv,
  convert: async (input) => {
    const decoded = decodeBytes(input.bytes, input.streamInfo.charset);
    if (!decoded.ok) return decoded;

    const content = decoded.value.startsWith('\ufeff') ? decoded.value.slice(1) : decoded.value;
    const rows = trimOuterBlankRows(parseCsvRecords(content));

    if (rows.length === 0) {
      return ok({ markdown: '', warnings: [] });
    }

    const numColumns = rows.reduce((max, row) => Math.max(max, row.length), 0);
    for (const row of rows) {
      while (row.length < numColumns) {
        row.push('');
      }
    }

    const header = rows[0] ?? [];
    const lines: string[] = [
      `| ${header.map(escapeTableCell).join(' | ')} |`,
      `| ${Array.from({ length: numColumns }, () => '---').join(' | ')} |`,
    ];

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i] ?? [];
      lines.push(`| ${row.map(escapeTableCell).join(' | ')} |`);
    }

    return ok({ markdown: lines.join('\n'), warnings: [] });
  },
};
