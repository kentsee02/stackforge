import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeAtomicJson } from '../src/platform/atomic-file.mjs';
import { portAvailable } from '../src/platform/ports.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dashboardPath = '/dashboard';

export function openBrowser(url) {
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('close', code =>
      code === 0 ? resolve() : reject(new Error('Could not open the browser automatically.'))
    );
  });
}

export async function launch({
  port = 4310,
  directory = join(root, '.stackforge'),
  open = openBrowser,
  appOptions = {},
  attempts = 20,
  createServerApp
} = {}) {
  const { createApp, identity } = await import('../src/http/server.mjs');
  const buildApp = createServerApp ?? createApp;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Port must be an integer between 0 and 65535.');
  const marker = join(directory, 'launcher.json');
  const reuse = async url => {
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url)) return;
    let remote;
    try {
      const response = await fetch(url + '/api/identity', { signal: AbortSignal.timeout(700) });
      if (response.ok) remote = await response.json();
    } catch {
      return;
    }
    if (remote?.application !== identity.application || remote.project !== identity.project) return;
    if (remote.version !== identity.version)
      throw new Error(
        `Another version from this checkout is already running at ${url}. Close it before launching this version.`
      );
    await openPage(url);
    return { url, reused: true };
  };
  const openPage = async url => {
    if (open) {
      const page = url + dashboardPath;
      try {
        await open(page);
      } catch {
        console.log(`Open ${page} in your browser.`);
      }
    }
  };
  const dispose = async target => {
    if (!target) return;
    await target.shutdownTasks();
    if (target.listening) {
      await new Promise(resolve => {
        target.close(resolve);
        target.closeIdleConnections?.();
      });
    }
  };
  let previous;
  try {
    previous = JSON.parse(await readFile(marker, 'utf8')).url;
  } catch {
    /* first launch */
  }
  const existing = previous && (await reuse(previous));
  if (existing) return existing;
  let server;
  for (let offset = 0; offset < attempts && port + offset <= 65535; offset++) {
    const candidate = port === 0 ? 0 : port + offset;
    const candidateUrl = `http://127.0.0.1:${candidate}`;
    if (candidate !== 0 && !(await portAvailable(candidate))) {
      const active = await reuse(candidateUrl);
      if (active) {
        await dispose(server);
        return active;
      }
      continue;
    }
    if (!server) {
      server = buildApp(appOptions);
      await server.jobs.ready;
    }
    try {
      await new Promise((resolve, reject) => {
        const fail = error => {
          server.off('listening', ready);
          reject(error);
        };
        const ready = () => {
          server.off('error', fail);
          resolve();
        };
        server.once('error', fail);
        server.once('listening', ready);
        server.listen(candidate, '127.0.0.1');
      });
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EADDRINUSE') {
        await dispose(server);
        throw error;
      }
      const active = await reuse(candidateUrl);
      if (active) {
        await dispose(server);
        return active;
      }
      continue;
    }
    const url = `http://127.0.0.1:${server.address().port}`;
    try {
      await writeAtomicJson(marker, { url });
    } catch (error) {
      await dispose(server);
      throw error;
    }
    await openPage(url);
    return { url, server, reused: false };
  }
  await dispose(server);
  throw new Error('All candidate ports are occupied. Close an old service or set PORT to another port.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) {
    console.error('Node.js 22.12 or later is required. Install Node.js 24 LTS: https://nodejs.org/en/download');
    process.exitCode = 1;
  } else {
    try {
      const { url, server, reused } = await launch({
        port: Number(process.env.PORT || 4310),
        open: process.env.STACKFORGE_NO_BROWSER === '1' ? false : openBrowser
      });
      const { identity } = await import('../src/http/server.mjs');
      console.log(
        `\nStackForge ${identity.version}\n${url + dashboardPath}\n${reused ? 'Opened the existing service.' : 'Keep this window open. Press Ctrl+C to stop; unfinished tasks can be resumed.'}\n`
      );
      if (server) {
        let stopping = false;
        const shutdown = async () => {
          if (stopping) return;
          stopping = true;
          await server.shutdownTasks();
          server.close(() => process.exit(0));
          server.closeIdleConnections?.();
        };
        for (const event of ['SIGINT', 'SIGTERM']) process.on(event, shutdown);
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
