import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomicFile } from '../platform/atomic-file.mjs';
import { validateOptions } from './catalog.mjs';

export const defaultRetainedJobs = 100;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const statuses = new Set(['running', 'cancelling', 'failed', 'cancelled', 'complete']);

export class JobStore {
  constructor(directory) {
    this.directory = directory;
    this.pending = new Map();
  }

  async load() {
    if (!this.directory) return [];
    let files;
    try {
      files = await readdir(this.directory);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const records = [];
    for (const file of files.filter(file => file.endsWith('.json') && idPattern.test(file.slice(0, -5)))) {
      try {
        const record = JSON.parse(await readFile(join(this.directory, file), 'utf8'));
        if (
          record.version !== 1 ||
          record.job?.id !== file.slice(0, -5) ||
          !record.checkpoint ||
          typeof record.checkpoint !== 'object' ||
          Array.isArray(record.checkpoint)
        )
          continue;
        if (
          !statuses.has(record.job.status) ||
          typeof record.job.createdAt !== 'string' ||
          !Number.isFinite(Date.parse(record.job.createdAt))
        )
          continue;
        record.options = validateOptions(record.options);
        if (!Array.isArray(record.job.logs)) record.job.logs = [];
        if (['running', 'cancelling'].includes(record.job.status)) {
          record.job.status = 'cancelled';
          record.job.step = 'Service restarted. Resume unfinished steps.';
        }
        records.push(record);
      } catch {
        /* ignore a corrupt record without changing project files */
      }
    }
    return records.sort((a, b) => Date.parse(a.job.createdAt) - Date.parse(b.job.createdAt));
  }

  save(job, options, checkpoint) {
    if (!this.directory) return Promise.resolve();
    if (!idPattern.test(job.id)) return Promise.reject(new Error('Invalid creation task ID.'));
    const contents = JSON.stringify({
      version: 1,
      job: { ...job, logs: job.logs.slice(-100) },
      options,
      checkpoint
    });
    const previous = this.pending.get(job.id) ?? Promise.resolve();
    const writing = previous
      .catch(() => {})
      .then(() => writeAtomicFile(join(this.directory, `${job.id}.json`), contents))
      .finally(() => {
        if (this.pending.get(job.id) === writing) this.pending.delete(job.id);
      });
    this.pending.set(job.id, writing);
    return writing;
  }

  remove(id) {
    if (!this.directory || !idPattern.test(id)) return Promise.resolve();
    const previous = this.pending.get(id) ?? Promise.resolve();
    const deleting = previous
      .catch(() => {})
      .then(() => rm(join(this.directory, `${id}.json`), { force: true }))
      .catch(error => {
        if (error?.code !== 'ENOENT') throw error;
      })
      .finally(() => {
        if (this.pending.get(id) === deleting) this.pending.delete(id);
      });
    this.pending.set(id, deleting);
    return deleting;
  }
}
