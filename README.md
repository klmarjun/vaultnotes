# ◆ VaultNotes

An Obsidian-style markdown notes app that runs in your browser, works offline, and **syncs across Mac, Windows (and phone) through your own private GitHub repo**. It's 100% free: the app is hosted on GitHub Pages and your notes live in a GitHub repo as plain `.md` files.

## Features
- Markdown editor with **Edit / Split / Preview** modes
- `[[Wikilinks]]`, `[[Note|alias]]`, click to open or create
- **Backlinks** panel, auto-updating links when you rename a note
- `#tags` (and front-matter `tags:`) with a tag list and tag search
- Folders, drag-and-drop to move notes, right-click menu
- Full-text search, **quick switcher** (Ctrl/Cmd+O)
- Clickable task checkboxes, list auto-continue, Tab indent
- **Daily notes** (`Daily/YYYY-MM-DD.md`)
- **Graph view** (pan, zoom, drag, click to open)
- Dark and light themes
- Installable **PWA** that works offline, with local-first storage (IndexedDB)
- **GitHub sync** with one commit per sync and automatic conflict copies; the vault is compatible with Obsidian

## Setup (about 5 minutes)

### 1. Host the app (free, GitHub Pages)
1. Create a new **public** repo, e.g. `vaultnotes`, and push this folder to it:
   ```bash
   git remote add origin https://github.com/<you>/vaultnotes.git
   git push -u origin main
   ```
2. In the repo, go to **Settings → Pages → Build and deployment**, choose *Deploy from a branch*, then `main` / `(root)`, and click **Save**.
3. After about a minute your app is live at `https://<you>.github.io/vaultnotes/`.

> The app repo contains **no notes and no secrets**, so it's safe to keep it public. (GitHub Pages on a private repo needs a paid plan.)

### 2. Create your vault (where notes are stored)
1. Create a **private** repo, e.g. `my-vault`. It can be empty; the app initializes it.
2. Create a token: **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
   - Repository access: **Only select repositories → `my-vault`**
   - Permissions: **Contents → Read and write**
   - Pick an expiration (you can regenerate it later)

### 3. Connect each device (Mac, Windows, …)
1. Open `https://<you>.github.io/vaultnotes/`.
2. Click **⚙ Settings** and enter your username, `my-vault`, branch `main`, and the token. Click **Test connection**, then **Save**.
3. Install it as an app:
   - **Chrome or Edge** (Mac or Windows): click the install icon in the address bar.
   - **Safari** (macOS Sonoma+): File → Add to Dock.

Use the same repo and token on each device. That is your "profile", and every device sees the same notes.

## How sync works
- Notes are saved instantly to the device, so the app works fully offline.
- Sync runs on open, when the window regains focus, every 60s, about 5s after you edit, and when you press Ctrl/Cmd+S or **⟳ Sync**.
- Each sync **pulls** remote changes and **pushes** local ones as **one git commit**, so you get full version history on GitHub for free.
- **Conflicts:** if the same note was changed on two devices, the remote version is kept and yours is saved next to it as `Note (conflict YYYY-MM-DD HH-MM).md`. Nothing is lost.
- Editing a note on one device and deleting it on another keeps the edit.

You can also clone `my-vault` and open it in Obsidian or VS Code. Changes made there sync too.

## Shortcuts
| Keys | Action |
|---|---|
| Ctrl/Cmd+N | New note |
| Ctrl/Cmd+O (or P) | Quick switcher |
| Ctrl/Cmd+E | Toggle preview |
| Ctrl/Cmd+S | Sync now |
| Ctrl/Cmd+Shift+F | Search |
| Ctrl/Cmd+Shift+G | Graph view |

## Security
- Your token is stored only in this browser's local storage (IndexedDB) and is sent only to `api.github.com`.
- Use a **fine-grained** token limited to the vault repo. If a device is lost, revoke the token on GitHub.
- Rendered markdown is sanitized with DOMPurify.
- Use **Disconnect** in Settings to remove the token from a device.

## Run locally
```bash
python -m http.server 8000
# open http://localhost:8000
```
No build step and no dependencies (marked and DOMPurify load from a CDN and are cached offline).

## Notes / limits
- Only `.md` files are synced. Images in the vault are not displayed yet; link to them with web URLs.
- Empty folders stay on the device they were created on (git doesn't track empty folders).
- After updating the app code, bump `CACHE` in `sw.js` so devices pick up the new version.
