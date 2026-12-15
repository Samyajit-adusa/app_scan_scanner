# Weekly AppScan rollout

## Weekly public-repository scan pipeline

The [weekly workflow](.github/workflows/appscan-inventory.yml) runs Mondays at 9:00 AM India time (`Asia/Kolkata`). It discovers public repos for the configured GitHub owner without a GitHub App. The registry snapshot labels public repos `present`, `archived`, or `disabled`; only `present` repos are scanned. Each scan uses an existing AppScan application and produces a PDF report artifact. Findings do not fail a run; scan or report errors do.

Before enabling it:

1. Revoke and replace the AppScan API secret and GitHub token that were exposed in chat. Do not reuse the exposed credentials.
2. Add repository Actions secrets `APPSCAN_API_KEY_ID`, `APPSCAN_API_KEY_SECRET`, and `APPSCAN_GITHUB_TOKEN`, using rotated credentials. The GitHub token must have read access to every repository that AppScan will scan; it is separate from the built-in token used for public repository discovery.
3. Set the Actions variable `APPSCAN_GITHUB_OWNERS` to one or more comma-separated GitHub user or organization logins, for example `Samyajit-adusa,example-org`. If unset, it defaults to the owner of this GitHub repository.
4. Set the Actions variable `APPSCAN_FALLBACK_APP_NAME` to the exact name of an existing AppScan application accessible to the API key, for example `QARepository Scan`. Scans share that application's history. Optionally set `APPSCAN_APP_NAME_OVERRIDES` to a JSON object mapping full repository names to existing application names, for example `{"owner/repo":"Another App"}`. Overrides take precedence; if neither is set, the script looks for an existing application named `owner/repo`. The script never creates applications and fails if the selected name is missing or ambiguous.
5. Confirm public source code is approved for upload to AppScan on Cloud and restrict repository access because scan reports contain sensitive findings.
6. Push the workflow files to the default branch. Use **Actions > Weekly AppScan SAST scans > Run workflow** for the first run; scheduled runs are every Monday at 9:00 AM IST.

The registry artifact is retained for 90 days; each scan report artifact is retained for 14 days. Email delivery is not configured yet. A deleted repository will be absent from the latest snapshot; prior snapshots remain available during artifact retention.

## Scripted single-repository SAST pilot

[`scripts/run-appscan-sast.mjs`](scripts/run-appscan-sast.mjs) submits a SAST scan through the AppScan REST API; it does not use the AppScan CLI. It targets an existing AppScan application and creates a one-time scan, with no recurrence.

The AppScan repository-signature endpoint also requires a GitHub access token. Add `GITHUB_ACCESS_TOKEN=` or `GITHUB_TOKEN=` to the ignored local `.env` and set it to a token with read access to the pilot repo. Keep the token out of chat and workflow artifacts.

First verify AppScan authentication, GitHub repository access, and the application match without starting a scan:

```powershell
node .\scripts\run-appscan-sast.mjs --owner Samyajit-adusa --repo ica__status_checker --branch main --app "QARepository Scan" --check
```

When that check passes, run the same command without `--check` to submit the scan. Use `--dry-run` to print the planned target without network access. The scan is attached to `QARepository Scan`, so its results may share that application's history.

## Download a scan report in GitHub Actions

The [report workflow](.github/workflows/appscan-report.yml) takes a scan ID, waits until its latest execution is complete, creates a PDF security report by default, downloads it, and uploads it as the `appscan-report-<scan-id>` artifact. Reports are retained for 14 days. The report script also supports HTML, CSV, and SARIF.

1. Add `APPSCAN_API_KEY_ID` and `APPSCAN_API_KEY_SECRET` as GitHub Actions repository secrets under **Settings > Secrets and variables > Actions**.
2. Push the workflow and report script to the repository's default branch.
3. Go to **Actions > Download AppScan report > Run workflow**, enter the AppScan scan ID, and choose a format.
4. Download the report from the completed workflow run's **Artifacts** section.

For the pilot scan, use `52e2adbe-e0cb-4f52-b00f-87b8e3886595`. Findings do not fail the pipeline; scan or report-generation failures do. The generated `reports/` directory is ignored by Git.