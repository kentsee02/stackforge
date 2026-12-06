import { projectText } from '../shared.mjs';

const nodeSqliteSources = ['sqlite', 'database', 'db'].flatMap(name =>
  ['ts', 'js', 'mjs', 'mts'].map(ext => `${name}.${ext}`)
);

export async function scanNodeSqlite({ folder, directory, manifest, files, add }) {
  if (!manifest) return;
  const sources = [
    ...nodeSqliteSources.filter(name => files.includes(name)),
    ...nodeSqliteSources.map(name => 'src/' + name)
  ];
  const texts = await Promise.all(sources.map(async file => [file, await projectText(folder, file)]));
  for (const [file, text] of texts) {
    if (!/\bfrom\s*['"]node:sqlite['"]/.test(text) || !/\bnew\s+DatabaseSync\s*\(/.test(text)) continue;
    const paths = [
      ...text.matchAll(
        /\bnew\s+URL\(\s*(['"])(\.{1,2}\/[^'"?#%\r\n]+\.(?:db|sqlite3?))\1\s*,\s*import\.meta\.url\s*\)/gi
      )
    ].slice(0, 8);
    for (const [index, match] of paths.entries()) {
      const path = file.slice(0, file.lastIndexOf('/') + 1) + match[2];
      add(directory, file, `sqlite-path-${index + 1}`, { engine: 'sqlite', path, status: 'configured' });
    }
  }
}

export function scanSqliteFiles({ directory, files, add }) {
  const sqliteFiles = files.filter(file => /\.(?:db|sqlite3?)$/i.test(file));
  for (const file of sqliteFiles.slice(0, 24)) {
    add(directory, file, '', { engine: 'sqlite', path: file, status: 'configured' });
  }
  return sqliteFiles.length > 24;
}
