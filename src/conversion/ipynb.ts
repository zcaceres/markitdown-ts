import { ConverterName, err, ok } from '../shared/types.ts';
import type { Converter, ConverterInput } from './nouns.ts';
import { baseMediaType, decodeBytes } from './plain-text.ts';

const IPYNB_EXTENSIONS: readonly string[] = ['.ipynb'];
const IPYNB_MEDIA_TYPES: readonly string[] = ['application/x-ipynb+json'];

const normalizeExtension = (extension: string): string => {
  const lower = extension.trim().toLowerCase();
  if (lower === '') return '';
  return lower.startsWith('.') ? lower : `.${lower}`;
};

const isPreciseNotebookHint = (input: ConverterInput): boolean => {
  const extension = input.streamInfo.extension;
  if (extension !== undefined && IPYNB_EXTENSIONS.includes(normalizeExtension(extension))) {
    return true;
  }

  const mediaType = baseMediaType(input.streamInfo.mediaType);
  if (mediaType !== undefined && IPYNB_MEDIA_TYPES.includes(mediaType)) {
    return true;
  }

  return false;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const looksLikeNotebookJson = (input: ConverterInput): boolean => {
  const decoded = decodeBytes(input.bytes, input.streamInfo.charset);
  if (!decoded.ok) return false;
  const text = decoded.value.startsWith('\ufeff') ? decoded.value.slice(1) : decoded.value;
  if (!text.includes('nbformat') || !text.includes('nbformat_minor')) {
    return false;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }

  return (
    isPlainObject(parsed) &&
    typeof parsed.nbformat === 'number' &&
    typeof parsed.nbformat_minor === 'number' &&
    Array.isArray(parsed.cells)
  );
};

const matchesIpynb = (input: ConverterInput): boolean => {
  if (isPreciseNotebookHint(input)) return true;

  const extension = input.streamInfo.extension;
  const mediaType = baseMediaType(input.streamInfo.mediaType);
  const isJsonCandidate =
    (extension !== undefined && normalizeExtension(extension) === '.json') || mediaType === 'application/json';

  if (!isJsonCandidate) return false;
  return looksLikeNotebookJson(input);
};

const extractCellSource = (rawSource: unknown): string | undefined => {
  if (typeof rawSource === 'string') return rawSource;
  if (Array.isArray(rawSource) && rawSource.every((part): part is string => typeof part === 'string')) {
    return rawSource.join('');
  }
  return undefined;
};

const extractKernelLanguage = (metadata: unknown): string => {
  if (!isPlainObject(metadata)) return 'python';
  const kernelspec = metadata.kernelspec;
  if (!isPlainObject(kernelspec)) return 'python';
  const language = kernelspec.language;
  if (typeof language === 'string' && language.trim() !== '') {
    return language.trim();
  }
  return 'python';
};

const extractMetadataTitle = (metadata: unknown): string | undefined => {
  if (!isPlainObject(metadata)) return undefined;
  const title = metadata.title;
  if (typeof title === 'string' && title.trim() !== '') {
    return title.trim();
  }
  return undefined;
};

const extractFirstHeading = (markdown: string): string | undefined => {
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith('# ')) {
      const heading = line.slice(2).trim();
      if (heading !== '') return heading;
    }
  }
  return undefined;
};

/** Built-in Jupyter Notebook converter (CC-12, CC-17, D16, D18, D19). */
export const ipynbConverter: Converter = {
  name: ConverterName('Ipynb'),
  priority: 'specific',
  extensions: IPYNB_EXTENSIONS,
  mediaTypes: IPYNB_MEDIA_TYPES,
  match: matchesIpynb,
  convert: async (input) => {
    const precise = isPreciseNotebookHint(input);
    const fail = (detail: string) =>
      err({
        kind: 'conversion_failed' as const,
        message: `invalid Jupyter notebook: ${detail}`,
        ...(precise ? { stopFallback: true as const } : {}),
      });

    const decoded = decodeBytes(input.bytes, input.streamInfo.charset);
    if (!decoded.ok) return decoded;

    const text = decoded.value.startsWith('\ufeff') ? decoded.value.slice(1) : decoded.value;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return fail('invalid JSON');
    }

    if (!isPlainObject(parsed)) {
      return fail('root must be a JSON object');
    }

    const rawCells = parsed.cells;
    if (rawCells !== undefined && !Array.isArray(rawCells)) {
      return fail('cells must be an array');
    }

    const cells = rawCells ?? [];
    const language = extractKernelLanguage(parsed.metadata);
    const sections: string[] = [];
    let title: string | undefined;

    for (const rawCell of cells) {
      if (!isPlainObject(rawCell)) {
        return fail('each cell must be a JSON object');
      }

      const cellType = typeof rawCell.cell_type === 'string' ? rawCell.cell_type : '';
      const source = rawCell.source === undefined ? '' : extractCellSource(rawCell.source);
      if (source === undefined) {
        return fail('cell source must be a string or string array');
      }

      if (cellType === 'markdown') {
        sections.push(source);
        if (title === undefined) {
          title = extractFirstHeading(source);
        }
      } else if (cellType === 'code') {
        sections.push(`\`\`\`${language}\n${source}\n\`\`\``);
      } else if (cellType === 'raw') {
        sections.push(`\`\`\`\n${source}\n\`\`\``);
      }
    }

    const metadataTitle = extractMetadataTitle(parsed.metadata);
    const resolvedTitle = metadataTitle ?? title;

    return ok({
      markdown: sections.join('\n\n'),
      ...(resolvedTitle !== undefined ? { title: resolvedTitle } : {}),
      warnings: [],
    });
  },
};
