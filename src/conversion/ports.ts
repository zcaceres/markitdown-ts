import type { Result } from '../shared/types.ts';
import type {
  ConverterRegistry,
  PdfCharacterBudget,
  PdfExtractError,
  PdfExtractedDocument,
  PdfExtractMode,
} from './nouns.ts';

/** Shell port for reading and saving the active converter registry. */
export type ReadRegistry = () => ConverterRegistry;
export type SaveRegistry = (registry: ConverterRegistry) => void;

/** Port for low-level PDF binary parsing and page text/word extraction (D27, I1). */
export type PdfExtractor = (
  bytes: Uint8Array,
  budget: PdfCharacterBudget,
  mode?: PdfExtractMode,
) => Promise<Result<PdfExtractedDocument, PdfExtractError>>;
