import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mock = `
process.argv = ['node', 'scripts/download-appscan-report.mjs', '--scan-id', '52e2adbe-e0cb-4f52-b00f-87b8e3886595', '--output-dir', process.env.TEST_OUTPUT];
let polls = 0;
let creations = 0;
process.on('exit', () => console.log('Polls: ' + polls + ', creations: ' + creations));
globalThis.fetch = async (url, options) => {
  const path = new URL(url).pathname;
  let data;
  let status = 200;
  if (path.endsWith('/Account/ApiKeyLogin')) data = { Token: 'test-token' };
  else if (path.endsWith('/Executions')) {
    polls += 1;
    if (process.env.TEST_MODE === 'network' && polls === 1 || process.env.TEST_MODE === 'exhausted') throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    if (process.env.TEST_MODE === 'temporary' && polls === 1) status = 503;
    if (process.env.TEST_MODE === 'forbidden') status = 403;
    data = { Items: [{ Id: 'execution-id', Status: 'Ready' }] };
  } else if (path.includes('/Reports/Security/')) {
    creations += 1;
    if (process.env.TEST_MODE === 'post-failure') throw new TypeError('fetch failed');
    data = { Id: 'report-id' };
  } else if (path.endsWith('/Reports')) data = { Items: [{ Id: 'report-id', Status: 'Ready' }] };
  else if (path.endsWith('/Download')) return { ok: true, arrayBuffer: async () => new TextEncoder().encode('report').buffer };
  else throw new Error('Unexpected request: ' + path);
  return { ok: status === 200, status, text: async () => JSON.stringify(data) };
};
await import('./scripts/download-appscan-report.mjs');
`;

function run(mode) {
  const output = mkdtempSync(join(tmpdir(), 'appscan-report-test-'));
  try {
    return spawnSync(process.execPath, ['--input-type=module', '-e', mock], {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
      env: { ...process.env, APPSCAN_API_KEY_ID: 'test', APPSCAN_API_KEY_SECRET: 'test', GITHUB_STEP_SUMMARY: '', TEST_MODE: mode, TEST_OUTPUT: output },
    });
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

test('retries transient polling network and server failures', () => {
  for (const mode of ['network', 'temporary']) {
    const result = run(mode);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Polls: 2, creations: 1/);
    assert.match(result.stderr, /retrying/);
  }
});

test('stops after bounded retries and reports the network error', () => {
  const result = run('exhausted');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Polls: 3, creations: 0/);
  assert.match(result.stderr, /network error \(ECONNRESET\) after 3 attempt/);
});

test('does not retry authorization failures or report creation', () => {
  const forbidden = run('forbidden');
  assert.equal(forbidden.status, 1);
  assert.match(forbidden.stdout, /Polls: 1, creations: 0/);
  assert.match(forbidden.stderr, /HTTP 403/);
  const postFailure = run('post-failure');
  assert.equal(postFailure.status, 1);
  assert.match(postFailure.stdout, /Polls: 1, creations: 1/);
});