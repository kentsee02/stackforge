export function matchDrizzleHistory(files, rows, named) {
  if (!Array.isArray(rows) || rows.length > files.length) return;
  const local = named ? new Map(files.map(file => [file.tag, file])) : undefined;
  const applied = new Set();
  for (const [index, row] of rows.entries()) {
    if (!Array.isArray(row) || row.length !== (named ? 3 : 2)) return;
    const [when, hash, tag] = row;
    const file = named ? local.get(tag) : files[index];
    if (
      !file ||
      applied.has(file) ||
      file.hash !== hash ||
      (named ? !/^\d{1,16}$/.test(when ?? '') : when !== String(file.when))
    )
      return;
    applied.add(file);
  }
  return applied;
}

export function drizzleHistoryEntries(files, applied, { directory }) {
  const prefix = directory === '.' ? '' : directory + '/';
  return files.map(file => ({ file: prefix + file.file, state: applied.has(file) ? 'applied' : 'pending' }));
}
