# TapeKit JS

[Unstream](https://unstream.app/) developed and maintains this library for [DotTape](https://dottape.dev/). It works independently of the Unstream player.

Read a local DotTape archive, check its structure and media, and access both sides, artwork and audio bytes. Version 0.1.1 is a source release with no runtime package dependencies.

## Read a file

Use Node.js 24 from the repository root. Save this example as `read.mjs` and run `node read.mjs example.tape` with a local file that fits in memory.

```js
import { readFile } from 'node:fs/promises';
import { readTape } from './src/reader.ts';

const tape = await readTape(await readFile(process.argv[2]));
console.log(tape.manifest.title, tape.codec, tape.editionDigest);
for (const side of tape.manifest.sides) {
  for (const item of side.items) {
    if (item.kind === 'silence') {
      console.log(side.label, 'Silence', item.durationMs);
    } else {
      console.log(side.label, item.title, tape.audio.get(item.asset).byteLength);
    }
  }
}
```

Node 24 runs the TypeScript source directly outside `node_modules`. Use a checkout or vendor the entire `src` tree together. For browsers, bundle `src/reader.ts` with TypeScript support and run in a secure context with Web Crypto and Ed25519 support. The filesystem CLI requires Node. The tests here run on Node.

## Reader contract

`readTape(bytes: Uint8Array)` returns a promise. It rejects malformed archives, failed validation and unsupported versions. Check the file size before allocating memory for untrusted input. `MAX_ARCHIVE_BYTES` is 256 MiB. The reader expects a complete ZIP STORE archive with at most 256 regular entries. Input and output buffers may share storage. Keep the input immutable while validating or using its media.

- v0.1 accepts the self-contained and illustrated profiles with PCM16 WAV audio.
- Draft v0.2 supports portable-alpha1 and portable-alpha2 with FLAC or Opus and checks local playback permissions. The returned manifest is a playback projection. Preserve the original archive for sharing or signature verification.
- `manifest.sides` lists A and B in order. `audio` and `images` are maps of asset IDs to byte arrays. `codec` identifies the original encoded audio. Portable durations may include fractions of a millisecond.
- `editionDigest` identifies the edition. `signatureCount` reports validated author signatures. Check applicable rights independently before distributing or performing recordings.

The reader does not decode or play audio. Treat metadata as untrusted display text and avoid turning asset identifiers into filesystem paths.

## Extract to a local staging directory

Create a private empty directory first, then run the CLI.

```sh
mkdir stage
node src/import.mjs example.tape stage
```

On success the directory contains numbered media files and a final `tape.json` with two side timelines, page metadata and relative filenames. Silence uses an empty filename. The CLI rounds cumulative frame boundaries to whole milliseconds and rejects segments shorter than one resulting millisecond. No archive paths are used for output. Discard the staging directory on cancellation or nonzero exit. The output is a local playback cache and cannot replace the original archive.

## Test

```sh
node --test test/reader.test.mjs
```

Tests generate their own PCM and archive fixtures without network access. They cover a valid v0.1 tape, silence, invalid inputs, corruption, and extraction into an empty directory.

## License

The source is licensed under Apache-2.0. See [LICENSE](LICENSE). Recordings, artwork and other content retain their own licenses.
