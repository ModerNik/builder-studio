# Planning tools

> Place a build in a real world, collect references, draft several directions at once, and look up
> blocks and prefabs.

Open **Location** and **Refs** from a build's screen tabs (`Ctrl 4`, `Ctrl 5`). Open **Labs** from the flask icon in the title bar.

## Build location (3D world map)

`/build/<name>/site`: explore a real Minecraft world in 3D and set where the build sits.

1. On first open, choose a Minecraft world save (or browse to any world folder), then pick a dimension (**Overworld**, **Nether**, **End**). Your chosen world and all Location settings are remembered automatically across restarts.
2. Navigate freely in **3D**, **Iso**, or **2D** (`1 / 2 / 3`, drag to orbit, right-drag to pan, WASD to fly, or jump to **Spawn** / **Player** / coordinates).
3. The right rail adapts automatically:
   - **Scout terrain** _(before a draft exists)_: Shift-drag on the terrain to draw the area, drag the corner handles to resize it, nudge it with the arrow keys, and set the terrain margin.
   - **Place build** _(once a `.litematic` draft exists)_: previews your 3D build directly on the terrain; move it with the X/Y/Z arrows (X and Z in 2D) or the arrow keys, press **Ground** to set it on the terrain, rotate in 90° steps (`R`), and slice the build layer-by-layer with the right-side layer slider (`[` / `]`).
4. In the **Nether**, the bedrock roof and everything above it are hidden so you can see the caverns. Turn on **Bedrock roof and above** (the brick wall in the map toolbar) to show them, for example to place a build on the roof; the ground height then follows the roof.
5. Turn on **Lock position** (the padlock in the map toolbar) to hold the area or build in place: the handles disappear, and the position fields, arrow keys and rotation do nothing until you unlock it.
6. Click **Render in this world** (the camera in the map toolbar) to open Render Studio with the placed build standing in the world: the terrain within the margin (up to 96 blocks) around it, the build turned as placed. It shows the draft as saved, without unsaved hand edits.
7. Click **Save location** to write `builds/<name>/data/terrain.npz` + `data/site.json` and update `ORIGIN` in `build.py`.

Or ask the assistant to place the build: it can list your worlds, read the ground heights and save the location for you.

Builder Studio reads only cached copies of region files and never writes to a world save.

## References

`/build/<name>/refs`: the build's visual reference board, kept in `builds/<name>/refs/` (images plus
`index.json`).

- Paste a screenshot anywhere on the board (`Ctrl+V`), drop images or web links, or use **Add
  images**, **Add link**, and **Add note**.
- Filter by **All / Images / Links / Notes** and search by note, filename, or URL.
- Image cards stay visual-first: empty notes stay hidden at rest, and clicking any filled caption or
  hovering the card lets you edit notes inline. Click an image to open the zoomable Lightbox with
  dimensions, **Copy image**, and inline caption editing.
- Toggle **Attach to chat** on any image, link, or note (or from the Lightbox) to queue it directly
  into the assistant composer's references chip — synced live with the composer's attach menu.
- A deleted image goes to the Recycle Bin and is removed from `refs/index.json`; if an image file is
  removed on disk, the board flags it as missing without breaking the rest of the board.
- Or ask the assistant to add, edit or remove items on the board. It can also download an image from a
  public web address, but not from this PC or your local network.

## Variants (experimental)

> Off by default. Turn it on in **Settings → Experimental**. It adds the **Variants** tab (`Ctrl 3`) to
> your builds, and lets the assistant start variants in new chats. It is being reworked and may change.
> Turning it off keeps the files your variants wrote.

`/build/<name>/variants`: draft 2 to 6 directions at once from one brief or one piece of feedback.
Works with Claude, Codex or Ollama (not yet with Antigravity or OpenCode), on the provider picked in Settings.

- Each lane (A, B, C and so on) is its own assistant session with its own direction line. Lanes fork the
  Agent panel's session when one is open, or start fresh.
- Lane A copies `<script>.py` to `<script>_A.py`, runs it with `--name <script>_A`, and may write
  nothing else. Builder Studio denies any other write, any Git change and any other build name,
  whatever the prompt says.
- Or ask the assistant to start variants. They always start fresh, and you follow them on this screen.
- Lanes sit side by side, each with its job cards, permission asks and a follow-up box.
- **Send N to Review** opens one Review with each lane's newest `*_L` file.
- **Settings → Experimental → Variants drafted at once** sets how many run at once for each build
  (2–6, default 3). Several builds can draft variants at the same time.
  More is faster but uses more of your plan; the meter adds up their cost.

Why not a Git worktree per lane: an editable engine install would ignore its edits, it would miss
uncommitted work, and its outputs would fall outside `builds/<name>/out/`.

## Labs

The flask icon: read-only lookups that help you and the assistant pick materials.

| Tab             | Shows                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Palette**     | Block strips, gradients (ramps) with their shade check, the nearest blocks to a color or block, blends, and the style swatches |
| **Kit catalog** | The engine's `docs/catalog.md` beside its scene sheets                                                                         |
| **Prefabs**     | The `assets/` library on its preview sheets, filtered by category and kind. Click one to copy its id                           |
