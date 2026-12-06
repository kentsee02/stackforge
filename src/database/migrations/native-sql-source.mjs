import { lstat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { throwIfCancelled } from '../../platform/process.mjs';
import { databaseKey } from '../discovery/shared.mjs';
import { implicitSpringFlywayProperties } from './flyway-config.mjs';
import { compiledFlywayRuntime } from './flyway-java.mjs';
import { compareFlywayVersions, flywayChecksum, previewFlyway, versionKey } from './flyway-preview.mjs';
import { reviewedStructuredLiquibase } from './liquibase-execution-source.mjs';
import { applyLiquibaseProperties } from './liquibase-filters.mjs';
import { previewLiquibase } from './liquibase-preview.mjs';
import { readMigrationFile } from './migration-files.mjs';

export const badSource = 'The detected configuration needs the project’s own migration tool.';
export const nativeSqlTools = {
  flyway: {
    version: '11.20.3',
    name: 'Flyway',
    image: 'flyway/flyway@sha256:01605f443e1a891b3762f66e66d92403c33b6e0c29099ad550af94b6c1cbc3c1',
    table: 'flyway_schema_history',
    config: /^flyway\.(?:locations|url|user|password)$/i
  },
  liquibase: {
    version: '4.33.0',
    name: 'Liquibase',
    image: 'liquibase/liquibase@sha256:e116c935ba22b59a22165207f65c268e363269de30bb1fedacff3755c2abaa8c',
    table: 'databasechangelog',
    config: /^(?:(?:liquibase\.)?(?:command\.)?)?(?:changelogfile|url|username|password)$/i
  }
};

const portableName = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

export function reviewedConfig(adapter, source, text) {
  if (adapter === 'flyway' && source.implicitLocations) return implicitSpringFlywayProperties(text);
  let lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(line => line.trim());
  if (source.scope === 'spring') {
    if (lines.some(line => /^[#!]---$|^spring\.config\.(?:import|activate)\b/i.test(line))) return false;
    const prefix = 'spring.' + adapter + '.';
    lines = lines.filter(line => line.toLowerCase().startsWith(prefix)).map(line => line.slice('spring.'.length));
    if (!lines.length) return false;
  } else lines = lines.filter(line => line && !/^[#!]/.test(line));
  if (adapter === 'flyway' && source.source.endsWith('flyway.toml')) {
    return lines.length === 2 && lines[0] === '[flyway]' && /^locations\s*=/.test(lines[1]);
  }
  return lines.every(line => {
    const match = /^([\w.-]+)\s*[:=]\s*(.*)$/.exec(line);
    return (
      match &&
      !match[2].endsWith('\\') &&
      (nativeSqlTools[adapter].config.test(match[1]) ||
        (source.scope === 'spring' &&
          ((match[1] === adapter + '.enabled' && match[2].trim() === 'true') ||
            (adapter === 'liquibase' && /^liquibase\.change-?log$/i.test(match[1])))))
    );
  });
}

export function formattedChanges(text, changes) {
  const headers = [...text.matchAll(/^[ \t]*--[ \t]*changeset[ \t]+([\w.-]+):([\w.-]+)([^\r\n]*)\r?$/gim)];
  if (
    headers.length !== changes.length ||
    /\$\{/.test(text) ||
    /^[ \t]*--[ \t]*(?:include|includeAll|preconditions?|validCheckSum|rollbackSqlFile|rollbackEnd|rollbackStart|ignore)\b/im.test(
      text
    )
  ) {
    throw new Error(badSource);
  }
  return headers.map((header, index) => {
    const item = changes[index];
    const allowed =
      /^(?:[ \t]+(?:context|contextFilter|labels|dbms):(?:"[\w .@!(),-]+"|'[\w .@!(),-]+'|[\w.@!(),-]+))*[ \t]*$/i;
    if (item.author !== header[1] || item.id !== header[2] || item.logicalFilePath || !allowed.test(header[3]))
      throw new Error(badSource);
    const body = text.slice(header.index + header[0].length, headers[index + 1]?.index);
    const rollback = [...body.matchAll(/^[ \t]*--[ \t]*rollback[ \t]+([^\r\n]+)$/gim)].map(match =>
      match[1].trim()
    );
    return rollback.length &&
      rollback.join('\n').length <= 12000 &&
      rollback.every(sql => sql && !/^empty$/i.test(sql))
      ? rollback
      : undefined;
  });
}

export async function readNativeSqlSource(project, adapter, sourceId, scanned, signal, filters, runtimeClasses) {
  const { root, migrationSources } = scanned;
  const source = migrationSources.find(item => item.adapter === adapter && item.id === sourceId);
  const flyway = adapter === 'flyway';
  const spring =
    source?.scope === 'spring' && !source.profile && /(?:^|\/)application\.properties$/i.test(source.source);
  const buildLocations = flyway && ['maven', 'gradle'].includes(source?.scope) && source.nativeLocations;
  if (source?.scope !== 'standalone' && !spring && !buildLocations) throw new Error(badSource);
  const raw = flyway
    ? await previewFlyway(project, sourceId, signal, { scanned })
    : await previewLiquibase(project, sourceId, signal, { scanned });
  /** @type {{ status: string, migrations?: { kind: string, version?: string, description: string, file: string, verified: boolean }[],
   *   changes?: { id: string, author: string, file: string, version?: string }[], callbacks?: string[], files?: string[], changelog?: string }} */
  const preview = 'result' in raw ? raw.result : raw;
  const compiled =
    flyway && runtimeClasses !== undefined
      ? await compiledFlywayRuntime(root, source, runtimeClasses, signal)
      : undefined;
  if (preview.status !== 'ready' && !(compiled?.migrations.length && preview.status === 'empty'))
    throw new Error(badSource);
  const folder = [source.directory === '.' ? '' : source.directory, source.resourceRoot]
    .filter(Boolean)
    .map(dir => dir + '/')
    .join('');
  const entrypoint = preview.changelog?.slice(folder.length);
  const files = new Map(),
    checksums = new Map();
  const substitutions = new Map();
  const undoByFile = new Map();
  const resources = new Set();
  let structured = false,
    requiresSelection = Boolean(filters?.active),
    remaining = 8 * 1024 ** 2;
  let config, manifest;
  try {
    config = await readMigrationFile(join(root, source.source), 64 * 1024);
    if (!buildLocations && !reviewedConfig(adapter, source, config)) throw new Error();
    if (source.nativeManifest)
      manifest = await readMigrationFile(join(root, folder, source.nativeManifest), 128 * 1024);
    const paths = flyway
      ? [...preview.migrations.map(item => item.file), ...(preview.callbacks ?? [])]
      : preview.files;
    if (!flyway && (!entrypoint || !preview.changelog.startsWith(folder))) throw new Error();
    if (flyway && preview.migrations.some(item => !['versioned', 'repeatable'].includes(item.kind)))
      throw new Error();
    for (const file of paths) {
      throwIfCancelled(signal);
      const path = flyway ? posix.basename(file) : file.slice(folder.length);
      if (
        !file.startsWith(folder) ||
        !path.split('/').every(part => portableName.test(part)) ||
        files.has(path) ||
        remaining <= 0
      )
        throw new Error();
      const original = await readMigrationFile(join(root, file), Math.min(remaining, 512 * 1024));
      const sql = flyway ? original : applyLiquibaseProperties(path, original, filters.properties);
      if (sql !== original) substitutions.set(path, databaseKey(original));
      if (!flyway && /\b(?:context|contexts|contextFilter|labels|dbms)["']?\s*[:=]|\bpreConditions\b/i.test(sql))
        requiresSelection = true;
      if (
        flyway &&
        (/\$\{/.test(sql) ||
          (await lstat(join(root, file + '.conf')).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          })))
      )
        throw new Error();
      remaining -= Buffer.byteLength(sql);
      files.set(path, sql);
      if (flyway) checksums.set(path, flywayChecksum(sql));
      else if (/\.sql$/i.test(path)) {
        undoByFile.set(
          file,
          formattedChanges(
            sql,
            preview.changes.filter(item => item.file === file)
          ).slice()
        );
      } else {
        const references = [];
        if (!reviewedStructuredLiquibase(path, sql, references)) throw new Error();
        for (const item of references) {
          resources.add(item.relative ? posix.join(posix.dirname(path), item.path) : item.path);
        }
        structured = true;
      }
    }
    for (const path of resources) {
      throwIfCancelled(signal);
      if (files.has(path)) continue;
      if (remaining <= 0 || resources.size > 128) throw new Error();
      const contents = await readMigrationFile(join(root, folder + path), Math.min(remaining, 512 * 1024));
      if (/\u0000|\$\{/.test(contents)) throw new Error();
      remaining -= Buffer.byteLength(contents);
      files.set(path, contents);
    }
    if (compiled) {
      const versioned = [...preview.migrations.filter(item => item.kind === 'versioned'), ...compiled.migrations];
      if (new Set(versioned.map(item => versionKey(item.version))).size !== versioned.length) throw new Error();
      preview.migrations = [
        ...versioned.sort((a, b) => compareFlywayVersions(a.version, b.version)),
        ...preview.migrations.filter(item => item.kind !== 'versioned')
      ];
      files.set('java/reviewed.jar', compiled.jar);
    }
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error(badSource);
  }
  const rollback = preview.changes?.map(item => undoByFile.get(item.file)?.shift());
  return {
    directory: source.directory,
    folder,
    preview,
    checksums,
    files,
    rollback,
    structured,
    entrypoint,
    requiresSelection,
    compiled,
    resources: [...resources]
      .map(path => folder + path)
      .concat(preview.callbacks ?? [], compiled?.resources ?? []),
    schema: source.nativeSchema,
    fingerprint: databaseKey(source, config, manifest, [...files], [...substitutions])
  };
}
