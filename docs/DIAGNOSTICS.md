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

- **Paths**: the library root, every root folder and your path mappings, and, when you import by hardlink, whether your download and library folders are on the same filesystem, which hardlinks need. It tests compatibility, not a real link: a hardlink can still fail on the same filesystem, and the importer then falls back to copying. This comparison uses your path mappings only: without a mapping for a download folder, Questarr cannot tell whether it is on the same filesystem as the library, and an import across filesystems can fall back to copying.
- **Indexers and download clients**: whether each enabled one answers (disabled indexers and clients are skipped and never show as offline). The checks contact them, so a slow or offline service shows up here.
- **Tools**: 7-Zip, unrar, ClamAV and Apprise, which Questarr uses to extract archives, scan downloads and send [notifications](NOTIFICATIONS.md).

**Copy report** puts the result on your clipboard for a bug report. It redacts domains, recognized keys and recognized home-directory paths, but unrecognized secrets can remain in configured paths even when they look like keys (a path mapping containing `passkey=...` is kept as typed). Read it before you paste it: a bare hostname such as `seedbox` and the paths you configured (a library root such as `/mnt/alice/library` keeps `alice`) are not masked.

## Send Logs

**Send Logs** on the **Logs** page and the automatic error reports attach a brief description of your instance. Secrets, usernames and IP details are redacted, but the redaction is pattern based and can miss values it does not recognize (a download category such as `passkey=...` is kept as typed), so free text you typed (a download category such as `alice-downloads`, for example) can still carry personal information, so check it before you send a report by hand: the Send Logs dialog does not show the description, so open the authenticated `GET /api/diagnostics` response to see what it contains (it is generated again when you press **Send logs**). Automatic error reports, when you have turned them on, are sent without a per-report review. When you send a report by hand, Questarr makes a best-effort check against reports sent from this browser in the last hour (it matches on the error groups or the note) and warns you before sending, and you can still choose **Send anyway**. A later report, one sent from another browser, or one with no warnings, no errors and no note gets no warning. The same description is available from `GET /api/diagnostics` (see the [API reference](API.md)).

The server log is shared by the whole instance, so every signed-in user can read it on the **Logs** page. That includes the list of games a Playnite sync left alone, with the reason for each. **Send Logs** and automatic error reports remove that list before anything is sent.
