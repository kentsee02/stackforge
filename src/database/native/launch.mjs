import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { throwIfCancelled } from '../../platform/process.mjs';

export const nativeStartFailed =
  'The native database did not start. Check the local port and database installation.';

/** @param {{ program: string, cwd?: string, args: string[], env: NodeJS.ProcessEnv, windowsStart?: { program: string, args: string[] }, inspect: (expected?: string, signal?: AbortSignal) => Promise<string> }} driver @param {{ initFile?: string, expected?: string, signal?: AbortSignal, timeout?: number }} [options] */
export async function launchNativeDatabase(driver, { initFile, expected, signal, timeout = 45000 } = {}) {
  throwIfCancelled(signal);
  let child;
  let exited = false;
  let failure;
  if (driver.windowsStart) {
    try {
      // The service can inherit handles from pg_ctl. Wait for pg_ctl itself, with no pipe to keep open.
      const control = spawn(driver.windowsStart.program, driver.windowsStart.args, {
        env: driver.env,
        windowsHide: true,
        stdio: 'ignore',
        signal: AbortSignal.timeout(44000)
      });
      const [code] = await once(control, 'exit');
      if (code !== 0) throw new Error('pg_ctl exited with code ' + code + '.');
    } catch (error) {
      throw new Error(nativeStartFailed, { cause: error });
    }
  } else {
    child = spawn(driver.program, [...driver.args, ...(initFile ? ['--init-file=' + initFile] : [])], {
      windowsHide: true,
      detached: true,
      cwd: driver.cwd,
      env: driver.env,
      stdio: 'ignore'
    });
    child.once('error', error => {
      exited = true;
      failure = error;
    });
    child.once('exit', () => {
      exited = true;
    });
    child.unref();
  }
  const deadline = Date.now() + timeout;
  while (!exited && Date.now() < deadline) {
    try {
      return await driver.inspect(expected, null);
    } catch (error) {
      failure = error;
      await delay(350);
    }
  }
  throw new Error(nativeStartFailed, { cause: failure });
}
