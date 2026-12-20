# RAILYARD: train spacing and moving cars along the track

All numbers here are in pixels at 1x and come from `data/vehicles.json`.

## The pivot
Every vehicle sprite is a 32x32 frame. Pixel **(16, 16)** of the frame is the **pivot**: the point where the car's centre
touches the track centreline. To place a car, put the pivot on the centreline and draw the frame with its top-left at
`(round(x - 16), round(y - 16))`.

## How far apart the cars go
Each vehicle has a `coupler_dist` (pivot to coupler face): loco **13**, every wagon **12**.
The distance between two neighbouring pivots is the two coupler distances added:

| Pair | Pivot to pivot |
|---|---|
| loco + any wagon | **25 px** |
| wagon + wagon | **24 px** |

All six wagons (hopper, van, tank, coach, armored, flatbed) use the same numbers, so you can put them in any order.

## Moving a train along the track (step by step)
1. Keep one number for the train: `s`, how far the front car's pivot has travelled along the track centreline (in px).
   Each tick, add the speed to `s` (1 px per frame matches the wheel animation and the BELTWORKS belts).
2. Put the front car's pivot at the point `s` along the centreline.
3. For each next car, walk **backwards** along the centreline from the previous car's pivot until the **straight-line**
   distance between the two pivots equals the spacing (25 or 24). Use the straight-line (chord) distance, not the distance
   along the track: on a curve the chord is what keeps the couplers touching. On the radius-24 smooth curve a 24 px chord
   is 25.1 px of arc, so measuring along the track would leave a gap.
4. For each car, read the track direction (tangent) at its pivot and pick the sprite with the nearest heading:
   `dir = ["e","se","s","sw","w","nw","n","ne"][round(angle / 45) % 8]`, with `angle` in screen degrees (0 = east,
   90 = south, y pointing down).
5. Pick the wheel frame: `frame = (distance travelled / 1 px) % 4` (play it backwards when reversing, hold frame 0 when stopped).
6. Draw cars sorted by their pivot's screen y (north first), so a car further south is drawn over the one behind it.
   Draw each car's cargo right after the car itself (see below).

Pseudocode:
```
pos = s
for i, car in enumerate(train):
    if i > 0:
        gap = train[i-1].coupler_dist + car.coupler_dist      # 25 or 24
        q = pos - gap
        while distance(point_at(q), point_at(pos)) < gap: q -= 0.25
        pos = q
    car.pivot = point_at(pos); car.dir = nearest_dir(tangent_at(pos))
```

## Where the centreline comes from
Every track piece follows one centreline per route: straights run through the tile centre, tight curves are radius 8 about a
tile corner, smooth curves are radius 24 about the corner of a 2x2 block. Chain the pieces of your layout into one path
(a polyline or arc list) and use it for `point_at` / `tangent_at`. `data/track.json` (batch 5, engine files) will list
these centrelines per piece and route in px so you don't have to derive them.

## Cargo
- **Hopper heaps**: draw `sprites/cargo/ry_cargo_heap_<ore>_<dir>_32.png` at the same top-left as the hopper frame, after the
  hopper. One overlay per heading works for all 4 wheel frames.
- **Flatbed items** (the 21 BELTWORKS 8x8 items in `sprites/items/`): two slots per heading. Draw item `k` with its top-left at
  frame position `item_tl` of the slot, in the slot's `draw_order` (0 first).
- **Van**: it is closed; `doors` gives each door's position and an `item_tl` for an item standing on the ground beside the door
  (loader hand-over). Draw that item after the van if `visible`, before it otherwise.

## Known limits
- Tight radius-8 curves are for yards: a 22-26 px car is longer than the curve, so cars overhang it (real trains do too).
- Heading sprites come in 45 degree steps; on a smooth curve a car switches sprite at the 22.5 degree points.
