# Will it run?

Questarr can compare a game's published system requirements with your own hardware. The result is an
estimate: it never predicts frame rates or graphics presets.

## Add a hardware profile

Open **Settings > General** and add a profile in the **Hardware** card (on a phone, open **Settings**,
then **General**). A profile is a PC you describe yourself (CPU, GPU,
memory, video memory, free disk space) or a preset such as the Steam Deck. You can keep several. The
one marked **Library filter** is used on game covers and is preselected in the library.

## Where requirements come from

Requirements are read from the Steam store, so only games matched to a Steam app have them. Games
without a Steam app id get one from IGDB once a day when IGDB lists exactly one for them. Questarr
then fetches the requirements in the background; **Check requirements** on a game's page fetches them
right away.

## Verdicts

| Verdict           | Meaning                                                      |
| ----------------- | ------------------------------------------------------------ |
| Meets recommended | Every part that could be compared meets the recommended spec |
| Meets minimum     | Meets the minimum spec                                       |
| Below minimum     | A part is under the minimum spec                             |
| Not enough space  | Only the free disk space is too small                        |
| Can't tell        | Something needed for the comparison is missing               |

**Can't tell** appears when a processor or graphics card can't be matched (in your profile or in the
requirements), when the profile has no memory amount for a game that asks for one, when the
requirements name no processor, graphics card or memory, or when a Steam Deck profile meets a game
that has no Deck rating.

A Steam Deck profile uses Valve's own Deck rating (Verified, Playable, Unsupported) when there is one.
Free disk space comes first: if the profile's free space is too small for the game, the verdict is
**Not enough space**, whatever the rating.

CPUs and GPUs are compared with [Blender Open Data](https://opendata.blender.org/) scores (CC0).
Those measure rendering rather than games, so treat close results with caution.

## Filter and sort the library

Once you have a profile:

- **Filters > Hardware fit** keeps games that **Should run** (meets minimum or better, including Deck
  Verified and Playable), and **Meets recommended** keeps those that meet the recommended spec or get a
  **Deck Verified** verdict for the chosen profile. Games Questarr can't tell about are hidden by both.
- **Filters > Hardware profile** picks which profile to compare with. Cover badges follow it.
- **Sort > Hardware Fit** lists the best fits first, then games Questarr can't tell about, then games
  that fall short.
