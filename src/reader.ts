import { readArchive } from './generated/archive.ts';
import { validateTape } from './generated/manifest.ts';
import { readJson } from './generated/portable/manifest.ts';
import { validatePortable } from './portable.ts';

export { MAX_ARCHIVE_BYTES } from './generated/archive.ts';
export type { Manifest, TapeItem, Design, BookletPage } from './generated/manifest.ts';

/** Validate a local archive. Treat its bytes as immutable while using the result. */
export async function readTape(bytes: Uint8Array) {
  const entries = readArchive(bytes);
  const manifest = readJson(entries, 'manifest.json');
  if (!manifest || typeof manifest !== 'object' || !('version' in manifest)) {
    throw new Error('Missing tape version.');
  }
  if (manifest.version === '0.2') return validatePortable(entries);
  if (manifest.version !== '0.1') throw new Error('Unsupported tape version.');

  const tape = await validateTape(entries);
  // Validation has checked every referenced path, digest and byte length.
  const files = (assets: Record<string, { path: string }>) =>
    new Map(Object.entries(assets).map(([id, asset]) => [id, entries.get(asset.path)!]));
  return {
    ...tape,
    codec: 'wav' as const,
    audio: files(tape.manifest.assets),
    images: files(tape.manifest.design?.images ?? {}),
  };
}
