import { readFileSync } from 'node:fs';

const owners = [...new Set((process.argv[2] ?? '').split(',').map(owner => owner.trim()).filter(Boolean))];
const pages = JSON.parse(readFileSync(0, 'utf8'));

if (owners.length === 0 || !Array.isArray(pages) || !pages.every(Array.isArray)) {
  throw new Error('Expected one or more comma-separated GitHub owners and paginated repository data.');
}

const repositories = [...new Map(pages.flat()
  .filter(repo => (repo.visibility ?? (repo.private ? 'private' : 'public')) === 'public')
  .map(repo => {
    const [owner, name] = repo.full_name.split('/');
    const status = repo.archived ? 'archived' : repo.disabled ? 'disabled' : 'present';
    const repository = {
      repository: repo.full_name,
      owner: repo.owner?.login ?? owner,
      name: repo.name ?? name,
      default_branch: repo.default_branch,
      visibility: 'public',
      status,
      scan_eligible: status === 'present',
    };
    return [repository.repository.toLowerCase(), repository];
  })).values()]
  .sort((left, right) => left.repository.localeCompare(right.repository, 'en'));

console.log(JSON.stringify({
  owners,
  mode: 'public_repository_registry',
  generated_at: new Date().toISOString(),
  repositories,
}, null, 2));
