import assert from 'node:assert/strict';
import test from 'node:test';
import { databaseStartupRestricted, verifyExistingDatabaseStartup } from '../../src/database/docker/compose.mjs';
import { sqlServerHealthcheck } from '../../src/database/docker/sql-server-development.mjs';

test('checks existing SQL Server containers against the official command and a bounded healthcheck', async () => {
  async function verify(entrypoint, healthcheck = sqlServerHealthcheck) {
    const fields = [
      [entrypoint],
      ['/opt/mssql/bin/sqlservr'],
      { Test: ['CMD-SHELL', healthcheck] },
      false,
      null,
      null,
      null,
      'project_default',
      '',
      'private',
      ['MSSQL_PID=Developer'],
      null,
      'runc',
      null,
      null,
      null
    ];
    const docker = async () => fields.map(field => JSON.stringify(field)).join('\t') + '\n';
    return verifyExistingDatabaseStartup(docker, 'fixture', 'sqlserver');
  }
  await verify('/opt/mssql/bin/launch_sqlservr.sh');
  await assert.rejects(verify('/tmp/custom-entrypoint'), { code: databaseStartupRestricted });
  await assert.rejects(verify('/opt/mssql/bin/launch_sqlservr.sh', sqlServerHealthcheck + ' && echo custom'), {
    code: databaseStartupRestricted
  });
});
