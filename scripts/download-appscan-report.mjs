import { appendFileSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiBase = 'https://cloud.appscan.com/api/v4';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const formats = new Map([
  ['pdf', { api: 'Pdf', extension: 'pdf' }],
  ['html', { api: 'Html', extension: 'html' }],
  ['csv', { api: 'Csv', extension: 'csv' }],
  ['sarif', { api: 'Sarif', extension: 'sarif' }],
]);

function readConfig() {
  const config = {};
  let contents;

  try {
    contents = readFileSync(resolve(root, '.env'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    contents = '';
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
    config[match[1]] = value;
  }

  return { ...config, ...process.env };
}

function parseArgs(args) {
  const options = { format: 'pdf', outputDir: 'reports', pollSeconds: 10, timeoutSeconds: 1800 };
  const names = new Map([
    ['--scan-id', 'scanId'],
    ['--report-id', 'reportId'],
    ['--format', 'format'],
    ['--output-dir', 'outputDir'],
    ['--poll-seconds', 'pollSeconds'],
    ['--timeout-seconds', 'timeoutSeconds'],
  ]);

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (argument === '--help') {
      options.help = true;
      continue;
    }
    const name = names.get(argument);
    if (!name) throw new Error(`Unknown option: ${argument}`);
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${argument}`);
    options[name] = name.endsWith('Seconds') ? Number(value) : value;
    index += 1;
  }

  if (!Number.isInteger(options.pollSeconds) || options.pollSeconds < 1 ||
      !Number.isInteger(options.timeoutSeconds) || options.timeoutSeconds < 1) {
    throw new Error('Poll and timeout values must be positive whole seconds.');
  }
  return options;
}

async function request(path, { token, method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const maxAttempts = method === 'GET' ? 3 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response;
    let responseBody;
    try {
      response = await fetch(`${apiBase}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      responseBody = await response.text();
    } catch (error) {
      if (attempt === maxAttempts) {
        const code = error.cause?.code;
        const detail = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : '';
        throw new Error(`AppScan ${method} ${path} failed due to a network error${detail} after ${attempt} attempt(s).`);
      }
      console.warn(`AppScan ${method} request failed due to a network error; retrying (${attempt}/${maxAttempts - 1}).`);
      await sleep(attempt * 1000);
      continue;
    }
    if (!response.ok) {
      if (attempt < maxAttempts && [429, 500, 502, 503, 504].includes(response.status)) {
        console.warn(`AppScan ${method} request returned HTTP ${response.status}; retrying (${attempt}/${maxAttempts - 1}).`);
        await sleep(attempt * 1000);
        continue;
      }
      throw new Error(`AppScan ${method} ${path} failed (HTTP ${response.status}).`);
    }
    return responseBody ? JSON.parse(responseBody) : {};
  }
}

function getItems(response) {
  if (Array.isArray(response)) return response;
  if (Array.isArray(response.Items)) return response.Items;
  return [];
}

async function waitForExecution(token, scanId, options) {
  const deadline = Date.now() + options.timeoutSeconds * 1000;

  while (Date.now() < deadline) {
    const query = new URLSearchParams({ '$top': '20', '$orderby': 'CreatedAt desc' });
    const response = await request(`/Scans/${encodeURIComponent(scanId)}/Executions?${query}`, { token });
    const executions = getItems(response).sort((left, right) =>
      new Date(right.CreatedAt) - new Date(left.CreatedAt));
    const execution = executions[0];
    if (!execution) {
      console.log('Waiting for AppScan to create the scan execution.');
      await sleep(options.pollSeconds * 1000);
      continue;
    }

    if (execution.Status === 'Ready') return execution;
    if (execution.Status === 'Failed') {
      throw new Error(`AppScan execution ${execution.Id} failed.`);
    }

    console.log(`Scan status: ${execution.Status ?? 'unknown'}; progress: ${execution.Progress ?? 0}%.`);
    await sleep(options.pollSeconds * 1000);
  }

  throw new Error(`Timed out waiting for scan ${scanId} to complete.`);
}

async function waitForReport(token, reportId, options) {
  const deadline = Date.now() + options.timeoutSeconds * 1000;

  while (Date.now() < deadline) {
    const query = new URLSearchParams({ '$top': '100', '$filter': `Id eq ${reportId}` });
    const response = await request(`/Reports?${query}`, { token });
    const report = getItems(response).find(item => item.Id === reportId);
    if (!report) throw new Error(`AppScan report ${reportId} was not found.`);
    if (report.Status === 'Ready') return report;
    if (report.Status === 'Failed') throw new Error(`AppScan report ${reportId} failed.`);

    console.log(`Report status: ${report.Status ?? 'unknown'}; progress: ${report.Progress ?? 0}%.`);
    await sleep(options.pollSeconds * 1000);
  }

  throw new Error(`Timed out waiting for report ${reportId} to complete.`);
}

async function downloadReport(token, reportId, outputPath) {
  const response = await fetch(`${apiBase}/Reports/${encodeURIComponent(reportId)}/Download`, {
    headers: { Authorization: `Bearer ${token}`, Accept: '*/*' },
  });
  if (!response.ok) {
    throw new Error(`AppScan report download failed (HTTP ${response.status}).`);
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error('AppScan returned an empty report.');
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, bytes);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node scripts/download-appscan-report.mjs --scan-id ID [--format pdf|html|csv|sarif] [--output-dir DIR] [--dry-run]');
    return;
  }
  if (!options.scanId) throw new Error('--scan-id is required.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.scanId)) {
    throw new Error('--scan-id must be a valid UUID.');
  }
  if (options.reportId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(options.reportId)) {
    throw new Error('--report-id must be a valid UUID.');
  }
  const format = formats.get(options.format.toLowerCase());
  if (!format) throw new Error('Format must be pdf, html, csv, or sarif.');

  const outputPath = resolve(root, options.outputDir, `appscan-${options.scanId}.${format.extension}`);
  if (options.dryRun) {
    console.log(`Dry run: would wait for scan ${options.scanId} and save a ${format.api} report to ${outputPath}.`);
    return;
  }

  const config = readConfig();
  if (!config.APPSCAN_API_KEY_ID || !config.APPSCAN_API_KEY_SECRET) {
    throw new Error('Set APPSCAN_API_KEY_ID and APPSCAN_API_KEY_SECRET in .env or the environment.');
  }

  const login = await request('/Account/ApiKeyLogin', {
    method: 'POST',
    body: {
      KeyId: config.APPSCAN_API_KEY_ID,
      KeySecret: config.APPSCAN_API_KEY_SECRET,
    },
  });
  if (!login.Token) throw new Error('AppScan authentication returned no token.');

  const execution = await waitForExecution(login.Token, options.scanId, options);
  console.log(`Scan completed with result ${execution.Result}; issues found: ${execution.NIssuesFound}.`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## AppScan report\n\n- Scan: \`${options.scanId}\`\n- Result: **${execution.Result}**\n- Issues: **${execution.NIssuesFound}** (critical ${execution.NCriticalIssues}, high ${execution.NHighIssues}, medium ${execution.NMediumIssues}, low ${execution.NLowIssues}, informational ${execution.NInfoIssues})\n\n`,
    );
  }

  let reportId = options.reportId;
  if (!reportId) {
    const createdReport = await request(`/Reports/Security/scanexecution/${encodeURIComponent(execution.Id)}`, {
      token: login.Token,
      method: 'POST',
      body: {
        ApplyPolicies: 'None',
        Configuration: {
          ReportFileType: format.api,
          Title: `AppScan scan ${options.scanId}`,
          Locale: 'en',
          ApplicationDetails: true,
          CoverPage: true,
          Summary: true,
          Details: true,
        },
      },
    });
    reportId = createdReport.Id;
    if (!reportId) throw new Error('AppScan created no report job.');
  }

  await waitForReport(login.Token, reportId, options);
  await downloadReport(login.Token, reportId, outputPath);
  console.log(`Report saved: ${outputPath}`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});