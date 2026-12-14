import { readFileSync } from 'node:fs';

const organization = process.argv[2];
const pages = JSON.parse(readFileSync(0, 'utf8'));

if (!organization || !Array.isArray(pages) || !pages.every(Array.isArray)) {
  throw new Error('Expected an organization and paginated GitHub repository data.');
}

const repositories = pages.flat()
  .filter(repo => (repo.visibility ?? (repo.private ? 'private' : 'public')) === 'public')
  .map(repo => {
    const [owner, name] = repo.full_name.split('/');
    const status = repo.archived ? 'archived' : repo.disabled ? 'disabled' : 'present';
    return {
      repository: repo.full_name,
      owner: repo.owner?.login ?? owner,
      name: repo.name ?? name,
      default_branch: repo.default_branch,
      visibility: 'public',
      status,
      scan_eligible: status === 'present',
    };
  })
  .sort((left, right) => left.repository.localeCompare(right.repository, 'en'));

console.log(JSON.stringify({
  organization,
  mode: 'public_repository_registry',
  generated_at: new Date().toISOString(),
  repositories,
}, null, 2));
