import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { run, throwIfCancelled } from '../../platform/process.mjs';

export const nativeStartFailed = 'The native database did not start. Check the local port and database installation.';

export async function launchNativeDatabase(driver, { initFile, expected, command = run, signal, timeout = 45000 } = {}) {
  throwIfCancelled(signal);
  let child;
  let exited = false;
  let failure;
  if (driver.windowsStart) {
    try {
      await command(driver.windowsStart.program, driver.windowsStart.args, { env: driver.env, timeout: 44000 });
    } catch (error) { throw new Error(nativeStartFailed, { cause: error }); }
  } else {
    child = spawn(driver.program, [...driver.args, ...(initFile ? ['--init-file=' + initFile] : [])], {
      windowsHide: true, detached: true, cwd: driver.cwd, env: driver.env, stdio: 'ignore'
    });
    child.once('error', error => { exited = true; failure = error; });
    child.once('exit', () => { exited = true; });
    child.unref();
  }
  const deadline = Date.now() + timeout;
  while (!exited && Date.now() < deadline) {
    try { return await driver.inspect(expected, null); }
    catch (error) { failure = error; await delay(350); }
  }
  throw new Error(nativeStartFailed, { cause: failure });
}
