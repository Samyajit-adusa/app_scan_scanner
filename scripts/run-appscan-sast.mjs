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
    const details = responseBody ? ` Response: ${responseBody}` : '';
    const error = new Error(`AppScan ${method} ${path} failed (HTTP ${response.status}).${details}`);
    error.status = response.status;
    error.method = method;
    error.path = path;
    throw error;
  }

  return responseBody ? JSON.parse(responseBody) : {};
}

async function findApplication(token, appName) {
  const matches = [];

  for (let skip = 0; skip < 10000; skip += 100) {
    const page = await request(`/Apps?$top=100&$skip=${skip}`, { token });
    const items = Array.isArray(page.Items) ? page.Items : [];
    matches.push(...items.filter(app => app.Name === appName));
    if (items.length < 100) break;
  }

  if (matches.length > 1) {
    throw new Error(`Found multiple AppScan applications named "${appName}".`);
  }
  return matches[0] ?? null;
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
  return overrides[repository] || config.APPSCAN_FALLBACK_APP_NAME?.trim() || repository;
}

async function getExistingApplication(token, config, options) {
  const appName = getApplicationName(config, options);
  const existing = await findApplication(token, appName);
  if (!existing) throw new Error(`AppScan application "${appName}" was not found. Set APPSCAN_FALLBACK_APP_NAME to an existing application or specify --app.`);
  if (!existing.Id) throw new Error(`AppScan application "${appName}" has no ID.`);
  return existing;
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

  const application = await getExistingApplication(token, config, options);
  if (options.check) {
    console.log(`Check passed: ${options.owner}/${options.repo}@${options.branch} is accessible.`);
    console.log(`AppScan application found: ${application.Name}. No scan was created.`);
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