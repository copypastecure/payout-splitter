export interface GitHubRepoInfo {
  owner: string;
  repo: string;
  label: string;
  repoUrl: string;
  starUrl: string;
  forkUrl: string;
}

/**
 * Parses the compile-time VITE_GITHUB_REPO_URL parameter.
 * Accepts:
 *  - https://github.com/owner/repo
 *  - https://github.com/owner/repo/
 *  - https://github.com/owner/repo.git
 *  - github.com/owner/repo
 *  - owner/repo
 * Returns null if empty or invalid, which cleanly hides the open-source header bar.
 */
export function parseGitHubRepoUrl(raw: string | undefined): GitHubRepoInfo | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let pathPart = trimmed;

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!/(^|\.)github\.com$/i.test(parsed.hostname)) return null;
      pathPart = parsed.pathname;
    } catch {
      return null;
    }
  } else if (/^github\.com\//i.test(trimmed)) {
    pathPart = trimmed.slice('github.com/'.length);
  }

  const segments = pathPart
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter(Boolean);

  if (segments.length < 2) return null;

  const owner = segments[0];
  const repo = segments[1];
  const validSegment = /^[A-Za-z0-9._-]+$/;
  if (!validSegment.test(owner) || !validSegment.test(repo)) return null;

  const repoUrl = `https://github.com/${owner}/${repo}`;
  return {
    owner,
    repo,
    label: `${owner}/${repo}`,
    repoUrl,
    starUrl: repoUrl,
    forkUrl: `${repoUrl}/fork`,
  };
}

export function getConfiguredGitHubRepo(): GitHubRepoInfo | null {
  return parseGitHubRepoUrl(import.meta.env.VITE_GITHUB_REPO_URL);
}
