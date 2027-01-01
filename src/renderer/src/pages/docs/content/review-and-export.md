# Review, design log and export

> How to compare versions and give feedback, read the build's history, and ship a finished build
> into your game.

## Review

Open it with **Review** in a build's header, or let the assistant open it with its `request_review`
tool. Review is where you tell the assistant (or yourself) what works and what doesn't.

- Up to **4 versions** side by side, each with its own view and its paste position.
- **Pick** the version you prefer.
- **Approve parts** chips: mark named parts that are done, so the next drafts keep them.
- **Pins**: click a block to drop a numbered pin and write a note on it; click the pin to read or
  change the note. Remove a pin with the trash button on it or the × in the Review panel, or take
  it back with `Ctrl+Z` (`Ctrl+Y` brings it back). A block pin records the cell (in the
  file's own coordinates), the block state and the camera view. Pins on a preview sheet record the
  pixel.
- **Notes**: free text for the whole review.

The Review panel on the right opens with the screen. It has the question, the notes, every pin, and
**Save review**, which reads **Save and send** while the assistant waits for your answer. While the panel
is closed, that button is in the toolbar.

### Saving a review

**Save and send** writes `builds/<name>/review/round_N.json` and appends a short `### Round N` gist to
the end of the DESIGN.md log. If the assistant asked for the review, it receives the review and
continues.

With no assistant waiting, the button reads **Save review**. The toast offers to copy the line
`feedback in the app: <path>` so you can paste it into any chat; the build workflow reads the newest
round file either way.

### round_N.json

| Field                    | Content                                                                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `round`, `build`, `date` | Review number, build name, `YYYY-MM-DD`                                                                                                        |
| `question`               | What the review asked                                                                                                                          |
| `files[]`                | Each version shown: `name` (stem), `path` (`builds/<name>/out/<stem>.litematic`), `paste` (world position of its min corner, or null), `sheet` |
| `pick`                   | The picked file's `name`, or null for none of them                                                                                             |
| `approved`               | Part names approved this review                                                                                                                |
| `pins`                   | Numbered pins on blocks or sheet pixels, each with a note                                                                                      |
| `notes`                  | Free text                                                                                                                                      |

The schema is `ReviewRoundSchema` in `src/shared/api.ts`.

## Design log

**Log** in a build's screen tabs (`Ctrl 6`, `/build/<name>/log`) presents `DESIGN.md` and saved
`review/round_N.json` files as a structured build journal:

- A single non-sticky **Status** summary at the top (hidden when empty and never duplicated below),
  followed by **Brief**, **Decisions**, and any custom sections.
- **History** lists saved reviews and export results (newest first by default, with a sort toggle
  and live search). Review cards show the picked version, approved parts, structured pins, and
  clickable render sheets that open in the zoomable Lightbox.
- A slim **Contents** outline sits beside the journal on wide screens (or opens in a sheet when
  narrow) for quick jumping.
- **Edit** opens the raw Markdown editor while automatically preserving the assistant's `## Status`
  block on save, and safely detects external changes on disk.

## Export

**Export** (`Ctrl 7`, `/build/<name>/ship`, internally _ship_) sits at the end of the build tabs.
Click **Export build**: the app builds the schematic, saves it to your folder, adds the export to
`DESIGN.md` and, when Git is set up, commits `builds/<name>` locally. **Stop** cancels the build
before anything is saved. If the build fails, the error and its log appear on the screen and nothing
is saved to your folder.

To export an earlier version, pick it in the version menu beside **Options**. **Fresh build** runs
the build's code again; any other entry saves that version exactly as it is, for the Minecraft version
it was made for. The default is a fresh build, or the [main version](building.md#main-version) when you
set one, which is saved with your hand edits. **Export** in the Workspace selects the version you are looking at,
unless it is the main one.

The defaults suit most builds. Open **Options** to change:

- **Export format:** adapts to the build's target Minecraft version — `.litematic` (Litematica,
  1.14+), `.schem` (Sponge / WorldEdit / Axiom, 1.13+), `.nbt` (Minecraft Structure Block, 1.13+),
  or `.schematic` (Legacy MCEdit / WorldEdit, 1.12.x).
- **Split into subregions** (`.litematic` only): saves each group of parts as its own Litematica
  subregion, so you can turn them on and off in game. Parts are grouped by name: `left: base` and
  `left: roof` go to `left`, `cane hall walls` and `cane hall roof` to `cane hall`, and blocks outside
  any part to `Other`. To change the groups, drag parts of the chosen version (the
  newest draft for a fresh build) between subregions
  (`Ctrl`+click selects several), or right-click a part and choose **Move to**. Dropping a subregion on
  another one merges them. The pencil renames a subregion, the cross deletes it, and **New subregion**
  adds one; a subregion without parts is not exported. Parts of a deleted subregion wait under
  **Unassigned parts**, and **Export build** stays off until every part is in a subregion. Litematica always lists subregions by name, so to put one first in game, start
  its name with a number. **Reset to automatic** undoes your changes. The groups are remembered for each
  build. A build with its own custom script may not support the split; the export then fails with a
  message, and works again with the split off.
- **Destination folder:** defaults to **Exported schematics folder** in **Settings → Minecraft**,
  with a **Change** button to export to another folder for the session (and **Reset to default** to
  restore it).

Once finished, **Show in folder** opens the exported file in your file manager.

## Publish

**Publish** (beta) shares a build on the Builder Studio site, with pictures, a description and the
schematic. It is in the Workspace **⋯** menu, in a build card's menu, and on the Export screen after an
export. It shows once the site takes builds, and needs a free account: the app opens your browser to sign
in.

1. Give the build a title and at least one picture. Description, category, style and tags are optional.
   **Choose pictures** offers what you saved from Render Studio and the automatic views; the first picture
   is the cover. **Include the schematic** is on, so people can download the build. Turn it off to publish
   only the pictures and text: the page then has no download, size or material list.
2. Choose **Send for approval**. A moderator checks every new build before it goes online. You can close
   the dialog while it uploads: **Background activity** shows the progress, and an upload that lost the
   connection continues where it stopped.
3. Open **Publish** again to see whether the build is online, to update it, or to **Remove** it. An update
   of a build that is online replaces it at once.

Only this is sent: the pictures you chose, what you typed, and, with **Include the schematic** on, the
schematic of the version you picked with its material list and list of parts. The build script, `DESIGN.md`, chats, references and your worlds stay
on your PC. Builds for Minecraft 1.12 can't be published.
