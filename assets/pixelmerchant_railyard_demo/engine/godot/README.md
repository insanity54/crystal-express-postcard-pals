# RAILYARD free demo for Godot 4.4

Open this folder (`project.godot`) in **Godot 4.4** or newer and press Play: a loco and two box vans run around a loop with
smooth curves. **Space** reverses the train. Tested headless with Godot 4.4.1.

| File | What it is |
|---|---|
| `railyard_tiles_demo.tres` | The demo TileSet (16x16). Source 0 = `railyard/ry_tiles_16_demo.png`, atlas coords `(id % 16, id / 16)` = the Tiled tile id (same ids as the full kit). Source 2 = 4 gravel cells for the background. Terrain set `rail` (Match Sides) covers ends, straights and tight curves; the 4 smooth curves are TileMapPatterns (`get_pattern(0..3)`). |
| `sample.tscn` + `sample.gd` | The sample map (16x12) and its driver. The sample also supports switches and signals; those pieces are in the full kit. |
| `rail_follow.gd` | Track maths: reads the tile custom data (`kind`, `conn`, `routes`, ...) + `railyard/data/track.json`, traces routes, places cars. Picks the sprite heading from `vehicles.json` (4 directions here, 8 in the full kit). |
| `rail_train.gd` | A train node: drives along the track, stops at buffers / open ends, waits and reverses. Export vars: `consist`, `speed`, `start_cell`, `start_entry`, `start_s`, `dwell`. |
| `railyard/` | Textures, `data/*.json`, vehicle sprites, `godot_index.json`. |

To lay track in the editor: select a TileMapLayer with `railyard_tiles_demo.tres`, open the Terrains tab, pick `rail` and paint;
use the Patterns tab for smooth curves.
