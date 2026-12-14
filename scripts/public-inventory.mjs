import { readFileSync } from 'node:fs';

const organization = process.argv[2];
const pages = JSON.parse(readFileSync(0, 'utf8'));

if (!organization || !Array.isArray(pages) || !pages.every(Array.isArray)) {
  throw new Error('Expected an organization and paginated GitHub repository data.');
}

const repositories = pages.flat()
  .filter(repo => repo.visibility === 'public' && !repo.archived && !repo.disabled)
  .map(repo => ({
    repository: repo.full_name,
    default_branch: repo.default_branch,
    scan_status: 'not_scanned',
  }))
  .sort((left, right) => left.repository.localeCompare(right.repository, 'en'));

console.log(JSON.stringify({ organization, mode: 'discovery-only', repositories }, null, 2));
