import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sniffMagicBytes } from './sniff.ts';

const encoder = new TextEncoder();

const buildStoredZip = (entries: readonly { readonly name: string; readonly text: string }[]): Uint8Array => {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = encoder.encode(entry.text);
    const local = new Uint8Array(30 + nameBytes.byteLength + data.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.byteLength);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += local.byteLength;
  }
  const cdOffset = offset;
  const cdSize = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);
  const out = new Uint8Array(cdOffset + cdSize + 22);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  out.set(eocd, pos);
  return out;
};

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

  it('sniffs EPUB, DOCX, XLSX, and PPTX containers from ZIP central directories while leaving plain ZIPs as application/zip (OD-2, D26)', () => {
    const epubBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.epub')));
    expect(sniffMagicBytes(epubBytes)).toEqual({
      extension: '.epub',
      mediaType: 'application/epub+zip',
    });

    expect(sniffMagicBytes(buildStoredZip([{ name: 'word/document.xml', text: '<w:document/>' }]))).toEqual({
      extension: '.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    expect(sniffMagicBytes(buildStoredZip([{ name: 'xl/workbook.xml', text: '<workbook/>' }]))).toEqual({
      extension: '.xlsx',
      mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    expect(sniffMagicBytes(buildStoredZip([{ name: 'ppt/presentation.xml', text: '<p:presentation/>' }]))).toEqual({
      extension: '.pptx',
      mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
    expect(sniffMagicBytes(buildStoredZip([{ name: 'notes.txt', text: 'plain zip' }]))).toEqual({
      extension: '.zip',
      mediaType: 'application/zip',
    });
  });

  it('honors ZIP mimetype entry content when distinguishing EPUB from non-EPUB containers (OD-2, D26)', () => {
    const nonEpubWithContainer = buildStoredZip([
      { name: 'mimetype', text: 'application/vnd.oasis.opendocument.text' },
      { name: 'META-INF/container.xml', text: '<container/>' },
    ]);
    expect(sniffMagicBytes(nonEpubWithContainer)).toEqual({
      extension: '.zip',
      mediaType: 'application/zip',
    });

    const epubMimetypeOnly = buildStoredZip([{ name: 'mimetype', text: 'application/epub+zip' }]);
    expect(sniffMagicBytes(epubMimetypeOnly)).toEqual({
      extension: '.epub',
      mediaType: 'application/epub+zip',
    });

    const odfWithContentXml = buildStoredZip([
      { name: 'META-INF/container.xml', text: '<container/>' },
      { name: 'content.xml', text: '<office:document-content/>' },
    ]);
    expect(sniffMagicBytes(odfWithContentXml)).toEqual({
      extension: '.zip',
      mediaType: 'application/zip',
    });
  });
});
