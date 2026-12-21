import { inspectPortable } from './generated/portable/portable-view.ts';

// Use only the validated deck projection. Do not expose a simulated v0.1 archive.
export async function validatePortable(entries: Map<string, Uint8Array>) {
  const { editorial, manifest, editionDigest, audio, images, codec, localPlay, signatureCount, complete } = await inspectPortable(entries);
  if (!localPlay) throw new Error('Local playback is not permitted for every track.');
  const stream = editorial.sides.every(side => side.tracks.every(track =>
    track.credits.every(credit => credit.uses.includes('stream'))));
  return { stream, manifest, editionDigest, audio, images, codec, localPlay, signatureCount, complete };
}
