import { describe, expect, it } from 'vitest';
import { parseGitHubRepoUrl } from './github';

describe('parseGitHubRepoUrl', () => {
  it('returns null when empty or blank', () => {
    expect(parseGitHubRepoUrl(undefined)).toBeNull();
    expect(parseGitHubRepoUrl('')).toBeNull();
    expect(parseGitHubRepoUrl('   ')).toBeNull();
  });

  it('parses full HTTPS GitHub URLs and strips trailing slash or .git', () => {
    expect(parseGitHubRepoUrl('https://github.com/copypastecure/payout-splitter')).toEqual({
      owner: 'copypastecure',
      repo: 'payout-splitter',
      label: 'copypastecure/payout-splitter',
      repoUrl: 'https://github.com/copypastecure/payout-splitter',
      starUrl: 'https://github.com/copypastecure/payout-splitter',
      forkUrl: 'https://github.com/copypastecure/payout-splitter/fork',
    });

    expect(parseGitHubRepoUrl('https://github.com/copypastecure/payout-splitter.git')).toEqual({
      owner: 'copypastecure',
      repo: 'payout-splitter',
      label: 'copypastecure/payout-splitter',
      repoUrl: 'https://github.com/copypastecure/payout-splitter',
      starUrl: 'https://github.com/copypastecure/payout-splitter',
      forkUrl: 'https://github.com/copypastecure/payout-splitter/fork',
    });
  });

  it('accepts owner/repo shorthand and rejects non-GitHub hosts', () => {
    expect(parseGitHubRepoUrl('copypastecure/payout-splitter')?.repoUrl).toBe(
      'https://github.com/copypastecure/payout-splitter',
    );
    expect(parseGitHubRepoUrl('https://gitlab.com/foo/bar')).toBeNull();
    expect(parseGitHubRepoUrl('not-a-repo')).toBeNull();
  });
});
