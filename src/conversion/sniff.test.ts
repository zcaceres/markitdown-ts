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

  it('sniffs OLE2 containers as XLS when Workbook is present and MSG when MAPI streams are present (OD-2, D25, D26)', () => {
    const xlsBytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.xls')));
    expect(sniffMagicBytes(xlsBytes)).toEqual({
      extension: '.xls',
      mediaType: 'application/vnd.ms-excel',
    });

    // Minimal v3 OLE2 with __properties_version1.0 stream and __recip_version1.0_#00000000 storage
    const msgOle = new Uint8Array(3 * 512);
    msgOle.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
    const hv = new DataView(msgOle.buffer, 0, 512);
    hv.setUint16(26, 3, true);
    hv.setUint16(28, 0xfffe, true);
    hv.setUint16(30, 9, true);
    hv.setUint16(32, 6, true);
    hv.setUint32(44, 1, true);
    hv.setUint32(48, 1, true);
    hv.setUint32(56, 4096, true);
    hv.setUint32(60, 0xfffffffe, true);
    hv.setUint32(68, 0xfffffffe, true);
    hv.setUint32(76, 0, true);
    for (let i = 1; i < 109; i++) hv.setUint32(76 + i * 4, 0xffffffff, true);

    const fat = new DataView(msgOle.buffer, 512, 512);
    for (let i = 0; i < 128; i++) fat.setUint32(i * 4, 0xffffffff, true);
    fat.setUint32(0, 0xfffffffd, true);
    fat.setUint32(4, 0xfffffffe, true);

    const writeEntry = (slot: number, name: string, type: number, right: number, child: number): void => {
      const base = 1024 + slot * 128;
      const dv = new DataView(msgOle.buffer, base, 128);
      for (let i = 0; i < name.length; i++) dv.setUint16(i * 2, name.charCodeAt(i), true);
      dv.setUint16(64, (name.length + 1) * 2, true);
      msgOle[base + 66] = type;
      dv.setUint32(68, 0xffffffff, true);
      dv.setUint32(72, right, true);
      dv.setUint32(76, child, true);
      dv.setUint32(116, 0xfffffffe, true);
    };
    writeEntry(0, 'Root Entry', 5, 0xffffffff, 1);
    writeEntry(1, '__properties_version1.0', 2, 2, 0xffffffff);
    writeEntry(2, '__recip_version1.0_#00000000', 1, 0xffffffff, 0xffffffff);

    expect(sniffMagicBytes(msgOle)).toEqual({
      extension: '.msg',
      mediaType: 'application/vnd.ms-outlook',
    });

    // Generic OLE2 without Workbook or MSG markers returns undefined
    const genericOle = new Uint8Array(msgOle);
    writeEntry(1, 'WordDocument', 2, 0xffffffff, 0xffffffff);
    const dv2 = new DataView(genericOle.buffer, 1024 + 128, 128);
    for (let i = 0; i < 64; i++) genericOle[1024 + 128 + i] = 0;
    const wordName = 'WordDocument';
    for (let i = 0; i < wordName.length; i++) dv2.setUint16(i * 2, wordName.charCodeAt(i), true);
    dv2.setUint16(64, (wordName.length + 1) * 2, true);
    dv2.setUint32(72, 0xffffffff, true);
    // Clear slot 2
    genericOle.fill(0, 1024 + 256, 1024 + 384);
    expect(sniffMagicBytes(genericOle)).toBeUndefined();
  });
});
