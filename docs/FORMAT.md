# Data model and file formats

Format version 1. All dates in stored data are ISO (`YYYY-MM-DD`); times are milliseconds since 1970 (UTC) unless stated.

## Data repository (`zuhanden-data`, private)

| Path | Contents |
|---|---|
| `tasks.enc.json` | The encrypted document (below). The only file the app reads and writes in normal use. |
| `backups/YYYY-MM-DD.enc.json` | Daily backups made by the workflow: byte-for-byte copies of `tasks.enc.json`. |
| `backups/YYYY-MM-DD-HHMMSS-KIND.enc.json` | Backups made by the app. `KIND` is `manual`, `app` (made because the daily job hadn't run for 36 hours), `prerestore` or `precompact`. |
| `backup-config.json` | Plaintext: `{ "enabled": true, "retentionDays": 30 }`. Read by the workflow, written by the app. Contains no task data. |
| `.github/workflows/daily-backup.yml`, `.github/scripts/backup.sh` | The daily backup job. |

## Inbox repository (`zuhanden-inbox`, private)

| Path | Contents |
|---|---|
| `inbox/YYYYMMDDTHHMMSSZ-<task id>.enc.json` | One encrypted quick-add item each. Deleted once collected. |

## Encrypted document (`tasks.enc.json`, backups, encrypted exports)

```json
{
  "format": "tasks-encrypted",
  "version": 1,
  "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": "<base64, 16 bytes>" },
  "cipher": { "name": "AES-GCM", "iv": "<base64, 12 bytes>" },
  "ciphertext": "<base64>"
}
```

- Key: PBKDF2-HMAC-SHA-256 over the passphrase (Unicode NFC) with the salt and iteration count shown, giving a 256-bit AES-GCM key.
- The salt is chosen when the data is created and changes only when the passphrase changes. A fresh random IV is used for every save.
- Additional authenticated data: the UTF-8 JSON array `["tasks-encrypted", 1, "PBKDF2", "SHA-256", <iterations>, "<salt>"]`. Changing any header field makes decryption fail.
- The plaintext is the UTF-8 JSON document below.

## Document (decrypted)

```json
{
  "schema": 1,
  "tasks": [ Task, ... ],
  "lists": {
    "projects":   { "<name>": { "updatedAt": 0, "deletedAt": null } },
    "categories": { "<name>": { "updatedAt": 0, "deletedAt": null } }
  },
  "quickAddKeys": [
    { "id": "<8 chars>", "createdAt": 0, "retiredAt": null,
      "publicJwk": { "kty": "EC", "crv": "P-256", "x": "...", "y": "..." },
      "privateJwk": { "kty": "EC", "crv": "P-256", "x": "...", "y": "...", "d": "..." } }
  ],
  "meta": {
    "createdAt": 0,
    "compactedAt": 0,
    "protection": { "used": false, "pending": false, "updatedAt": 0 }
  }
}
```

### Task

```json
{
  "id": "uuid",
  "title": "text (required, up to 500 characters)",
  "notes": "text",
  "links": [ { "label": "text", "url": "https://... or mailto:..." } ],
  "project": "name or null",
  "category": "name or null",
  "priority": 0,
  "due": "YYYY-MM-DD or null",
  "dueTime": "HH:MM or null",
  "recurrence": null,
  "subtasks": [ { "id": "text", "title": "text", "done": false } ],
  "status": "open | completed",
  "completedAt": null,
  "createdAt": 0,
  "updatedAt": 0,
  "deletedAt": null,
  "fromQuick": false
}
```

- `priority`: 0 None, 1 Low, 2 Medium, 3 High, 4 Urgent.
- `deletedAt` set means deleted (a "tombstone"). Tombstones are kept for 90 days so every device learns of the deletion, then removed.
- `fromQuick` marks tasks collected from the inbox; it clears on the first edit.

### Recurrence

```json
{
  "freq": "daily | weekly | monthly | yearly",
  "interval": 1,
  "weekdays": [0, 3],
  "monthlyMode": "date | nth",
  "basis": "due | completion",
  "anchorDay": 31, "anchorMonth": 0, "weekday": 0, "nth": 1
}
```

- Weekdays count from Monday = 0.
- `anchorDay` and `anchorMonth` remember the original date, so "the 31st" comes back after a short month and 29 February falls back to 28 February in other years.
- `nth` is 1 to 4, or -1 for "last" (with `weekday`), for "the second Tuesday" style rules.
- `basis: completion` counts the next date from when the task was completed rather than from its due date.
- Completing a recurring task marks it completed and adds a new open task with the next due date and its subtasks unticked.

### Merging

Devices merge per task: the copy with the later `updatedAt` wins, and a deletion is just an update with `deletedAt` set. Projects and categories merge the same way per name. A device that hasn't synced for longer than the 90-day tombstone window treats GitHub's copy as authoritative for anything it hasn't changed since its last sync, so purged deletions can't come back.

## Quick-add item

```json
{
  "format": "tasks-inbox-item",
  "version": 1,
  "keyId": "<id of the quick-add key used>",
  "epk": { "kty": "EC", "crv": "P-256", "x": "...", "y": "..." },
  "salt": "<base64, 16 bytes>",
  "iv": "<base64, 12 bytes>",
  "ciphertext": "<base64>"
}
```

- A fresh ephemeral ECDH P-256 key pair is made for every item. The shared secret (256 bits) with the recipient's public key goes through HKDF-SHA-256 (salt as shown, info `tasks-inbox-v1`) to give an AES-GCM-256 key.
- Additional authenticated data: `tasks-inbox-item|<keyId>`.
- Plaintext: `{ "v": 1, "task": { "id", "title", "priority", "due", "project", "category", "createdAt", "updatedAt" } }`.
- Collected items are validated and cleaned like imported data, and a task id that already exists is never overwritten, so a repeated pickup can't duplicate or alter tasks.

## Setup link

`https://<app address>/#setup=<base64url of UTF-8 JSON>`, where the JSON is:

```json
{ "v": 1, "access": "quick | full",
  "inbox": { "owner": "...", "repo": "...", "token": "..." },
  "data":  { "owner": "...", "repo": "...", "token": "..." },
  "quickKey": { "id": "...", "publicJwk": { ... } } }
```

`data` is present only for full access. The passphrase is never included. The part after `#` is never sent to any server, and the app removes it from the address bar as soon as it has read it.

## Plain exports

- **JSON:** `{ "format": "tasks-export", "version": 1, "exportedAt": "ISO time", "projects": [...], "categories": [...], "tasks": [ Task, ... ] }`. Not encrypted.
- **CSV:** one row per task, UTF-8 with a byte-order mark for Excel. Cells that a spreadsheet would treat as a formula start with an apostrophe. Not encrypted.

## On each device (IndexedDB database `tasks-app`)

| Key | Contents |
|---|---|
| `config` | Access level, repository names, token(s), the current quick-add public key, a device id. |
| `prefs` | Auto-lock, upload interval, "remember" setting, reminder snooze. |
| `cache` | The encrypted document (same format as `tasks.enc.json`), plus sync bookkeeping. Never plaintext. |
| `key` | Only if "Remember my passphrase" is on: the derived AES key as a non-extractable browser key. |
| `queue` store | Encrypted quick-add items waiting to send. |

The service worker caches only the app's own files, never anything from GitHub.
