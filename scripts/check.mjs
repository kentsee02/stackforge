import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArchitecture } from './check-architecture.mjs';
import { checkLocalization } from './check-localization.mjs';

const root = new URL('../', import.meta.url);
for (const directory of ['src', 'public', 'scripts', 'test']) {
  const folder = new URL(directory + '/', root);
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  if (directory === 'src' || directory === 'public') {
    const localizable = entries
      .filter(entry => entry.isFile() && /\.(?:html|mjs|js)$/.test(entry.name))
      .map(entry => join(entry.parentPath, entry.name));
    await checkLocalization(localizable, [
      fileURLToPath(new URL('public/shared/messages.js', root)),
      fileURLToPath(new URL('public/shared/message-codes.js', root)),
      fileURLToPath(new URL('src/contracts/workspace-labels.mjs', root))
    ]);
  }
  const files = entries
    .filter(entry => entry.isFile() && /\.(?:mjs|js)$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name))
    .sort();
  for (const path of files) {
    const result = spawnSync(process.execPath, ['--check', path], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  if (directory === 'src') await checkArchitecture(fileURLToPath(folder), files);
}
