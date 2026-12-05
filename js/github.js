// Minimal GitHub REST client for using a repo as a notes vault.
// Uses the Git Data API so each sync becomes ONE atomic commit.

const API = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// git blob sha1 of a text: sha1("blob <len>\0<bytes>") — lets us compare
// local content with remote files without downloading them.
export async function gitBlobSha(text) {
  const body = enc.encode(text);
  const header = enc.encode(`blob ${body.length}\0`);
  const buf = new Uint8Array(header.length + body.length);
  buf.set(header); buf.set(body, header.length);
  const hash = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function b64ToText(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return dec.decode(bytes);
}

function textToB64(text) {
  const bytes = enc.encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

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

  // changes: [{ path, content }] to write, [{ path, delete: true }] to remove.
  // Returns new head sha. Throws GitHubError(422) if branch moved (retry sync).
  async commit(parentSha, baseTreeSha, changes, message) {
    const tree = changes.map(c => c.delete
      ? { path: c.path, mode: '100644', type: 'blob', sha: null }
      : { path: c.path, mode: '100644', type: 'blob', content: c.content });
    const newTree = await this.req('POST', '/git/trees', { base_tree: baseTreeSha, tree });
    const commit = await this.req('POST', '/git/commits', { message, tree: newTree.sha, parents: [parentSha] });
    await this.req('PATCH', `/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha: commit.sha, force: false });
    return commit.sha;
  }
}
