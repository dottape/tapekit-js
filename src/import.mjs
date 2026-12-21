// One offline process per import. The caller owns staging and discards it on
// cancellation or failure. Only tape.json marks a complete load.
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const reader = ['./reader.ts', './format/reader.ts', '../../libs/format/reader.ts']
  .map(path => new URL(path, import.meta.url)).find(url => existsSync(url));
if (!reader) throw new Error('Missing tape reader.');
const { MAX_ARCHIVE_BYTES, readTape } = await import(reader);

function readLocal(source) {
  if (!lstatSync(source).isFile()) throw new Error('Expected a regular file.');
  const fd = openSync(source, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 22 || stat.size > MAX_ARCHIVE_BYTES) throw new Error('Invalid size.');
    // Bound the read even if another process extends the source after stat.
    const bytes = new Uint8Array(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset);
      if (!count) throw new Error('Truncated input.');
      offset += count;
    }
    if (fstatSync(fd).size !== bytes.length) throw new Error('Source changed.');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function sequence(sides) {
  return sides.map((items, side) => {
    const titles = items.map(item => item.title);
    return [side ? 'B' : 'A', ...titles.map((title, i) => (i + 1) + '. ' + title)].join('\n');
  }).join('\n\n');
}

async function extract(source, stage) {
  // Reject UNC and device paths before any filesystem call can reach a remote share.
  if ([source, stage].some(path => /^[\\/]{2}/.test(path))) throw new Error('Expected local paths.');
  if (!lstatSync(stage).isDirectory() || readdirSync(stage).length) throw new Error('Expected an empty directory.');
  const { manifest, editionDigest: id, codec, audio, images } = await readTape(readLocal(source));
  const { title, publisher, sideCapacityMs: capacityMs, design, credits } = manifest;
  if (!['wav', 'flac', 'opus'].includes(codec)) throw new Error('Invalid codec.');

  function save(files, extension) {
    const names = new Map();
    for (const [key, bytes] of files) {
      // Never resolve an archive path, recording ID or image ID against the filesystem.
      const name = names.size + '.' + extension;
      writeFileSync(join(stage, name), bytes, { flag: 'wx' });
      names.set(key, name);
    }
    return names;
  }
  const recordings = save(audio, codec);
  const artwork = save(images, 'png');
  const sides = manifest.sides.map(({ items }) => {
    // Match TapeKit by rounding cumulative frame boundaries, not individual tracks.
    let frames = 0;
    return items.map(item => {
      const start = Math.round(frames / 48);
      frames += Math.round(item.durationMs * 48);
      const end = Math.round(frames / 48);
      const file = item.kind === 'silence' ? '' : recordings.get(item.asset);
      if (file === undefined || start >= end || end > capacityMs) throw new Error('Invalid segment.');
      return { title: item.title ?? '', file, durationMs: end - start };
    });
  });
  const pages = [];
  function page(kind, title, key, text = '') {
    pages.push({ kind, title, text, image: artwork.get(key) ?? '', alt: key ? design.images[key].alt : '' });
  }
  const cover = artwork.get(design?.cover) ?? '';
  const spine = artwork.get(design?.spine) ?? '';
  const back = artwork.get(design?.back) ?? '';
  if (cover) page('cover', 'Cover', design.cover);
  if (spine) page('spine', 'Spine', design.spine);
  if (back) page('back', 'Back cover', design.back);
  const faces = ['A', 'B'];
  const fullFaces = faces.map(side => design?.faceTypes?.[side] === 'full');
  const spindles = faces.map(side => design?.spindles?.[side] ?? null);
  const labels = faces.map((side, i) => {
    const key = design?.labels?.[side];
    if (key) page(fullFaces[i] ? 'full' : 'label', side, key);
    return artwork.get(key) ?? '';
  });
  for (const note of design?.pages ?? []) {
    const target = note.track;
    const prefix = target ? target.side + ' · ' + sides[target.side === 'A' ? 0 : 1][target.index].title + '\n\n' : '';
    page('note', note.title, note.image, prefix + note.text);
  }
  if (credits?.length) {
    page('credits', 'Credits', undefined, credits.map(c => [c.id, c.role, c.scope].join(' · ')).join('\n'));
  }
  page('sequence', publisher, undefined, sequence(sides));
  const tape = { id, title, publisher, capacityMs, codec, sides, cover, back, spine, labels, fullFaces, spindles, pages };
  writeFileSync(join(stage, 'tape.json'), JSON.stringify(tape), { flag: 'wx' });
}

try {
  if (process.argv.length !== 4) throw new Error('Expected source and staging directory.');
  await extract(process.argv[2], process.argv[3]);
} catch {
  // Avoid exposing user filenames, private metadata or untrusted validator messages in logs.
  console.error('Cannot import this tape.');
  process.exitCode = 1;
}
