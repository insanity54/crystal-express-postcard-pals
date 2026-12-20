## RAILYARD sample scene: the engine/tiled sample map (24x17) painted with railyard_tiles.tres, a loco + 3 wagons driven by
## rail_train.gd / rail_follow.gd from the tile data only.
##   left click a switch (tight switch or smooth 2x2 switch) = throw it (blades animate 80 ms per frame; refused while the
##   train holds the switch); Space = reverse the train. auto_demo throws a switch that has stopped the train for 1 s.
## Signals: red while their block is occupied (any car body in a block cell), else green; the chain signal shows amber while
## its turnout is set to the siding (or the blades are moving) and the block is free.
extends Node2D
const RailFollow := preload("res://rail_follow.gd")
const PART := {"tl": Vector2i(0, 0), "tr": Vector2i(1, 0), "bl": Vector2i(0, 1), "br": Vector2i(1, 1)}
const SIG_FRAME := {"red": 0, "amber": 1, "green": 2, "off": 3}
const THROW_S := 0.08
@export var auto_demo := true
## blocks: cells (x0, y0, x1, y1 inclusive rects), the signals that protect them, chain signals watch `turnout` (a switch cell)
@export var blocks: Array = [
	{"name": "station", "rects": [[4, 3, 19, 3]], "signals": [Vector2i(19, 4), Vector2i(4, 2)], "turnout": null},
	{"name": "junction", "rects": [[6, 12, 7, 13], [7, 14, 16, 14]], "signals": [Vector2i(5, 11)], "turnout": Vector2i(6, 12)},
]
var manual := false            # tests / capture call step() themselves
var rf: RailFollow
var cells := {}                # track cells: Vector2i -> [piece, frame] (shared with the train)
var tiles := {}                # "name#frame" -> atlas coords in source 0
var groups := []               # switches: {"cells": [...], "frame_cells": {cell: name}, "frame": 0..3, "target": 0|3, "t": float}
var cell_group := {}
var block_cells := []          # per block: Dictionary of cells
var hover := -1
var marks := []                # [group, colour, time left]
var throws_log := []           # [time, switch key "x,y" (top-left cell), accepted]
var time := 0.0
@onready var track: TileMapLayer = $track
@onready var objects: TileMapLayer = $World/objects
@onready var train = $World/Train
@onready var mark_node: Node2D = $Marks

func _ready() -> void:
	rf = RailFollow.new()
	var src: TileSetAtlasSource = track.tile_set.get_source(0)
	for i in src.get_tiles_count():
		var c := src.get_tile_id(i)
		var td := src.get_tile_data(c, 0)
		var nm := str(td.get_custom_data("name"))
		var key := "%s#%d" % [nm, int(td.get_custom_data("frame"))]
		if not td.get_custom_data("animated") and not tiles.has(key):
			tiles[key] = c
	cells = rf.cells_from_layer(track)
	for c in cells:
		var td := track.get_cell_tile_data(c)
		var k := str(td.get_custom_data("kind"))
		if int(td.get_custom_data("switch_set")) < 0 or not (k == "switch" or k == "bigswitch"):
			continue
		var origin: Vector2i = c
		var gc := [c]
		if k == "bigswitch":
			origin = c - PART[str(td.get_custom_data("part"))]
			gc = [origin, origin + Vector2i(1, 0), origin + Vector2i(0, 1), origin + Vector2i(1, 1)]
		var gi: int = cell_group.get(origin if k == "bigswitch" else c, -1)
		if gi < 0:
			gi = groups.size()
			groups.append({"cells": gc, "frame_cells": {}, "frame": int(td.get_custom_data("switch_set")), "target": 0, "t": 0.0})
			groups[gi]["target"] = groups[gi]["frame"]
			for q in gc:
				cell_group[q] = gi
		groups[gi]["frame_cells"][c] = str(td.get_custom_data("name"))
	for b in blocks:
		var d := {}
		for r in b["rects"]:
			for y in range(r[1], r[3] + 1):
				for x in range(r[0], r[2] + 1):
					d[Vector2i(x, y)] = true
		block_cells.append(d)
	train.setup(cells, rf)
	train.redraw()
	update_signals()
	mark_node.draw.connect(_draw_marks)

func _process(dt: float) -> void:
	if not manual:
		step(dt)

func step(dt: float) -> void:
	time += dt
	for g in groups:
		if g["frame"] != g["target"]:
			g["t"] += dt
			while g["t"] >= THROW_S - 1e-9 and g["frame"] != g["target"]:
				g["t"] -= THROW_S
				g["frame"] += 1 if g["target"] > g["frame"] else -1
				_apply(g)
	train.advance(dt)
	if auto_demo and train.state == "blocked" and train.blocked_time >= 1.0 and cell_group.has(train.blocked_at):
		throw(cell_group[train.blocked_at])
		train.blocked_time = 0.0
	update_signals()
	train.redraw()
	for m in marks:
		m[2] -= dt
	marks = marks.filter(func(m): return m[2] > 0.0)
	mark_node.queue_redraw()

func _apply(g: Dictionary) -> void:
	for c in g["frame_cells"]:
		var nm: String = g["frame_cells"][c]
		track.set_cell(c, 0, tiles["%s#%d" % [nm, g["frame"]]])
		cells[c] = [nm, g["frame"]]

## throw switch group gi (toggle straight <-> diverging); refused while the train holds one of its cells
func throw(gi: int) -> bool:
	var g: Dictionary = groups[gi]
	var held: Array = train.reserved()
	for q in train.occupied_cells():
		held.append(q)
	for c in g["cells"]:
		if c in held:
			marks.append([gi, Color("#E8404A"), 0.4])
			throws_log.append([time, group_key(gi), false])
			return false
	g["target"] = 3 if g["target"] == 0 else 0
	g["t"] = 0.0
	marks.append([gi, Color("#FFD23C"), 0.4])
	throws_log.append([time, group_key(gi), true])
	update_signals()
	return true

func group_key(gi: int) -> String:
	var c: Vector2i = groups[gi]["cells"][0]
	return "%d,%d" % [c.x, c.y]

func block_occupied(bi: int) -> bool:
	for c in train.occupied_cells():
		if block_cells[bi].has(c):
			return true
	return false

func aspect(bi: int, sig: Vector2i) -> String:
	if block_occupied(bi):
		return "red"
	var b: Dictionary = blocks[bi]
	var td := objects.get_cell_tile_data(sig)
	if b["turnout"] != null and str(td.get_custom_data("signal_type")) == "chain":
		var g: Dictionary = groups[cell_group[b["turnout"]]]
		if g["frame"] != 0 or g["target"] != 0:
			return "amber"
	return "green"

func update_signals() -> void:
	for bi in blocks.size():
		for sig in blocks[bi]["signals"]:
			var td := objects.get_cell_tile_data(sig)
			var want: int = SIG_FRAME[aspect(bi, sig)]
			if int(td.get_custom_data("frame")) != want:
				objects.set_cell(sig, 0, tiles["%s#%d" % [str(td.get_custom_data("name")), want]])

func signal_frames() -> Dictionary:
	var out := {}
	for b in blocks:
		for sig in b["signals"]:
			out["%d,%d" % [sig.x, sig.y]] = int(objects.get_cell_tile_data(sig).get_custom_data("frame"))
	return out

func _unhandled_input(ev: InputEvent) -> void:
	if ev is InputEventMouseMotion or ev is InputEventMouseButton:
		var p: Vector2 = get_canvas_transform().affine_inverse() * ev.position
		var c := Vector2i(int(floor(p.x / 16.0)), int(floor(p.y / 16.0)))
		hover = cell_group.get(c, -1)
		if ev is InputEventMouseButton and ev.pressed and ev.button_index == MOUSE_BUTTON_LEFT and hover >= 0:
			throw(hover)
			get_viewport().set_input_as_handled()
	elif ev is InputEventKey and ev.pressed and not ev.echo and ev.keycode == KEY_SPACE:
		train.reverse()
		get_viewport().set_input_as_handled()

func _draw_marks() -> void:
	var shown := {}
	for m in marks:
		_outline(m[0], m[1]); shown[m[0]] = true
	if hover >= 0 and not shown.has(hover):
		_outline(hover, Color("#F4F1E8"))

func _outline(gi: int, col: Color) -> void:
	var r := Rect2i()
	var first := true
	for c in groups[gi]["cells"]:
		var cr := Rect2i(c * 16, Vector2i(16, 16))
		r = cr if first else r.merge(cr)
		first = false
	var x0 := r.position.x; var y0 := r.position.y; var x1 := r.end.x - 1; var y1 := r.end.y - 1
	mark_node.draw_rect(Rect2(x0, y0, x1 - x0 + 1, 1), col)
	mark_node.draw_rect(Rect2(x0, y1, x1 - x0 + 1, 1), col)
	mark_node.draw_rect(Rect2(x0, y0, 1, y1 - y0 + 1), col)
	mark_node.draw_rect(Rect2(x1, y0, 1, y1 - y0 + 1), col)

## state for tests / tools
func snapshot() -> Dictionary:
	var gs := {}
	for g in groups:
		gs["%d,%d" % [g["cells"][0].x, g["cells"][0].y]] = [g["frame"], g["target"]]
	var occ := []
	for c in train.occupied_cells():
		occ.append([c.x, c.y])
	return {"t": time, "cars": train.cars.duplicate(true), "foot": train.footprint(), "occ": occ, "signals": signal_frames(),
			"switches": gs, "state": train.state, "dir": train.dir, "odo": train.odo}
