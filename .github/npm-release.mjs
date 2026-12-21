import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const npm = (...args) => execFileSync('npm', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const pkg = JSON.parse(readFileSync('package.json'));
const prefix = '';
if (pkg.name !== '@dottape/tapekit-js') throw Error('Unexpected package');
const stable = /^\d+\.\d+\.\d+$/;
const previous = git('tag', '--merged', 'HEAD', '--sort=-version:refname', '--list', prefix + '*')
  .split('\n').find(tag => stable.test(tag.slice(prefix.length)));
if (!previous) throw Error('Missing release history');
if (git('rev-list', '-1', previous) === git('rev-parse', 'HEAD')) {
  console.log('Already released');
  process.exit(0);
}
const base = previous.slice(prefix.length);
const [major, minor, patch] = base.split('.').map(Number);
const version = [major, minor, patch + 1].join('.');
const tag = prefix + version;
if (git('tag', '-l', tag)) throw Error('A newer commit has already been released');
npm('version', version, '--allow-same-version', '--ignore-scripts', '--no-git-tag-version');
npm('run', 'prepack');
const [pack] = Object.values(JSON.parse(npm('pack', '--json', '--ignore-scripts')));
const integrity = 'sha512-' + createHash('sha512').update(readFileSync(pack.filename)).digest('base64');
if (process.argv[2] !== '--publish') {
  console.log('Dry run', pkg.name, version, pack.files.map(x => x.path));
  process.exit(0);
}
const registry = 'https://registry.npmjs.org/';
async function manifest() {
  const res = await fetch(registry + encodeURIComponent(pkg.name), { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Error('npm registry returned ' + res.status);
  return res.json();
}
let meta = await manifest();
if (!meta.versions[version]) {
  if (meta['dist-tags'].latest !== base) throw Error('Registry and Git releases differ');
  npm('publish', pack.filename, '--access=public', '--ignore-scripts', '--provenance', '--registry=' + registry);
  for (let attempt = 0; attempt < 40 && !meta.versions[version]; attempt++) {
    await delay(15000);
    meta = await manifest();
  }
}
// A rerun may need to finish tagging an upload npm accepted asynchronously.
if (meta.versions[version]?.dist.integrity !== integrity) throw Error('Unconfirmed npm archive');
appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\nprevious=${previous}\n`);
