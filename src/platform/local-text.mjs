import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function localText(folder, filename) {
  try {
    const path = join(folder, filename);
    const file = await lstat(path);
    if (file.isFile() && file.size <= 512 * 1024) return await readFile(path, 'utf8');
  } catch {
    /* A missing or unreadable file provides no framework evidence. */
  }
  return '';
}
