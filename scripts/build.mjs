import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// Keep the checkout runnable as TypeScript while shipping only ESM and types.
rmSync('dist', { recursive: true, force: true });
execFileSync('tsc', [
  '--strict', '--module', 'nodenext', '--target', 'es2022', '--declaration',
  '--rewriteRelativeImportExtensions', '--noEmitOnError', '--outDir', 'dist', 'src/reader.ts',
], { stdio: 'inherit', shell: process.platform === 'win32' });

// TypeScript rewrites runtime imports but preserves .ts in declaration specifiers.
for (const path of globSync('dist/**/*.d.ts')) {
  const declaration = readFileSync(path, 'utf8');
  writeFileSync(path, declaration.replace(/(['"]\.\.?\/[^'"\n]+)\.ts(?=['"])/g, '$1.js'));
}
