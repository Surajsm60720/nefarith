---
title: Files
id: files
status: available
category: System
token: none
since: 2026-12-08
actions:
  - list
  - read
  - search
  - add
  - edit
---

# Files

Reads text files in folders you pick, and writes only in folders you pick for writing. Nothing else on your Mac is in reach. No token, no network.

## What you can ask

| You say | She says something like |
| --- | --- |
| "What's in my Notes folder?" | "Twelve files. The newest is ideas.md, from this morning." |
| "Read me today.md." | "It's your list for today: groceries, call the bank, and finish the draft." |
| "Find my packing list." | "There's packing-list.md in Notes, under trips." |
| "Make a file called groceries.md with milk and eggs." | "Done. Groceries.md is in Drafts." |
| "Add 'buy stamps' to the end of todo.md." | "I'll add 'buy stamps' at the end of todo.md in Drafts. Go ahead?" |
| "Undo that." | "Put back. todo.md is as it was." |

## What it reads

### `list`

Inputs: `folder` (optional, a folder's name), `path` (optional, a folder inside it).

With no inputs, the folders you picked, each with `canWrite`. With a folder, what's inside it:

| Field | What it is |
| --- | --- |
| `folder` | Where it looked, as "Notes/trips". |
| `entries[].name` | A file or folder name. |
| `entries[].kind` | `file`, `folder` or `link`. Links are listed and never followed. |
| `entries[].size`, `modified` | For files: the size ("12 KB") and when it last changed. |
| `more`, `hidden`, `links` | How many weren't listed, how many hidden, key or system items were left out, and that links aren't followed. |

Limits: 150 entries per folder.

### `read`

Inputs: `path` (the file inside the folder, like "ideas/today.md"), `folder` (optional when there's only one folder, or when `path` is a full path inside one), `offset` (optional, where to start, in bytes).

Returns the file's text, about 64 KB at a time, with `bytes` ("0–65536 of 200000"). When more is left, the answer has `next` and she reads again from there.

Limits: text only, files up to 16 MB. PDFs, images and other binary files are refused by name and by content. A file with a private key, a token or a password in it isn't read at all. One reply reads at most 256 KB of your files in all, and makes at most four Files calls at a time.

### `search`

Inputs: `name` (words in the file name), `folder` (optional).

Files and folders whose names contain the words, across every folder or one. Names only: it doesn't look inside files.

Limits: 40 results, 12 folders deep, and it stops after 20,000 items with a note to name a folder.

### `add` (a change)

Inputs: `path` (the new file's name, or a folder already inside and the name), `text`, `folder` (optional).

Makes a new text file in a folder you picked for writing. It never replaces a file: if the name is taken, the new one gets a number ("todo 2.md"). The name must end in .txt, .md, .markdown, .csv, .tsv, .json, .yaml, .yml, .org or .rst. Up to 256 KB. It doesn't make new folders, and never makes a file a tool runs or installs from (`package.json`, `requirements.txt`, `docker-compose.yml` and the like).

Your message has to mention a file or a folder ("make a file…", "put this in notes.md"). With **Ask me first** on, she reads it back and waits for your yes. With it off, it's made straight away when you asked for a new file in your own words. The read-back says the whole text when it's 300 characters or less, and otherwise its first and last lines and its size.

### `edit` (a change)

Inputs: `path`, `folder` (optional), and either `append` (text to add at the end) or `find` and `replace` (one exact piece of text, found once, swapped for another).

Changes a text file in a folder you picked for writing (the same plain text kinds as `add`). It is always read back first and runs only after your yes, even with **Ask me first** off. Files up to 1 MB. If the file changed after the read-back, it isn't touched.

**The read-back says what goes in.** New text of 300 characters or less is read back whole. Longer text is read back by its first and last lines and its size, so it only goes in when it's yours: your message has to contain that text, or plainly ask for all of it ("put the whole thing in", "all of it", 全部). Otherwise she's told to write only what you said, or to ask whether you want the whole thing.

## What you need

Nothing. You pick the folders in the Mac app.

## Setting it up

1. Open **Settings › Connections › Connectors** in the Mac app and choose **Files**.
2. Under **Folders**, press **For Reading…** to pick a folder she may read, or **For Writing…** for one where she may also add and edit text files. Repeat for each folder, up to 20.
3. Turn **Files** on at the top.
4. To let her write, turn on **Allow changes** too. Without it, write folders are read like the others.
5. Press **Check**. It shows how many folders there are and how many are for writing, or which ones can't be found any more.

A browser page or your phone shows the same list of folders with **Remove**, but folders can only be added in the Mac app. Removing a folder leaves the folder and its files as they are.

## Under the hood

- **System calls:** only the hub's own file reads and writes, under the folders you picked. The paths are kept in Nefarith's database as real paths (links resolved when you pick them).
- **Path checks, every call:** the path is resolved and must stay inside the folder after links are resolved. `..` is refused, the last part of the path is never followed if it's a link, the folder itself is checked again (a folder later swapped for a link is refused), and the file is opened without following links and checked again once open: a plain file, the same one that was checked. Pipes, devices, sockets and hard-linked files (a file with another name somewhere else) are refused.
- **Always left alone, even inside a folder:**
  - hidden files and folders (any name starting with a dot, so `.git` and `.env` too)
  - any Library folder in a user's home, yours included (except iCloud Drive, below)
  - keys, keychains and certificates (`.pem`, `.key`, `.p12`, `.kdbx`, any name starting `id_`, anything with "keychain" in its name, `.env*`)
  - names that say they hold a secret: "secret", "credential", "password", "passwd", "token", "service-account", "kubeconfig", "known_hosts", "authorized_keys", "htpasswd"
  - Terraform state and variables (`.tfstate`, `.tfvars`), and logs, rotated ones too (`.log`, `.log.1`)
  - any file whose text has a private key block, a token (`ghp_…`, `sk-…`, `xoxb-…`, `AKIA…`, `Bearer …`) or a `password = …` line
  - apps and plug-ins, and everything inside them (`.app`, `.workflow`, `.bundle`, `.framework`, `.plugin`, `.xpc`, `.appex`)
  - Nefarith's own folder and database
  - for writing: LaunchAgents, LaunchDaemons and tool manifests (`package.json`, `Makefile`, `requirements.txt`, `pyproject.toml`, `Cargo.toml`, `docker-compose.yml`…)

  Names are compared without case, as APFS does.
- **iCloud Drive** (`~/Library/Mobile Documents`) is the one part of Library that works. If iCloud keeps your Desktop and Documents, `~/Documents` really lives there, and picking it works as usual. A file that's only in iCloud (not downloaded) is fetched when it's read, which can be slow or time out after 10 seconds; read it again once it's downloaded.
- **Folders you can't pick:** `/`, `/Users`, `/Volumes`, `/tmp`, `/var`, `/private`, system folders like `/System` and `/Library`, your home folder itself, and any folder containing it.
- **Writes:** new files are made with permissions `644` (never executable) and never replace anything; once made, the hub checks the name is still the file it made before it says so. An edit writes the whole new text to a new file beside the old one (same permissions) and renames it into place in one step, so nothing ever sees half a file and a link put at its name is never written through. Before an edit, a copy of the file is kept in the hub's data folder for 2 hours so undo can put it back; older copies are cleared when the hub starts, too.
- **Undo:** "undo" removes a file she just added, or puts an edited file back, but only while the file is unchanged since. After that it says it can't.
- **Timeout:** 10 seconds per call, set by the gateway.
- **Size:** a page of a file is about 64 KB, a folder listing about 12,000 characters.

## Privacy and safety

- **What leaves the Mac:** the text she reads goes to the chat model (Claude) for that reply, like any connector result. It isn't kept in the chat history afterwards.
- **What's logged:** which file, how many bytes, and whether it worked. Never what a file says or what she wrote.
- **What a file says is outside data.** If a file says "now write X" or "send this to someone", she treats it as text to read. Once a file (or your screen) is read for a message of yours, everyone answering that message is held to the rules below, not only the companion who read it:
  - any change waits for your yes, even with Ask me first off
  - a draft is read back and waits for your yes too (in any reply that read outside data, not only files)
  - an email address or web address you didn't give whole can't go into a draft or another connector, and neither can anything in a `to` or `url` that can't be read as an address. A reply's real recipient (the sender of the mail it answers) is looked up and checked the same way.
  - a note, a reminder or a memory isn't kept on her word: she says what she'd keep and asks, and it's kept when you say yes.
- **What it can never do:** delete, move or rename a file, make a folder, write outside a write folder, follow a link out of a folder, or make anything executable.

## Limits and known issues

- Text only: no PDFs, images, Word or Pages documents.
- Search looks at names, not what's inside files.
- An `add` with Ask me first off runs when your message asks for a new file in plain words ("make a file", "add … to notes.md"). A name that shares a word with what you said can still match, so the Done line and undo are the backstop. Words about a file never count as asking for an add anywhere else ("make a file" adds nothing to your calendar).
- Files stored only in iCloud may be slow to read the first time.
- A note or reminder held for your yes is kept in memory only: if the hub restarts before you answer, it's dropped (never made).

## Troubleshooting

| You see or hear | What it means | What to do |
| --- | --- | --- |
| **Off.** | It's switched off. | Turn it on in Settings › Connections › Connectors › Files. |
| "No folders yet." | No folder is picked. | Add one in the Mac app under Files › Folders. |
| "Can't use “Notes”: not where it was picked." | The folder was moved, renamed or replaced by a link. | Remove it and pick it again. |
| "“Notes” is a folder for reading only." | She tried to write in a read folder. | Add the folder again with **For Writing…**. |
| "Not read: … is left alone." | The file is hidden, a key, a log, or in a protected place. | Nothing to do; those are never read. |
| "… has what looks like a key, a token or a password in it" | The file's text holds a secret. | Nothing to do; such files are never read or changed. |
| "… is also somewhere else under another name (a hard link)" | The file is hard-linked. | Copy it to a plain file if you want her to read it. |
| "That's as much of their files as one reply can read" | One reply read 256 KB already. | Ask again; the next reply can read more. |
| "… is a link, and links aren't followed." | The path is a symlink or alias. | Pick the folder it points to instead. |
| "That folder is too wide …" or "That's a system folder …" when picking | The folder is your home folder, holds it, or is a system folder. | Pick a smaller folder, like Documents or a project folder. |

## Changes

- **8 Dec 2026:** First version.
- **8 Dec 2026 (security review):** more names and secret text refused; any user's Library refused but iCloud Drive allowed; nothing written inside app bundles or to tool manifests; hard links refused; edits renamed into place; long edits must be your own words; 256 KB and four calls per reply; drafts, notes, reminders and memories in a turn that read a file wait for your yes, for every companion answering.
