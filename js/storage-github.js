// Storage adapter for GitHub. Everything the app stores remotely goes through this interface:
//
//   repoInfo()                         -> { defaultBranch, sizeKB, isPrivate }
//   readFile(path)                     -> { text, version } or null if missing
//   writeFile(path, text, version, msg)-> { version }   (version null = create; mismatch throws kind 'conflict')
//   deleteFile(path, version, msg)
//   listDir(path)                      -> [{ name, path, version, size }]
//   compactHistory(msg)                -> { before, after }  (replaces history with one commit of the current files)
//   forcePushBlocked()                 -> true / false / null (unknown)
//
// To move to another host (GitLab, Codeberg, a self-hosted server), write another module with the same
// methods and point createStorage() in sync.js at it. Nothing else in the app talks to GitHub.

import { bytesToB64, b64ToBytes, utf8, fromUtf8 } from './util.js';

// Pinned REST API version. GitHub supports a version for at least 24 months after its successor is released;
// 2022-11-28 is supported until 10-03-2028. Update this (and check GitHub's breaking-changes list) before then.
export const API_VERSION = '2022-11-28';

export class StorageError extends Error {
  constructor(message, kind, status) { super(message); this.kind = kind; this.status = status; }
}

export function createGitHubStorage({ owner, repo, token, fetchImpl, apiBase = 'https://api.github.com' }) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const base = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const enc = p => p.split('/').map(encodeURIComponent).join('/');
  let infoCache = null;

  async function api(method, path, body, opts = {}) {
    let res;
    try {
      res = await doFetch(base + path, {
        method, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: Object.assign({ Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': API_VERSION },
          body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (e) { throw new StorageError('Can\u2019t reach GitHub. Check your connection.', 'network', 0); }
    if (opts.allow404 && res.status === 404) return null;
    if (res.ok) return res.status === 204 ? {} : res.json();
    let msg = '';
    try { const j = await res.json(); msg = (j && j.message) || ''; } catch (e) { /* no body */ }
    const s = res.status;
    if (s === 401) throw new StorageError('GitHub rejected the access token. It may have expired or been revoked.', 'auth', s);
    if ((s === 403 || s === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(msg)))
      throw new StorageError('GitHub\u2019s rate limit was reached. Try again in a few minutes.', 'ratelimit', s);
    if (/workflow/i.test(msg)) throw new StorageError('GitHub refused because this involves workflow files.', 'workflow', s);
    if (s === 409 || (s === 422 && /sha/i.test(msg))) throw new StorageError('The file changed on GitHub since it was last read.', 'conflict', s);
    if ((s === 422 || s === 403) && /(force|protect|rule|non.fast.forward|cannot update)/i.test(msg))
      throw new StorageError('GitHub refused because the branch is protected.', 'protected', s);
    if (s === 404) throw new StorageError(`Not found on GitHub (${owner}/${repo}). Check the repository name and that the token can access it.`, 'notfound', s);
    if (s === 403) throw new StorageError('The access token doesn\u2019t have permission for this. It needs Contents: read and write on this repository.', 'forbidden', s);
    throw new StorageError(`GitHub returned an error (${s}).`, 'other', s);
  }

  async function repoInfo(fresh) {
    if (infoCache && !fresh) return infoCache;
    const j = await api('GET', '');
    infoCache = { defaultBranch: j.default_branch || 'main', sizeKB: j.size || 0, isPrivate: !!j.private };
    return infoCache;
  }

  async function readFile(path) {
    const j = await api('GET', `/contents/${enc(path)}`, null, { allow404: true });
    if (!j) return null;
    if (Array.isArray(j) || j.type !== 'file') throw new StorageError(`${path} is not a file.`, 'other', 0);
    let b64 = j.content;
    if (!b64 && j.size > 0) { const blob = await api('GET', `/git/blobs/${j.sha}`); b64 = blob.content; } // files over 1 MB
    return { text: fromUtf8(b64ToBytes(b64 || '')), version: j.sha };
  }

  async function writeFile(path, text, version, message) {
    const body = { message: message || `Update ${path}`, content: bytesToB64(utf8(text)) };
    if (version) body.sha = version;
    const j = await api('PUT', `/contents/${enc(path)}`, body);
    return { version: j.content.sha };
  }

  async function deleteFile(path, version, message) {
    try { await api('DELETE', `/contents/${enc(path)}`, { message: message || `Delete ${path}`, sha: version }); }
    catch (e) { if (e.kind === 'notfound') return; throw e; }
  }

  async function listDir(path) {
    const j = await api('GET', `/contents/${enc(path)}`, null, { allow404: true });
    if (!j) return [];
    if (!Array.isArray(j)) return [];
    return j.filter(x => x.type === 'file').map(x => ({ name: x.name, path: x.path, version: x.sha, size: x.size }));
  }

  async function headCommit(branch) {
    const ref = await api('GET', `/git/ref/heads/${enc(branch)}`, null, { allow404: true });
    return ref && ref.object ? ref.object.sha : null; // null: the repository is still empty
  }

  async function compactHistory(message) {
    const { defaultBranch } = await repoInfo(true);
    const before = await headCommit(defaultBranch);
    if (!before) return { before: null, after: null }; // nothing to compact
    const commit = await api('GET', `/git/commits/${before}`);
    const created = await api('POST', '/git/commits', { message: message || 'Compact history', tree: commit.tree.sha, parents: [] });
    // If anything was pushed while we prepared, stop rather than overwrite it.
    if (await headCommit(defaultBranch) !== before) throw new StorageError('Something changed in the repository during compaction. Nothing was rewritten; try again.', 'conflict', 0);
    await api('PATCH', `/git/refs/heads/${enc(defaultBranch)}`, { sha: created.sha, force: true });
    return { before, after: created.sha };
  }

  /** Whether a ruleset blocks force pushes on the default branch. null if GitHub won't say. */
  async function forcePushBlocked() {
    try {
      const { defaultBranch } = await repoInfo();
      const rules = await api('GET', `/rules/branches/${enc(defaultBranch)}`);
      return Array.isArray(rules) && rules.some(r => r.type === 'non_fast_forward');
    } catch (e) { if (e.kind === 'network') throw e; return null; }
  }

  return { kind: 'github', label: `${owner}/${repo}`, repoInfo, readFile, writeFile, deleteFile, listDir, compactHistory, forcePushBlocked };
}
