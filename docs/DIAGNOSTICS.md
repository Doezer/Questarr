---
title: "Setup wizard and Diagnostics"
description: "Set Questarr up step by step, then check what is misconfigured."
---

# Setup wizard and Diagnostics

## Setup wizard

The wizard shows only the settings that apply to you. It asks:

1. Which platforms you manage.
2. Whether Questarr should search and download.
3. Whether you want notifications.

It then lists the matching settings: IGDB credentials, indexers, download clients, Steam, achievements, Apprise and more.

- A **new install** opens the wizard right after you create your account.
- An **existing install** gets a dismissible prompt once.
- When a later release adds steps, the prompt comes back once and names them.
- You can run it again at any time from **Settings → General → Setup wizard**, or open `/setup-wizard`.

## Diagnostics

**Activity → Diagnostics** (`/system/diagnostics`) runs a set of checks and explains how to fix each problem. It changes nothing. Choose **Run checks**, then **Run again** after you fix something.

The checks cover:

- **Paths**: the library root, every root folder and your path mappings, and, when you import by hardlink, whether hardlinks can work between your download and library folders.
- **Indexers and download clients**: whether each one answers. The checks contact them, so a slow or offline service shows up here.
- **Tools**: 7-Zip, unrar, ClamAV and Apprise, which Questarr uses to extract archives, scan downloads and send [notifications](NOTIFICATIONS.md).

**Copy report** puts the result on your clipboard for a bug report. It redacts domains, keys and personal paths, but read it before you paste it: a bare hostname such as `seedbox` and the paths you configured are not masked.

## Send Logs

**Send Logs** on the **Logs** page and the automatic error reports attach a short description of your instance that contains no secrets. User names and IP details are hidden, and a report identical to one already sent is detected as a duplicate before it reaches the issue tracker. The same description is available from `GET /api/diagnostics` (see the [API reference](API.md)).
