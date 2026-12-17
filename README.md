# Zuhanden

*Zuhanden*: Heidegger's "ready-to-hand" (*Being and Time*, 1927), equipment that withdraws from attention while it's in use.

A private task list that you host yourself. It runs in your browser, encrypts everything on your device, and stores it in your own private GitHub repositories. It has no AI features and talks to no service except GitHub.

- **Quick add on any device.** The app opens on a single "Add a task" box. Adding never needs your passphrase.
- **Full app where you choose.** Categories and projects created as you type, priorities, due dates, recurring tasks, subtasks, notes, links, an archive, search, filters and sorting.
- **Encrypted end to end.** Neither GitHub nor anyone else can read your tasks without your passphrase.
- **Daily backups** that run on GitHub's servers, kept for as many days as you choose.

This guide assumes Windows, but nothing in it is Windows-specific except where noted.

---

## Contents

1. [How it fits together](#how-it-fits-together)
2. [Setting up](#setting-up)
3. [Everyday use](#everyday-use)
4. [Backups and restoring](#backups-and-restoring)
5. [Compacting the history](#compacting-the-history)
6. [Changing your passphrase](#changing-your-passphrase)
7. [If you lose a device](#if-you-lose-a-device)
8. [Updating the app](#updating-the-app)
9. [Tests](#tests)
10. [Limits and known gaps](#limits-and-known-gaps)

Also in `docs/`: `FORMAT.md` (data model and file formats) and `THREAT-MODEL.md` (what is and isn't protected).

---

## How it fits together

You create three repositories on GitHub:

| Repository | Visibility | Holds |
|---|---|---|
| `zuhanden` | **Public** | The app's code only, published as a web page with GitHub Pages. Never any task data. |
| `zuhanden-data` | **Private** | One encrypted file with all your tasks (`tasks.enc.json`), the `backups/` folder and the daily backup job. |
| `zuhanden-inbox` | **Private** | Quick-add items in transit. Each is a small encrypted file, collected and deleted when the full app next opens. |

Each device has an access level:

- **Full access** (your home PC, your laptop): can add tasks and, with your passphrase, open the full app.
- **Quick add only** (your phone, a work computer): can add tasks but can never read them. It holds only the inbox token and a key that can lock but not unlock.

---

## Setting up

Allow about 30 minutes. You'll need a GitHub account (the free plan is fine) and a password manager for your passphrase and tokens.

### 1. Create the three repositories

On github.com, select **+** (top right) → **New repository**, three times:

1. **`zuhanden`**: choose **Public**. Leave "Add a README" unticked.
2. **`zuhanden-data`**: choose **Private**. Leave "Add a README" unticked.
3. **`zuhanden-inbox`**: choose **Private**. **Tick "Add a README file"** so the repository isn't empty.

The app refuses to use a data or inbox repository that is public.

### 2. Publish the app

1. Open `zuhanden` on GitHub. Select **Add file → Upload files**.
2. In File Explorer, open the `zuhanden` folder from this package, select **everything inside it** (`index.html`, `app.css`, `sw.js`, `manifest.webmanifest`, `README.md`, and the folders `js`, `icons`, `docs`, `tests`) and drag it into the browser. Select **Commit changes**.
3. Go to **Settings → Pages**. Under "Build and deployment", set **Source** to "Deploy from a branch", **Branch** to `main` and the folder to `/ (root)`. Select **Save**.
4. After a minute or two the page shows your app's address, usually `https://YOUR-USERNAME.github.io/zuhanden/`. Keep it handy.

### 3. Prepare the data repository

1. Open `zuhanden-data` on GitHub. If it shows "Quick setup", select **uploading an existing file**.
2. From the `zuhanden-data-files` folder in this package, drag in **both** the `.github` folder and `backup-config.json`. Select **Commit changes**. (If you can't see `.github` in File Explorer, turn on **View → Show → Hidden items**.)
3. Open the **Actions** tab. If GitHub asks, allow workflows to run. Select **Daily backup → Run workflow → Run workflow**. It will finish quickly and report that there's no data yet. That's expected; from tomorrow it backs up every day at about 03:17 UTC.

**Optional: protect the history.** A ruleset can stop anyone (including someone with a stolen token) from erasing the repository's history and backups. On a **private** repository this needs a paid GitHub plan (GitHub Pro or above). If you have one: **Settings → Rules → Rulesets → New ruleset → New branch ruleset**. Name it "Protect history", set **Enforcement status** to **Active**, under **Target branches** choose **Add target → Include default branch**, and make sure **Restrict deletions** and **Block force pushes** are ticked (they are by default). Leave everything else unticked and select **Create**. Later, in the app, use **Settings → History → Check protection**.

Without a paid plan, keep an encrypted copy on your PC as well (see [Backups](#backups-and-restoring)).

### 4. Create two access tokens

The app uses one token per private repository, each allowed to do as little as possible.

1. On GitHub, select your profile picture → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. First token:
   - **Token name:** `Zuhanden data`
   - **Expiration:** I suggest 1 year (custom date). "No expiration" is possible for personal accounts but riskier.
   - **Repository access:** **Only select repositories** → `zuhanden-data`
   - **Permissions → Repository permissions → Contents:** **Read and write**. (GitHub adds "Metadata: Read-only" automatically. Add nothing else.)
   - Select **Generate token** and copy it into your password manager straight away. GitHub shows it only once.
3. Second token, the same way: name `Zuhanden inbox`, repository `zuhanden-inbox`, Contents: Read and write.

When a token expires, the app shows "GitHub rejected the access token". Make a new one the same way and use **Settings → Connection and sync → Update a token**.

### 5. First run on your home PC

1. Open your app's address in Edge or Chrome.
2. Choose **Set up for the first time** and fill in your GitHub username, the two repository names, the two tokens and a passphrase.
3. **Your passphrase** is the only key to your tasks. Use at least four random words (14+ characters), store it in your password manager, and don't reuse it anywhere. **If you forget it, nobody can recover your tasks.**
4. "Remember my passphrase on this device" is reasonable on a PC only you use. On shared machines, leave it off.
5. Install it as an app (optional): in Edge, **⋯ → Apps → Install this site as an app**; in Chrome, the install icon at the right of the address bar.

### 6. Add your phone (quick add only)

1. On the PC: **Settings → Devices and quick add → Add a device → Quick add only → Show setup code**.
2. Point your phone's camera at the code and open the link. The app opens and asks you to confirm. Select **Set up quick add**.
3. Add it to your home screen: in Chrome on Android, **⋮ → Add to home screen** (or **Install app**).
4. Close the setup code on the PC. Don't screenshot or send it: it contains the inbox token.

### 7. Add your laptop (full access)

A full-access device doesn't need a setup code, because everything it needs is in your password manager.

1. On the laptop, open your app's address and choose **Connect this device → Enter the details yourself**.
2. Fill in your GitHub username, the two repository names, the two tokens and your passphrase.
3. Leave "Remember my passphrase" off if the laptop travels.

(You can also use **Add a device → Full access** on the PC and scan the code, for example with the Windows Camera app's barcode mode, if your laptop has a camera.)

---

## Everyday use

### Quick add

Type a task and press Enter. Optional shortcuts anywhere in the line:

| Type | Means | Example |
|---|---|---|
| `#word` | Category | `#Editorial` |
| `+word` | Project (underscores become spaces) | `+Book_manuscript` |
| `!level` | Priority: `low`, `med`, `high`, `urgent` (or `1`–`4`) | `!high` |
| `^when` | Due: `today`, `tom`, a weekday (`fri`), `nextweek`, `+3d`, `+2w`, `24-12`, `24-12-2027` | `^fri` |

Unknown categories and projects are created as you type them. Tasks added on a quick-add device (or while locked) arrive with a "From quick add" label, which disappears the first time you edit the task. Typos in names are easy to spot there and fix in **Settings → Projects and categories** (renaming to an existing name merges them).

### The full app

- **Open full app** asks for your passphrase (unless this device remembers it), syncs, and collects anything waiting in the inbox.
- The **arrows icon** at the top returns to the quick-add view while staying unlocked. The **lock icon** uploads anything waiting, clears your tasks from memory and returns to quick add.
- Keyboard: `n` new task, `/` search, `j`/`k` next/previous, `x` complete, `e` edit title, `Esc` close, `?` help.

### When things upload

Every change is saved on the device, encrypted, straight away. Uploads to GitHub happen at most every 5 minutes (adjustable in Settings), and immediately when you lock, press the sync status, or leave the app.

**On a laptop, lock before you close the lid.** Uploading when you leave is best effort, and a sleeping laptop may cut it off. Nothing is lost (it uploads next time you open the app on that laptop), but your PC won't see those changes until then. The status at the top always tells you:

- *Synced 2 min ago*: everything is on GitHub.
- *Saved on this device · changes not yet uploaded*: waiting for the next upload.
- *Offline*: saved here; uploads when you're back.
- *Sync problem*: select it for details.

---

## Backups and restoring

- **Daily, automatically.** The job in `zuhanden-data` copies the encrypted file to `backups/YYYY-MM-DD.enc.json` once a day (skipping days with no changes) and deletes backups older than your retention period. Set the period in **Settings → Backups** (1–365 days; default 30). It runs on GitHub's servers whether or not any device is on, and never sees your passphrase.
- **If the job stops running**, the app notices when no backup has been made for 36 hours, makes one itself and tells you. Check the **Actions** tab in `zuhanden-data` for a failed run.
- **Other backups** are made by **Back up now**, before every restore or import, and before compacting.
- **Restoring:** **Settings → Backups → Restore**. You see how many tasks the backup holds, then choose **Merge** (bring back what's missing or newer, keep everything else) or **Replace all** (make your list exactly match the backup).
- **Keep a copy off GitHub.** Once a month, use **Settings → Export and import → Download encrypted backup** and keep the file on your PC. It opens only with the passphrase in use when you downloaded it. This matters most if your data repository isn't protected (see step 3).
- **Exports to JSON or CSV are not encrypted.** Use them for spreadsheets or moving elsewhere, and delete them afterwards.

Backups are encrypted with the passphrase in use when they were made. If you change your passphrase, older backups still need the old one, so keep it in your password manager until those backups have expired.

---

## Compacting the history

Every upload adds a full encrypted copy of your task file to the repository's history, so the repositories grow. Compacting replaces the history with a single fresh starting point. It **keeps** all your tasks (open and archived), projects, categories, settings and backups. It **removes** only the record of earlier versions, so afterwards your restore points are the backups within your retention period and any copies you've downloaded.

The app reminds you monthly. Nothing happens until you confirm each step:

1. **Check your data.** A summary of what will be kept; you tick that it's accurate (or choose "I'll check first").
2. **Allow the rewrite.** Only if your repository is protected: switch off "Block force pushes" in the ruleset. The app checks with GitHub before continuing.
3. **Safety copy.** A fresh backup is made; you can also download an encrypted copy.
4. **Compact.** Afterwards everything is read back and compared.
5. **Turn protection back on.** Only if you use protection. Settings keeps reminding you until it's back on.

Old versions may stay on GitHub's servers for a while before GitHub cleans them up. They're encrypted, so this isn't a privacy problem in practice.

### Compacting by hand

If the in-app button ever fails (for example GitHub refuses because the repository contains the workflow file), do it with [Git for Windows](https://git-scm.com/download/win), which uses your own GitHub login. First lock the app on every device, switch off "Block force pushes" if you use it, then in PowerShell:

```powershell
git clone https://github.com/YOUR-USERNAME/zuhanden-data.git
cd zuhanden-data
git checkout --orphan compacted
git add -A
git commit -m "Compact history"
git branch -D main
git branch -m main
git push --force origin main
```

Repeat for `zuhanden-inbox` if you like. Then turn protection back on and delete the `zuhanden-data` folder you cloned. When the app next reminds you, choose **Skip this month**.

---

## Changing your passphrase

**Settings → Security → Change passphrase.** Your other full-access devices will say the passphrase was changed and ask for the new one. If one of them had changes waiting to upload, it asks for the previous passphrase too, so they aren't lost.

---

## If you lose a device

**A quick-add-only device (e.g. your phone).** It can't read anything, but it holds the inbox token.
1. On GitHub, delete the `Zuhanden inbox` token (**Settings → Developer settings → Fine-grained tokens**).
2. Make a new inbox token (step 4).
3. On your PC: **Settings → Connection and sync → Update a token → Inbox**.
4. Set your other quick-add devices up again (they share the inbox token).

**A full-access device (e.g. your laptop).** Without your passphrase nobody can read your tasks, unless "Remember" was on.
1. Delete **both** tokens on GitHub, make new ones, and update them on your PC.
2. If "Remember my passphrase" was on for that device, **change your passphrase** too.
3. Check your backups look right. If your data repository isn't protected, a stolen token could have deleted or overwritten files (it could not read them); restore from a backup or from your downloaded copy if needed.

---

## Updating the app

1. Upload the changed files to `zuhanden` (Add file → Upload files).
2. If you changed any app file, also change `VERSION` at the top of `sw.js` (for example `zuhanden-v1.0.1`). Devices then show "A new version of the app is ready" with a **Reload now** button.

**GitHub API version.** The app pins GitHub's REST API version `2022-11-28` (in `js/storage-github.js`). GitHub supports it until 10-03-2028. Before then, move to the current version and check GitHub's list of breaking changes.

**Moving away from GitHub.** All remote storage goes through `js/storage-github.js`. To use another host (GitLab, Codeberg, a self-hosted server), write a module with the same functions (listed at the top of that file) and point `storageFactory` in `js/sync.js` at it.

---

## Tests

Open `https://YOUR-USERNAME.github.io/zuhanden/tests/` to run the self-tests: encryption, wrong passphrases, tampering, quick-add encryption and collection (including no duplicates on a repeated pickup), merging and conflicts, a long-unsynced device not bringing deleted tasks back, the upload limit, passphrase changes across devices, backups, import and export, compaction (with and without protection), recurrence edge cases (month ends, leap years, clock changes), quick-add parsing and CSV safety. They run entirely in your browser against an imitation of GitHub, with invented tasks only. Key derivation is deliberately slow, so allow a minute or two.

The backup job's script can be tested with `BACKUP_TODAY=2027-01-01 bash .github/scripts/backup.sh` in a copy of the data repository.

**Running the app locally.** It must be served over http(s), not opened as a file (modules, encryption and offline support need it). In the `zuhanden` folder: `python -m http.server 8000`, then open `http://localhost:8000`.

---

## Limits and known gaps

- **Tested against an imitation of GitHub.** The app was built and tested against a faithful imitation of the parts of GitHub's API it uses, not against your real account. If something behaves differently on first real use, the error messages say what GitHub replied.
- **History protection needs a paid plan** for private repositories.
- **Shared inbox token.** All quick-add devices use the same inbox token, so revoking it means setting them all up again.
- **Rotating the quick-add key** stops new devices getting the old key but doesn't cut off an existing device. Revoking the token does that.
- **Repository sizes** shown in Settings lag behind, sometimes by hours (GitHub updates them slowly).
- **iPhone:** not a target. It should work in Safari, but if you use one, add the app to the home screen, because Safari deletes stored data for sites you haven't visited for seven days of use.
- **Very large lists:** fine into the tens of thousands of tasks; the encrypted file is re-uploaded whole on each upload.
