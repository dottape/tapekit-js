import { MAX_ARCHIVE_BYTES, readTape, type Manifest } from '@dottape/tapekit-js';

const limit: number = MAX_ARCHIVE_BYTES;
if (limit !== 256 * 1024 * 1024) throw new Error('Unexpected size limit');

async function title(bytes: Uint8Array): Promise<Manifest['title']> {
  const tape = await readTape(bytes);
  return tape.manifest.title;
}

const accepted = await title(new Uint8Array()).then(() => true, () => false);
if (accepted) throw new Error('Accepted an empty archive');
