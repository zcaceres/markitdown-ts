import type { ConverterRegistry, SupportedFormats } from './nouns.ts';

/** Compute deduplicated, sorted Supported Formats from the active converter registry (CC-1, D8). */
export const supportedFormats = (registry: ConverterRegistry): SupportedFormats => {
  const extensions = new Set<string>();
  const mediaTypes = new Set<string>();

  for (const converter of registry.converters) {
    for (const extension of converter.extensions) {
      const normalized = extension.trim().toLowerCase();
      const body = normalized.startsWith('.') ? normalized.slice(1) : normalized;
      if (body !== '') {
        extensions.add(`.${body}`);
      }
    }
    for (const mediaType of converter.mediaTypes) {
      const normalized = mediaType.trim().toLowerCase();
      if (normalized !== '') {
        mediaTypes.add(normalized);
      }
    }
  }

  return {
    extensions: [...extensions].sort(),
    mediaTypes: [...mediaTypes].sort(),
  };
};
