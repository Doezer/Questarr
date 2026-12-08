# Backlog roulette

Too many games, nothing to play? Open **My Library** and click **Pick a game**
(the dice button on mobile) to draw tonight's quest.

The dialog shows the chosen game's cover, status, genres and platforms. Use:

- **Roll again** to draw another game. With multiple candidates, consecutive
  draws never repeat the same game.
- **View game** to open its existing game details, journal and other actions.
- **Mark as Playing** to move an owned game to Playing. The change is saved to
  your collection, and the game appears on the Playing page.

## Choose your pool

**Pick from** defaults to **Owned games**. You can also choose **Currently
playing** to continue a game, or **All visible games** to draw from other
statuses.

Your current Library search and filters apply to every pool, including genre,
platform, rating and status filters. Hidden games are always excluded from the
draw, even when shown in the Library. Account content filters continue to apply.

When no games match, the dialog explains how to change the pool or Library
filters. With one matching game, it shows that game and disables Roll again.
Drawing a game never changes your collection; only Mark as Playing changes status.

No API key, command line or additional setup is needed. The feature uses the
Library's existing authenticated data and status update endpoint.

## Find a weekend quest

Use **Game length** to choose **A short adventure** (up to 5 hours), **A weekend
quest** (up to 15 hours), or **A longer journey** (up to 40 hours). Roulette uses
the game's normal completion estimate from IGDB. This is estimated total time
to finish, not a single play session or remaining time for a game in progress.
Games without a positive, known estimate stay out of length-filtered draws;
**Any length**, the default, includes them. The selected game's estimate appears
beside its status. Changing the length draws again using the same pool and
Library filters.

## Pick from Playing

On **Playing**, **Pick a game** draws only from your currently playing games
that match the page search and filters. The pool is fixed to **Currently
playing**, and there is no **Mark as Playing** action because those games
already have that status. The toolbar wraps at narrower widths to keep the
picker reachable in both Library and Playing.

## Weight the draw

Open the extra options in the dialog to steer the draw instead of leaving it to
pure chance:

- **Favour**: **Pure chance** (default), **Oldest first**, **Quick wins** or
  **Highest rated**. The favoured games are drawn more often; the others can
  still come up.
- **Mood**: **Any mood**, **Relaxing**, **Short and sweet** or **Co-op**, based on
  the genres, themes and modes stored on each game. **Short and sweet** instead uses
  the completion-time estimate: games with no known estimate and games over five
  hours are left out, so it can come up empty.
- **Genre** and **Platform** narrow the pool further.
- **Only installed games** keeps only games already installed.

**Not now** snoozes the shown game for 7 days so it stays out of the next draws; the
snooze is kept in this browser and survives closing the dialog. **Bring them back** clears
all snoozes. A game you only pass over with **Roll again** is not offered again until the pool
runs dry or you close and reopen the dialog, which starts with no passed-over games.

## Backlog quests

If you would rather be given a goal than draw one, Questarr offers a few quests
each period from your owned and playing games. They show on **Stats** (with the
history) and on **Playing**.

| Quest                | Period | Goal                                                            |
| -------------------- | ------ | --------------------------------------------------------------- |
| **Weekend Sprint**   | Week   | Finish the one short game (6 hours or less) picked for you.     |
| **Backlog Cleanup**  | Week   | Finish any game from your backlog.                              |
| **Backlog Slayer**   | Month  | Play or finish 3 games added more than a year before the month. |
| **Retro Explorer**   | Month  | Play or finish a game released before 2005.                     |
| **Monthly Finisher** | Month  | Finish 2 games from your backlog.                               |

Each period gets up to two quests, picked in a stable order so reloading the
page does not change them. Progress follows your status changes and play
sessions. Finishing a backlog game counts for the finishing quests (Weekend Sprint only
counts its own game); for **Backlog Slayer** and **Retro Explorer**, playing an eligible
backlog game is enough, without finishing it. A quest ends as
**Completed**, or **Missed** once its period is over, and stays in the history (the latest 30 past quests).

The card can be collapsed to one line showing how many quests are done and your
backlog progress; Questarr remembers the choice for each page.
Completing quests unlocks medals (Sprinter, Backlog Slayer, Retro Explorer,
Regular for five quests). The card also shows how much of the month's backlog
you have cleared.

Turn the quests, medals and backlog progress off in **Settings → General →
Backlog quests**.
