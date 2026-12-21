export const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return value;
});

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Read the bounded v0.1 STORE profile. Entry views share the caller's buffer. */
export function readArchive(bytes: Uint8Array): Map<string, Uint8Array> {
  const size = bytes.byteLength;
  if (size > MAX_ARCHIVE_BYTES) throw new Error('Archive exceeds 256 MiB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);

  const end = size - 22;
  if (end < 0 || u32(end) !== 0x06054b50 || u16(end + 20) !== 0) {
    throw new Error('Expected a complete ZIP archive without a comment.');
  }
  const count = u16(end + 10);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count) {
    throw new Error('Expected a single ZIP disk with matching file counts.');
  }
  if (count < 1 || count > 256) throw new Error('Expected 1 to 256 files.');
  const directory = u32(end + 16);
  if (directory + u32(end + 12) !== end) throw new Error('Invalid ZIP directory bounds.');

  const records = [];
  const files = new Set<string>();
  const folders = new Set<string>();
  let cursor = directory;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) {
      throw new Error('Invalid ZIP directory record.');
    }
    const flags = u16(cursor + 8);
    if ((flags !== 0 && flags !== 0x0800) || u16(cursor + 10) !== 0 ||
        u32(cursor + 20) !== u32(cursor + 24)) {
      throw new Error('Expected unencrypted ZIP STORE files without data descriptors.');
    }
    if (u16(cursor + 30) || u16(cursor + 32) || u16(cursor + 34)) {
      throw new Error('ZIP extra fields, comments and additional disks are unsupported.');
    }
    const attributes = u32(cursor + 38);
    const type = attributes >>> 28;
    if ((type !== 0 && type !== 8) || (attributes & 0x18)) {
      throw new Error('Only regular files are allowed.');
    }
    const length = u16(cursor + 28);
    if (!length || length > 200 || cursor + 46 + length > end) {
      throw new Error('Invalid ZIP filename length.');
    }
    const name = String.fromCharCode(...bytes.subarray(cursor + 46, cursor + 46 + length));
    const segments = name.toLowerCase().split('/');
    if (!/^[A-Za-z0-9._/-]+$/.test(name) ||
        segments.some(part => !part || part === '.' || part === '..')) {
      throw new Error('Unsafe ZIP filename.');
    }
    let path = '';
    for (const segment of segments) {
      if (path) folders.add(path);
      path = path ? path + '/' + segment : segment;
      if (files.has(path)) throw new Error('Duplicate or conflicting ZIP path.');
    }
    if (folders.has(path)) throw new Error('Conflicting ZIP path.');
    files.add(path);
    records.push({ name, header: cursor, offset: u32(cursor + 42) });
    cursor += 46 + length;
  }
  if (cursor !== end) throw new Error('Unexpected bytes in the ZIP directory.');

  // Physical order can differ from directory order. Require a gapless partition
  // so even malicious aliases cannot cause the same payload to be scanned twice.
  const entries = new Map<string, Uint8Array>();
  cursor = 0;
  for (const { name, header, offset } of records.sort((a, b) => a.offset - b.offset)) {
    const start = offset + 30 + name.length;
    const next = start + u32(header + 24);
    if (offset !== cursor || next > directory || u32(offset) !== 0x04034b50) {
      throw new Error('Invalid, overlapping or non-contiguous ZIP entry.');
    }
    // Both headers share version-needed through filename length, in that order.
    for (let i = 0; i < 24; i++) {
      if (bytes[offset + 4 + i] !== bytes[header + 6 + i]) {
        throw new Error('Local ZIP header does not match the directory.');
      }
    }
    if (u16(offset + 28)) throw new Error('Local ZIP extra fields are unsupported.');
    for (let i = 0; i < name.length; i++) {
      if (bytes[offset + 30 + i] !== name.charCodeAt(i)) {
        throw new Error('Local ZIP filename does not match the directory.');
      }
    }
    const data = bytes.subarray(start, next);
    if (crc32(data) !== u32(header + 16)) throw new Error('CRC mismatch for ' + name + '.');
    entries.set(name, data);
    cursor = next;
  }
  if (cursor !== directory) throw new Error('Unexpected bytes before the ZIP directory.');
  return entries;
}
