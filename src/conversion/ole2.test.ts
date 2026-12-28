import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listOle2EntryNames, openOle2 } from './ole2.ts';

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const NOSTREAM = 0xffffffff;

const writeUtf16Name = (target: Uint8Array, offset: number, name: string): number => {
  const view = new DataView(target.buffer, target.byteOffset + offset, 64);
  const len = Math.min(name.length, 31);
  for (let i = 0; i < len; i++) {
    view.setUint16(i * 2, name.charCodeAt(i), true);
  }
  view.setUint16(len * 2, 0, true);
  return (len + 1) * 2;
};

type SyntheticEntry = {
  readonly name: string;
  readonly objectType: 1 | 2 | 5;
  readonly left?: number;
  readonly right?: number;
  readonly child?: number;
  readonly startSector: number;
  readonly size: number;
};

const writeDirEntry = (buf: Uint8Array, offset: number, entry: SyntheticEntry): void => {
  const nameLen = writeUtf16Name(buf, offset, entry.name);
  const dv = new DataView(buf.buffer, buf.byteOffset + offset, 128);
  dv.setUint16(64, nameLen, true);
  buf[offset + 66] = entry.objectType;
  buf[offset + 67] = 1; // black
  dv.setUint32(68, entry.left ?? NOSTREAM, true);
  dv.setUint32(72, entry.right ?? NOSTREAM, true);
  dv.setUint32(76, entry.child ?? NOSTREAM, true);
  dv.setUint32(116, entry.startSector, true);
  dv.setUint32(120, entry.size, true);
};

const buildSimpleV3Ole2 = (options: {
  readonly regularStreamName: string;
  readonly regularBytes: Uint8Array;
  readonly miniStreamName: string;
  readonly miniBytes: Uint8Array;
  readonly storageName?: string;
}): Uint8Array => {
  const sectorSize = 512;
  // Layout:
  // Header (512B)
  // Sector 0: FAT
  // Sector 1: Directory (4 entries: Root, regularStream, storage or miniStream)
  // Sector 2: Mini-FAT
  // Sector 3: Mini-stream container (512B holding miniBytes)
  // Sectors 4..4+regSectors-1: regularStream
  const regSectors = Math.max(1, Math.ceil(options.regularBytes.byteLength / sectorSize));
  const totalSectors = 4 + regSectors;
  const out = new Uint8Array((1 + totalSectors) * sectorSize);
  const hv = new DataView(out.buffer, 0, 512);

  // Magic
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  hv.setUint16(24, 0x003e, true); // minor version
  hv.setUint16(26, 0x0003, true); // major version 3
  hv.setUint16(28, 0xfffe, true); // little endian
  hv.setUint16(30, 9, true); // 512B sectors
  hv.setUint16(32, 6, true); // 64B mini-sectors
  hv.setUint32(44, 1, true); // numFatSectors
  hv.setUint32(48, 1, true); // firstDirSector
  hv.setUint32(56, 4096, true); // miniStreamCutoff
  hv.setUint32(60, 2, true); // firstMiniFatSector
  hv.setUint32(64, 1, true); // numMiniFatSectors
  hv.setUint32(68, ENDOFCHAIN, true); // firstDifatSector
  hv.setUint32(72, 0, true); // numDifatSectors
  hv.setUint32(76, 0, true); // DIFAT[0] = sector 0
  for (let i = 1; i < 109; i++) {
    hv.setUint32(76 + i * 4, FREESECT, true);
  }

  // FAT (sector 0)
  const fatView = new DataView(out.buffer, sectorSize, sectorSize);
  for (let i = 0; i < 128; i++) fatView.setUint32(i * 4, FREESECT, true);
  fatView.setUint32(0 * 4, FATSECT, true);
  fatView.setUint32(1 * 4, ENDOFCHAIN, true);
  fatView.setUint32(2 * 4, ENDOFCHAIN, true);
  fatView.setUint32(3 * 4, ENDOFCHAIN, true);
  for (let s = 0; s < regSectors; s++) {
    fatView.setUint32((4 + s) * 4, s + 1 < regSectors ? 4 + s + 1 : ENDOFCHAIN, true);
  }

  // Mini-FAT (sector 2)
  const miniFatView = new DataView(out.buffer, 3 * sectorSize, sectorSize);
  for (let i = 0; i < 128; i++) miniFatView.setUint32(i * 4, FREESECT, true);
  const miniSectors = Math.max(1, Math.ceil(options.miniBytes.byteLength / 64));
  for (let m = 0; m < miniSectors; m++) {
    miniFatView.setUint32(m * 4, m + 1 < miniSectors ? m + 1 : ENDOFCHAIN, true);
  }

  // Mini-stream (sector 3)
  out.set(options.miniBytes, 4 * sectorSize);

  // Regular stream (sector 4+)
  out.set(options.regularBytes, 5 * sectorSize);

  // Directory (sector 1)
  const dirBase = 2 * sectorSize;
  writeDirEntry(out, dirBase, {
    name: 'Root Entry',
    objectType: 5,
    child: 1,
    startSector: 3,
    size: miniSectors * 64,
  });

  if (options.storageName !== undefined) {
    writeDirEntry(out, dirBase + 128, {
      name: options.regularStreamName,
      objectType: 2,
      right: 2,
      startSector: 4,
      size: options.regularBytes.byteLength,
    });
    writeDirEntry(out, dirBase + 256, {
      name: options.storageName,
      objectType: 1,
      child: 3,
      startSector: 0,
      size: 0,
    });
    writeDirEntry(out, dirBase + 384, {
      name: options.miniStreamName,
      objectType: 2,
      startSector: 0,
      size: options.miniBytes.byteLength,
    });
  } else {
    writeDirEntry(out, dirBase + 128, {
      name: options.regularStreamName,
      objectType: 2,
      right: 2,
      startSector: 4,
      size: options.regularBytes.byteLength,
    });
    writeDirEntry(out, dirBase + 256, {
      name: options.miniStreamName,
      objectType: 2,
      startSector: 0,
      size: options.miniBytes.byteLength,
    });
  }

  return out;
};

describe('openOle2 and listOle2EntryNames (OD-2, OD-12, OD-18, D1, D26, I1)', () => {
  it('opens upstream test.xls and reads its 17619-byte Workbook stream', () => {
    const bytes = new Uint8Array(readFileSync(join(process.cwd(), 'fixtures', 'upstream', 'test.xls')));
    const names = listOle2EntryNames(bytes);
    expect(names).toBeDefined();
    expect(names).toContain('Workbook');

    const opened = openOle2(bytes);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const wb = opened.value.readStreamCaseInsensitive('workbook');
    expect(wb.ok).toBe(true);
    if (!wb.ok) return;
    expect(wb.value?.byteLength).toBe(17619);
  });

  it('reads both regular FAT streams (>= 4096 B) and Mini-FAT streams inside nested storages', () => {
    const encoder = new TextEncoder();
    const regularBytes = new Uint8Array(5000);
    for (let i = 0; i < regularBytes.length; i++) regularBytes[i] = i & 0xff;
    const miniBytes = encoder.encode('Hello from mini-stream!');

    const oleBytes = buildSimpleV3Ole2({
      regularStreamName: '__properties_version1.0',
      regularBytes,
      storageName: '__recip_version1.0_#00000000',
      miniStreamName: '__substg1.0_3001001F',
      miniBytes,
    });

    const opened = openOle2(oleBytes);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    const reg = opened.value.readStream('__properties_version1.0');
    expect(reg.ok).toBe(true);
    if (reg.ok) expect(reg.value).toEqual(regularBytes);

    const nested = opened.value.readStream('__recip_version1.0_#00000000/__substg1.0_3001001F');
    expect(nested.ok).toBe(true);
    if (nested.ok) expect(new TextDecoder().decode(nested.value)).toBe('Hello from mini-stream!');
  });

  it('rejects non-OLE2 inputs, invalid sector shifts, and cyclic FAT chains without throwing or hanging', () => {
    expect(openOle2(new TextEncoder().encode('not ole2')).ok).toBe(false);
    expect(listOle2EntryNames(new TextEncoder().encode('not ole2'))).toBeUndefined();

    const badShift = new Uint8Array(512);
    badShift.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
    const bv = new DataView(badShift.buffer);
    bv.setUint16(26, 3, true);
    bv.setUint16(28, 0xfffe, true);
    bv.setUint16(30, 5, true); // invalid shift
    expect(openOle2(badShift).ok).toBe(false);

    // Cyclic FAT chain on directory sector (sector 1 -> sector 1)
    const cyclic = buildSimpleV3Ole2({
      regularStreamName: 'Workbook',
      regularBytes: new Uint8Array(4096),
      miniStreamName: 'Small',
      miniBytes: new Uint8Array(10),
    });
    const fatView = new DataView(cyclic.buffer, 512, 512);
    fatView.setUint32(1 * 4, 1, true); // directory sector points to itself
    expect(openOle2(cyclic).ok).toBe(false);
  });
});
