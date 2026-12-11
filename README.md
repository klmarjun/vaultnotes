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
- **In-app dialogs** for every action (no browser popups)

### 👁 Live Preview (like Obsidian)
- **Live** (default): headings, **bold**, *italic*, highlights, links, checkboxes, quotes, callouts, tables, code blocks and embeds are formatted **while you type**. Markdown symbols appear only on the line you're editing
- **Source**: plain Markdown · **Split**: source + reading side by side · **Reading**: formatted view only (Ctrl/Cmd+E)
- Click a `[[link]]` to open it, tick checkboxes directly, click a table to edit it. Ctrl/Cmd+F to find, Ctrl/Cmd+Z to undo
- **Code blocks with syntax colours**: write ```` ```python ````, ```` ```bash ````, ```` ```js ````, ```` ```sql ````, ```` ```powershell ```` … (~100 languages). Each block shows its language and a **Copy** button, in Live and Reading view
- Built on CodeMirror 6 (bundled locally in `vendor/cm`, MIT licence)

### ❓ THM questions & answers
- **❓ Q&A** toolbar button or `/question`: enter the task, question, answer, *why / how* you found it, and an optional hint. Tick **Add another** to enter a whole task's questions in a row
- Shown as **Q&A cards**: the answer is highlighted with a **Copy** button (to paste into TryHackMe), with the reasoning below
- **Q&A panel** (bottom tab): every question in the note with progress (e.g. 6/8 answered); click to jump, click an answer to copy it, **Copy all** for a write-up
- **🙈 Quiz mode** blurs answers and reasons for revision; click to reveal
- **THM Room** template: room info, recon (nmap + ports table), enumeration, exploitation, privilege escalation, flags checklist, questions, lessons learned
- Stored as Obsidian-compatible callouts: `> [!qa] Task 2 · Q1` / `> **Q:** …` / `> **A:** …` / `> **Why:** …`

### ✍️ Formatting
- **Toolbar** above the editor: text style (H1–H4), bold, italic, underline, strikethrough, highlight, code, bulleted, numbered and checklist lists, quote, callout, table, links, divider, code block, clear formatting
- **Type `/`** at the start of a line for a block menu (headings, lists, table, callouts, code, divider, today's date…)
- **Table builder** (columns, rows, titles, alignment), **callouts** (`> [!note]`, `> [!tip]`, `> [!warning]-` collapsible…), `==highlight==`, `<u>underline</u>`, `~~strike~~`, `<sup>`/`<sub>`
- **❓ Guide** button: every format with its Markdown and a live example
- Shortcuts: Ctrl/Cmd+B / I / U, Ctrl/Cmd+Shift+X strike, Ctrl/Cmd+Shift+H highlight, Ctrl/Cmd+Alt+1/2/3 headings, Ctrl/Cmd+Shift+8/7/9 bullets, numbers and checklist, Ctrl/Cmd+K note link, Ctrl/Cmd+Shift+K web link

### ✅ Tasks
- **List** (Overdue / Today / Tomorrow / Next 7 days / Later / No date / Completed), **Board** (drag between To do, In progress, Waiting and Done) and **Calendar** (drag a task to a different day)
- Due date and time, start date, **priority** (Low to Urgent), **assigned to**, project, tags, time estimate, description, **checklist/subtasks**, and a linked note
- **Reminders** (at due time, 5 minutes to 1 week before, or a custom time) as desktop notifications plus in-app popups with *Done / Snooze 10 min / 1 hour / Tomorrow*
- **Repeating tasks** (daily, weekdays, weekly, every 2 weeks, monthly, yearly); completing one schedules the next
- **Quick add** in plain language: `Send report friday 5pm !high @Ravi #work every week`
- Stats bar (overdue, due today, next 7 days, done this week, today's progress) and an overdue badge in the sidebar
- **Export to calendar (.ics)** with alarms for Apple Calendar and Outlook, so you get reminders even when the app is closed
- Tasks sync between devices and are merged per task, so edits on two machines don't conflict

### 📎 Attachments (Obsidian-style)
- Paste screenshots, drag and drop files into the editor or the file tree, or use the 📎 button
- Stored in the vault's `attachments/` folder (configurable) and synced to GitHub (max 25 MB per file)
- Embed with `![[file.png]]` (or `![[file.png|300]]` to set the width): images, PDFs (inline viewer), audio and video. Link with `[[file.docx]]`
- Viewer with download, rename (updates embeds), delete, and "used in" notes
- `![[Another note]]` embeds the content of another note

### ✨ Extras
- **Version history** for each note (🕘): browse every synced version on GitHub, see a diff, and restore with one click
- **Templates** (📋): Meeting Notes, Project, Weekly Review and Daily Note starters in `Templates/`, with `{{title}}`, `{{date}}` and `{{time}}` placeholders
- **Starred notes**, an **Outline** panel (jump to headings), and a **Tasks** panel showing tasks linked to the current note
- Editor shortcuts: Ctrl/Cmd+B bold, Ctrl/Cmd+I italic, Ctrl/Cmd+K wikilink, Ctrl/Cmd+Enter toggle checkbox

### 🏢 Office workspace (optional, off by default)
Turn it on in **⚙ Settings → Workspaces → Office**. Only people who opt in see it.
- **Calendar for Teams and Outlook meetings**: Agenda, Week and Month views, a "Next meeting in 12 min" banner with **Join**, and busy and free time per day
- **Customise**: choose your working days and hours, hide non-working days (they still show if they have a meeting), hide clear days with no meetings, and highlight work days. Optionally show your tasks, Free, declined or cancelled events. Preferences sync across devices
- **Meeting pop-up reminders** with Join, plus one-click **meeting notes** (into `Meetings/`, using your Meeting Notes template) and **follow-up tasks**
- **Email quick access**: search all your email, with presets for Recent, Unread, Flagged, Important, With attachments and Pinned, plus saved searches. Each email shows **key facts** pulled out on your device: a short summary, what's asked of you, deadlines, dates, times, amounts, PO, ticket and reference numbers, codes, phone numbers, meeting links and attachments. Click a fact to copy it. **Pin** emails to keep them available offline
- **Two ways to connect**:
  1. **Microsoft sign-in** (automatic sync; needs an app registration, which your IT may need to approve). Setup steps and a ready-to-send **Request for IT** are built in (Office → Connect).
  2. **Import an `.ics` file** exported from Outlook (works without IT; import again to update).
- **Privacy**: email content, meeting details and join links stay **on the device**. Only meeting **titles and times** and your calendar preferences sync to your private vault (`.vaultnotes/office-calendar.json`).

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
| Alt/Option+T | Open or close Tasks |
| Alt/Option+N | New task (linked to the open note) |
| Alt/Option+D | Today's daily note |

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
- Reminders appear while VaultNotes is open (in a tab or as an installed app). For alerts when it's closed, use **Export to calendar**.
- Starred notes are per device. Notes, attachments and tasks sync.
- Hidden folders (such as `.obsidian/`) are not synced.
- Empty folders stay on the device they were created on (git doesn't track empty folders).
- After updating the app code, bump `CACHE` in `sw.js`. Open apps show an "update available" message.
