import { jsonTokens } from '../../json-tokens.ts';
import { crc32 } from './archive.ts';
import { cassetteFormat } from './capacity.ts';

export type TapeItem =
  | { kind: 'track' | 'intro'; title: string; asset: string; durationMs: number }
  | { kind: 'silence'; durationMs: number; title?: never; asset?: never };

export interface BookletPage {
  kind: 'notes' | 'lyrics' | 'credits' | 'thanks' | 'artwork';
  title: string;
  text: string;
  image?: string;
  track?: { side: 'A' | 'B'; index: number };
}

export interface Spindles {
  leftX: number;
  rightX: number;
  y: number;
  radius: number;
}

export interface Design {
  images: Record<string, { path: string; mediaType: 'image/png'; byteLength: number; sha256: string; alt: string }>;
  cover: string;
  back?: string;
  spine?: string;
  labels?: { A: string; B: string };
  faceTypes?: Record<'A' | 'B', 'label' | 'full'>;
  spindles?: Partial<Record<'A' | 'B', Spindles>>;
  pages?: BookletPage[];
}

export interface Manifest {
  version: '0.1';
  profile: 'self-contained' | 'illustrated';
  design?: Design;
  editionId: string;
  title: string;
  publisher: string;
  sideCapacityMs: number;
  sides: { label: 'A' | 'B'; items: TapeItem[] }[];
  assets: Record<string, { path: string; mediaType: 'audio/wav'; byteLength: number; sha256: string }>;
  credits?: { id: string; role: string; scope: string; publicKey?: string }[];
  policy?: { authority: string; holderModes: string[]; guestModes: string[]; publicPerformance: boolean };
  certification?: { maxCopies: number };
}

export interface ValidatedTape {
  manifest: Manifest;
  editionDigest: string;
  signatureCount: number;
}

const encoder = new TextEncoder();
const proofsPath = 'proofs/authors.json';

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function object(value: unknown, name: string, fields?: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value), `${name} must be an object.`);
  if (fields) {
    for (const key of Object.keys(value)) check(fields.includes(key), `Unknown field in ${name}: ${key}.`);
  }
}

function text(value: unknown, name: string): asserts value is string {
  check(typeof value === 'string' && value.trim(), `${name} must be a non-empty string.`);
}

function positive(value: unknown, name: string): asserts value is number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value > 0, `${name} must be a positive safe integer.`);
}

export function readJson(entries: Map<string, Uint8Array>, path: string): unknown {
  const bytes = entries.get(path);
  check(bytes, `Missing ${path}.`);
  check(bytes.length <= 1024 * 1024, `${path} exceeds 1 MiB.`);
  let source: string;
  let parsed: unknown;
  try {
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    parsed = JSON.parse(source);
  } catch {
    throw new Error(`${path} must be valid UTF-8 JSON without a BOM.`);
  }

  // JSON.parse checks grammar, but discards earlier duplicate keys and rounds numbers.
  // Inspect the original tokens before trusting the resulting object.
  const stack: Set<string>[] = [];
  for (const token of jsonTokens(source)) {
    if (token === '{' || token === '[') {
      check(stack.length < 16, `${path} exceeds the nesting limit.`);
      stack.push(new Set());
    } else if (token === '}' || token === ']') {
      stack.pop();
    } else if (token.startsWith('"')) {
      const key = token.endsWith(':');
      const value: string = JSON.parse(key ? token.slice(0, -1) : token);
      check(!/[\uD800-\uDFFF]/u.test(value), `Invalid Unicode in ${path}.`);
      if (key) {
        const keys = stack[stack.length - 1];
        check(!keys.has(value), `Duplicate key in ${path}: ${value}.`);
        keys.add(value);
      }
    } else {
      check(/^-?\d+$/.test(token) && Number.isSafeInteger(Number(token)), `Only safe integer literals are allowed in ${path}.`);
    }
  }
  return parsed;
}

// The v0.1 JSON subset has safe integers only. Serialize keys explicitly because
// JSON.stringify(object) would move integer-shaped property names to the front.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const fields = value as Record<string, unknown>;
  return '{' + Object.keys(fields).sort().map(key => JSON.stringify(key) + ':' + canonical(fields[key])).join(',') + '}';
}

export async function hash(bytes: Uint8Array) {
  const input = bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes.slice();
  const raw = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return { raw, hex: Array.from(raw, byte => byte.toString(16).padStart(2, '0')).join('') };
}

export function wavDuration(bytes: Uint8Array, path: string) {
  const invalid = `${path} must be a 16-bit PCM WAV with a standard 44-byte header.`;
  check(bytes.length > 44, invalid);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const channels = u16(22);
  const rate = u32(24);
  const frameSize = 2 * channels;
  const dataLength = bytes.length - 44;
  check(tag(0) === 'RIFF' && u32(4) === bytes.length - 8 && tag(8) === 'WAVE' &&
    tag(12) === 'fmt ' && u32(16) === 16 && u16(20) === 1 &&
    (channels === 1 || channels === 2) && rate >= 8000 && rate <= 48000 &&
    u32(28) === rate * frameSize && u16(32) === frameSize && u16(34) === 16 &&
    tag(36) === 'data' && u32(40) === dataLength && dataLength % frameSize === 0, invalid);
  return Math.round(dataLength / frameSize * 1000 / rate);
}

async function assetsFor(entries: Map<string, Uint8Array>, assets: unknown) {
  object(assets, 'assets');
  const durations = new Map<string, number>();
  const paths = new Set<string>();
  for (const [id, asset] of Object.entries(assets)) {
    check(/^[A-Za-z0-9_-]{1,64}$/.test(id), 'Invalid asset ID.');
    object(asset, id, ['path', 'mediaType', 'sha256', 'byteLength']);
    const { path, mediaType, byteLength, sha256 } = asset;
    check(typeof path === 'string' && /^audio\/[A-Za-z0-9._-]+\.wav$/.test(path) && mediaType === 'audio/wav',
      `${id} must reference a local WAV file in audio/.`);
    check(!paths.has(path.toLowerCase()), `Duplicate audio path: ${path}.`);
    paths.add(path.toLowerCase());
    const bytes = entries.get(path);
    check(bytes, `Missing audio file: ${path}.`);
    check(byteLength === bytes.length, `Byte length mismatch for ${path}.`);
    check((await hash(bytes)).hex === sha256, `SHA-256 mismatch for ${path}.`);
    durations.set(id, wavDuration(bytes, path));
  }
  return durations;
}

// Inspect the framing and decoded size before the worker hands any bytes to a decoder.
export function checkPng(bytes: Uint8Array, path: string) {
  const invalid = `Invalid or truncated PNG: ${path}.`;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (offset: number) => view.getUint32(offset);
  check(bytes.length >= 33 && u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a, invalid);
  let dataSize: number | undefined;
  let pastData = false;
  let palette = false;
  for (let offset = 8; offset + 12 <= view.byteLength;) {
    const length = u32(offset);
    const end = offset + 8 + length;
    check(end + 4 <= bytes.length, invalid);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    check(/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) &&
      crc32(bytes.subarray(offset + 4, end)) === u32(end), invalid);
    if (offset === 8) {
      check(type === 'IHDR' && length === 13, invalid);
      const width = u32(16);
      const height = u32(20);
      check(width && height && width <= 4096 && height <= 4096 && width * height <= 8_000_000,
        `PNG dimensions exceed the allowed range: ${path}.`);
      check(bytes[24] === 8 && (bytes[25] === 2 || bytes[25] === 6) &&
        !bytes[26] && !bytes[27] && !bytes[28], `Expected non-interlaced 8-bit RGB or RGBA PNG: ${path}.`);
    } else if (type === 'IDAT') {
      check(!pastData, invalid);
      dataSize = (dataSize ?? 0) + length;
    } else if (type === 'IEND') {
      check(length === 0 && dataSize && end + 4 === bytes.length, invalid);
      return { width: u32(16), height: u32(20) };
    } else if (type === 'PLTE') {
      check(!palette && dataSize === undefined && length > 0 && length <= 768 && length % 3 === 0, invalid);
      palette = true;
    } else {
      check(!['acTL', 'fcTL', 'fdAT'].includes(type), `Animated PNG is unsupported: ${path}.`);
      check(/^[a-z]/.test(type), invalid);
      if (dataSize !== undefined) pastData = true;
    }
    offset = end + 4;
  }
  throw new Error(invalid);
}

function checkSpindles(value: unknown, field: string, { width, height }: ReturnType<typeof checkPng>) {
  object(value, field, ['leftX', 'rightX', 'y', 'radius']);
  const { leftX, rightX, y, radius } = value;
  positive(leftX, field + '.leftX');
  positive(rightX, field + '.rightX');
  positive(y, field + '.y');
  positive(radius, field + '.radius');
  check(leftX >= radius && rightX <= width - radius && y >= radius && y <= height - radius &&
    rightX - leftX > 2 * radius, `${field} requires two separate circles inside the PNG, ordered left to right.`);
}

export async function checkDesign(entries: Map<string, Uint8Array>, design: unknown,
  sides: { label: string; items: { kind: string }[] }[]) {
  object(design, 'design', ['images', 'cover', 'back', 'spine', 'labels', 'faceTypes', 'spindles', 'pages']);
  object(design.images, 'design.images');
  const images = Object.entries(design.images);
  check(images.length >= 1 && images.length <= 32, 'Expected 1–32 design images.');
  const paths = new Set<string>();
  const sizes = new Map<string, ReturnType<typeof checkPng>>();
  let total = 0;
  for (const [id, image] of images) {
    check(/^[A-Za-z0-9_-]{1,64}$/.test(id), 'Invalid design image ID.');
    object(image, id, ['path', 'mediaType', 'sha256', 'byteLength', 'alt']);
    const { path, mediaType, byteLength, sha256, alt } = image;
    text(alt, `${id}.alt`);
    check(typeof path === 'string' && /^artwork\/[A-Za-z0-9._-]+\.png$/.test(path) && mediaType === 'image/png',
      `${id} must reference a local PNG file in artwork/.`);
    check(!paths.has(path.toLowerCase()), `Duplicate image path: ${path}.`);
    paths.add(path.toLowerCase());
    const bytes = entries.get(path);
    check(bytes, `Missing image file: ${path}.`);
    total += bytes.length;
    check(bytes.length <= 8 * 1024 * 1024 && total <= 32 * 1024 * 1024,
      'Artwork exceeds 8 MiB per image or 32 MiB in total.');
    check(byteLength === bytes.length, `Byte length mismatch for ${path}.`);
    check((await hash(bytes)).hex === sha256, `SHA-256 mismatch for ${path}.`);
    sizes.set(id, checkPng(bytes, path));
  }
  const used = new Set<string>();
  function reference(id: unknown, field: string) {
    text(id, field);
    const size = sizes.get(id);
    check(size, `${field} references an unknown image.`);
    used.add(id);
    return size;
  }
  reference(design.cover, 'design.cover');
  if ('back' in design) reference(design.back, 'design.back');
  if ('spine' in design) reference(design.spine, 'design.spine');
  const { labels, faceTypes, spindles } = design;
  if (faceTypes !== undefined) {
    check(labels !== undefined, 'design.faceTypes requires design.labels.');
    object(faceTypes, 'design.faceTypes', ['A', 'B']);
  }
  if (spindles !== undefined) {
    object(spindles, 'design.spindles', ['A', 'B']);
    check(Object.keys(spindles).length && faceTypes, 'design.spindles requires at least one full face.');
  }
  if (labels !== undefined) {
    object(labels, 'design.labels', ['A', 'B']);
    for (const side of ['A', 'B']) {
      const size = reference(labels[side], `design.labels.${side}`);
      const type = faceTypes ? faceTypes[side] : 'label';
      check(type === 'label' || type === 'full', `design.faceTypes.${side} must be label or full.`);
      if (spindles && side in spindles) {
        const field = `design.spindles.${side}`;
        check(type === 'full', `${field} requires a full face.`);
        checkSpindles(spindles[side], field, size);
      }
    }
  }
  if ('pages' in design) {
    check(Array.isArray(design.pages) && design.pages.length >= 1 && design.pages.length <= 32,
      'Expected 1–32 booklet pages.');
    for (const [i, page] of design.pages.entries()) {
      const name = `Booklet page ${i + 1}`;
      object(page, name, ['kind', 'title', 'text', 'image', 'track']);
      check(typeof page.kind === 'string' && ['notes', 'lyrics', 'credits', 'thanks', 'artwork'].includes(page.kind),
        `${name} has an unknown kind.`);
      text(page.title, `${name} title`);
      text(page.text, `${name} text`);
      if ('image' in page) reference(page.image, `${name} image`);
      if ('track' in page) {
        object(page.track, `${name} track`, ['side', 'index']);
        const { side, index } = page.track;
        const target = sides.find(s => s.label === side);
        check(target && typeof index === 'number' && Number.isInteger(index) && index >= 0 &&
          index < target.items.length && target.items[index].kind !== 'silence',
          `${name} must reference a track or introduction by side and zero-based index.`);
      }
    }
  }
  check(used.size === sizes.size, 'The design contains unused images.');
  return sizes.size;
}

function checkSides(sides: unknown, capacity: number, durations: Map<string, number>): asserts sides is Manifest['sides'] {
  check(Array.isArray(sides) && sides.length === 2, 'Expected exactly two sides, A and B.');
  const used = new Set<string>();
  for (const [index, side] of sides.entries()) {
    const name = `Side ${'AB'[index]}`;
    object(side, name, ['label', 'items']);
    check(side.label === 'AB'[index], 'Side A must precede Side B.');
    check(Array.isArray(side.items) && side.items.length >= 1 && side.items.length <= 4096,
      `${name} must contain 1–4096 items.`);
    let total = 0;
    for (const [i, item] of side.items.entries()) {
      const label = `${name}, item ${i + 1}`;
      object(item, label, ['kind', 'durationMs', 'asset', 'title']);
      positive(item.durationMs, `${label} durationMs`);
      total += item.durationMs;
      check(total <= capacity, `${name} exceeds its capacity.`);
      if (item.kind === 'silence') {
        check(!('asset' in item || 'title' in item), `${label} silence cannot have a title or asset.`);
      } else {
        check(item.kind === 'intro' || item.kind === 'track', `${label} has an unknown kind.`);
        text(item.title, `${label} title`);
        text(item.asset, `${label} asset`);
        check(durations.has(item.asset), `${label} references an unknown asset.`);
        check(durations.get(item.asset) === item.durationMs, `${label} duration differs from the audio.`);
        used.add(item.asset);
      }
    }
  }
  check(used.size === durations.size, 'The manifest contains unused assets.');
}

function checkMetadata({ policy, certification }: Record<string, unknown>) {
  if (policy !== undefined) {
    object(policy, 'policy', ['authority', 'holderModes', 'guestModes', 'publicPerformance']);
    text(policy.authority, 'policy.authority');
    check(typeof policy.publicPerformance === 'boolean', 'Expected a publicPerformance flag.');
    for (const key of ['holderModes', 'guestModes']) {
      const modes = policy[key];
      check(Array.isArray(modes) && new Set(modes).size === modes.length, `${key} must list distinct modes.`);
      for (const mode of modes) text(mode, key);
    }
  }
  if (certification !== undefined) {
    object(certification, 'certification', ['maxCopies']);
    positive(certification.maxCopies, 'maxCopies');
    check(certification.maxCopies <= 0xffffffff, 'maxCopies exceeds the 32-bit limit.');
  }
}

function decode(value: unknown, size: number, name: string) {
  const error = `Invalid Ed25519 ${name}.`;
  check(typeof value === 'string' && value.length === Math.ceil(size * 4 / 3) && /^[A-Za-z0-9_-]+$/.test(value), error);
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64);
  check(btoa(binary).replace(/=+$/, '') === base64, error);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function verifyAuthors(entries: Map<string, Uint8Array>, credits: unknown = [], digest: Awaited<ReturnType<typeof hash>>) {
  check(Array.isArray(credits) && credits.length <= 256, 'Expected up to 256 credits.');
  const signed = entries.has(proofsPath);
  const ids = new Set<string>();
  const keys = new Map<string, string>();
  for (const credit of credits) {
    object(credit, 'credit', ['id', 'role', 'scope', 'publicKey']);
    text(credit.id, 'credit.id');
    text(credit.role, 'credit.role');
    text(credit.scope, 'credit.scope');
    check(!ids.has(credit.id), 'Duplicate credit ID.');
    ids.add(credit.id);
    if (signed) {
      text(credit.publicKey, 'credit.publicKey');
      keys.set(credit.id, credit.publicKey);
    } else {
      check(!('publicKey' in credit), 'Missing proofs/authors.json for credited keys.');
    }
  }
  if (!signed) return 0;
  check(keys.size > 0 && new Set(keys.values()).size === keys.size, 'Expected distinct author keys.');
  const proofs = readJson(entries, proofsPath);
  object(proofs, proofsPath, ['editionDigest', 'signatures']);
  check(proofs.editionDigest === digest.hex, 'The signed edition digest differs from the manifest.');
  check(Array.isArray(proofs.signatures) && proofs.signatures.length === keys.size, 'Expected one signature per credit.');
  const prefix = encoder.encode('DotTape/edition/v0.1\n');
  const message = new Uint8Array([...prefix, ...digest.raw]);
  let index = 0;
  for (const [author, publicKey] of keys) {
    const proof = proofs.signatures[index++];
    object(proof, 'signature', ['author', 'signature']);
    check(proof.author === author, 'Signatures must follow credit order.');
    const raw = decode(publicKey, 32, 'public key');
    const signature = decode(proof.signature, 64, 'signature');
    let valid: boolean;
    try {
      const key = await crypto.subtle.importKey('raw', raw, 'Ed25519', false, ['verify']);
      valid = await crypto.subtle.verify('Ed25519', key, signature, message);
    } catch {
      throw new Error('Unable to verify Ed25519. Check the key and browser support.');
    }
    check(valid, `Invalid signature for ${author}.`);
  }
  return keys.size;
}

export async function validateTape(entries: Map<string, Uint8Array>): Promise<ValidatedTape> {
  const manifest = readJson(entries, 'manifest.json');
  object(manifest, 'manifest');
  text(manifest.version, 'version');
  check(manifest.version === '0.1', 'Unsupported version. This reader accepts .tape v0.1.');
  text(manifest.profile, 'profile');
  check(manifest.profile === 'self-contained' || manifest.profile === 'illustrated',
    'Unsupported profile. Expected self-contained or illustrated.');
  object(manifest, 'manifest', [
    'version', 'profile', 'editionId', 'title', 'publisher', 'sideCapacityMs',
    'sides', 'assets', 'credits', 'policy', 'certification', 'design',
  ]);
  check((manifest.profile === 'illustrated') === ('design' in manifest),
    'Only the illustrated profile requires and accepts a design.');
  text(manifest.editionId, 'editionId');
  text(manifest.title, 'title');
  text(manifest.publisher, 'publisher');
  positive(manifest.sideCapacityMs, 'sideCapacityMs');
  check(cassetteFormat(manifest.sideCapacityMs), 'Unsupported sideCapacityMs. Expected C30, C60 or C90.');
  checkMetadata(manifest);
  check(globalThis.crypto?.subtle, 'Web Crypto requires a secure browser context (HTTPS or localhost).');
  const durations = await assetsFor(entries, manifest.assets);
  checkSides(manifest.sides, manifest.sideCapacityMs, durations);
  const imageCount = manifest.profile === 'illustrated' ? await checkDesign(entries, manifest.design, manifest.sides) : 0;
  const expected = 1 + durations.size + imageCount + Number(entries.has(proofsPath));
  check(entries.size === expected, 'The archive contains undeclared files.');
  const digest = await hash(encoder.encode(canonical(manifest)));
  const signatureCount = await verifyAuthors(entries, manifest.credits, digest);
  return { manifest: manifest as unknown as Manifest, editionDigest: digest.hex, signatureCount };
}
