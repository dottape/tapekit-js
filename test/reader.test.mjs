import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { readTape } from '../src/reader.ts';

// Generate a small ZIP STORE archive independently of the reader.
function archive(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [path, data] of Object.entries(entries)) {
    const name = Buffer.from(path);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, data);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  const directory = Buffer.concat(central);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const audio = Buffer.alloc(44 + 160);
audio.write('RIFF');
audio.write('WAVEfmt ', 8);
audio.write('data', 36);
for (const [offset, value] of [[4, 196], [16, 16], [24, 8000], [28, 16000], [40, 160]]) {
  audio.writeUInt32LE(value, offset);
}
for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) {
  audio.writeUInt16LE(value, offset);
}

function fixture(overrides = {}, extra = {}) {
  const manifest = {
    version: '0.1', profile: 'self-contained', editionId: 'test', title: 'Two sides',
    publisher: 'Example', sideCapacityMs: 900000,
    assets: { clip: { path: 'audio/clip.wav', mediaType: 'audio/wav', byteLength: audio.length,
      sha256: createHash('sha256').update(audio).digest('hex') } },
    sides: [
      { label: 'A', items: [{ kind: 'track', asset: 'clip', title: 'First', durationMs: 10 }] },
      { label: 'B', items: [{ kind: 'silence', durationMs: 10 }] },
    ],
    ...overrides,
  };
  return archive({ 'manifest.json': Buffer.from(JSON.stringify(manifest)), 'audio/clip.wav': audio, ...extra });
}

test('reads PCM bytes by ID and keeps intentional silence', async () => {
  const result = await readTape(fixture());
  assert.equal(result.codec, 'wav');
  assert.match(result.editionDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(Buffer.from(result.audio.get('clip')), audio);
  assert.equal(result.images.size, 0);
  assert.deepEqual(result.manifest.sides[1].items, [{ kind: 'silence', durationMs: 10 }]);
});

test('keeps escaped string contents separate from manifest structure', async () => {
  const title = 'A "quote" \\ [1.5, {"key": -1e2}] \u2028 end';
  const result = await readTape(fixture({ title }));
  assert.equal(result.manifest.title, title);
});

test('rejects duplicate decoded keys and unsafe literals after escaped strings', async () => {
  const raw = tail => fixture({}, { 'manifest.json': Buffer.from(
    '{"version":"0.1","title":' + JSON.stringify('"\\'.repeat(8192)) + ',' + tail + '}'
  ) });
  await assert.rejects(readTape(raw('"ti\\u0074le" \n : "duplicate"')), /Duplicate key/);
  await assert.rejects(readTape(raw('"n":1e0')), /Only safe integer/);
  await assert.rejects(readTape(raw('"n":9007199254740992')), /Only safe integer/);
  await assert.rejects(readTape(raw('"s":"\\ud800"')), /Invalid Unicode/);
});

test('rejects invalid archives, paths and undeclared files', async () => {
  await assert.rejects(readTape(fixture().subarray(0, -1)));
  await assert.rejects(readTape(fixture({}, { '../outside': audio })), /Unsafe ZIP/);
  await assert.rejects(readTape(fixture({}, { 'extra.wav': audio })), /undeclared/);
});

test('checks media against manifest and refuses unknown or invalid profiles', async () => {
  const changed = Buffer.from(audio);
  changed[44] = 1;
  await assert.rejects(readTape(fixture({}, { 'audio/clip.wav': changed })), /SHA-256/);
  await assert.rejects(readTape(fixture({ version: '0.2' })));
  await assert.rejects(readTape(fixture({ version: '9.0' })), /Unsupported/);
});

test('CLI writes numbered media, then final metadata, and refuses a non-empty stage', t => {
  const dir = mkdtempSync(join(tmpdir(), 'reader-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, 'input.tape'), stage = join(dir, 'stage');
  mkdirSync(stage);
  writeFileSync(file, fixture());
  const cli = fileURLToPath(new URL('../src/import.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, file, stage], { encoding: 'utf8' });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(stage).sort(), ['0.wav', 'tape.json']);
  const tape = JSON.parse(readFileSync(join(stage, 'tape.json'), 'utf8'));
  assert.equal(tape.sides[0][0].file, '0.wav');
  assert.equal(tape.sides[1][0].file, '');
  assert.equal(run().status, 1);
  assert.deepEqual(readFileSync(join(stage, '0.wav')), audio);
});
