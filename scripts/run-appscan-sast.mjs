import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiBase = 'https://cloud.appscan.com/api/v4';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readEnvFile() {
  const values = {};
  let contents;

  try {
    contents = readFileSync(resolve(root, '.env'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return values;
    throw error;
  }

  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith('#')) continue;

    let value = match[2];
    if (value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
         (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }

  return values;
}

function parseArgs(args) {
  const options = { branch: 'main' };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--check' || argument === '--dry-run') {
      options[argument.slice(2)] = true;
      continue;
    }
    if (argument === '--help') {
      options.help = true;
      continue;
    }
    if (!['--owner', '--repo', '--branch', '--app'].includes(argument)) {
      throw new Error(`Unknown option: ${argument}`);
    }

    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${argument}`);
    options[argument.slice(2)] = value;
    index += 1;
  }

  if (options.check && options['dry-run']) {
    throw new Error('Use either --check or --dry-run, not both.');
  }
  return options;
}

async function request(path, { token, method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const responseBody = await response.text();

  if (!response.ok) {
    if (path === '/Scans/RepoSignature/GitHub') {
      throw new Error(`AppScan rejected the GitHub repository access token (HTTP ${response.status}). Set APPSCAN_GITHUB_TOKEN to a rotated token with read access to ${body?.Owner}/${body?.RepoName}.`);
    }
    throw new Error(`AppScan ${method} ${path} failed (HTTP ${response.status}).`);
  }

  return responseBody ? JSON.parse(responseBody) : {};
}

async function findApplication(token, appName, assetGroupId) {
  const matches = [];

  for (let skip = 0; skip < 10000; skip += 100) {
    const page = await request(`/Apps?$top=100&$skip=${skip}`, { token });
    const items = Array.isArray(page.Items) ? page.Items : [];
    matches.push(...items.filter(app => app.Name === appName &&
      (!assetGroupId || app.AssetGroupId === assetGroupId)));
    if (items.length < 100) break;
  }

  if (matches.length > 1) {
    throw new Error(`Found multiple AppScan applications named "${appName}".`);
  }
  return matches[0] ?? null;
}

async function findAssetGroup(token, configuredName) {
  const groups = [];
  for (let skip = 0; skip < 10000; skip += 100) {
    const page = await request(`/AssetGroups?$top=100&$skip=${skip}`, { token });
    const items = Array.isArray(page.Items) ? page.Items : [];
    groups.push(...items);
    if (items.length < 100) break;
  }

  if (configuredName) {
    const matches = groups.filter(group => group.Name === configuredName);
    if (matches.length !== 1) {
      throw new Error(`Expected one AppScan asset group named "${configuredName}"; found ${matches.length}.`);
    }
    return matches[0];
  }

  const defaultGroups = groups.filter(group => group.IsDefault);
  if (defaultGroups.length === 1) {
    return defaultGroups[0];
  }
  if (defaultGroups.length > 1) {
    throw new Error(`Expected one AppScan asset group marked as default; found ${defaultGroups.length}. Set APPSCAN_ASSET_GROUP_NAME to pin one.`);
  }
  if (groups.length === 0) {
    throw new Error('No AppScan asset groups are available. Create one in AppScan or set APPSCAN_ASSET_GROUP_NAME after creating it.');
  }

  const sorted = [...groups].sort((left, right) => left.Name.localeCompare(right.Name, 'en'));
  const fallback = sorted.find(group => group.Name.toLowerCase() === 'default') ?? sorted[0];
  console.warn(`No AppScan asset group is marked as default. Falling back to "${fallback.Name}". Set APPSCAN_ASSET_GROUP_NAME to pin the group.`);
  return fallback;
}

function getApplicationName(config, options) {
  if (options.app) return options.app;
  let overrides = {};
  if (config.APPSCAN_APP_NAME_OVERRIDES) {
    try {
      overrides = JSON.parse(config.APPSCAN_APP_NAME_OVERRIDES);
    } catch {
      throw new Error('APPSCAN_APP_NAME_OVERRIDES must be a JSON object.');
    }
    if (!overrides || Array.isArray(overrides) || typeof overrides !== 'object') {
      throw new Error('APPSCAN_APP_NAME_OVERRIDES must be a JSON object.');
    }
  }
  const repository = `${options.owner}/${options.repo}`;
  return overrides[repository] || repository;
}

async function getOrCreateApplication(token, config, options, createIfMissing) {
  const appName = getApplicationName(config, options);
  if (options.app) {
    const existing = await findApplication(token, appName);
    if (!existing) throw new Error(`AppScan application "${appName}" was not found.`);
    return existing;
  }

  const assetGroup = await findAssetGroup(token, config.APPSCAN_ASSET_GROUP_NAME);
  const existing = (await findApplication(token, appName, assetGroup.Id));
  if (existing) return existing;
  if (!createIfMissing) return null;

  const created = await request('/Apps', {
    token,
    method: 'POST',
    body: {
      Name: appName,
      AssetGroupId: assetGroup.Id,
      Url: `https://github.com/${options.owner}/${options.repo}`,
      Description: 'Managed by the weekly AppScan SAST workflow.',
    },
  });
  if (!created.Id) throw new Error(`AppScan did not create an application for ${options.owner}/${options.repo}.`);
  console.log(`Created AppScan application: ${created.Name}`);
  return created;
}

function writeOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node scripts/run-appscan-sast.mjs --owner OWNER --repo REPO [--branch BRANCH] [--app APP_NAME] [--dry-run|--check]');
    return;
  }
  if (!options.owner || !options.repo) {
    throw new Error('Both --owner and --repo are required.');
  }

  const config = { ...readEnvFile(), ...process.env };
  config.GITHUB_ACCESS_TOKEN ||= config.APPSCAN_GITHUB_TOKEN || config.GITHUB_TOKEN;
  if (options['dry-run']) {
    const applicationName = options.app ?? getApplicationName(config, options);
    console.log(`Dry run: would start SAST for ${options.owner}/${options.repo}@${options.branch} in "${applicationName}".`);
    return;
  }
  if (!config.APPSCAN_API_KEY_ID || !config.APPSCAN_API_KEY_SECRET) {
    throw new Error('Set APPSCAN_API_KEY_ID and APPSCAN_API_KEY_SECRET in .env or the environment.');
  }
  if (!config.GITHUB_ACCESS_TOKEN) {
    throw new Error('Set the GitHub Actions secret APPSCAN_GITHUB_TOKEN with read access to the repository; use GITHUB_ACCESS_TOKEN in a local .env file.');
  }

  const login = await request('/Account/ApiKeyLogin', {
    method: 'POST',
    body: {
      KeyId: config.APPSCAN_API_KEY_ID,
      KeySecret: config.APPSCAN_API_KEY_SECRET,
    },
  });
  if (!login.Token) throw new Error('AppScan authentication returned no token.');

  const token = login.Token;
  const signature = await request('/Scans/RepoSignature/GitHub', {
    token,
    method: 'POST',
    body: {
      AccessToken: config.GITHUB_ACCESS_TOKEN,
      Owner: options.owner,
      RepoName: options.repo,
    },
  });
  if (!signature.Signature) throw new Error('AppScan did not return a repository signature.');

  const application = await getOrCreateApplication(token, config, options, !options.check);
  if (options.check) {
    console.log(`Check passed: ${options.owner}/${options.repo}@${options.branch} is accessible.`);
    console.log(application
      ? `AppScan application found: ${application.Name}. No scan was created.`
      : `No per-repository application exists yet; it will be created in the selected asset group. No scan was created.`);
    return;
  }

  const scanName = `${options.owner}/${options.repo} ${new Date().toISOString()}`;
  const scan = await request('/Scans/Sast', {
    token,
    method: 'POST',
    body: {
      AppId: application.Id,
      ScanName: scanName,
      Execute: true,
      FullyAutomatic: true,
      Personal: false,
      RepositoryDetails: {
        Owner: options.owner,
        RepoName: options.repo,
        BranchName: options.branch,
        Platform: 'GitHub',
        RepoSignature: signature.Signature,
      },
    },
  });

  if (!scan.Id) throw new Error('AppScan created no scan ID.');
  console.log(`SAST scan submitted for ${options.owner}/${options.repo}@${options.branch}.`);
  console.log(`Application: ${application.Name}`);
  console.log(`Scan ID: ${scan.Id}`);
  writeOutput('scan_id', scan.Id);
  if (scan.LatestExecution?.Status) console.log(`Status: ${scan.LatestExecution.Status}`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});