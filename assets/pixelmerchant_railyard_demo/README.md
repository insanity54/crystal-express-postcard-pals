# RAILYARD free demo (16x16 top-down rail kit) by PixelMerchant

A free, working slice of **RAILYARD**: track that actually joins, and a train that runs on it in Godot 4.

## What is in the demo
| Folder | Contents |
|---|---|
| `sprites/track/` | 34 PNGs: 2 straights, 4 tight curves (one tile), 4 smooth 2x2 curves as 16 part tiles + 4 whole 32x32 stamps, 4 open ends, 4 buffer stops |
| `sprites/vehicles/` | 8 strips: diesel loco + box van in 4 directions (n, e, s, w), 4 wheel frames each (`<name>_32x4.png` = four 32x32 frames side by side, pivot at 16,16) |
| `engine/godot/` | Godot 4.4 project: `railyard_tiles_demo.tres` TileSet (custom data, `rail` terrain, 4 smooth-curve patterns) + a sample loop with a running train (`rail_follow.gd`, `rail_train.gd`) |
| `engine/tiled/` | Tiled 1.10+ tileset `railyard_demo.tsx` (tile properties, Wang set `rail`) + map `railyard_demo.tmx` |
| `data/` | `track.json` (every piece: connected edges, routes, centreline polylines), `vehicles.json` (bogie/coupler offsets per heading), `TRAIN_SPACING.md` |
| `palette/` | The Pixelmerchant-32 palette (.gpl, .hex, swatch) |

All art is 1x (16 px grid; vehicles on a 32x32 canvas). Scale by whole numbers with nearest-neighbour filtering.

## Rules that make it snap
- Every connecting edge of every track piece is the same cross-section, so any piece joins any other piece.
- Edge mask bits: N = 1, E = 2, S = 4, W = 8. A piece's `conn` property (Tiled and Godot) is its mask.
- Smooth curves cross tile edges diagonally, so place them as a 2x2 block (Godot pattern, Tiled stamp, or the `_32` PNG).
- Trains: cars are spaced pivot-to-pivot 25 px (loco to wagon) and 24 px (wagon to wagon). See `data/TRAIN_SPACING.md`.

## Not in the demo (in the full kit)
Switches with moving points (tight and smooth), diamond crossing, level crossings with barriers, block and chain signals,
station platforms (autotile), buildings, loaders, props, UI icons, 7 vehicles in **8 directions** (loco, ore hopper with
6 ore loads, tank, box van, coach, armored car, flatbed carrying 21 cargo items), Night / GB-4 / 1-bit palettes with a Godot
palette-swap shader, and the full Godot sample (switches you can click, signals that react to the train).
Demo maps and tile ids open unchanged with the full tileset.

Made with AI assistance (see LICENSE.txt). Art: PixelMerchant.
