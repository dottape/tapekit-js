# TapeKit JS

[Unstream](https://unstream.app/) developed and maintains this library for [DotTape](https://dottape.dev/). It works independently of the Unstream player.

Read a local DotTape archive, check its structure and media, and access both sides, artwork and audio bytes. The npm package ships compiled ESM and TypeScript declarations with no runtime dependencies.

## Read a file

Use Node.js 24 or later.

```sh
npm install @dottape/tapekit-js
```

Save this example as `read.mjs` and run `node read.mjs example.tape` with a local file that fits in memory.

```js
import { readFile } from 'node:fs/promises';
import { readTape } from '@dottape/tapekit-js';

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

Node loads the compiled package without a TypeScript loader. For browsers, bundle the ESM entry point and run in a secure context with Web Crypto and Ed25519 support. The tests here run on Node.

Source consumers can still use `./src/reader.ts` from a checkout or vendor the entire `src` tree together. Node 24 runs the TypeScript source directly outside `node_modules`.

## Reader contract

`readTape(bytes: Uint8Array)` returns a promise. It rejects malformed archives, failed validation and unsupported versions. Check the file size before allocating memory for untrusted input. `MAX_ARCHIVE_BYTES` is 256 MiB. The reader expects a complete ZIP STORE archive with at most 256 regular entries. Input and output buffers may share storage. Keep the input immutable while validating or using its media.

- v0.1 accepts the self-contained and illustrated profiles with PCM16 WAV audio.
- Draft v0.2 supports portable-alpha1 and portable-alpha2 with FLAC or Opus and checks local playback permissions. The returned manifest is a playback projection. Preserve the original archive for sharing or signature verification.
- `manifest.sides` lists A and B in order. `audio` and `images` are maps of asset IDs to byte arrays. `codec` identifies the original encoded audio. Portable durations may include fractions of a millisecond.
- `editionDigest` identifies the edition. `signatureCount` reports validated author signatures. Check applicable rights independently before distributing or performing recordings.

The reader does not decode or play audio. Treat metadata as untrusted display text and avoid turning asset identifiers into filesystem paths.

## Extract to a local staging directory

The filesystem CLI is available in the source checkout only. From the repository root create a private empty directory, then run the CLI.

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

## Verify the npm package

Use Node.js 26 and npm 12 from a clean checkout. The build uses the TypeScript compiler on your PATH. The following commands provide TypeScript 7.1.2 temporarily without adding it to the project.

```sh
npm test
npm exec --package=typescript@7.1.2 -- npm run test:package
npm exec --package=typescript@7.1.2 -- npm pack
```

The package test builds a tarball, checks its file list and installs it offline into a temporary project with lifecycle scripts disabled. It type-checks a consumer and runs the emitted JavaScript with Node's TypeScript support disabled. The final command creates the release tarball in the checkout. Review its contents before publishing.

## License

The source is licensed under Apache-2.0. See [LICENSE](LICENSE). Recordings, artwork and other content retain their own licenses.
