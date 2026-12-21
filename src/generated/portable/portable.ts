import { canonical, checkDesign, checkPng, readJson, type Design } from './manifest.ts';

type Use = 'local-play' | 'stream' | 'download';
type Credit = { contributionId: string; partyId: string; role: string; workId: string; uses: Use[] };
type Timing = { recordingId: string; frames: number; sampleRate: 48000 };
export type PortableTrack = Timing & { title: string; masterDigest: string; credits: Credit[] };
export interface Editorial {
  title: string;
  terms: string;
  sideCapacitySeconds: 900 | 1800 | 2700;
  publisherKey: string;
  parties: { partyId: string; name: string; publicKey: string }[];
  design: Design | { role: 'cover' | 'spine' | 'label-A' | 'label-B' | 'booklet'; alt: string; digest: string }[];
  sides: { side: 'A' | 'B'; tracks: PortableTrack[] }[];
}
export interface Representation {
  editionDigest: string;
  codec: 'flac' | 'opus';
  tracks: (Timing & { audioDigest: string })[];
}
export type PortableEditorial = Editorial;
export type PortableRepresentation = Representation;

const encoder = new TextEncoder();
const json = (value: unknown) => encoder.encode(canonical(value));
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(entries: Map<string, Uint8Array>, name: string) {
  const value = readJson(entries, name);
  const bytes = entries.get(name)!;
  const encoded = json(value);
  check(bytes.length === encoded.length && encoded.every((byte, i) => byte === bytes[i]), 'Expected canonical ' + name);
  return value;
}

// Require an exact set of keys for records without optional properties.
function fields(value: unknown, names: string): asserts value is Record<string, unknown> {
  const keys = names.split(' ');
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), 'Expected fields: ' + names);
}

function list(value: unknown, min: number, max: number): asserts value is unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max, 'Invalid array size.');
}

function id(value: unknown): asserts value is string {
  check(typeof value === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(value), 'Invalid identifier.');
}

function text(value: unknown) {
  check(typeof value === 'string' && /\S/.test(value) && [...value].length <= 512, 'Invalid text.');
}

function digest(value: unknown) {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'Invalid SHA-256 digest.');
}

function timing(track: Record<string, unknown>) {
  id(track.recordingId);
  check(track.sampleRate === 48000 && typeof track.frames === 'number' && Number.isInteger(track.frames) &&
    track.frames > 0 && track.frames <= 129600000, 'Invalid timing.');
}

function base64(value: unknown, size: 32 | 64) {
  check(typeof value === 'string' && value.length === (size === 32 ? 44 : 88), 'Invalid Base64 length.');
  const raw = atob(value);
  check(raw.length === size && btoa(raw) === value, 'Invalid Base64.');
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

function checkEditorial(value: unknown, profile: 'portable-alpha1' | 'portable-alpha2'): asserts value is Editorial {
  fields(value, 'title sideCapacitySeconds publisherKey parties sides design terms');
  text(value.title);
  text(value.terms);
  check([900, 1800, 2700].some(n => n === value.sideCapacitySeconds), 'Invalid capacity.');
  base64(value.publisherKey, 32);
  list(value.parties, 1, 256);
  for (const party of value.parties) {
    fields(party, 'partyId name publicKey');
    id(party.partyId);
    text(party.name);
    base64(party.publicKey, 32);
  }
  check(Array.isArray(value.design) === (profile === 'portable-alpha1'), 'Wrong design profile.');
  if (Array.isArray(value.design)) {
    list(value.design, 0, 5);
    for (const image of value.design) {
      fields(image, 'role alt digest');
      check(['cover', 'spine', 'label-A', 'label-B', 'booklet'].some(role => role === image.role), 'Invalid design role.');
      text(image.alt);
      digest(image.digest);
    }
  }
  list(value.sides, 2, 2);
  for (const [index, side] of value.sides.entries()) {
    fields(side, 'side tracks');
    check(side.side === 'AB'[index], 'Expected sides A and B in order.');
    list(side.tracks, 1, 4096);
    for (const track of side.tracks) {
      fields(track, 'recordingId frames sampleRate title masterDigest credits');
      timing(track);
      text(track.title);
      digest(track.masterDigest);
      list(track.credits, 1, 256);
      for (const credit of track.credits) {
        fields(credit, 'contributionId partyId role workId uses');
        id(credit.contributionId);
        id(credit.partyId);
        id(credit.workId);
        text(credit.role);
        list(credit.uses, 0, 3);
        check(new Set(credit.uses).size === credit.uses.length &&
          credit.uses.every(use => use === 'local-play' || use === 'stream' || use === 'download'), 'Invalid uses.');
      }
    }
  }
}

function checkRepresentation(value: unknown): asserts value is Representation {
  fields(value, 'editionDigest codec tracks');
  digest(value.editionDigest);
  check(value.codec === 'opus' || value.codec === 'flac', 'Unsupported codec.');
  list(value.tracks, 1, 8192);
  for (const track of value.tracks) {
    fields(track, 'recordingId frames sampleRate audioDigest');
    timing(track);
    digest(track.audioDigest);
  }
}

async function hash(bytes: Uint8Array) {
  const input = bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) : bytes.slice();
  const raw = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return { raw, hex: Array.from(raw, byte => byte.toString(16).padStart(2, '0')).join('') };
}

async function verify(key: string, purpose: string, raw: Uint8Array, proof: unknown) {
  const signature = base64(proof, 64);
  const publicKey = await crypto.subtle.importKey('raw', base64(key, 32), 'Ed25519', false, ['verify']);
  const prefix = encoder.encode('DotTape/' + purpose + '/v0.2\n');
  const message = new Uint8Array(prefix.length + raw.length);
  message.set(prefix);
  message.set(raw, prefix.length);
  check(await crypto.subtle.verify('Ed25519', publicKey, signature, message), 'Invalid ' + purpose + ' proof.');
}

// Check framing before decoding. The decoder must still verify audible frames and FLAC source PCM.
function checkAudio(bytes: Uint8Array, codec: Representation['codec'], frames: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (codec === 'flac') {
    check(bytes.length > 42 && view.getUint32(0) === 0x664c6143 && (view.getUint32(4) & 0x7fffffff) === 34,
      'Expected FLAC STREAMINFO.');
    const info = view.getUint32(18);
    const total = (info & 15) * 2 ** 32 + view.getUint32(22);
    check(info >>> 12 === 48000 && ((info >>> 9) & 7) === 1 && ((info >>> 4) & 31) === 15 && (!total || total === frames), 'Invalid FLAC stream.');
    return;
  }
  check(bytes.length >= 47 && bytes[5] === 2 && bytes[26] === 1 && bytes[27] >= 19 &&
    view.getUint32(28) === 0x4f707573 && view.getUint32(32) === 0x48656164 && bytes[37] === 2, 'Expected stereo OpusHead.');
  const serial = view.getUint32(14, true);
  const preSkip = view.getUint16(38, true);
  let page = 0;
  let end = false;
  for (let offset = 0; offset < bytes.length;) {
    check(!end && offset + 27 <= bytes.length && view.getUint32(offset) === 0x4f676753 && bytes[offset + 4] === 0 &&
      view.getUint32(offset + 14, true) === serial && view.getUint32(offset + 18, true) === page, 'Invalid Ogg page.');
    end = Boolean(bytes[offset + 5] & 4);
    if (end) check(view.getBigUint64(offset + 6, true) === BigInt(frames + preSkip), 'Wrong Opus frame count.');
    const start = offset + 27;
    let next = start + bytes[offset + 26];
    check(next <= bytes.length, 'Truncated Ogg lacing.');
    for (let i = start; i < start + bytes[offset + 26]; i++) next += bytes[i];
    check(next <= bytes.length, 'Truncated Ogg data.');
    if (page === 1) {
      const body = start + bytes[offset + 26];
      check(body + 8 <= next && view.getUint32(body) === 0x4f707573 && view.getUint32(body + 4) === 0x54616773,
        'Expected OpusTags.');
    }
    offset = next;
    page++;
  }
  check(page >= 3 && end, 'Incomplete Ogg stream.');
}

export async function validatePortable(entries: Map<string, Uint8Array>) {
  check(entries.size <= 256, 'Too many files.');
  const manifest = record(entries, 'manifest.json');
  fields(manifest, 'version profile editorial representation');
  const { version, profile, editorial, representation } = manifest;
  check(version === '0.2' && (profile === 'portable-alpha1' || profile === 'portable-alpha2'),
    'Unsupported version or profile.');
  checkEditorial(editorial, profile);
  checkRepresentation(representation);
  const proofs = record(entries, 'proofs.json');
  fields(proofs, 'edition representation authorship');
  list(proofs.authorship, 0, 256);
  const edition = await hash(json(editorial));
  const encoded = await hash(json(representation));
  check(edition.hex === representation.editionDigest, 'Wrong edition.');
  await verify(editorial.publisherKey, 'edition', edition.raw, proofs.edition);
  await verify(editorial.publisherKey, 'representation', encoded.raw, proofs.representation);

  const parties = new Map(editorial.parties.map(party => [party.partyId, party.publicKey]));
  check(parties.size === editorial.parties.length, 'Duplicate party.');
  const contributions = new Set<string>();
  const byParty = new Map<string, string[]>();
  const files = new Set(['manifest.json', 'proofs.json']);
  if (Array.isArray(editorial.design)) {
    let imageBytes = 0;
    for (const image of editorial.design) {
      const path = 'art/' + image.role + '.png';
      const bytes = entries.get(path);
      check(bytes && !files.has(path), 'Missing or duplicate artwork: ' + path);
      files.add(path);
      imageBytes += bytes.length;
      check(bytes.length <= 8 * 1024 ** 2 && imageBytes <= 32 * 1024 ** 2, 'Artwork exceeds size limits.');
      checkPng(bytes, path);
      check((await hash(bytes)).hex === image.digest, 'Wrong artwork: ' + path);
    }
  } else {
    // A page targets an occurrence, even when two tracks share their recording ID.
    await checkDesign(entries, editorial.design, editorial.sides.map(({ side, tracks }) => ({
      label: side, items: tracks.map(() => ({ kind: 'track' })),
    })));
    for (const image of Object.values(editorial.design.images)) files.add(image.path);
  }

  const recordings = new Map<string, string>();
  let occurrence = 0;
  let localPlay = true;
  for (const side of editorial.sides) {
    check(side.tracks.reduce((sum, track) => sum + track.frames, 0) <= editorial.sideCapacitySeconds * 48000,
      'Side capacity exceeded.');
    for (const source of side.tracks) {
      const mapping = representation.tracks[occurrence++];
      const { recordingId } = source;
      check(mapping && mapping.recordingId === recordingId && source.frames === mapping.frames, 'Wrong recording mapping.');
      const pair = canonical([source, mapping]);
      if (recordings.has(recordingId)) {
        check(recordings.get(recordingId) === pair, 'Conflicting repeated recording.');
        continue;
      }
      recordings.set(recordingId, pair);
      for (const credit of source.credits) {
        check(parties.has(credit.partyId), 'Unknown party.');
        check(!contributions.has(credit.contributionId), 'Duplicate contribution.');
        contributions.add(credit.contributionId);
        const ids = byParty.get(credit.partyId) ?? [];
        ids.push(credit.contributionId);
        byParty.set(credit.partyId, ids);
        if (!credit.uses.includes('local-play')) localPlay = false;
      }
      const path = 'audio/' + recordingId + '.' + representation.codec;
      const bytes = entries.get(path);
      check(bytes, 'Missing ' + path);
      files.add(path);
      check((await hash(bytes)).hex === mapping.audioDigest, 'Audio hash mismatch for ' + path);
      checkAudio(bytes, representation.codec, source.frames);
    }
  }
  check(occurrence === representation.tracks.length, 'Unexpected recording mapping.');
  check(files.size === entries.size, 'Unexpected archive contents.');
  check(byParty.size === parties.size, 'Unused party.');
  const signed = new Set<string>();
  for (const author of proofs.authorship) {
    fields(author, 'partyId signature');
    const { partyId } = author;
    id(partyId);
    const key = parties.get(partyId);
    check(key && !signed.has(partyId), 'Unknown or duplicate author.');
    const statement = { editionDigest: edition.hex, partyId, contributionIds: byParty.get(partyId)!.sort() };
    await verify(key, 'authorship', (await hash(json(statement))).raw, author.signature);
    signed.add(partyId);
  }
  return {
    original: { version, profile, editorial, representation },
    editorial, representation, editionDigest: edition.hex, representationDigest: encoded.hex,
    signatureCount: signed.size, complete: signed.size === parties.size, localPlay,
  };
}
