import { detectDependencyPlan } from './dependency-plan.mjs';
import { commandDiagnostic } from '../platform/project-diagnostics.mjs';
import { startupPreflight } from './project-preflight.mjs';

const summaries = {
  port: 'Development port is already in use',
  java: 'Java toolchain is missing or incompatible',
  dotnetSdk: '.NET SDK is missing or incompatible',
  databaseUrl: 'DATABASE_URL is missing',
  databaseConnection: 'Prisma could not connect to the database',
  database: 'Database startup failed',
  docker: 'Docker is missing or unavailable',
  lockfile: 'Dependency lockfile is out of sync',
  pnpmBuildApproval: 'pnpm blocked dependency build scripts pending approval',
  dependencies: 'A required Node.js dependency could not be loaded',
  pythonDependencies: 'A required Python module could not be imported',
  toolMissing: 'A required command was not found',
  waiting: 'Waiting for the application to become ready',
  waitingLink: 'The configured access link has not responded successfully'
};
const outcomes = new Set([
  'starting',
  'running',
  'stopping',
  'stopped',
  'failed',
  'succeeded',
  'cancelling',
  'cancelled'
]);
const toolStates = new Set(['available', 'outdated', 'missing', 'unavailable', 'unverified']);
const npmCodes =
  /\bnpm (?:error|ERR!) code (ERESOLVE|EBADENGINE|E401|E403|E404|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EINTEGRITY)\b/gi;
const numericVersion = value => /^v?(\d{1,5}(?:\.\d{1,5}){0,4})(?=$|[.a-z+-])/i.exec(value ?? '')?.[1];
const toolName = name => ({ maven: 'mvn', pip: 'python', python3: 'python', javac: 'java' })[name] ?? name;

function logSignals(task) {
  // Re-emit fixed messages only. A process can print arbitrary credentials in any format.
  const output = (task?.log ?? '').slice(-32000);
  const signals = new Set();
  const add = code => {
    if (Object.hasOwn(summaries, code)) signals.add(summaries[code]);
  };
  add(task?.diagnostic);
  add(commandDiagnostic(output));
  for (const line of output.split(/\r?\n/).slice(-200)) add(commandDiagnostic(line));
  for (const [, code] of output.matchAll(npmCodes)) signals.add('npm error ' + code.toUpperCase());
  return Array.from(signals, signal => '- ' + signal);
}

export async function projectSupportReport(
  project,
  source,
  { version, runtime, operations, ports, discoverDatabases, inspectEnvironment }
) {
  const task =
    source === 'install' ? operations.status(project, true).dependencies : runtime.status(project, true);
  const [preflight, plan] = await Promise.all([
    startupPreflight(project, { runtime, operations, ports, discoverDatabases }).catch(() => ({ items: [] })),
    source === 'install' && project.unmanaged ? detectDependencyPlan(project).catch(() => undefined) : undefined
  ]);
  const tools = new Set(['node', 'npm', 'git']);
  for (const { tool } of preflight.items) {
    if (tool) tools.add(toolName(tool.replace(/\.(?:exe|cmd|bat)$/i, '')));
  }
  for (const { tool } of plan?.steps ?? []) tools.add(toolName(tool.toLowerCase()));
  if (project.backend === 'spring') tools.add('mvn');
  const inventory = await inspectEnvironment([...tools]).catch(() => undefined);
  const relevant = inventory?.tools.filter(tool => tools.has(tool.id) && toolStates.has(tool.status)) ?? [];
  const toolRows = relevant.map(tool => {
    const detected = numericVersion(tool.version);
    return `- ${tool.id}${detected ? ' ' + detected : ''} (${tool.status})`;
  });
  // Check codes and statuses come from the preflight implementation. Its user data
  // (service names, directories, ports, and database sources) stays in the workspace.
  const services = new Map();
  const checks = [
    ...new Set(
      preflight.items.map(item => {
        if (item.service && !services.has(item.service)) services.set(item.service, services.size + 1);
        const role = ['frontend', 'backend', 'database'].includes(item.role)
          ? item.role
          : item.service
            ? `service ${services.get(item.service)}`
            : '';
        return `- ${item.code} (${item.status})${role ? ' · ' + role : ''}`;
      })
    )
  ];
  const signals = logSignals(task);
  return [
    '# StackForge diagnostic report',
    '',
    `- StackForge ${version}`,
    `- Platform ${process.platform} ${process.arch}`,
    `- Operation ${source === 'install' ? 'dependency installation' : 'project startup'}`,
    `- Last observed state ${outcomes.has(task?.status) ? task.status : 'unavailable'}`,
    '',
    '## Recognized log signals',
    ...(signals.length ? signals : ['No recognized error in the available log.']),
    '',
    '## Tool versions',
    ...(toolRows.length ? toolRows : ['Tool versions could not be verified.']),
    '',
    '## Startup checks',
    ...(checks.length ? checks : ['Startup checks could not be verified.']),
    '',
    'The report uses fixed diagnostic messages. Raw log text, commands and configuration values stay in StackForge.',
    ''
  ].join('\n');
}
