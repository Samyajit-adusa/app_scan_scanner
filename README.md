# Weekly AppScan rollout

## Phase 1: public GitHub inventory

The [inventory workflow](.github/workflows/appscan-inventory.yml) runs on Mondays at 9:00 AM India time (`Asia/Kolkata`). Each run fetches all pages of the configured GitHub organization's public repositories, excludes archived and disabled repositories, and records the default branch. Newly created public repositories appear automatically on the next run. This phase does not clone code, access private or internal repositories, or contact HCL AppScan on Cloud.

1. Put these files on the default branch of a GitHub repository with Actions enabled.
2. Under **Settings > Secrets and variables > Actions > Variables**, set `APPSCAN_GITHUB_ORG` to the organization login (the part after `github.com/`). No custom token or AppScan secret is needed for Phase 1.
3. Under **Actions > AppScan repository inventory**, select **Run workflow**. Check the run summary for the count and download **appscan-public-inventory** from **Artifacts**. The JSON is retained for 14 days and marks each entry as `not_scanned`.

Use a test organization with an existing public repo to verify discovery. To verify automatic onboarding, create a public test repo with non-sensitive sample code and rerun. Do not change the visibility of an existing private repo to test this workflow.

## Next: public SAST pilot

Confirm with the AppScan owner that the first public pilot repo is approved for cloud scanning and that the tenant supports SAST. Start with one manually created AppScan application for the pilot to validate scan coverage and report generation. Use a scoped AppScan API credential stored in GitHub Actions secrets. Do not use findings to fail the workflow; include scan errors or missing coverage in the report so they are not mistaken for clean results.

After the pilot, verify application limits and permissions before enabling automatic creation or reuse of one AppScan application per repo. Expand to private RBS repos only after approval for sending code artifacts to AppScan on Cloud and approval for unattended GitHub access. Prefer an organization-installed, read-only GitHub App with access to future repos where policy permits. Keep future findings artifacts in a restricted repository.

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