import type { ConverterName, Result } from '../shared/types.ts';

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

export type ConversionOptions = {
  readonly keepDataUris?: boolean;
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
