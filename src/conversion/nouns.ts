import type { ConverterName, Result } from '../shared/types.ts';
import type { PdfExtractor } from './ports.ts';

export type StreamInfo = {
  readonly mediaType?: string;
  readonly extension?: string;
  readonly charset?: string;
  readonly filename?: string;
  readonly localPath?: string;
  readonly url?: string;
};

export type SourceInput =
  | {
      readonly kind: 'bytes';
      readonly bytes: Uint8Array;
      readonly streamInfo?: StreamInfo;
    }
  | {
      readonly kind: 'stream';
      readonly stream: ReadableStream<Uint8Array>;
      readonly streamInfo?: StreamInfo;
    };

export type ConverterPriority = 'specific' | 'generic';

export type ArchiveLimits = {
  readonly maxMemberBytes: number;
  readonly maxTotalBytes: number;
  readonly maxEntries: number;
  readonly maxDepth: number;
  readonly maxCompressionRatio: number;
  readonly ratioGraceBytes: number;
};

/** Default archive expansion limits aligned with upstream markitdown v0.1.10 (D6, D23). */
export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxMemberBytes: 32 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
  maxEntries: 10_000,
  maxDepth: 16,
  maxCompressionRatio: 100,
  ratioGraceBytes: 1024 * 1024,
};

export type PdfLimits = {
  readonly maxInputBytes: number;
  readonly maxCharsPerPage: number;
  readonly maxTotalChars: number;
  readonly maxOutputChars: number;
};

/** Default PDF extraction limits aligned with upstream markitdown v0.1.10 (D6, D29). */
export const DEFAULT_PDF_LIMITS: PdfLimits = {
  maxInputBytes: 128 * 1024 * 1024,
  maxCharsPerPage: 100_000,
  maxTotalChars: 2_000_000,
  maxOutputChars: 10_000_000,
};

export type PdfWord = {
  readonly text: string;
  readonly x0: number;
  readonly x1: number;
  readonly top: number;
  readonly bottom: number;
};

export type PdfExtractedPage = {
  readonly width: number;
  readonly height: number;
  readonly words: readonly PdfWord[];
  readonly plainText: string;
};

export type PdfExtractedDocument = {
  readonly pages: readonly PdfExtractedPage[];
  readonly fallbackText?: string;
  readonly plainFallbackAvailable?: boolean;
};

export type PdfExtractMode = 'structured' | 'plain';

export type PdfExtractError =
  | { readonly kind: 'corrupt'; readonly message: string }
  | { readonly kind: 'encrypted'; readonly message: string }
  | { readonly kind: 'extract_failed'; readonly message: string }
  | { readonly kind: 'resource_limit_exceeded'; readonly message: string };

export type PdfCharacterBudget = {
  readonly addPageChars: (pageIndex: number, count: number) => Result<void, PdfExtractError>;
  readonly addOutputChars: (count: number) => Result<void, PdfExtractError>;
  readonly checkOutputAddition: (count: number) => Result<void, PdfExtractError>;
  readonly check: () => Result<void, PdfExtractError>;
};

export type ConversionOptions = {
  readonly keepDataUris?: boolean;
  readonly archiveLimits?: Partial<ArchiveLimits>;
  readonly pdfLimits?: Partial<PdfLimits>;
  readonly pdfExtractor?: PdfExtractor;
  readonly styleMap?: string | readonly string[];
};

export type ConversionWarning = {
  readonly code: string;
  readonly message: string;
  readonly source?: string;
};

export type ConversionResult = {
  readonly markdown: string;
  readonly title?: string;
  readonly warnings: readonly ConversionWarning[];
};

export type FailedAttempt = {
  readonly converterName: ConverterName;
  readonly message: string;
};

export type ConverterFailure =
  | { readonly kind: 'conversion_failed'; readonly message: string; readonly stopFallback?: true }
  | { readonly kind: 'invalid_input'; readonly message: string }
  | { readonly kind: 'resource_limit_exceeded'; readonly message: string }
  | { readonly kind: 'enrichment_failed'; readonly message: string };

export type ConversionError =
  | { readonly kind: 'unsupported_format'; readonly message: string }
  | { readonly kind: 'invalid_input'; readonly message: string }
  | { readonly kind: 'conversion_failed'; readonly message: string; readonly attempts: readonly FailedAttempt[] }
  | { readonly kind: 'resource_limit_exceeded'; readonly message: string }
  | { readonly kind: 'enrichment_failed'; readonly message: string }
  | { readonly kind: 'io_failure'; readonly message: string };

export type ConverterInput = {
  readonly bytes: Uint8Array;
  readonly streamInfo: StreamInfo;
  readonly options: ConversionOptions;
};

export type Converter = {
  readonly name: ConverterName;
  readonly priority: ConverterPriority;
  readonly extensions: readonly string[];
  readonly mediaTypes: readonly string[];
  readonly match: (input: ConverterInput) => boolean;
  readonly convert: (input: ConverterInput) => Promise<Result<ConversionResult, ConverterFailure>>;
};

export type ConverterRegistry = {
  readonly converters: readonly Converter[];
};

export type SupportedFormats = {
  readonly extensions: readonly string[];
  readonly mediaTypes: readonly string[];
};
