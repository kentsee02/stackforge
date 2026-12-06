// @ts-check
import { readFile } from 'node:fs/promises';
import { writeAtomicJson } from './atomic-file.mjs';
import { absoluteDirectory } from './paths.mjs';

/** @typedef {{ rememberDirectory: boolean, directory?: string, recentDirectories: string[], aiModel?: string }} SettingsValue */

export class Settings {
  /** @param {string | boolean | undefined} file @param {{ platform?: NodeJS.Platform }} [options] */
  constructor(file, { platform = process.platform } = {}) {
    this.file = typeof file === 'string' ? file : undefined;
    this.platform = platform;
    /** @type {SettingsValue} */
    this.value = { rememberDirectory: true, recentDirectories: [] };
    /** @type {Promise<unknown>} */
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
      /** @param {unknown} item */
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
            .filter(/** @returns {value is string} */ value => Boolean(value))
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
  /** @param {Record<string, unknown>} input */
  async save(input) {
    if (!input || typeof input.rememberDirectory !== 'boolean')
      throw new Error('Choose whether to remember this location.');
    const directory = input.rememberDirectory ? absoluteDirectory(input.directory, this.platform) : undefined;
    const rememberDirectory = input.rememberDirectory;
    return this.update(({ aiModel, recentDirectories }) => ({
      ...(aiModel && { aiModel }),
      rememberDirectory,
      ...(directory && { directory }),
      recentDirectories: directory
        ? [directory, ...recentDirectories.filter(item => item !== directory)].slice(0, 5)
        : []
    }));
  }

  /** @param {string | undefined} model */
  saveAiModel(model) {
    return this.update(({ aiModel, ...location }) => (model ? { ...location, aiModel: model } : location));
  }

  /** @param {(current: SettingsValue) => SettingsValue} change @returns {Promise<SettingsValue>} */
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
