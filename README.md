# GitHub Repository Security Scanning

This project uses GitHub Actions and HCL AppScan on Cloud to discover public repositories and run SAST scans. The [weekly workflow](.github/workflows/appscan-inventory.yml) is configured to run every Monday at 9:00 AM India time (`Asia/Kolkata`) and can also be started manually.

## Scope

- Discovers public repositories owned by the configured GitHub users and organizations, removes duplicates, and scans their default branches.
- Records archived and disabled repositories in the inventory but does not scan them.
- Does not discover private repositories or repositories based on a user's contributions.
- Submits a new scan for each eligible repository using an existing AppScan application. It does not create applications or reuse existing scan configurations.
- Produces a separate PDF report for each completed scan. Consolidated reports and custom email notifications are not configured.

## Prerequisites

- A GitHub repository with Actions enabled and the workflow files on its default branch.
- An AppScan on Cloud API key with access to an existing application and permission to submit scans and generate reports.
- A GitHub access token with read access to every repository that AppScan will scan. The workflow uses a separate built-in GitHub token for public repository discovery.
- Approval to send the selected source code to AppScan on Cloud.

## Configuration

In the GitHub repository, open **Settings > Secrets and variables > Actions**. Add the following under **Secrets**:

| Secret | Purpose |
| --- | --- |
| `APPSCAN_API_KEY_ID` | AppScan API key ID |
| `APPSCAN_API_KEY_SECRET` | AppScan API key secret |
| `APPSCAN_GITHUB_TOKEN` | GitHub token used by AppScan to access repositories |

Add the following under **Variables**, not Secrets:

| Variable | Purpose |
| --- | --- |
| `APPSCAN_FALLBACK_APP_NAME` | Exact name of an existing AppScan application accessible to the API key. |
| `APPSCAN_GITHUB_OWNERS` | Optional comma-separated GitHub user or organization logins, such as `user-one,example-org`. Defaults to the owner of the workflow repository. |
| `APPSCAN_APP_NAME_OVERRIDES` | Optional JSON object mapping full repository names to existing application names, such as `{"user-one/repo-one":"Another App"}`. |

Repository-specific overrides take precedence over `APPSCAN_FALLBACK_APP_NAME`. If neither is configured for a repository, the workflow looks for an existing application named `owner/repo`. A missing or ambiguous application name fails the scan. Scans using the same application share its history; use overrides when separate existing applications are required.

Keep credentials out of source control and logs, and rotate them if exposed. Restrict access to workflow artifacts because reports can contain sensitive security findings.

## Run and review scans

1. In GitHub, open **Actions > Weekly AppScan SAST scans**.
2. Select **Run workflow** to start a manual run, or wait for the weekly schedule.
3. Open the run to review the repository inventory summary and individual scan jobs.
4. Download the `appscan-public-repository-registry` artifact for the inventory and the `appscan-<owner>-<repo>` artifacts for individual PDF reports.

Inventory snapshots are retained for 90 days and scan reports for 14 days. Deleted repositories disappear from future snapshots; previous snapshots remain until their retention period expires. Findings do not fail a workflow run; scan and report-generation errors do.

## Download a report for an existing scan

The [report workflow](.github/workflows/appscan-report.yml) creates a report for an existing AppScan scan ID:

1. Open **Actions > Download AppScan report > Run workflow**.
2. Enter the scan ID and choose PDF, HTML, CSV, or SARIF.
3. Once the workflow completes, download the `appscan-report-<scan-id>` artifact. Reports are retained for 14 days.

The workflow waits for scan completion and fails if the scan or report fails or times out.

## Troubleshooting

- **Application not found:** Confirm `APPSCAN_FALLBACK_APP_NAME` is an Actions variable, not a secret, and matches an existing accessible application exactly. Check any repository-specific override as well.
- **Multiple applications found:** Select a name that uniquely identifies an accessible application.
- **Repository access or signature failure:** Check that `APPSCAN_GITHUB_TOKEN` is configured as a secret and can read the repository.
- **Scan or report failure:** Open the failed job's logs for the AppScan error or timeout, and verify that the API key has the necessary permissions.