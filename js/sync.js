// Two-way sync between IndexedDB and a GitHub repo.
// Every sync = pull remote changes + push local changes in ONE commit.
// Syncs: notes (.md, text), attachments (any other file, binary),
// and the task database (.vaultnotes/tasks.json, merged per task).
import { db } from './db.js';
import { GitHub, GitHubError, gitBlobSha } from './github.js';
import { taskStore, TASKS_PATH } from './tasks.js';

const isNote = p => p.toLowerCase().endsWith('.md');
// Skip hidden paths (.obsidian/, .git*, .vaultnotes/ handled separately)
const syncable = p => !p.split('/').some(seg => seg.startsWith('.'));
const normalize = t => t.replace(/\r\n/g, '\n');
export const MAX_FILE_MB = 25;

// JSON "data stores" synced alongside notes. Each: { path, syncState(), mergeRemote(text, sha), markSynced(sha, text) }
taskStore.path = TASKS_PATH;
const DATA_STORES = [taskStore];
export function registerDataStore(store) { if (!DATA_STORES.includes(store)) DATA_STORES.push(store); }

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
  pdf: 'application/pdf', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime',
  txt: 'text/plain', csv: 'text/csv', json: 'application/json', zip: 'application/zip',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export const mimeOf = p => MIME[p.split('.').pop().toLowerCase()] || 'application/octet-stream';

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
  const dot = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  return dot > slash ? `${path.slice(0, dot)} (conflict ${stamp})${path.slice(dot)}` : `${path} (conflict ${stamp})`;
}

const localSha = async rec => (rec.kind === 'file' ? gitBlobSha((await db.getBytes(rec.path)) || new ArrayBuffer(0)) : gitBlobSha(rec.content));

export class Syncer {
  constructor(onStatus) {
    this.onStatus = onStatus || (() => {});
    this.running = null;
    this.gh = null;
  }

  async config() {
    const s = await db.getMeta('settings', {});
    return s.owner && s.repo && s.token ? s : null;
  }

  async client() {
    const cfg = await this.config();
    return cfg ? new GitHub(cfg) : null;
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
      let storesDirty = false;
      for (const store of DATA_STORES) if ((await store.syncState()).dirty) storesDirty = true;
      const anyDirty = locals.some(n => n.dirty) || storesDirty;
      const lastHead = await db.getMeta('lastHead');
      if (head === lastHead && !anyDirty) {
        this.onStatus('ok', `Synced ${new Date().toLocaleTimeString()}`);
        return { changed: false };
      }

      const { files, treeSha } = await gh.listFiles(head);
      const remote = new Map([...files].filter(([p]) => syncable(p)));
      const localMap = new Map(locals.map(n => [n.path, n]));
      const allPaths = new Set([...remote.keys(), ...localMap.keys()]);

      const toPull = [];    // [path, sha]
      const toPush = [];    // records (or {path, delete})
      const toPurge = [];   // local records to delete outright
      const conflicts = []; // [record, remoteSha]

      for (const path of allPaths) {
        const L = localMap.get(path);
        const R = remote.get(path);
        if (L && R) {
          if (!L.dirty) {
            if (L.sha !== R) toPull.push([path, R]);
          } else if (L.deleted) {
            if (L.sha === R) toPush.push({ path, delete: true, kind: L.kind });
            else toPull.push([path, R]); // edited remotely: edit wins over delete
          } else if (L.sha === R) {
            toPush.push(L);
          } else if ((await localSha(L)) === R) {
            await db.putNote({ ...L, sha: R, dirty: false });
          } else {
            conflicts.push([L, R]);
          }
        } else if (L && !R) {
          if (L.deleted) toPurge.push(L);
          else if (L.sha && !L.dirty) toPurge.push(L); // deleted remotely
          else toPush.push(L); // new local, or edited locally after remote delete
        } else if (!L && R) {
          toPull.push([path, R]);
        }
      }

      // ---- Pull ----
      let pulled = 0;
      await pool(toPull, 6, async ([path, sha]) => {
        const current = await db.getNote(path);
        const before = localMap.get(path);
        // User edited this while we were syncing: leave it for next sync (→ conflict handling).
        if (current && current.dirty && current.updatedAt !== before?.updatedAt) return;
        if (isNote(path)) {
          const content = normalize(await gh.readBlob(sha));
          await db.putNote({ path, content, sha, updatedAt: Date.now(), dirty: false, deleted: false });
        } else {
          const bytes = await gh.readBlobBytes(sha);
          await db.putBytes(path, bytes);
          await db.putNote({ path, kind: 'file', size: bytes.byteLength, mime: mimeOf(path), sha, updatedAt: Date.now(), dirty: false, deleted: false });
        }
        pulled++;
      });

      // ---- Conflicts: keep remote at original path, save local copy beside it ----
      for (const [L, R] of conflicts) {
        const cp = conflictPath(L.path);
        if (L.kind === 'file') {
          const mine = await db.getBytes(L.path);
          const theirs = await gh.readBlobBytes(R);
          await db.putBytes(cp, mine);
          await db.putBytes(L.path, theirs);
          const copy = { ...L, path: cp, sha: null, dirty: true, updatedAt: Date.now() };
          await db.putNote(copy);
          await db.putNote({ ...L, size: theirs.byteLength, sha: R, dirty: false, updatedAt: Date.now() });
          toPush.push(copy);
        } else {
          const remoteContent = normalize(await gh.readBlob(R));
          const copy = { path: cp, content: L.content, sha: null, updatedAt: Date.now(), dirty: true, deleted: false };
          await db.putNote(copy);
          await db.putNote({ path: L.path, content: remoteContent, sha: R, updatedAt: Date.now(), dirty: false, deleted: false });
          toPush.push(copy);
        }
      }

      for (const rec of toPurge) {
        await db.deleteNoteRecord(rec.path);
        if (rec.kind === 'file') await db.deleteBytes(rec.path);
      }

      // ---- Data stores (tasks, office calendar…): merged per item ----
      let tasksChanged = false;
      const changedStores = [];
      const storePushes = []; // [store, text]
      for (const store of DATA_STORES) {
        const st = await store.syncState();
        const remoteSha = files.get(store.path);
        if (remoteSha && remoteSha !== st.sha) {
          if (await store.mergeRemote(await gh.readBlob(remoteSha), remoteSha)) {
            changedStores.push(store.path);
            if (store === taskStore) tasksChanged = true;
          }
        }
        const now = await store.syncState();
        if (now.dirty) storePushes.push([store, now.text]);
      }

      // ---- Push (one commit) ----
      let newHead = head;
      const changes = [];
      const pushedShas = new Map();
      for (const n of toPush) {
        if (n.delete) { changes.push({ path: n.path, delete: true }); continue; }
        if (n.kind === 'file') {
          const bytes = await db.getBytes(n.path);
          if (!bytes) continue;
          const sha = await gh.createBlob(bytes);
          pushedShas.set(n.path, sha);
          changes.push({ path: n.path, sha });
        } else {
          changes.push({ path: n.path, content: n.content });
        }
      }
      for (const [store, text] of storePushes) changes.push({ path: store.path, content: text });

      if (changes.length) {
        const msg = `Sync from ${navigator.userAgentData?.platform || navigator.platform || 'device'}: ${changes.length} change(s)`;
        newHead = await gh.commit(head, treeSha, changes, msg);

        for (const n of toPush) {
          if (n.delete) {
            await db.deleteNoteRecord(n.path);
            if (n.kind === 'file') await db.deleteBytes(n.path);
            continue;
          }
          const current = await db.getNote(n.path);
          if (!current) continue;
          const sha = n.kind === 'file' ? pushedShas.get(n.path) : await gitBlobSha(n.content);
          if (!sha) continue;
          // If the user changed it during the sync, keep it dirty.
          const stillSame = current.updatedAt === n.updatedAt && !current.deleted;
          await db.putNote({ ...current, sha, dirty: !stillSame });
        }
        for (const [store, text] of storePushes) await store.markSynced(await gitBlobSha(text), text);
      }

      await db.setMeta('lastHead', newHead);
      const parts = [];
      if (pulled) parts.push(`↓${pulled}`);
      if (changes.length) parts.push(`↑${changes.length}`);
      if (conflicts.length) parts.push(`⚠${conflicts.length} conflict`);
      this.onStatus('ok', `Synced ${new Date().toLocaleTimeString()} ${parts.join(' ')}`);
      return { changed: pulled > 0 || toPurge.length > 0 || conflicts.length > 0, tasksChanged, changedStores, conflicts: conflicts.length };
    } catch (e) {
      // Branch moved under us (another device pushed) — retry.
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
