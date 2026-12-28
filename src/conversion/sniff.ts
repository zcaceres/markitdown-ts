import { isOle2Magic, listOle2EntryNames } from './ole2.ts';
import { listZipEntryNames, readSmallZipEntry } from './zip-guard.ts';

export type SniffedSignature = {
  readonly extension: string;
  readonly mediaType: string;
};

const sniffTextDecoder = new TextDecoder('utf-8', { fatal: false });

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

const sniffZipContainer = (bytes: Uint8Array): SniffedSignature => {
  const names = listZipEntryNames(bytes);
  if (names !== undefined) {
    const lowerSet = new Set(names.map((name) => name.toLowerCase()));
    if (lowerSet.has('word/document.xml')) {
      return {
        extension: '.docx',
        mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }
    if (lowerSet.has('xl/workbook.xml')) {
      return {
        extension: '.xlsx',
        mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      };
    }
    if (lowerSet.has('ppt/presentation.xml')) {
      return {
        extension: '.pptx',
        mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      };
    }
    if (lowerSet.has('mimetype')) {
      const mimeBytes = readSmallZipEntry(bytes, 'mimetype', 256);
      if (
        mimeBytes !== undefined &&
        sniffTextDecoder.decode(mimeBytes).trim().toLowerCase() === 'application/epub+zip'
      ) {
        return {
          extension: '.epub',
          mediaType: 'application/epub+zip',
        };
      }
    } else if (lowerSet.has('meta-inf/container.xml') && !lowerSet.has('content.xml')) {
      return {
        extension: '.epub',
        mediaType: 'application/epub+zip',
      };
    }
  }
  return { extension: '.zip', mediaType: 'application/zip' };
};

const sniffOle2Container = (bytes: Uint8Array): SniffedSignature | undefined => {
  const names = listOle2EntryNames(bytes);
  if (names === undefined) return undefined;
  const lowerSet = new Set(names.map((name) => name.toLowerCase()));
  if (lowerSet.has('workbook') || lowerSet.has('book')) {
    return { extension: '.xls', mediaType: 'application/vnd.ms-excel' };
  }
  if (lowerSet.has('__properties_version1.0') && lowerSet.has('__recip_version1.0_#00000000')) {
    return { extension: '.msg', mediaType: 'application/vnd.ms-outlook' };
  }
  return undefined;
};

/** Pure binary signature sniffer operating strictly on Uint8Array (CC-8, OD-2, D1, D8, D26, I1). */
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
    return sniffZipContainer(bytes);
  }
  if (isOle2Magic(bytes)) {
    return sniffOle2Container(bytes);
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
