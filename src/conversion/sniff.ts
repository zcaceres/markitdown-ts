export type SniffedSignature = {
  readonly extension: string;
  readonly mediaType: string;
};

const startsWithBytes = (bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean => {
  if (bytes.byteLength < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix[i]) return false;
  }
  return true;
};

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const;
const ZIP_LOCAL = [0x50, 0x4b, 0x03, 0x04] as const;
const ZIP_EMPTY = [0x50, 0x4b, 0x05, 0x06] as const;
const ZIP_SPANNED = [0x50, 0x4b, 0x07, 0x08] as const;
const GIF87A_MAGIC = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const; // GIF87a
const GIF89A_MAGIC = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const; // GIF89a
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const; // RIFF
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50] as const; // WEBP
const WAVE_MAGIC = [0x57, 0x41, 0x56, 0x45] as const; // WAVE
const ID3_MAGIC = [0x49, 0x44, 0x33] as const; // ID3

/** Pure binary signature sniffer operating strictly on Uint8Array (CC-8, D1, D8, I1). */
export const sniffMagicBytes = (bytes: Uint8Array): SniffedSignature | undefined => {
  if (startsWithBytes(bytes, PDF_MAGIC)) {
    return { extension: '.pdf', mediaType: 'application/pdf' };
  }
  if (startsWithBytes(bytes, PNG_MAGIC)) {
    return { extension: '.png', mediaType: 'image/png' };
  }
  if (startsWithBytes(bytes, JPEG_MAGIC)) {
    return { extension: '.jpg', mediaType: 'image/jpeg' };
  }
  if (startsWithBytes(bytes, ZIP_LOCAL) || startsWithBytes(bytes, ZIP_EMPTY) || startsWithBytes(bytes, ZIP_SPANNED)) {
    return { extension: '.zip', mediaType: 'application/zip' };
  }
  if (startsWithBytes(bytes, GIF87A_MAGIC) || startsWithBytes(bytes, GIF89A_MAGIC)) {
    return { extension: '.gif', mediaType: 'image/gif' };
  }
  if (startsWithBytes(bytes, RIFF_MAGIC)) {
    if (startsWithBytes(bytes, WEBP_MAGIC, 8)) {
      return { extension: '.webp', mediaType: 'image/webp' };
    }
    if (startsWithBytes(bytes, WAVE_MAGIC, 8)) {
      return { extension: '.wav', mediaType: 'audio/wav' };
    }
  }
  if (startsWithBytes(bytes, ID3_MAGIC)) {
    return { extension: '.mp3', mediaType: 'audio/mpeg' };
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2)) {
    return { extension: '.mp3', mediaType: 'audio/mpeg' };
  }
  return undefined;
};
