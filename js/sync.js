// Two-way sync between IndexedDB and a GitHub repo.
// Every sync = pull remote changes + push local changes in one commit.
import { db } from './db.js';
import { GitHub, GitHubError, gitBlobSha } from './github.js';

const isNote = p => p.toLowerCase().endsWith('.md');
const normalize = t => t.replace(/\r\n/g, '\n');

async function pool(items, limit, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(workers);
}

function conflictPath(path) {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
  return path.replace(/\.md$/i, ` (conflict ${stamp}).md`);
}

export class Syncer {
  constructor(onStatus) {
    this.onStatus = onStatus || (() => {});
    this.running = null;
  }

  async config() {
    const s = await db.getMeta('settings', {});
    return s.owner && s.repo && s.token ? s : null;
  }

  // Coalesce concurrent calls.
  sync() {
    if (!this.running) this.running = this._sync().finally(() => { this.running = null; });
    return this.running;
  }

  async _sync(attempt = 0) {
    const cfg = await this.config();
    if (!cfg) { this.onStatus('local', 'Local only — set up sync in Settings'); return { changed: false }; }
    if (!navigator.onLine) { this.onStatus('err', 'Offline — changes saved locally'); return { changed: false }; }

    const gh = new GitHub(cfg);
    this.onStatus('busy', 'Syncing…');
    try {
      let head = await gh.headSha();
      if (!head) { await gh.initRepo(); head = await gh.headSha(); }

      const locals = await db.allNotes(true);
      const anyDirty = locals.some(n => n.dirty);
      const lastHead = await db.getMeta('lastHead');
      if (head === lastHead && !anyDirty) {
        this.onStatus('ok', `Synced ${new Date().toLocaleTimeString()}`);
        return { changed: false };
      }

      const { files, treeSha } = await gh.listFiles(head);
      const remote = new Map([...files].filter(([p]) => isNote(p)));
      const localMap = new Map(locals.map(n => [n.path, n]));
      const allPaths = new Set([...remote.keys(), ...localMap.keys()]);

      const toPull = [];   // [path, sha]
      const toPush = [];   // note records (or {path, delete})
      const toPurge = [];  // local records to delete outright
      const conflicts = []; // [note, remoteSha]

      for (const path of allPaths) {
        const L = localMap.get(path);
        const R = remote.get(path);
        if (L && R) {
          if (!L.dirty) {
            if (L.sha !== R) toPull.push([path, R]);
          } else if (L.deleted) {
            if (L.sha === R) toPush.push({ path, delete: true, record: L });
            else toPull.push([path, R]); // edited remotely: edit wins over delete
          } else if (L.sha === R) {
            toPush.push(L);
          } else {
            const localSha = await gitBlobSha(L.content);
            if (localSha === R) await db.putNote({ ...L, sha: R, dirty: false });
            else conflicts.push([L, R]);
          }
        } else if (L && !R) {
          if (L.deleted) toPurge.push(path);
          else if (L.sha && !L.dirty) toPurge.push(path); // deleted remotely
          else toPush.push(L); // new local, or edited locally after remote delete
        } else if (!L && R) {
          toPull.push([path, R]);
        }
      }

      // Pull
      let pulled = 0;
      await pool(toPull, 6, async ([path, sha]) => {
        const content = normalize(await gh.readBlob(sha));
        const current = await db.getNote(path);
        const before = localMap.get(path);
        // User edited this note while we were syncing: leave it for next sync (→ conflict handling).
        if (current && current.dirty && current.updatedAt !== before?.updatedAt) return;
        await db.putNote({ path, content, sha, updatedAt: Date.now(), dirty: false, deleted: false });
        pulled++;
      });

      // Conflicts: keep remote at original path, save local copy beside it.
      for (const [L, R] of conflicts) {
        const remoteContent = normalize(await gh.readBlob(R));
        const copy = { path: conflictPath(L.path), content: L.content, sha: null, updatedAt: Date.now(), dirty: true, deleted: false };
        await db.putNote(copy);
        await db.putNote({ path: L.path, content: remoteContent, sha: R, updatedAt: Date.now(), dirty: false, deleted: false });
        toPush.push(copy);
      }

      for (const p of toPurge) await db.deleteNoteRecord(p);

      // Push (one commit)
      let newHead = head;
      if (toPush.length) {
        const changes = toPush.map(n => (n.delete ? { path: n.path, delete: true } : { path: n.path, content: n.content }));
        const msg = `Sync from ${navigator.platform || 'device'}: ${toPush.length} change(s)`;
        newHead = await gh.commit(head, treeSha, changes, msg);

        for (const n of toPush) {
          if (n.delete) { await db.deleteNoteRecord(n.path); continue; }
          const sha = await gitBlobSha(n.content);
          const current = await db.getNote(n.path);
          if (!current) continue;
          // If the user typed during the sync, keep it dirty.
          const stillSame = current.updatedAt === n.updatedAt && !current.deleted;
          await db.putNote({ ...current, sha, dirty: !stillSame });
        }
      }

      await db.setMeta('lastHead', newHead);
      const parts = [];
      if (pulled) parts.push(`↓${pulled}`);
      if (toPush.length) parts.push(`↑${toPush.length}`);
      if (conflicts.length) parts.push(`⚠${conflicts.length} conflict`);
      this.onStatus('ok', `Synced ${new Date().toLocaleTimeString()} ${parts.join(' ')}`);
      return { changed: pulled > 0 || toPurge.length > 0 || conflicts.length > 0, conflicts: conflicts.length };
    } catch (e) {
      // Branch moved under us (another device pushed) — retry once.
      if (e instanceof GitHubError && (e.status === 422 || e.status === 409) && attempt < 2) {
        return this._sync(attempt + 1);
      }
      console.error(e);
      const msg = e instanceof GitHubError && e.status === 401 ? 'Bad token — check Settings' : e.message;
      this.onStatus('err', `Sync failed: ${msg}`);
      return { changed: false, error: e };
    }
  }

  async test(cfg) {
    const gh = new GitHub(cfg);
    const info = await gh.repoInfo();
    if (!info.permissions?.push) throw new Error('Token has no write access to this repo');
    return `Connected to ${info.full_name}${info.private ? ' (private)' : ' (⚠ PUBLIC repo!)'}`;
  }
}
