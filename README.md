# Crystal Express: Postcard Pals (Prototype)

A cute multiplayer browser game inspired by LEGO logo + postal trains.

## Concept
- Players draw **postcards** in a 1990s MS Paint-style canvas and send them by train.
- The postcard editor is a 3D, flippable card: draw on the **art side**, then flip the postcard (drag its border or use the side buttons) to see and fill in the **postage side**. The **Art side** / **Postage side** buttons are always visible; there is no Finish Drawing step (and no spin slider). Flip back to the art side at any time to keep drawing.
- The postage side has **TO:** (destination station dropdown) and **FROM:** (player name) fields plus a stamp box showing the affixed stamp.
- Sending a postcard requires an **affixed postage stamp** and costs **no crystals**; the stamp is consumed when the postcard is sent. After send succeeds, the postcard editor fades/scales away, an enlarged animated mailbox-closing sequence (`client/assets/mailbox-close-anim/*`, quantized from `assets/mailbox-close-anim_PixyFantasy/`) holds on its first frame until the entrance transition finishes (~420ms) and then plays centered in the Postcard tab, and a **Send Another Postcard** button fades in below it; clicking it fades out the mailbox and restores the fresh postcard editor. Switching to any other tab while the mailbox sent state is showing automatically dismisses/cleans up the sent animation and returns the Postcard tab to the fresh editor; loading a pocketed postcard into the editor also cancels any lingering sent animation/timers so the loaded postcard stays visible and editable.
- Stamps and postage packs are bought at the **Post Office** (one extra building beside the rails). Players must physically be at the Post Office (arrive by train) to buy packs. The pack cards appear in the **YOU ARE HERE** tab while at the Post Office; the **Postage** tab shows your stamp inventory and rarity table plus a hint telling you to buy packs at the Post Office via YOU ARE HERE (it does not display pack purchase cards).
- Postage packs contain random stamps chosen by weighted rarity.
- A new **Art Gallery** building stands beside the rails. It has **99 display pedestals** holding postcards ranked by rating (highest in slot 0, second highest in slot 1, etc.). Players physically at the Art Gallery can browse the 99 slots and contribute crystals (+1 / +5 / +10) to increase any postcard's rating. Postcards remain on display for **20 days**, after which they are automatically sent by train mail to a random station. Submitting new postcards to the gallery is currently not an option.
- Players start with **0 blank postcards** and buy them in the **Postcard** tab: **1 postcard for 3 RP**, **5 for 12 RP**, or **15 for 27 RP** (buttons disabled when RP is insufficient). A fresh postcard send or pocketing a newly edited postcard consumes 1 blank postcard; editing/re-pocketing/resending an existing pocketed card does not consume another blank. The **Pocket** tab has a special **Blank postcards** inventory slot showing how many blank postcards the player owns. If the player has 0 blank postcards and is not editing an existing pocketed card, the `Draw your postcard` editor is hidden and replaced by **“You are out of postcards!”** with the three bundle buy buttons.
- In the Postcard editor, **Pocket Postcard** saves the current postcard (composed art-side PNG, destination station, existing stamp stack/cancellation layers, and any affixed unsent stamp) into a pocket slot without sending it, retaining all edits; saving an existing pocketed card updates that same card/slot. The editor then resets for a fresh card and shows “pocketed/saved in slot N — edits kept.”
- Delivered postcards can be **pocketed** from a station mailbox (third option in the mail modal). The **Pocket** tab has **16 spots** for postcards. Pocketed postcards have **Edit** (load the postcard into the Postcard editor to draw over the existing art, lift stamps for 100 RP each, affix a new stamp, and send it again) and **Recycle (+10 RP)**. Stamps can only be lifted from the Postcard editor, not from the Pocket tab. Recycling any postcard opens a confirmation modal showing the postcard's art side with **“Are you sure you want to recycle this postcard?”** and a recycle icon **Recycle** button plus **Cancel**. Clicking a pocket card's postcard artwork flips it between the art side and the postage side (toggle); the postage side shows its accumulated stamp stack and cancellation marks. Clicking Edit keeps the postcard in the pocket while it is being edited; it is only removed from the pocket once the new send actually succeeds.
- **Cancellation marks & stamp stacking:** each mailed send adds one stamp to the postcard's stamp stack (bottom -> top) and one permanent cancellation-mark layer with its own random small `x`/`y` percentage translation and rotation, unique among postcards/marks and persisted in `cancel_json` as an array of `{x, y, rot, masked}` layers. Stamps and cancellation marks are both accumulative: up to **64 stamps** and **64 cancellation marks** per postcard. A postcard at either limit is damaged and unfit to send through the mail — the Post Office refuses it. Cancellation marks are permanent; stamps can be lifted from the top of the stack one at a time (most recent to oldest) for **100 RP each**. Lifting a stamp marks its cancellation layer `masked`, rendering it through an inverted `client/assets/stamp.png` mask so the ink on the lifted stamp leaves with the stamp and only the left/right extremities outside the stamp silhouette remain on the postcard at the previous stamp position. The mark uses the clean ink texture `client/assets/cancelled-lines-3.png` scaled to `calc(200% - 10px)` width with preserved aspect ratio at 0.6 opacity with CSS `mix-blend-mode: multiply` (DOM equivalent of `Phaser.BlendModes.MULTIPLY`). Cancelled stamps cannot mail postcards; lifted copies are collectibles in the Postage tab, rendered with lines masked to stamp pixels and retaining the same translation/rotation.
- Crystals are bought in packs (300 / 3000 / 30000) via **BTCPay Server** (`https://btcpayserver.grimtech.net`).
- The train loops around a single track. Its position is authoritative on the server and synced to all clients via Socket.IO.
- There are **8 station positions** on the loop:
  - 3 GM-owned stations (always operating, shown as fully built buildings)
  - 5 unclaimed plots players can buy for **500 crystals**
- Stations are spread over the straight sections of the loop. Each station has a `station.png` building beside the track (4 frames: 3 construction stages + 1 finished building).
- Building a station takes **5 seconds** (construction frames progress + dust puffs).
- Players can send postcards to a specific station or a random active station.
- Opened postcards can be recycled into **Recycled Paper (RP)**.
- **50 RP = 1 Ticket**. Tickets are for station upgrades (upgrade spending is stubbed for MVP).
- The first tab, **📍 YOU ARE HERE**, is a contextual location tab that shows where the player currently is (station, Post Office, Art Gallery, waiting/riding the train) and the actions available there: station claim/mailbox, Post Office link, Art Gallery pedestals/contributions/pocket submissions, and travel. While aboard the train it shows a **Play Train Whistle** button that randomly plays `client/assets/sfx/train-whistle1.mp3` or `train-whistle2.mp3`; only one whistle plays at a time and repeated presses are ignored until the current playback ends. The old separate Station and Gallery tabs were removed and folded into this tab.
- **PT Job** (formerly the Minigame tab): its tab button uses the `client/assets/shovel.png` icon (palette-quantised from `assets/shovel.png`) instead of the puzzle-piece emoji. The 9x9 match-3 puzzle uses train parts (gear/wheel, coal, hard hat, red flag, postcard, and recycle symbol). All symbols use PNG icons instead of emoji: `client/assets/gear.png`, `client/assets/coal.png`, `client/assets/hardhat.png`, `client/assets/flag-red.png` (cropped from `assets/flags.png`), `client/assets/recycle.png` (from `assets/recycle.png`), and `client/assets/postcard2.png` (copied from `assets/postcard2.png`) in place of the former blue crystal. Swap adjacent symbols by clicking two tiles or dragging a symbol onto an adjacent tile; tiles have no visible borders/backgrounds (their square hitboxes remain). Earn RP. Medium is the only difficulty; opening the PT Job tab for the first time automatically starts a game. Every normal match plays a randomly chosen pop sound from `client/assets/sfx/` (`pop-1.mp3`, `pop-4.mp3`, `pop-5.mp3` normalized from `assets/sfx/pops-5.mp3`; `big-pop.mp3` is kept separate). **Blue crystals** are a rare special tile with a 1-in-100 spawn chance on each generated/refilled tile (`client/assets/blue-crystal-neu.png`); lining up 3+ in a row or column makes each blue crystal explode with the 6-frame `client/assets/explosion-sheet.png` animation (from `assets/explosion-sheet.png`, 192x32 = 32x32 frames), clearing every adjacent tile (8 neighbors) and playing `client/assets/sfx/pop-sparkle.mp3` (copied from `assets/sfx/pop-sparkle.mp3`). Explosion-cleared tiles count toward score/RP and trigger gravity/refill chains like normal matches. When no adjacent swap can produce a match (no moves left), the shift ends: `client/assets/sfx/task-complete.mp3` (copied from `assets/sfx/task-complete.mp3`) plays, the board is disabled (`mg-grid.game-over` pointer-events off), green **SHIFT COMPLETE** text overlays the game area, the task-complete message shows the RP earned, and the player receives **+1 crystal** (emitted via `minigame:shift-complete` and persisted server-side). Starting a new game clears the overlay and re-enables the board.

## Art/Color Policy

- **Optimized fire sheet (`assets/fire.png` / `client/assets/fire.png`):** derived from `assets/9.png` (800×800, 8×8 cells of 100×100 with 16×32 flames at cell offset 45,37). Frames are trimmed and packed into a compact 8×8 grid of 16×32 frames (128×256) and palette-quantised to PICO-8 Secret Palette colors, preserving frame order and transparent padding.**Strict PICO-8 Secret Palette only** (32 colors). No other colors allowed in UI, canvas, or Phaser rendering.
Source: https://lospec.com/palette-list/pico-8-secret-palette

Third-party pixel art used by the game (RAILYARD tracks/vehicles, villagers, postage stamps, postcard faces, post office, art gallery) is quantised to the nearest PICO-8 Secret Palette color in `client/assets/`; the original files under `assets/` and `assets/pixelmerchant_railyard_demo/` are untouched. `station.png` already uses PICO-8 colors. `client/assets/post-office.png`, `client/assets/art-gallery.png` and the postcard faces use only PICO-8 palette colors; the `client/assets/gweirdos/*.png` stamp artworks were generated from every `assets/gweirdos/*.xcf` (001–075) and quantised to the palette.
- **UI theme (RPG GUI v1–inspired):** panels, dialogs and tab bodies use parchment textures and dark-wood bars (`client/assets/ui/parchment.png`, `client/assets/ui/wood.png`), and buttons use 9-slice dark RPG button bars (`client/assets/ui/btn.png`, `client/assets/ui/btn_primary.png`), all palette-quantised from `assets/rpg_gui_v1/*`. The tab bar is a wood strip with outlined pill tab buttons (no bottom colored underline or thumbnail look); the tab row uses the same parchment/wood palette, and the PT Job tab carries the shovel icon. Third-party RPG GUI construction kit assets are by Lamoot under CC-BY 3.0 (from `assets/rpg_gui_v1/`).

## Track layout (LDtk) + train
- Level editor file: **`client/world/crystal-express.ldtk`** (LDtk 1.5.3 JSON). Open it in LDtk to tweak the loop.
- Tileset: `client/assets/track/ry_tiles_16_demo.png` (RAILYARD demo 16x16 track tiles, 16 columns x 5 rows, tile ids follow the demo tileset).
- Layer name: **`Tracks`** (a normal LDtk Tiles layer). Paint straights and tight curves normally; smooth curves are **2x2 stamps** of the bigcurve part tiles (`es`, `sw`, `ne`, `nw`).
  - `es` stamp at a top-left corner, `sw` top-right, `nw` bottom-right, `ne` bottom-left (clockwise loop).
- The game reads the `.ldtk` file at page load, renders every tile in the `Tracks` layer, and `client/track.js` traces the longest closed loop from the tile connections to get the train's centreline. Tweak the layout in LDtk, reload the page, and the train will follow the new loop.
- Stations (8 total) are placed on the loop's straight sections by the server (`computeStationPlacements` in `server/index.ts`, using the same LDtk trace as the client): 3 GM stations (Grand Central, Pine Junction, Harbor Stop) + 5 unclaimed plots. Each station's building is placed 32px inside the track next to its station dot (`client/assets/station.png`, 4 frames: 0-2 construction, 3 built).
- Train: red loco (`ry_veh_loco_*`) + 2 green box vans (`ry_veh_van_*`) as top-down 32x32 sprites.
  - 2 orientations, 4 directions: horizontal = `e`/`w`, vertical = `s`/`n` (sprites `ry_veh_<kind>_<dir>_32x4.png`, 4 wheel frames each). The locomotive sheets are copied from `assets/engines/` into `client/assets/vehicles/` (cache-busted with `?v=2` on load); the vans remain in `client/assets/vehicles/`.
  - Cars follow the centreline with straight-line (chord) pivot spacing: loco->van 25px, van->van 24px (per the RAILYARD `TRAIN_SPACING.md`).
  - Wheel frame plays in reverse order (`3 - floor(distance along track) % 4`), held at frame 0 while stopped at a station.

## Stack
- **Bun** (runtime + package manager)
- **Socket.IO** (real-time train/mail/state sync)
- **Phaser 3** (map/track/train/station visuals)
- **Vanilla HTML/CSS/JS** client (served by the Bun server)
- **BTCPay Server** for crystal purchases (API stub in prototype)

## Trees, Ponds & Flowers (LDtk entity layers)
- `client/assets/trees.png` (2x2 grid of 48x48 trees), `client/assets/ponds.png` (small animated pond frames at x=0 and x=96 on row 0, 32x32 each) and `client/assets/flowers.png` (from `assets/flowers.png`, PICO-8 palette; 8x3 grid of 32x32 flower sprites).
- In `client/world/crystal-express.ldtk` there are three Entity layers:
  - `Trees`: entities `Tree1`..`Tree4` (48x48, one per tree in trees.png)
  - `Ponds`: entity `Pond` (32x32, animated with 2 frames from `client/assets/pond-small.png`, played at 3 fps)
  - `Flowers`: entities `Flower01`..`Flower24` (32x32, one per flower sprite in flowers.png)
- Place/move/delete these entities in LDtk freely; the game reads them when loading the level (ponds under the track, flowers just above the grass, trees y-sorted).
- Station auto-placement avoids tree/pond rectangles read from the same LDtk file.

## Layout-aware station auto-placement
- The server traces the LDtk loop and searches straight sections for 48x48 station building spots that fit inside the level, don't overlap any rail tile, decor (trees/ponds), or each other, and spreads the 8 chosen spots around the loop using multi-start farthest-first selection. Each station stores its own building normal `(nx, ny)` (either side of the track is allowed), sent to the client with the station data.
- The **Post Office** is placed after the 8 stations so their IDs/ownership remain stable; it uses the same track-normal placement search with a 36x36 footprint, choosing the spot farthest from every station while staying inside the level and clear of rail tiles, decor and station buildings. It is sent in `init` as `postOffice` with sentinel id `-1` (separate from the 8 stations). Like stations, it has a stop dot on the track (pink `dot-postoffice`) and its building is clickable to select it / show the selection box and ring (the YOU ARE HERE tab shows current-location actions). `client/assets/paper.png` replaces the ♻️ emoji as the RP icon in the top bar, and `client/assets/square_blue_crystal.png` replaces the 💎 emoji everywhere in the UI.
- The **Art Gallery** is placed the same way after the Post Office with a 32x32 footprint and sentinel id `-2`, keeping clear of the track, decor, the 8 station buildings and the Post Office while staying inside the level bounds. It is sent in `init` as `gallery` along with `galleryConfig` (`slots: 99`, `submitCostCrystals: 5`, `pedestalMs: 20 days`).
- Client station, Post Office and Art Gallery labels use collision-avoiding placement around their building (against rail tiles, other buildings, the map title and all previously placed building labels). If nearby candidates are crowded, placement expands sideways/outward and finally scans the whole level for the closest spot that still overlaps no other building label, so building labels never overlap each other; player name tags relocate around the fixed building-label layout.

## Stations
- Art: `client/assets/station.png` (from `assets/station.png`), 96x96 = 4 frames of 48x48: frames 0, 1, 2 are construction stages, frame 3 is fully built.
- Frame logic (`stationBuildingFrame` in `client/main.js`): GM/active = 3, building = 0/1/2 by elapsed build time (5s), unclaimed = 0 (foundation plot).
- Each station is a 48x48 building beside the track (32px inward from the track centre) with a small state-colored dot on the track and a name label placed outside the building on the meadow side. Click the building to inspect/claim it. Players standing at stations, the Post Office or the Art Gallery are placed near the building door when clear, otherwise on the closest non-track spot just outside the building footprint (rings + whole-level fallback), so villagers are never placed on rail tiles.

## Villagers (people in the world), stations & travel
- Art: `client/assets/RTS/villagers.png` (from `assets/RTS/villagers.png`, quantised to PICO-8 Secret Palette). Sheet is 8 villager types (columns) x 11 color rows, 16x16 each.
- The server tracks one villager per connected player in `people` (in-memory) with `stationId`, `ridingTo`, `aboard`. New players start at a GM station (spread across GM stations) and stand in front of that station building. The server broadcasts `people:update` on join/leave/travel/rename. The local player's own map name tag has a green background (other players' tags stay white).
- **Travel:** in the YOU ARE HERE tab pick a destination (any station, the Post Office, or the Art Gallery) + click `Ride train (1 🎟️)`. Costs 1 ticket (from 50 RP exchange). The player waits at their current location until the train stops there (boards and is shown riding on one of the green vans with their name tag), then alights at the destination (`travel:update` messages keep them posted). Train stops are triggered by GM/active stations, the Post Office/Art Gallery when someone is waiting/riding or mail is waiting there, waiting/delivered mail at stations, and waiting/riding players.
- **Station mailboxes:** you can only check a station's mailbox when you are physically at that station (arriving by train; not while aboard). Every station owned by the Game Master can be checked by any player while there; player-owned stations remain owner-only. The **Check mailbox** button is disabled when you are not at the selected station, and the server rejects remote `station:collect` requests. Opening a delivered postcard from the inbox list displays it in a centered **mail modal** with the postcard image and three options inside the modal: **Pocket**, **Recycle (+10 RP)**, and **Close** (it also closes via backdrop click or Escape). Pocketed/recycled postcards disappear from the station inbox. After **Pocket** or **Recycle** finishes its animation on a modal postcard, the modal stays open and automatically transitions (image/meta slide/fade in) to the next remaining postcard in the station mailbox; it closes only when no postcards remain.
- **Postcards:** sending a postcard creates it in `waiting` status at the sender's current station or the Post Office (must not be aboard the train). Waiting postcards appear as mailbags piled in front of that location (`client/assets/mailbag-station.png`, 14x16, palette-quantised from `mailbag.png`). When the train next stops there it picks waiting postcards up (`in_transit`, shown in the train's green vans as 1 mailbag per 5 hauled / min 1) and delivers them when it stops at their destination station (`delivered`). `mail:update` keeps the mailbags in sync.
- Mailbags on the train (`client/assets/mailbag-small.png`, 9x10) use `ceil(letters/5)` for >0 mail, split across the two green vans (max 3 per van).

## Postage, stamps & the 3D postcard
- **Stamp outline / backing:** `client/assets/stamp2.png` (192x206, from `assets/stamp2.png`, palette-quantised) is used as the stamp outline/frame in the UI; there is no CSS border or card outline around stamps. Artwork sits inside the stamp2 frame. The editor stamp modal's latest cancelled-stamp preview uses `client/assets/stamp.png` (192x206, palette silhouette with alpha) as its border instead of the grey stamp2 frame, with the cancellation lines drawn inside the stamp silhouette.
- **Stamp artwork:** `assets/gweirdos/001.png` … `075.png` (64x64), generated from all 75 `assets/gweirdos/*.xcf` files and quantised into `client/assets/gweirdos/`; each stamp composes stamp2.png with a gweirdo artwork.
- **Catalog:** `postage.json` defines `rarities` (with `stars`), `stamps` (id, name, rarity, art URL for 001–075) and `packs`. Served to clients in `init` as `postage`.
- **Prime-based rarity (weighted tier roll, then uniform stamp within tier):** rarity is determined by whether the stamp number is prime. Non-prime numbers are Common; primes 2–37 are Prime; primes 41–73 are Rare Prime. Each prime stamp is individually rarer per pack than any non-prime, and larger primes are rarer still:

  | Internal rarity | Criterion (stamp number) | Pack tier weight | Stamps | Per-stamp pack chance | Star display |
  |---|---|---:|---:|---:|---|
  | `common` | not prime | 80% | 54 | 1.48% | no stars |
  | `prime` | prime ≤ 37 (2,3,5,7,11,13,17,19,23,29,31,37) | 12% (12 stamps) | 12 | 1.00% | 2 blue stars |
  | `rare-prime` | prime ≥ 41 (41,43,47,53,59,61,67,71,73) | 8% (9 stamps) | 9 | 0.89% | 3 blue stars |

  Rarity names are internal/accessibility only — the UI shows **blue stars** instead of Common/Uncommon/Rare text; more blue stars means rarer, and common stamps show no stars. All displayed stars use `client/assets/stars/blue-star.png` (palette-mapped from `assets/stars/`).
- **Postage tab stamp appearance:** each owned stamp uses `stamp2.png` as its outline (no outline/border on the stamp or card). The stamp name is overlaid above stamp2.png and below the art near the bottom; the star rarity row is overlaid on the bottom-right; the owned count is in a blue circular badge on the top-left. The pack odds line uses the same star icons with percentages/counts instead of rarity text, and the stamp picker modal uses the same stamp rendering.

- **Postage packs (bought at the Post Office only, with crystals):**

  | Pack | Stamps | Cost |
  |---|---:|---:|
  | Postcard Pack | 3 | 25 💎 |
  | Collector Pack | 10 | 70 💎 |
  | Sorting Box | 25 | 150 💎 |

- The server's `postage:buy` handler rejects purchases unless the player is physically at the Post Office (station id `-1`, not aboard the train), rolls each stamp by rarity weight then uniform within the tier, updates the player's stamp inventory, and persists both crystals and `player_stamps` counts.
- **Postcard faces:** `client/assets/postcard-art-side.png` and `client/assets/postcard-postage-side.png` (both 296x206, PICO-8 palette). The art drawing canvas is 264x176 at postcard offset (16,16). The postage side has a stamp box at bbox (229,19)–(274,64), TO line at y=101 (x 144..265) and FROM line at y=173 (x 144..265).
- **Editor:** `Write Postcard` (Postcard tab) shows the art side canvas with the MS Paint-style tools. The **Art side** and **Postage side** buttons are always visible (there is no spin slider); the card can be spun continuously (`rotateY 0°..180°`) by dragging its border or using the side buttons. Drawing is only active when the card is at the art side (`0°`); spin to the postage side to access the destination dropdown and stamp box. The postage side's TO dropdown is the destination selector — it lists the active stations plus a **Random station** option (there is no separate checkbox), FROM shows the player's name, and the stamp box renders the accumulated stamp stack, all permanent cancellation-mark layers, and the newly affixed stamp stacked above them. Clicking the stamp box on the postage side opens the **stamp modal**, which shows the single latest/top cancelled stamp with its cancellation lines displayed inside the `stamp.png` alpha silhouette (no bordered stack card); when more than one cancelled stamp is stacked, a count badge and note indicate how many are hidden beneath the latest stamp, while a single stamp shows no stack count or stack note. All cancellation lines remain visible on the postcard. Lifting the latest stamp costs **100 RP** (button disabled if the player has fewer than 100 RP; server also rejects insufficient RP) and moves it into the collectible Cancelled Stamps section; after lifting it, the next stamp becomes the latest. The player's own stamps are listed below; picking one affixes it atop the existing stack. When no stamps remain, masked cancellation lines show only their left/right extremities. The modal closes via picking a stamp, the Close button, clicking the backdrop, or Escape. Send requires an affixed stamp in inventory and refuses damaged postcards at the 64-stamp or 64-cancellation limit. The paint toolbar includes an icon-only **Undo** button (using `client/assets/undo.png`) in the same row as the drawing tools, with a one-action history: undo restores the state before the most recent stroke/shape/fill/text action, and pressing it again toggles to **Redo** (undoing the undo; the icon mirrors and the tooltip updates); a new action replaces the previous history. The Clear button was removed from the toolbar.
- On send, the client composites the art-side frame over a 296x206 offscreen canvas with the 264x176 drawing at (16,16) and sends that PNG as `imageData`; fresh sends consume 1 blank postcard and one affixed `stampId` from `player_stamps`, while reused pocketed cards consume no blank postcard. The server stores `stamp_id`, `stamps_json` (full stamp stack) and `cancel_json` (array of accumulated cancellation layers) on the postcard row, and costs no crystals. Reusing a pocketed card inherits its stamp stack and cancellation layers and appends the new stamp plus a fresh random cancellation layer; it rejects with a damaged-postcard error when either list already has 64 entries (without consuming the stamp).
- **Postage tab:** lists each owned stamp as a borderless stamp2.png-outlined stamp with art, name near the bottom, star rarity display bottom-right, and blue count badge top-left; shows the star/percentage rarity table; shows a **Cancelled Stamps** collectible grid whose stamps render the cancellation mark masked to stamp pixels (using the stored random transform) and cannot be selected to mail postcards; shows a location-aware hint pointing to the Post Office and YOU ARE HERE tab for buying packs, but does not render pack cards. Pack cards and pack-opening results live in the YOU ARE HERE tab's Post Office panel while the player is at the Post Office; Buy buttons are enabled only there and when the player has enough crystals.
- **Responsive phone layout:** below `820px` viewport width, the game canvas takes the top **1/3** of the screen (`#game-container` / `.game-panel` 33.333dvh) and the controls panel (`.side-panel`) docks to the bottom **2/3** full-width (`66.667dvh`); the map hint/footer are hidden and the topbar/tabs are compacted. Desktop keeps the full-bleed game behind the right-side controls panel.

## Art Gallery
- **Building:** `client/assets/art-gallery.png` (32x32, palette-pixel art) placed beside the track as special location id `-2` ("Art Gallery"), separate from the 8 stations and Post Office. Like stations and the Post Office, it has a stop dot on the track (coral `dot-gallery`) and its building is clickable to select it with the red selection box/ring; when at the Art Gallery, the first **YOU ARE HERE** tab shows the Art Gallery panel with pedestals and actions. Travel to/from it uses the normal ticket + train system, and people standing there render like station villagers.
- **At the Art Gallery (YOU ARE HERE tab):** the gallery panel only appears when the player is physically at the gallery. The server `gallery:browse` returns a `gallery:state` snapshot containing all **99 pedestals** (`slots` array of length 99, `null` for empty slots). The client renders 99 pedestal cards; occupied pedestals show the postcard image, artist name, rating in crystals, time remaining and `+1 💎` / `+5 💎` / `+10 💎` contribution buttons. Empty pedestals are shown as dashed slot cards. Submitting new postcards to the gallery is not currently available (`gallery:submit` returns an error).
- **Recycling animation:** recycling a postcard plays a 5-frame `client/assets/pulverise-particles-sheet.png` burst scaled to crisp nearest-neighbor **256x256** frames (`1280x256` sheet, 5 horizontal 16x16 frames with `image-rendering: pixelated`) centered over the postcard while the postcard image fades out and scales down to zero (**250ms — 2x faster**); server removal/RP credit runs after the animation completes. Works for mailbox postcards in the letter viewer and pocket-card postcards.
- **Pocketing animation:** pocketing a mailbox postcard plays a 3-frame `client/assets/hand-grab.png` hand overlay (48x16 sheet = 3 horizontal 16x16 frames, scaled nearest-neighbor with `image-rendering: pixelated` to **96x96** via `background-size: 288px 96px`). The hand moves up to reach the postcard, shakes very subtly as it grasps (frame swaps through reach -> grasp -> closed pull; ≤0.5px translation / ≤0.25° rotation), then pulls down while fading out in sync with the postcard, which gives a barely perceptible grab shake (≤0.5px / ≤0.15°) before translating/fading down (~760ms).
- **Pocket tab:** shows a special **Blank postcards** slot with the player's blank postcard count (bought in the Postcard tab), plus the player's **16 pocket slots** (occupied cards with flippable postcard artwork, original artist, and **Edit** / **Recycle** actions; stamps cannot be lifted from the Pocket tab; empty slots show `Empty`). Postage-side flips include any saved affixed unsent stamp atop the stack. Clicking/tapping the postcard artwork toggles a 3D flip between the art side and the postage side; the postage side shows accumulated stamps, cancellation layers, destination and origin text. **Edit** emits `pocket:edit`, opens the card in the Postcard editor with the existing art loaded onto the draw canvas, and keeps the card in the pocket while editing; when `letter:send` succeeds with `reusedLetterId`, the server marks the old letter `reused`, empties its pocket slot, and emits `pocket:update` so the card disappears only after the new postcard is actually sent. Stamps are lifted from the Postcard editor's stamp modal via `pocket:lift-stamp` for 100 RP each: it deducts 100 RP, pops the top stamp, keeps the cancellation layer permanently but marks it `masked` (stamp-silhouette subtraction leaves only edge ink), inserts a `player_cancelled_stamps` collectible with that layer's transform, updates the pocket/player/Postage UI, and leaves older stack stamps liftable in order. **Recycle** opens the recycle confirmation modal first; confirming emits `pocket:recycle`, removes the card and grants +10 RP. Pocket state is persisted in `player_pocket` and sent via `init` / `pocket:update`; pool-free slots are updated (never deleted).
- **Reusing a pocketed postcard:** after **Edit**, draw over the loaded art, spin to the postage side, optionally lift stamps (newest first) in the stamp modal, or affix one of your own stamps atop the existing stack, and press **Send Postcard**. The new send creates a new postcard inheriting all previous stamps and cancellation layers plus the new top stamp and a fresh cancellation layer; the old pocket letter is marked `reused`.
- **Ranking:** active displayed entries are sorted by `rating` descending; ties break by earlier `submitted_at`, then id. Highest rated takes slot 0, second highest slot 1, etc. Slots are derived dynamically from the sorted list (not stored), so every submission, contribution or expiry re-ranks all 99 pedestals immediately.
- **Viewer contributions:** players at the gallery can emit `gallery:contribute { entryId, amount }` (UI provides +1, +5, +10 buttons; server validates integer 1–1000 and sufficient crystals, and requires the player to be physically at the gallery). Contribution crystals are deducted from the viewer, added to the entry's `rating`, persisted, and a fresh `gallery:state` is pushed to everyone currently at the gallery. `gallery:contributed` reports the new rating for the confirmation message.
- **20-day expiry:** `expireGalleryEntries()` runs on boot, every 30 seconds, and before gallery/submission requests. Any displayed entry with `expires_at <= now` is marked `status = "expired"` (row and rating preserved for history, never deleted) and its postcard image is released as a waiting mail postcard from `fromStationId = -2` (Art Gallery) to a random station (prefers GM/active/building stations so the mailbox is accessible). The train picks it up at the gallery like any waiting mailbag and delivers it to the destination station mailbox; the original artist/sender name is preserved. Gallery viewers receive an updated state with the expired pedestal now empty/re-ranked.
- **Postcard art/gallery UI:** the submitted postcard is displayed as the 296x206 composite image; expired cards continue through the existing `letters` mail flow and can be viewed/recycled/pocketed in the station mail modal.

## Persistence (SQLite — data is precious)
- All durable state lives in **`data/crystal-express.sqlite`** (SQLite via `bun:sqlite`, WAL mode, `synchronous=FULL`). Optional overrides: `DATA_DIR` or `DB_PATH`.
- **Policy: never delete or truncate the database.** The server only runs `CREATE TABLE IF NOT EXISTS` and `INSERT`/`UPDATE` (no `DELETE`/`DROP`). Keep the `-wal`/`-shm` files alongside it when copying/backing up.
- Tables: `players` (stable id, session token, name, crystals, rp, tickets, blank `postcards` inventory count, villager col/row, current station / riding destination / aboard, timestamps), `stations` (name, owner, status, build_ends_at), `letters` (from/to, composite postcard PNG data URL, status including waiting/in_transit/delivered/opened/recycled/pocketed/submitted, timestamps, plus additive `stamp_id` top stamp, `stamps_json` stamp stack, `cancel_json` accumulated cancellation-layer array and `affixed_stamp_id` stored draft-stamp columns), `player_stamps` (per-player regular stamp inventory counts, additive `CREATE TABLE IF NOT EXISTS`), `player_cancelled_stamps` (lifted cancelled-stamp collectibles with id, player_id, stamp_id, cancel_json, source_letter_id, lifted_at; additive `CREATE TABLE IF NOT EXISTS`), `player_pocket` (per-player 16 slot pocket rows: slot, letter_id, active flag, updated_at; additive `CREATE TABLE IF NOT EXISTS`; emptied slots are updated, not deleted), `gallery_entries` (postcard submissions with image_data, artist, rating, submitted_at, expires_at, status `displayed`/`expired`, released_letter_id; additive `CREATE TABLE IF NOT EXISTS`), `world_state` (train loop position).
- Schema changes are additive only (`CREATE TABLE IF NOT EXISTS` and guarded `ALTER TABLE ... ADD COLUMN` for `letters.stamp_id` / `stamps_json` / `cancel_json` / `affixed_stamp_id` and `players.postcards` via `PRAGMA table_info`); existing rows are preserved and zero-count stamp rows, expired gallery entries and released postcard records are kept rather than deleted. Legacy letters with only `stamp_id` are read as a one-stamp stack and receive a persisted random cancellation transform the first time it is needed.
- **Sessions:** the browser generates a persistent session id in `localStorage` (`crystal-express-session`) and sends it on connect; the same browser reload/reconnect rejoins the same player (id, name, points, station, villager look, stamps). Bots use the same mechanism with a stable per-bot session id.
- On boot the server reloads stations (ownership/status/name), letters (waiting/in-transit/delivered/opened/recycled, including affixed `stamp_id`), player stamp inventories (via their session token on connect), and train position. Data is never dropped/trimmed.

## Run with Tilt (recommended)

Prereqs: `tilt` and `bun` installed.

```bash
tilt up
```

Then open http://localhost:3000

Tilt resources:
- `install` - runs `bun install`
- `server` - runs the Bun + Socket.IO server with hot reload (`--hot`)
- `typecheck` - manual `tsc --noEmit` check

## Simulated players (Tilt resource `sim-players`)
- `bots/simulated-players.mjs` runs 4 lightweight **Socket.IO** bots (no browser/Playwright, negligible CPU compared to headless Chromium). Each bot:
  1. connects directly to the server, renames to Bot Ada / Bot Babbage / Bot Curie / Bot Turing,
  2. when out of stamps, earns a ticket if needed, rides the train to the Post Office (`toStationId: -1`), and buys a Collector Pack (`postage:buy`, using the prototype shop stub to top up crystals if needed),
  3. generates a small SVG postcard-art doodle, affixes one of its owned stamps (`letter:send` with `stampId`), and sends it to a random destination station,
  4. simulates minigame play by awarding small RP chunks (`minigame:reward`) until it has RP, then exchanges 50 RP for a ticket (`rp:exchange`),
  5. picks a random other station, spends the ticket (`player:travel`), waits for the train to pick it up, and logs boarding + arrival before repeating.
- Bots react to socket state (`init`, `people:update`, `player:update`, `travel:update`, etc.), so they exercise the same server paths as real players.
- Toggle the resource in the Tilt UI, or:
  ```bash
  tilt disable sim-players   # stops bots and disconnects them from the game
  tilt enable sim-players    # starts a fresh set of 4 bot sessions
  ```
- Run manually without Tilt:
  ```bash
  bun bots/simulated-players.mjs
  # env options: GAME_URL=http://localhost:3000 SIM_PLAYERS=4
  ```

## Run without Tilt

```bash
bun install
bun run dev
# open http://localhost:3000
```

## Prototype notes / next steps

### BTCPay integration
`POST /api/btcpay/create-invoice` is currently a **stub** that credits crystals directly for local development. To wire real payments:

1. Create a BTCPay store + API key on `https://btcpayserver.grimtech.net`.
2. From the server, call the Greenfield API to create an invoice for the selected pack.
   - `POST /api/v1/stores/{storeId}/invoices` with amount/currency/metadata (`playerId`, `packId`).
3. Return the `checkoutLink` to the client and redirect/open it.
4. Add a webhook endpoint (e.g. `/api/btcpay/webhook`) and verify the BTCPay signature.
5. On `InvoiceSettled` (or confirmed), credit crystals idempotently by invoice id.
6. Persist players/invoices in a real DB (SQLite/Postgres) instead of in-memory maps.

### MVP gaps to build next
- Persistent accounts/auth beyond the localStorage session token (no login/password recovery yet).
- Real station upgrade tree (tickets -> upgrades like faster unloading, capacity, cosmetics).
- Mail delivery history/archive beyond the current letters rows.
- Better "business" rules for when train stops (currently stops at active/GM stations; can be tuned).
- More MS Paint tools (selection, curve, polygon, spray/airbrush, multi-step undo/redo, flood-fill tolerance).
- Postcard viewing permissions/privacy rules.
- Rate limits / anti-spam / moderation for drawings.
- Sound effects and cuter art assets.

## Game rules (prototype defaults)
- 1 postage stamp to send a postcard (no crystal cost; stamp is consumed)
- Postage packs at the Post Office: 3 stamps / 25 💎, 10 / 70 💎, 25 / 150 💎 (prime-based rarity weights 80/12/8)
- Art Gallery: 99 display pedestals with existing ranked entries; viewers at the gallery can contribute 1/5/10+ 💎 to raise rating/ranking; highest rating is slot 0; postcards expire after 20 days and are mailed to a random station; new gallery submissions are currently not an option
- Blank postcards: 1 for 3 RP, 5 for 12 RP, 15 for 27 RP, bought in the Postcard tab and counted in the Pocket's special Blank postcards slot. Fresh sends/pocketed drafts consume 1; editing/re-pocketing/resending an existing pocketed card consumes none. At 0 blank postcards the editor is replaced by “You are out of postcards!” and the bundle buttons (unless editing an existing pocketed card).
- Pocket: 16 slots; pocket delivered postcards from a station mailbox while physically at that station (mail modal Pocket option); pocket card artwork flips between art/postage sides; options are Edit (open in Postcard editor to reuse art, lift stamps for 100 RP each from the editor stamp stack, affix new stamp atop the stack, and send) and Recycle (+10 RP, with a confirmation modal showing the postcard art side). Cancelled stamps are collectibles in the Postage tab and cannot mail postcards
- Cancelled-lines & stamps: accumulated per postcard (up to 64 stamps and 64 cancelled-lines; at either limit the card is damaged and refuses further sending). Each send adds a stamp and a permanent random-positioned cancellation layer; cancelled-lines use 0.6 opacity and multiply blending and are permanent, while stamps can be lifted from most recent to oldest (lifting masks that cancellation layer with `stamp.png` so only left/right ink extremities remain outside the previous stamp position). Lifted collectibles retain the layer transform masked to stamp solid pixels.
- Mailboxes: only checkable while physically at that station
- 500 crystals to claim/build a station
- 5s station build time
- 50 RP = 1 ticket (ride the train to any station, the Post Office, or the Art Gallery)
- Recycle opened postcard = +10 RP
- PT Job reward is credited as RP (capped per award event server-side); completing a shift (no moves left) awards +1 crystal
