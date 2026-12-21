import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'tapekit-consumer-'));
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { encoding: 'utf8' });
try {
  const [tarball] = Object.values(JSON.parse(npm('pack', '--json', '--pack-destination', dir)));
  const files = tarball.files.map(file => file.path);
  for (const path of ['README.md', 'LICENSE', 'package.json', 'dist/reader.js', 'dist/reader.d.ts']) {
    assert.ok(files.includes(path), path);
  }
  for (const path of files) {
    assert.match(path, /^(README\.md|LICENSE|package\.json|dist\/[\w/-]+\.(js|d\.ts))$/);
  }

  copyFileSync('test/consumer.mts', join(dir, 'consumer.mts'));
  writeFileSync(join(dir, 'package.json'), '{"private":true}');
  process.chdir(dir);
  npm('install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', './' + tarball.filename);
  execFileSync('tsc', ['--strict', '--module', 'nodenext', '--target', 'es2022', 'consumer.mts'],
    { stdio: 'inherit', shell: process.platform === 'win32' });
  execFileSync(process.execPath, ['--no-experimental-strip-types', 'consumer.mjs'], { stdio: 'inherit' });
  console.log(tarball.filename, 'passed offline installation, type checking and ESM import');
} finally {
  process.chdir(root);
  rmSync(dir, { recursive: true, force: true });
}
