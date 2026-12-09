import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  addProjectLogSecrets,
  databaseRedactor,
  redactedProcessOutput,
  secretKey
} from '../../src/platform/log-redaction.mjs';

test('databaseRedactor masks API keys, private keys, Bearer headers, and HTTP credentials while keeping ordinary URLs', () => {
  assert.equal(secretKey.test('NEON_API_KEY'), true);
  assert.equal(secretKey.test('PRIVATE_KEY'), true);
  assert.equal(secretKey.test('AWS_ACCESS_KEY_ID'), true);
  assert.equal(secretKey.test('SIGNING_KEY'), true);
  assert.equal(secretKey.test('PUBLIC_KEY'), false);

  const redact = databaseRedactor({
    NEON_API_KEY: 'neon_api_secret_987654',
    DATABASE_URL: 'postgresql://app:dbpass%401@db.internal:5432/app'
  });

  const sample = [
    'neon_api_secret_987654',
    'dbpass@1',
    'API_KEY=sk_live_abc123456',
    '{"api_key":"sk-json-99999"}',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    'Proxy-Authorization: Basic dXNlcjpwYXNzd29yZA==',
    'Header Bearer tok_1234567890abcd',
    'Fetch https://alice:s3cr3tPass@api.example.com/v1/items?ok=1',
    'Keep https://example.com:8080/users/alice@example.com intact',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBALeFakeKeyMaterial\n-----END RSA PRIVATE KEY-----'
  ].join('\n');

  const masked = redact.text(sample);
  assert.doesNotMatch(masked, /neon_api_secret_987654/);
  assert.doesNotMatch(masked, /dbpass@1/);
  assert.doesNotMatch(masked, /sk_live_abc123456/);
  assert.doesNotMatch(masked, /sk-json-99999/);
  assert.doesNotMatch(masked, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(masked, /dXNlcjpwYXNzd29yZA==/);
  assert.doesNotMatch(masked, /tok_1234567890abcd/);
  assert.doesNotMatch(masked, /s3cr3tPass/);
  assert.doesNotMatch(masked, /MIIBOgIBAAJBALeFakeKeyMaterial/);
  assert.match(masked, /https:\/\/\[redacted\]@api\.example\.com\/v1\/items\?ok=1/);
  assert.match(masked, /https:\/\/example\.com:8080\/users\/alice@example\.com/);
});

test('addProjectLogSecrets and redactedProcessOutput mask dotenv secrets across split stream chunks', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'stackforge-redact-')));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  await writeFile(join(dir, '.env'), 'STRIPE_API_KEY=rk_live_splitsecret42\n');

  const redact = databaseRedactor();
  await addProjectLogSecrets(redact, dir);

  const lines = [];
  const streams = redactedProcessOutput(line => lines.push(line), redact);
  streams.write('token=rk_live_', 'stdout');
  streams.write('splitsecret42\n', 'stdout');
  streams.write('\x1b[31mAuthorization: Bearer abc123def456\x1b[0m\n', 'stderr');
  streams.flush();

  const joined = lines.join('');
  assert.doesNotMatch(joined, /rk_live_splitsecret42/);
  assert.doesNotMatch(joined, /abc123def456/);
  assert.match(joined, /Authorization: Bearer \[redacted\]/);
});
