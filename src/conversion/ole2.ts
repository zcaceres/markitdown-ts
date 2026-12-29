import { err, ok, type Result } from '../shared/types.ts';

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const MAXREGSECT = 0xfffffffa;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const NOSTREAM = 0xffffffff;
const MAX_CHAIN_SECTORS = 262_144;

export type Ole2Entry = {
  readonly id: number;
  readonly name: string;
  readonly path: string;
  readonly objectType: 1 | 2 | 5;
  readonly size: number;
  readonly startSector: number;
  readonly childId: number;
  readonly leftSibling: number;
  readonly rightSibling: number;
};

export type Ole2Container = {
  readonly entries: readonly Ole2Entry[];
  readonly rootEntryNames: readonly string[];
  readonly readStream: (nameOrPath: string) => Result<Uint8Array, string>;
  readonly readStreamCaseInsensitive: (nameOrPath: string) => Result<Uint8Array | undefined, string>;
};

export const isOle2Magic = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < OLE2_MAGIC.length) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
};

const readUtf16Name = (bytes: Uint8Array, offset: number, rawLen: number): string => {
  const clamped = Math.min(rawLen, 64);
  if (clamped < 2) return '';
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, clamped);
  const codeUnits: number[] = [];
  for (let i = 0; i + 1 < clamped; i += 2) {
    const unit = view.getUint16(i, true);
    if (unit === 0) break;
    codeUnits.push(unit);
  }
  return String.fromCharCode(...codeUnits);
};

const readChain = (
  bytes: Uint8Array,
  fat: Uint32Array,
  sectorSize: number,
  startSector: number,
  expectedLength?: number,
): Result<Uint8Array, string> => {
  if (startSector === ENDOFCHAIN || startSector === FREESECT) {
    if (expectedLength !== undefined && expectedLength > 0) {
      return err('truncated OLE2 stream');
    }
    return ok(new Uint8Array(0));
  }

  const visited = new Set<number>();
  const sectors: number[] = [];
  let current = startSector;
  while (current !== ENDOFCHAIN) {
    if (current > MAXREGSECT || current >= fat.length) {
      return err('invalid OLE2 FAT sector pointer');
    }
    if (visited.has(current)) {
      return err('cyclic OLE2 FAT sector chain');
    }
    if (sectors.length >= MAX_CHAIN_SECTORS) {
      return err('OLE2 FAT chain exceeds safe length');
    }
    visited.add(current);
    sectors.push(current);

    const offset = (current + 1) * sectorSize;
    if (offset >= bytes.byteLength) {
      return err('OLE2 sector offset out of bounds');
    }

    if (expectedLength !== undefined && sectors.length * sectorSize >= expectedLength) {
      break;
    }

    const next = fat[current];
    if (next === undefined || next === FREESECT) {
      return err('broken OLE2 FAT sector chain');
    }
    current = next;
  }

  const rawTotal = sectors.length * sectorSize;
  const outLen = expectedLength !== undefined ? expectedLength : rawTotal;
  if (outLen > rawTotal) {
    return err('truncated OLE2 stream');
  }

  const out = new Uint8Array(outLen);
  let writePos = 0;
  for (const sector of sectors) {
    if (writePos >= outLen) break;
    const srcStart = (sector + 1) * sectorSize;
    const avail = Math.min(sectorSize, bytes.byteLength - srcStart);
    const toCopy = Math.min(avail, outLen - writePos);
    if (toCopy <= 0) break;
    out.set(bytes.subarray(srcStart, srcStart + toCopy), writePos);
    writePos += toCopy;
  }

  if (expectedLength !== undefined && writePos < expectedLength) {
    return err('truncated OLE2 stream');
  }
  return ok(out);
};

const readMiniChain = (
  miniStream: Uint8Array,
  miniFat: Uint32Array,
  miniSectorSize: number,
  startSector: number,
  size: number,
): Result<Uint8Array, string> => {
  if (size === 0) return ok(new Uint8Array(0));
  if (startSector === ENDOFCHAIN || startSector === FREESECT) {
    return err('truncated OLE2 mini-stream');
  }

  const visited = new Set<number>();
  const sectors: number[] = [];
  let current = startSector;
  while (current !== ENDOFCHAIN) {
    if (current > MAXREGSECT || current >= miniFat.length) {
      return err('invalid OLE2 mini-FAT sector pointer');
    }
    if (visited.has(current)) {
      return err('cyclic OLE2 mini-FAT chain');
    }
    if (sectors.length >= MAX_CHAIN_SECTORS) {
      return err('OLE2 mini-FAT chain exceeds safe length');
    }
    visited.add(current);
    sectors.push(current);

    if (sectors.length * miniSectorSize >= size) break;

    const next = miniFat[current];
    if (next === undefined || next === FREESECT) {
      return err('broken OLE2 mini-FAT chain');
    }
    current = next;
  }

  const out = new Uint8Array(size);
  let writePos = 0;
  for (const sec of sectors) {
    if (writePos >= size) break;
    const srcStart = sec * miniSectorSize;
    if (srcStart >= miniStream.byteLength) {
      return err('OLE2 mini-sector offset out of bounds');
    }
    const avail = Math.min(miniSectorSize, miniStream.byteLength - srcStart);
    const toCopy = Math.min(avail, size - writePos);
    out.set(miniStream.subarray(srcStart, srcStart + toCopy), writePos);
    writePos += toCopy;
  }

  if (writePos < size) {
    return err('truncated OLE2 mini-stream');
  }
  return ok(out);
};

type RawDirEntry = {
  readonly id: number;
  readonly name: string;
  readonly objectType: 0 | 1 | 2 | 5;
  readonly leftSibling: number;
  readonly rightSibling: number;
  readonly childId: number;
  readonly startSector: number;
  readonly size: number;
};

/** Pure zero-dependency OLE2 / Compound File Binary (CFB) container reader (OD-2, OD-12, OD-16, D1, D26, I1). */
export const openOle2 = (bytes: Uint8Array): Result<Ole2Container, string> => {
  if (!isOle2Magic(bytes) || bytes.byteLength < 512) {
    return err('invalid OLE2 container');
  }

  const header = new DataView(bytes.buffer, bytes.byteOffset, 512);
  const majorVersion = header.getUint16(26, true);
  const byteOrder = header.getUint16(28, true);
  const sectorShift = header.getUint16(30, true);
  const miniSectorShift = header.getUint16(32, true);

  if (byteOrder !== 0xfffe) {
    return err('invalid OLE2 byte order');
  }
  if ((majorVersion !== 3 && majorVersion !== 4) || (sectorShift !== 9 && sectorShift !== 12)) {
    return err('unsupported OLE2 version or sector size');
  }
  if (miniSectorShift !== 6) {
    return err('unsupported OLE2 mini-sector size');
  }

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  if (bytes.byteLength < sectorSize) {
    return err('truncated OLE2 header');
  }

  const numFatSectors = header.getUint32(44, true);
  const firstDirSector = header.getUint32(48, true);
  const miniStreamCutoff = header.getUint32(56, true);
  const firstMiniFatSector = header.getUint32(60, true);
  const numMiniFatSectors = header.getUint32(64, true);
  const firstDifatSector = header.getUint32(68, true);
  const numDifatSectors = header.getUint32(72, true);

  if (numFatSectors === 0 || numFatSectors > MAX_CHAIN_SECTORS) {
    return err('invalid OLE2 FAT sector count');
  }

  const entriesPerSector = sectorSize / 4;
  const fatSectorIds: number[] = [];

  for (let i = 0; i < 109 && fatSectorIds.length < numFatSectors; i++) {
    const id = header.getUint32(76 + i * 4, true);
    if (id === FREESECT || id === ENDOFCHAIN) break;
    fatSectorIds.push(id);
  }

  if (fatSectorIds.length < numFatSectors && firstDifatSector !== ENDOFCHAIN && firstDifatSector !== FREESECT) {
    const visitedDifat = new Set<number>();
    let difatSec = firstDifatSector;
    let difatCount = 0;
    while (
      difatSec !== ENDOFCHAIN &&
      difatSec !== FREESECT &&
      fatSectorIds.length < numFatSectors &&
      difatCount < Math.max(numDifatSectors, 1)
    ) {
      if (difatSec > MAXREGSECT || visitedDifat.has(difatSec)) {
        return err('invalid or cyclic OLE2 DIFAT chain');
      }
      visitedDifat.add(difatSec);
      const offset = (difatSec + 1) * sectorSize;
      if (offset + sectorSize > bytes.byteLength) {
        return err('OLE2 DIFAT sector out of bounds');
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset, sectorSize);
      for (let i = 0; i < entriesPerSector - 1 && fatSectorIds.length < numFatSectors; i++) {
        const id = view.getUint32(i * 4, true);
        if (id === FREESECT || id === ENDOFCHAIN) break;
        fatSectorIds.push(id);
      }
      difatSec = view.getUint32((entriesPerSector - 1) * 4, true);
      difatCount++;
    }
  }

  if (fatSectorIds.length === 0) {
    return err('empty OLE2 FAT');
  }

  const fat = new Uint32Array(fatSectorIds.length * entriesPerSector);
  for (let s = 0; s < fatSectorIds.length; s++) {
    const fatSecId = fatSectorIds[s];
    if (fatSecId === undefined || fatSecId > MAXREGSECT) {
      return err('invalid OLE2 FAT sector id');
    }
    const offset = (fatSecId + 1) * sectorSize;
    if (offset + sectorSize > bytes.byteLength) {
      return err('OLE2 FAT sector out of bounds');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, sectorSize);
    const base = s * entriesPerSector;
    for (let i = 0; i < entriesPerSector; i++) {
      fat[base + i] = view.getUint32(i * 4, true);
    }
  }

  const dirData = readChain(bytes, fat, sectorSize, firstDirSector);
  if (!dirData.ok) return dirData;

  const dirBytes = dirData.value;
  const dirCount = Math.floor(dirBytes.byteLength / 128);
  const rawEntries: RawDirEntry[] = [];

  for (let id = 0; id < dirCount; id++) {
    const base = id * 128;
    const dv = new DataView(dirBytes.buffer, dirBytes.byteOffset + base, 128);
    const nameLen = dv.getUint16(64, true);
    const objTypeRaw = dirBytes[base + 66] ?? 0;
    const objectType = objTypeRaw === 1 || objTypeRaw === 2 || objTypeRaw === 5 ? objTypeRaw : 0;
    const leftSibling = dv.getUint32(68, true);
    const rightSibling = dv.getUint32(72, true);
    const childId = dv.getUint32(76, true);
    const startSector = dv.getUint32(116, true);
    const sizeLow = dv.getUint32(120, true);
    const sizeHigh = majorVersion === 4 ? dv.getUint32(124, true) : 0;
    const size = sizeHigh * 0x1_0000_0000 + sizeLow;
    const name = objectType === 0 ? '' : readUtf16Name(dirBytes, base, nameLen);

    rawEntries.push({
      id,
      name,
      objectType,
      leftSibling,
      rightSibling,
      childId,
      startSector,
      size,
    });
  }

  const rootRaw = rawEntries[0];
  if (rootRaw === undefined || rootRaw.objectType !== 5) {
    return err('missing OLE2 root storage entry');
  }

  const entries: Ole2Entry[] = [];
  const rootEntryNames: string[] = [];
  const visitedDir = new Set<number>([0]);

  entries.push({
    id: 0,
    name: rootRaw.name,
    path: '',
    objectType: 5,
    size: rootRaw.size,
    startSector: rootRaw.startSector,
    childId: rootRaw.childId,
    leftSibling: rootRaw.leftSibling,
    rightSibling: rootRaw.rightSibling,
  });

  const walkTree = (nodeId: number, parentPath: string): void => {
    const stack: { readonly id: number; readonly prefix: string }[] = [{ id: nodeId, prefix: parentPath }];
    while (stack.length > 0) {
      const frame = stack.pop();
      if (frame === undefined) break;
      if (frame.id === NOSTREAM || frame.id >= rawEntries.length || visitedDir.has(frame.id)) continue;
      visitedDir.add(frame.id);

      const node = rawEntries[frame.id];
      if (node === undefined || node.objectType === 0) continue;

      const fullPath = frame.prefix === '' ? node.name : `${frame.prefix}/${node.name}`;
      if (frame.prefix === '') {
        rootEntryNames.push(node.name);
      }

      entries.push({
        id: node.id,
        name: node.name,
        path: fullPath,
        objectType: node.objectType,
        size: node.size,
        startSector: node.startSector,
        childId: node.childId,
        leftSibling: node.leftSibling,
        rightSibling: node.rightSibling,
      });

      if (node.rightSibling !== NOSTREAM) {
        stack.push({ id: node.rightSibling, prefix: frame.prefix });
      }
      if (node.leftSibling !== NOSTREAM) {
        stack.push({ id: node.leftSibling, prefix: frame.prefix });
      }
      if (node.objectType === 1 && node.childId !== NOSTREAM) {
        stack.push({ id: node.childId, prefix: fullPath });
      }
    }
  };

  if (rootRaw.childId !== NOSTREAM) {
    walkTree(rootRaw.childId, '');
  }

  let miniFatCache: Uint32Array | undefined;
  let miniStreamCache: Uint8Array | undefined;

  const loadMiniStore = (): Result<{ readonly miniFat: Uint32Array; readonly miniStream: Uint8Array }, string> => {
    if (miniFatCache !== undefined && miniStreamCache !== undefined) {
      return ok({ miniFat: miniFatCache, miniStream: miniStreamCache });
    }
    if (
      numMiniFatSectors === 0 ||
      firstMiniFatSector === ENDOFCHAIN ||
      firstMiniFatSector === FREESECT ||
      rootRaw.startSector === ENDOFCHAIN ||
      rootRaw.startSector === FREESECT
    ) {
      return err('missing OLE2 mini-stream storage');
    }
    const miniFatRaw = readChain(bytes, fat, sectorSize, firstMiniFatSector, numMiniFatSectors * sectorSize);
    if (!miniFatRaw.ok) return miniFatRaw;
    const miniFatCount = Math.floor(miniFatRaw.value.byteLength / 4);
    const mf = new Uint32Array(miniFatCount);
    const mfv = new DataView(miniFatRaw.value.buffer, miniFatRaw.value.byteOffset, miniFatCount * 4);
    for (let i = 0; i < miniFatCount; i++) {
      mf[i] = mfv.getUint32(i * 4, true);
    }

    const ms = readChain(bytes, fat, sectorSize, rootRaw.startSector, rootRaw.size);
    if (!ms.ok) return ms;

    miniFatCache = mf;
    miniStreamCache = ms.value;
    return ok({ miniFat: mf, miniStream: ms.value });
  };

  const entryByPath = new Map<string, Ole2Entry>();
  const entryByLowerPath = new Map<string, Ole2Entry>();
  for (const entry of entries) {
    if (entry.objectType !== 2) continue;
    entryByPath.set(entry.path, entry);
    const lower = entry.path.toLowerCase();
    if (!entryByLowerPath.has(lower)) entryByLowerPath.set(lower, entry);
  }

  const readEntryBytes = (entry: Ole2Entry): Result<Uint8Array, string> => {
    if (entry.size === 0) return ok(new Uint8Array(0));
    if (entry.size > bytes.byteLength) {
      return err(`OLE2 stream "${entry.path}" exceeds container size`);
    }
    if (entry.size < miniStreamCutoff) {
      const mini = loadMiniStore();
      if (!mini.ok) return mini;
      return readMiniChain(mini.value.miniStream, mini.value.miniFat, miniSectorSize, entry.startSector, entry.size);
    }
    return readChain(bytes, fat, sectorSize, entry.startSector, entry.size);
  };

  const readStream = (nameOrPath: string): Result<Uint8Array, string> => {
    const entry = entryByPath.get(nameOrPath);
    if (entry === undefined) return err(`missing OLE2 stream "${nameOrPath}"`);
    return readEntryBytes(entry);
  };

  const readStreamCaseInsensitive = (nameOrPath: string): Result<Uint8Array | undefined, string> => {
    const exact = entryByPath.get(nameOrPath);
    if (exact !== undefined) return readEntryBytes(exact);
    const matched = entryByLowerPath.get(nameOrPath.toLowerCase());
    if (matched === undefined) return ok(undefined);
    return readEntryBytes(matched);
  };

  return ok({
    entries,
    rootEntryNames,
    readStream,
    readStreamCaseInsensitive,
  });
};

/** Inspect root-level OLE2 entry names (both streams and storages) for container sniffing (OD-2, D26). */
export const listOle2EntryNames = (bytes: Uint8Array): readonly string[] | undefined => {
  if (!isOle2Magic(bytes)) return undefined;
  const opened = openOle2(bytes);
  if (!opened.ok) return undefined;
  return opened.value.rootEntryNames;
};
