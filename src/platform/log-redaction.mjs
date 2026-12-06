// @ts-check
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { localText } from './local-text.mjs';
import { samePath } from './paths.mjs';

const hidden = '[redacted]';
export const secretKey =
  /(?:PASSWORD|PASSWD|(?:^|_)PWD|SECRET|TOKEN|DATABASE_URL|DB_URL|DIRECT_URL|SHADOW_DATABASE_URL|PGURL|CONNECTION_STRING|(?:API|PRIVATE|ACCESS|AUTH|SIGNING)_?KEY)/i;
const databaseUrl =
  /(?:jdbc:)?\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|mssql|sqlserver):\/\/[^\s"'<>]+/gi;
const httpCredentialsUrl = /\b(https?:\/\/)[^:@\s/"'<>?#]+:[^@\s/"'<>?#]+@/gi;
const authHeader = /(\b(?:Proxy-)?Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token)\s+)[^\s"',;}]+/gi;
const bearerToken = /(\bBearer\s+)(?=[A-Za-z0-9._~+/=-]*[0-9._+/=-])[A-Za-z0-9._~+/=-]{12,}/g;
const pemPrivateKey = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,16384}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const assignment =
  /(\b[\w.]*(?:PASSWORD|PASSWD|PWD|SECRET|TOKEN|DATABASE_URL|CONNECTION_STRING|(?:API|PRIVATE|ACCESS|AUTH|SIGNING)_?KEY)[\w.]*["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s;,}\]]+)/gi;
const secretLimit = 64 * 1024;

/** @typedef {{ add: (variables?: Record<string, unknown>) => void, text: (value: string) => string }} LogRedactor */

/** @param {Record<string, unknown>} [environment] @returns {LogRedactor} */
export function databaseRedactor(environment) {
  /** @type {Set<string>} */
  const values = new Set();
  /** @type {RegExp | undefined} */
  let literals;
  /** @param {Record<string, unknown>} [variables] */
  const add = variables => {
    for (const [key, value] of Object.entries(variables ?? {})) {
      if (!secretKey.test(key) || /_FILE$/i.test(key) || typeof value !== 'string' || !value) continue;
      values.add(value);
      for (const line of value.split(/\r?\n/)) if (line) values.add(line);
      try {
        values.add(encodeURIComponent(value));
        const url = new URL(value.replace(/^jdbc:/i, ''));
        if (url.password) {
          values.add(url.password);
          values.add(decodeURIComponent(url.password));
        }
      } catch {
        /* plain passwords and malformed URLs still match literally */
      }
    }
    literals = undefined;
  };
  add(environment);
  return {
    add,
    text(value) {
      if (!literals && values.size) {
        const patterns = [...values]
          .sort((a, b) => b.length - a.length)
          .map(entry => {
            const escaped = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return entry.length < 4 ? `(?<![\\w])${escaped}(?![\\w])` : escaped;
          });
        literals = new RegExp(patterns.join('|'), 'g');
      }
      const masked = literals ? value.replace(literals, hidden) : value;
      return masked
        .replace(pemPrivateKey, hidden)
        .replace(databaseUrl, hidden)
        .replace(httpCredentialsUrl, (_, scheme) => scheme + hidden + '@')
        .replace(authHeader, (_, prefix) => prefix + hidden)
        .replace(bearerToken, (_, prefix) => prefix + hidden)
        .replace(assignment, (_, prefix) => prefix + hidden);
    }
  };
}

/** @param {LogRedactor} redact @param {string} directory */
export async function addProjectLogSecrets(redact, directory) {
  const files = [
    '.env',
    '.env.local',
    '.env.development',
    '.env.development.local',
    '.env.test',
    '.env.test.local',
    '.env.production',
    '.env.production.local'
  ];
  for (const file of files) {
    if (samePath(await realpath(join(directory, file)).catch(() => ''), join(directory, file))) {
      redact.add(parseEnv(await localText(directory, file)));
    }
  }
}

/** @param {(line: string) => void} append @param {LogRedactor} redact @param {() => void} [onDiscard] */
export function redactedOutput(append, redact, onDiscard = () => {}) {
  let line = '';
  let discard = false;
  /** @param {string} value */
  const emit = value => append(redact.text(value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')));
  return {
    /** @param {string} chunk */
    write(chunk) {
      if (discard) {
        const end = chunk.indexOf('\n');
        if (end < 0) return;
        chunk = chunk.slice(end + 1);
        discard = false;
      }
      line += chunk;
      const end = line.lastIndexOf('\n') + 1;
      if (end) {
        emit(line.slice(0, end));
        line = line.slice(end);
      }
      if (line.length > secretLimit) {
        line = '';
        discard = true;
        onDiscard();
      }
    },
    flush() {
      if (line) emit(line);
      line = '';
    }
  };
}

/** @param {(line: string) => void} append @param {LogRedactor} redact @param {() => void} [onDiscard] */
export function redactedProcessOutput(append, redact, onDiscard) {
  // Keep incomplete lines separate for each stream so redaction sees uninterrupted values.
  const stdout = redactedOutput(append, redact, onDiscard);
  const stderr = redactedOutput(append, redact, onDiscard);
  return {
    /** @param {string} chunk @param {string} [stream] */
    write(chunk, stream) {
      (stream === 'stderr' ? stderr : stdout).write(chunk);
    },
    flush() {
      stdout.flush();
      stderr.flush();
    }
  };
}
