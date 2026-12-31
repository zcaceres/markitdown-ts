import { ok, type Result } from '../shared/types.ts';
import type { PdfCharacterBudget, PdfExtractError, PdfExtractedPage, PdfWord } from './nouns.ts';

const PARTIAL_NUMBERING_PATTERN = /^\.\d+$/;
const Y_TOLERANCE = 5;
const ROW_X_GROUP_GAP = 50;
const PARAGRAPH_WIDTH_RATIO = 0.55;
const PARAGRAPH_MIN_CHARS = 60;
const COLUMN_ALIGN_TOLERANCE = 40;
const COLUMN_BOUNDARY_MARGIN = 20;
const MIN_TABLE_ROW_RATIO = 0.2;

type RowInfo = {
  readonly yKey: number;
  readonly words: readonly PdfWord[];
  readonly text: string;
  readonly xGroups: readonly number[];
  readonly isParagraph: boolean;
  readonly numColumns: number;
  readonly hasPartialNumbering: boolean;
  isTableRow: boolean;
};

type TableRegion = {
  readonly start: number;
  readonly end: number;
};

const computeGlobalColumns = (rowInfos: readonly RowInfo[], pageWidth: number): readonly number[] | null => {
  const allTableXPositions: number[] = [];
  for (const info of rowInfos) {
    if (info.numColumns >= 3 && !info.isParagraph) {
      for (const x of info.xGroups) {
        allTableXPositions.push(x);
      }
    }
  }

  if (allTableXPositions.length === 0) return null;

  allTableXPositions.sort((a, b) => a - b);

  const gaps: number[] = [];
  for (let i = 0; i < allTableXPositions.length - 1; i++) {
    const current = allTableXPositions[i];
    const next = allTableXPositions[i + 1];
    if (current === undefined || next === undefined) continue;
    const gap = next - current;
    if (gap > 5) {
      gaps.push(gap);
    }
  }

  let adaptiveTolerance = 35;
  if (gaps.length >= 3) {
    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const percentile70 = sortedGaps[Math.floor(sortedGaps.length * 0.7)];
    if (percentile70 !== undefined) {
      adaptiveTolerance = Math.max(25, Math.min(50, percentile70));
    }
  }

  const globalColumns: number[] = [];
  for (const x of allTableXPositions) {
    const last = globalColumns[globalColumns.length - 1];
    if (last === undefined || x - last > adaptiveTolerance) {
      globalColumns.push(x);
    }
  }

  if (globalColumns.length <= 1) return null;

  const firstCol = globalColumns[0];
  const lastCol = globalColumns[globalColumns.length - 1];
  if (firstCol === undefined || lastCol === undefined) return null;

  const contentWidth = lastCol - firstCol;
  const avgColWidth = contentWidth / globalColumns.length;
  if (avgColWidth < 30) return null;

  const columnsPerInch = globalColumns.length / (contentWidth / 72);
  if (columnsPerInch > 10) return null;

  const adaptiveMaxColumns = Math.max(15, Math.floor(20 * (pageWidth / 612)));
  if (globalColumns.length > adaptiveMaxColumns) return null;

  return globalColumns;
};

const extractCells = (info: RowInfo, globalColumns: readonly number[]): string[] => {
  const numCols = globalColumns.length;
  const cells = Array.from({ length: numCols }, () => '');

  for (const word of info.words) {
    let assignedCol = numCols - 1;
    for (let colIdx = 0; colIdx < numCols - 1; colIdx++) {
      const colEnd = globalColumns[colIdx + 1];
      if (colEnd !== undefined && word.x0 < colEnd - COLUMN_BOUNDARY_MARGIN) {
        assignedCol = colIdx;
        break;
      }
    }
    const existing = cells[assignedCol] ?? '';
    cells[assignedCol] = existing.length > 0 ? `${existing} ${word.text}` : word.text;
  }

  return cells;
};

/**
 * Extract structured form and borderless-table Markdown from a PDF page's positioned words,
 * following upstream microsoft/markitdown v0.1.10 adaptive X-column clustering and pre-padding
 * output-limit guards (PD-7, PD-8, PD-12, D28, D29, I3).
 *
 * Returns ok(null) when the page does not contain form/table structure (zero output budget consumed).
 */
export const extractFormPage = (
  page: PdfExtractedPage,
  budget: PdfCharacterBudget,
): Result<string | null, PdfExtractError> => {
  const budgetCheck = budget.check();
  if (!budgetCheck.ok) return budgetCheck;

  if (page.words.length === 0) {
    return ok(null);
  }

  const rowsByY = new Map<number, PdfWord[]>();
  for (const word of page.words) {
    const yKey = Math.round(word.top / Y_TOLERANCE) * Y_TOLERANCE;
    const bucket = rowsByY.get(yKey);
    if (bucket !== undefined) {
      bucket.push(word);
    } else {
      rowsByY.set(yKey, [word]);
    }
  }

  const sortedYKeys = [...rowsByY.keys()].sort((a, b) => a - b);
  const pageWidth = page.width > 0 ? page.width : 612;

  const rowInfos: RowInfo[] = [];
  for (const yKey of sortedYKeys) {
    const bucket = rowsByY.get(yKey);
    if (bucket === undefined || bucket.length === 0) continue;

    const rowWords = [...bucket].sort((a, b) => a.x0 - b.x0);
    const firstWord = rowWords[0];
    const lastWord = rowWords[rowWords.length - 1];
    if (firstWord === undefined || lastWord === undefined) continue;

    const lineWidth = lastWord.x1 - firstWord.x0;
    const combinedText = rowWords.map((w) => w.text).join(' ');

    const xGroups: number[] = [];
    for (const word of rowWords) {
      const lastGroup = xGroups[xGroups.length - 1];
      if (lastGroup === undefined || word.x0 - lastGroup > ROW_X_GROUP_GAP) {
        xGroups.push(word.x0);
      }
    }

    const isParagraph = lineWidth > pageWidth * PARAGRAPH_WIDTH_RATIO && combinedText.length > PARAGRAPH_MIN_CHARS;
    const hasPartialNumbering = PARTIAL_NUMBERING_PATTERN.test(firstWord.text.trim());

    rowInfos.push({
      yKey,
      words: rowWords,
      text: combinedText,
      xGroups,
      isParagraph,
      numColumns: xGroups.length,
      hasPartialNumbering,
      isTableRow: false,
    });
  }

  const globalColumns = computeGlobalColumns(rowInfos, pageWidth);
  if (globalColumns === null) {
    return ok(null);
  }

  for (const info of rowInfos) {
    if (info.isParagraph || info.hasPartialNumbering) {
      info.isTableRow = false;
      continue;
    }

    const alignedColumns = new Set<number>();
    for (const word of info.words) {
      for (let colIdx = 0; colIdx < globalColumns.length; colIdx++) {
        const colX = globalColumns[colIdx];
        if (colX !== undefined && Math.abs(word.x0 - colX) < COLUMN_ALIGN_TOLERANCE) {
          alignedColumns.add(colIdx);
          break;
        }
      }
    }

    info.isTableRow = alignedColumns.size >= 2;
  }

  const tableRegions: TableRegion[] = [];
  let i = 0;
  while (i < rowInfos.length) {
    const info = rowInfos[i];
    if (info?.isTableRow) {
      const start = i;
      while (i < rowInfos.length && rowInfos[i]?.isTableRow) {
        i++;
      }
      tableRegions.push({ start, end: i });
    } else {
      i++;
    }
  }

  const totalTableRows = tableRegions.reduce((sum, region) => sum + (region.end - region.start), 0);
  if (rowInfos.length > 0 && totalTableRows / rowInfos.length < MIN_TABLE_ROW_RATIO) {
    return ok(null);
  }

  const regionByStart = new Map<number, TableRegion>();
  for (const region of tableRegions) {
    regionByStart.set(region.start, region);
  }

  const lines: string[] = [];
  const appendLine = (line: string): Result<void, PdfExtractError> => {
    const prefixLen = lines.length > 0 ? 1 : 0;
    const step = budget.addOutputChars(prefixLen + line.length);
    if (!step.ok) return step;
    lines.push(line);
    return ok(undefined);
  };

  const numCols = globalColumns.length;
  let idx = 0;
  while (idx < rowInfos.length) {
    const region = regionByStart.get(idx);
    if (region !== undefined) {
      const rowCount = region.end - region.start;
      const prefixLen = lines.length > 0 ? 1 : 0;

      // Stage 1: Check minimum possible table size before allocating table cell arrays (D29, I3).
      const minimumSize = (6 * numCols + 1) * (rowCount + 1) + rowCount;
      const minCheck = budget.checkOutputAddition(prefixLen + minimumSize);
      if (!minCheck.ok) return minCheck;

      const tableData: string[][] = [];
      for (let rowIdx = region.start; rowIdx < region.end; rowIdx++) {
        const rowInfo = rowInfos[rowIdx];
        if (rowInfo !== undefined) {
          tableData.push(extractCells(rowInfo, globalColumns));
        }
      }

      if (tableData.length > 0) {
        const colWidths = Array.from({ length: numCols }, () => 3);
        for (const row of tableData) {
          for (let colIdx = 0; colIdx < numCols; colIdx++) {
            const cellLen = (row[colIdx] ?? '').length;
            const currentWidth = colWidths[colIdx] ?? 3;
            if (cellLen > currentWidth) {
              colWidths[colIdx] = cellLen;
            }
          }
        }

        // Stage 2: Check exact padded table size before allocating padded row strings (D29, I3).
        const rowSize = 2 + colWidths.reduce((sum, w) => sum + w, 0) + 3 * (numCols - 1) + 2;
        const exactTableSize = rowSize * (tableData.length + 1) + tableData.length;
        const exactCheck = budget.checkOutputAddition(prefixLen + exactTableSize);
        if (!exactCheck.ok) return exactCheck;

        const header = tableData[0];
        if (header !== undefined) {
          const headerLine = `| ${header.map((cell, c) => cell.padEnd(colWidths[c] ?? 3)).join(' | ')} |`;
          const headerStep = appendLine(headerLine);
          if (!headerStep.ok) return headerStep;

          const separatorLine = `| ${colWidths.map((w) => '-'.repeat(w)).join(' | ')} |`;
          const sepStep = appendLine(separatorLine);
          if (!sepStep.ok) return sepStep;

          for (let r = 1; r < tableData.length; r++) {
            const row = tableData[r];
            if (row === undefined) continue;
            const rowLine = `| ${row.map((cell, c) => cell.padEnd(colWidths[c] ?? 3)).join(' | ')} |`;
            const rowStep = appendLine(rowLine);
            if (!rowStep.ok) return rowStep;
          }
        }
      }

      idx = region.end;
      continue;
    }

    const rowInfo = rowInfos[idx];
    if (rowInfo !== undefined) {
      const lineStep = appendLine(rowInfo.text);
      if (!lineStep.ok) return lineStep;
    }
    idx++;
  }

  return ok(lines.join('\n'));
};

/**
 * Post-process extracted PDF text to merge standalone MasterFormat partial-numbering lines
 * (such as ".1", ".2", ".10") with the next non-blank line across zero or more blank or
 * whitespace-only lines, matching upstream microsoft/markitdown v0.1.10 (PD-10, D28).
 */
export const mergePartialNumberingLines = (text: string): string => {
  const lines = text.split('\n');
  const resultLines: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const stripped = line.trim();

    if (PARTIAL_NUMBERING_PATTERN.test(stripped)) {
      let j = i + 1;
      while (j < lines.length && (lines[j] ?? '').trim() === '') {
        j++;
      }

      if (j < lines.length) {
        const nextLine = (lines[j] ?? '').trim();
        resultLines.push(`${stripped} ${nextLine}`);
        i = j + 1;
      } else {
        resultLines.push(line);
        i++;
      }
    } else {
      resultLines.push(line);
      i++;
    }
  }

  return resultLines.join('\n');
};
