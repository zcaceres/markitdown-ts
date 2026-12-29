import { describe, expect, it } from 'vitest';
import { sniffMagicBytes } from './sniff.ts';

describe('sniffMagicBytes (CC-8, D8)', () => {
  it('detects PDF signatures', () => {
    expect(sniffMagicBytes(new TextEncoder().encode('%PDF-1.7\n'))).toEqual({
      extension: '.pdf',
      mediaType: 'application/pdf',
    });
  });

  it('detects PNG, JPEG, GIF, and WEBP image signatures', () => {
    expect(sniffMagicBytes(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toEqual({
      extension: '.png',
      mediaType: 'image/png',
    });
    expect(sniffMagicBytes(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toEqual({
      extension: '.jpg',
      mediaType: 'image/jpeg',
    });
    expect(sniffMagicBytes(new TextEncoder().encode('GIF87a...'))).toEqual({
      extension: '.gif',
      mediaType: 'image/gif',
    });
    expect(sniffMagicBytes(new TextEncoder().encode('GIF89a...'))).toEqual({
      extension: '.gif',
      mediaType: 'image/gif',
    });
    expect(sniffMagicBytes(new TextEncoder().encode('RIFF\x00\x00\x00\x00WEBP'))).toEqual({
      extension: '.webp',
      mediaType: 'image/webp',
    });
  });

  it('detects ZIP, MP3, and WAV signatures', () => {
    expect(sniffMagicBytes(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]))).toEqual({
      extension: '.zip',
      mediaType: 'application/zip',
    });
    expect(sniffMagicBytes(Uint8Array.from([0x50, 0x4b, 0x05, 0x06]))).toEqual({
      extension: '.zip',
      mediaType: 'application/zip',
    });
    expect(sniffMagicBytes(Uint8Array.from([0x50, 0x4b, 0x07, 0x08]))).toEqual({
      extension: '.zip',
      mediaType: 'application/zip',
    });
    expect(sniffMagicBytes(Uint8Array.from([0x49, 0x44, 0x33, 0x03]))).toEqual({
      extension: '.mp3',
      mediaType: 'audio/mpeg',
    });
    expect(sniffMagicBytes(Uint8Array.from([0xff, 0xfb, 0x90, 0x00]))).toEqual({
      extension: '.mp3',
      mediaType: 'audio/mpeg',
    });
    expect(sniffMagicBytes(Uint8Array.from([0xff, 0xf3, 0x90, 0x00]))).toEqual({
      extension: '.mp3',
      mediaType: 'audio/mpeg',
    });
    expect(sniffMagicBytes(Uint8Array.from([0xff, 0xf2, 0x90, 0x00]))).toEqual({
      extension: '.mp3',
      mediaType: 'audio/mpeg',
    });
    expect(sniffMagicBytes(new TextEncoder().encode('RIFF\x00\x00\x00\x00WAVE'))).toEqual({
      extension: '.wav',
      mediaType: 'audio/wav',
    });
  });

  it('returns undefined for unrecognized or short payloads', () => {
    expect(sniffMagicBytes(Uint8Array.from([0xff, 0x00, 0xfe, 0x01]))).toBeUndefined();
    expect(sniffMagicBytes(new Uint8Array(0))).toBeUndefined();
  });
});
