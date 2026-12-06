import { readFile } from 'node:fs/promises';
import { writeAtomicJson } from './atomic-file.mjs';
import { absoluteDirectory } from './paths.mjs';

export class Settings {
  constructor(file, { platform = process.platform } = {}) {
    this.file = file;
    this.platform = platform;
    this.value = { rememberDirectory: true, recentDirectories: [] };
    this.pending = Promise.resolve();
    this.ready = this.load();
  }
  async load() {
    if (!this.file) return;
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'));
      if (saved.version !== 1 || typeof saved.rememberDirectory !== 'boolean') return;
      const aiModel =
        typeof saved.aiModel === 'string' && saved.aiModel.trim() && saved.aiModel.length <= 96
          ? saved.aiModel
          : undefined;
      if (!saved.rememberDirectory) {
        this.value = { ...(aiModel && { aiModel }), rememberDirectory: false, recentDirectories: [] };
        return;
      }
      const normalize = item => {
        if (typeof item !== 'string') return;
        try {
          return absoluteDirectory(item, this.platform);
        } catch {
          return undefined;
        }
      };
      const recentDirectories = [
        ...new Set(
          [saved.directory, ...(Array.isArray(saved.recentDirectories) ? saved.recentDirectories : [])]
            .map(normalize)
            .filter(Boolean)
        )
      ].slice(0, 5);
      const directory = normalize(saved.directory) ?? recentDirectories[0];
      this.value = {
        ...(aiModel && { aiModel }),
        rememberDirectory: true,
        ...(directory && { directory }),
        recentDirectories
      };
    } catch {
      /* a missing or damaged preference must not block the generator */
    }
  }
  async save(input) {
    if (!input || typeof input.rememberDirectory !== 'boolean')
      throw new Error('Choose whether to remember this location.');
    const directory = input.rememberDirectory ? absoluteDirectory(input.directory, this.platform) : undefined;
    return this.update(({ aiModel, recentDirectories }) => ({
      ...(aiModel && { aiModel }),
      rememberDirectory: input.rememberDirectory,
      ...(directory && { directory }),
      recentDirectories: directory
        ? [directory, ...recentDirectories.filter(item => item !== directory)].slice(0, 5)
        : []
    }));
  }

  saveAiModel(model) {
    return this.update(({ aiModel, ...location }) => (model ? { ...location, aiModel: model } : location));
  }

  update(change) {
    const writing = this.pending
      .catch(() => {})
      .then(async () => {
        await this.ready;
        const next = change(this.value);
        if (this.file) await writeAtomicJson(this.file, { version: 1, ...next });
        this.value = next;
        return next;
      });
    this.pending = writing;
    return writing;
  }
}
