// Minimal GitHub REST client for using a repo as a notes vault.
// Uses the Git Data API so each sync becomes ONE atomic commit.

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// git blob sha1: sha1("blob <len>\0<bytes>") — lets us compare local
// content with remote files without downloading them. Accepts text or bytes.
export async function gitBlobSha(data) {
  const body = typeof data === 'string' ? enc.encode(data) : new Uint8Array(data);
  const header = enc.encode(`blob ${body.length}\0`);
  const buf = new Uint8Array(header.length + body.length);
  buf.set(header); buf.set(body, header.length);
  const hash = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const b64ToBytes = b64 => {
  const bin = atob(b64.replace(/\s/g, ''));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
};
const b64ToText = b64 => dec.decode(b64ToBytes(b64));

export function bytesToB64(bytes) {
  bytes = new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const textToB64 = text => bytesToB64(enc.encode(text));
const encPath = p => p.split('/').map(encodeURIComponent).join('/');

export class GitHub {
  constructor({ owner, repo, branch, token }) {
    this.owner = owner;
    this.repo = repo;
    this.branch = branch || 'main';
    this.token = token;
  }

  async req(method, url, body) {
    const res = await fetch(`${API}/repos/${this.owner}/${this.repo}${url}`, {
      method,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).message || msg; } catch { /* ignore */ }
      throw new GitHubError(res.status, `GitHub ${res.status}: ${msg}`);
    }
    return res.status === 204 ? null : res.json();
  }

  repoInfo() { return this.req('GET', ''); }

  // Returns head commit sha, or null if the repo/branch is empty.
  async headSha() {
    try {
      const ref = await this.req('GET', `/git/ref/heads/${encodeURIComponent(this.branch)}`);
      return ref.object.sha;
    } catch (e) {
      if (e.status === 404 || e.status === 409) return null;
      throw e;
    }
  }

  // Create the first commit in an empty repo.
  async initRepo() {
    await this.req('PUT', `/contents/README.md`, {
      message: 'Initialize vault',
      content: textToB64('# My Vault\n\nNotes synced by VaultNotes.\n'),
      branch: this.branch,
    });
  }

  // Map of path -> blob sha for every file in the commit.
  async listFiles(commitSha) {
    const commit = await this.req('GET', `/git/commits/${commitSha}`);
    const tree = await this.req('GET', `/git/trees/${commit.tree.sha}?recursive=1`);
    if (tree.truncated) console.warn('Tree truncated: vault very large');
    const files = new Map();
    for (const e of tree.tree) if (e.type === 'blob') files.set(e.path, e.sha);
    return { files, treeSha: commit.tree.sha };
  }

  async readBlob(sha) {
    const blob = await this.req('GET', `/git/blobs/${sha}`);
    return b64ToText(blob.content);
  }

  async readBlobBytes(sha) {
    const blob = await this.req('GET', `/git/blobs/${sha}`);
    return b64ToBytes(blob.content).buffer;
  }

  // Upload binary content as a blob; returns its sha.
  async createBlob(bytes) {
    const r = await this.req('POST', '/git/blobs', { content: bytesToB64(bytes), encoding: 'base64' });
    return r.sha;
  }

  // Commit history of one file (newest first).
  async fileHistory(path, perPage = 30) {
    const list = await this.req('GET', `/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(this.branch)}&per_page=${perPage}`);
    return list.map(c => ({ sha: c.sha, message: c.commit.message, date: c.commit.author?.date, author: c.commit.author?.name }));
  }

  // File text at a given commit (null if it didn't exist there).
  async fileAt(path, ref) {
    try {
      const r = await this.req('GET', `/contents/${encPath(path)}?ref=${ref}`);
      return b64ToText(r.content);
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  // changes: [{ path, content }] text, [{ path, sha }] pre-uploaded blob, [{ path, delete: true }] remove.
  // Returns new head sha. Throws GitHubError(422) if branch moved (retry sync).
  async commit(parentSha, baseTreeSha, changes, message) {
    const tree = changes.map(c => c.delete
      ? { path: c.path, mode: '100644', type: 'blob', sha: null }
      : c.sha ? { path: c.path, mode: '100644', type: 'blob', sha: c.sha }
        : { path: c.path, mode: '100644', type: 'blob', content: c.content });
    const newTree = await this.req('POST', '/git/trees', { base_tree: baseTreeSha, tree });
    const commit = await this.req('POST', '/git/commits', { message, tree: newTree.sha, parents: [parentSha] });
    await this.req('PATCH', `/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha: commit.sha, force: false });
    return commit.sha;
  }
}
