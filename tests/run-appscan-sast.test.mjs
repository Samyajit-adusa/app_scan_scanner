import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const mock = `
process.argv = ['node', 'scripts/run-appscan-sast.mjs', '--owner', 'owner', '--repo', 'repo', ...JSON.parse(process.env.TEST_ARGS)];
globalThis.fetch = async (url, options) => {
  const path = new URL(url).pathname;
  let response;
  if (path.endsWith('/Account/ApiKeyLogin')) response = { Token: 'test-token' };
  else if (path.endsWith('/Scans/RepoSignature/GitHub')) response = { Signature: 'test-signature' };
  else if (path.endsWith('/Apps') && options.method === 'GET') response = { Items: JSON.parse(process.env.TEST_APPS) };
  else if (path.endsWith('/Scans/Sast') && options.method === 'POST') {
    if (JSON.parse(options.body).AppId !== 'existing-id') throw new Error('Wrong application ID');
    response = { Id: 'scan-id' };
  } else throw new Error('Unexpected request: ' + options.method + ' ' + path);
  return { ok: true, text: async () => JSON.stringify(response) };
};
await import('./scripts/run-appscan-sast.mjs');
`;

function run({ apps = [{ Name: 'Existing App', Id: 'existing-id' }], args = [], overrides = '' } = {}) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', mock], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    env: { ...process.env, APPSCAN_API_KEY_ID: 'test', APPSCAN_API_KEY_SECRET: 'test', GITHUB_ACCESS_TOKEN: 'test', APPSCAN_FALLBACK_APP_NAME: 'Existing App', APPSCAN_APP_NAME_OVERRIDES: overrides, GITHUB_OUTPUT: '', TEST_ARGS: JSON.stringify(args), TEST_APPS: JSON.stringify(apps) },
  });
}

test('submits a scan using the existing application without creating an app', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Application: Existing App/);
});

test('fails without creating an application when it is missing or ambiguous', () => {
  for (const apps of [[], [{ Name: 'Existing App', Id: 'one' }, { Name: 'Existing App', Id: 'two' }]]) {
    const result = run({ apps });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not found|multiple AppScan applications/);
    assert.doesNotMatch(result.stderr, /Unexpected request/);
  }
});

test('honors explicit app and per-repository overrides', () => {
  const apps = [{ Name: 'Selected App', Id: 'existing-id' }];
  for (const options of [{ args: ['--app', 'Selected App', '--check'] }, { apps, overrides: '{"owner/repo":"Selected App"}', args: ['--check'] }]) {
    const result = run({ apps, ...options });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /AppScan application found: Selected App/);
  }
});