# Threat model

What this app protects, what it doesn't, and what you can do about the gaps.

## What is protected

| Asset | Protection |
|---|---|
| **Task content at rest on GitHub** (data file, backups, inbox items) | Encrypted on your device before upload. AES-GCM-256; the key comes from your passphrase via PBKDF2-SHA-256 with 600,000 iterations. GitHub, anyone who gets into your GitHub account, and anyone who copies the repositories see only ciphertext. |
| **Task content in transit** | Already encrypted, and sent over HTTPS. |
| **Task content on a device's disk** | The device copy is encrypted the same way. Decrypted tasks exist only in memory while the full app is unlocked; locking clears them. |
| **Tampering** | AES-GCM detects any change to the ciphertext or header; a tampered file fails to open rather than opening wrongly. |
| **Quick-add devices** | They hold only the public key and the inbox token, so they can add tasks but can't read any, and can't touch the data repository. |
| **Malicious content in tasks** | All text is shown as text, never as HTML. Links open only if they start with `https://` or `mailto:`. CSV exports neutralise spreadsheet formulas. Imported and inbox items are validated and size-limited. |
| **The page itself** | A strict Content Security Policy allows scripts and styles only from the app's own address and network connections only to `api.github.com`. No third-party code, analytics or fonts. |

## What is not protected

| Risk | Why | Mitigation |
|---|---|---|
| **Forgotten passphrase** | Nothing can decrypt without it. That's the point. | Keep it in your password manager. |
| **Weak passphrase** | Anyone with the encrypted file can try guesses offline; PBKDF2 slows each guess but can't save a guessable passphrase. | At least four random words. |
| **An unlocked device, or "Remember my passphrase"** | Whoever can use the browser can open your tasks. | Auto-lock; "Remember" only on a PC only you use; lock before leaving a laptop. |
| **Malware or a malicious browser extension** on a full-access device | It can read the page while it's unlocked, or capture your passphrase as you type. | Keep devices updated; limit browser extensions; don't use the full app on machines you don't control. |
| **A tampered app** | If someone changes the code in `zuhanden`, the next load runs their code, which could steal your passphrase. | Protect your GitHub account with two-factor authentication. Protecting `zuhanden`'s `main` branch with a ruleset (free for public repositories) blocks force pushes, but not ordinary pushes from your account. |
| **A stolen data token** (lost full-access device) | It can't read anything, but it can overwrite or delete files in `zuhanden-data`, including backups; without force-push protection it can also erase the history. | Revoke tokens promptly (README, "If you lose a device"). Download an encrypted copy monthly. Use force-push protection if you have a paid plan. |
| **A stolen inbox token** | It can't read anything. It can add junk to your inbox or delete waiting items. | Revoke it; junk arrives labelled "From quick add". |
| **The setup code or link** | It contains token(s). | Don't screenshot or send it; close it once scanned. The part after `#` never reaches any server. |
| **Metadata** | GitHub can see your repository names, file sizes, when you save, how many quick adds arrive and roughly when. | Use neutral repository names if that matters to you. |
| **Plain exports** | JSON and CSV exports are not encrypted. | Delete them after use. |
| **Future quantum computers** | AES-256 is expected to remain strong. The quick-add encryption (ECDH P-256) could in principle be broken by a large quantum computer, exposing inbox items kept in the inbox repository's history. | Compact the history (it also empties old inbox history). The versioned format allows a move to post-quantum encryption when browsers support it. |
| **Device storage limits** | Browsers can clear site data under storage pressure; Safari clears it after seven days of use without visiting. | The app asks for persistent storage; install it to the home screen or as an app. Unsent changes are shown in the status line. |

## Design choices that limit damage

- **Two separate tokens**, each limited to one repository and to file contents only.
- **A separate inbox repository**, so the device you're most likely to lose (your phone) has no route to your data.
- **Backups made by GitHub's own job**, which needs no passphrase and no token of yours.
- **Every restore, import and compaction makes a backup first.** Compaction reads everything back and compares before reporting success.
