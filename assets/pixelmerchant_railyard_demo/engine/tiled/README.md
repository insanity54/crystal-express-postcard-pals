# RAILYARD free demo for Tiled 1.10+

- `railyard_demo.tsx`: tileset on `ry_tiles_16_demo.png`. Tile ids are the same as in the full kit (cells that are not in the
  demo are empty), so maps made with the demo open unchanged with the full `railyard.tsx`.
- Tile properties: `kind`, `conn` (edge mask N1 E2 S4 W8), `routes`, `name`, `frame`, `stamp`/`part` for smooth-curve parts,
  `stop_px` for dead ends.
- Wang set `rail` (edge): paint track with the Terrain brush. It places ends, straights and tight curves. Smooth curves are 2x2
  blocks: place their 4 part tiles (`ry_track_bigcurve_<es|sw|nw|ne>_<tl|tr|bl|br>_16`) as a stamp.
- `railyard_demo.tmx`: the demo map (16x12), one `track` layer. No floor is included; put any floor layer below.
