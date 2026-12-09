import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
const root = fileURLToPath(new URL('../', import.meta.url));
const configs = ['tsconfig.check.json', 'tsconfig.public.json', 'tsconfig.strict.json'];

const results = await Promise.all(
  configs.map(
    config =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [tsc, '--project', config], {
          cwd: root,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });
        let output = '';
        child.stdout.setEncoding('utf8').on('data', chunk => {
          output += chunk;
        });
        child.stderr.setEncoding('utf8').on('data', chunk => {
          output += chunk;
        });
        child.once('error', reject);
        child.once('close', code => resolve({ config, code, output }));
      })
  )
);

for (const { config, code, output } of results) {
  if (code === 0) continue;
  process.exitCode = 1;
  process.stderr.write(`[${config}] failed (exit ${code})\n${output}`);
}
