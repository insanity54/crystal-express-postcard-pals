## RAILYARD rail_train.gd: one train (loco + wagons) on a TileMapLayer painted with railyard_tiles.tres.
## The train keeps a short path made of whole cell segments around itself (rail_follow.gd step() per cell, read from the tile
## custom data + track.json) and extends it cell by cell in the direction of travel, so switches are read when the nose reaches
## them: a facing switch sends the train down the set route, a trailing switch set the other way (or with blades moving) stops
## the train at the cell border until it is set right. At a dead end (open end / buffer) the train stops nose-to-stop, waits
## `dwell` seconds and reverses. Cars are placed with the chord rule of data/TRAIN_SPACING.md, sprites picked by heading,
## wheel frame = distance travelled % 4 (reversed when backing), cargo from data/cargo.json.
extends Node2D
const RailFollow := preload("res://rail_follow.gd")
const R := "res://railyard/"
## [[vehicle, cargo], ...]; cargo = ore name for a hopper, "item,item" for a flatbed, "" for none
@export var consist: Array = [["loco", ""], ["hopper", "coal"], ["flatbed", "gear,copper_plate"], ["van", ""]]
@export var speed := 50.0
@export var start_cell := Vector2i(19, 3)
@export var start_entry := Vector2(320, 56)
@export var start_s := 262.0
@export var dwell := 1.0
var rf: RailFollow
var VJ: Dictionary
var CJ: Dictionary
var cells: Dictionary          # shared with the scene: Vector2i -> [piece, frame]
var segs := []                 # [{"cell", "x", "y", "len", "dead", "prev", "next"}], path order
var path: RailFollow.RailPath
var s_front := 0.0             # front car pivot, arc length from the start of segs[0]
var dir := 1                   # +1 = loco first along the path, -1 = backing
var state := "run"             # run | blocked | dwell
var blocked_at := Vector2i(-999, -999)
var blocked_time := 0.0
var wait := 0.0
var odo := 0.0
var cars := []                 # place() result: [s, x, y, deg, dir]
var _nodes := []
var _tex := {}

func setup(p_cells: Dictionary, p_rf: RailFollow = null) -> void:
	rf = p_rf if p_rf != null else RailFollow.new()
	VJ = JSON.parse_string(FileAccess.get_file_as_string(R + "data/vehicles.json"))
	CJ = JSON.parse_string(FileAccess.get_file_as_string(R + "data/cargo.json"))
	cells = p_cells
	segs.clear()
	s_front = start_s; dir = 1; state = "run"; odo = 0.0
	var px := float(start_entry.x)
	var py := float(start_entry.y)
	var cur := start_cell
	var L := 0.0
	var first := true
	while L < start_s + cd(0) + 0.001:
		var r := rf.step(cells, cur, px, py, true)
		if not r["ok"]:
			push_error("train start: " + str(r["status"]))
			return
		var sg := _seg(cur, r["xs"], r["ys"], r["dead_end"], r["next"])
		if first:
			sg["prev"] = _cell_behind(sg)
			first = false
		segs.append(sg)
		L += sg["len"]
		px = sg["x"][sg["x"].size() - 1]; py = sg["y"][sg["y"].size() - 1]; cur = r["next"]
	_rebuild()
	cars = RailFollow.place(path, s_front, consist, VJ)

func cd(i: int) -> float:
	return float(VJ["vehicles"][consist[i][0]]["coupler_dist"])

func _seg(c: Vector2i, xs: PackedFloat64Array, ys: PackedFloat64Array, dead: bool, nxt: Vector2i) -> Dictionary:
	var L := 0.0
	for i in range(1, xs.size()):
		L += sqrt((xs[i] - xs[i - 1]) * (xs[i] - xs[i - 1]) + (ys[i] - ys[i - 1]) * (ys[i] - ys[i - 1]))
	return {"cell": c, "x": xs, "y": ys, "len": L, "dead": dead, "next": nxt, "prev": Vector2i(-999, -999)}

func _cell_behind(sg: Dictionary) -> Vector2i:
	var xs: PackedFloat64Array = sg["x"]
	var ys: PackedFloat64Array = sg["y"]
	var dx := xs[0] - xs[1]
	var dy := ys[0] - ys[1]
	var dl := sqrt(dx * dx + dy * dy)
	return Vector2i(int(floor((xs[0] + dx / dl * 0.05) / 16.0)), int(floor((ys[0] + dy / dl * 0.05) / 16.0)))

func _rebuild() -> void:
	var xs := PackedFloat64Array()
	var ys := PackedFloat64Array()
	for i in segs.size():
		var sx: PackedFloat64Array = segs[i]["x"]
		var sy: PackedFloat64Array = segs[i]["y"]
		for j in range(0 if i == 0 else 1, sx.size()):
			xs.append(sx[j]); ys.append(sy[j])
	path = RailFollow.RailPath.new(xs, ys)

## extend one cell at the head (forward) -> "" if ok, else the reason
func _extend_head() -> String:
	var last: Dictionary = segs[-1]
	if last["dead"] and last.get("dead_at", "end") == "end":
		return "dead"
	var xs: PackedFloat64Array = last["x"]
	var ys: PackedFloat64Array = last["y"]
	var r := rf.step(cells, last["next"], xs[xs.size() - 1], ys[ys.size() - 1], true)
	if not r["ok"]:
		blocked_at = last["next"]
		return str(r["status"])
	var sg := _seg(last["next"], r["xs"], r["ys"], r["dead_end"], r["next"])
	sg["dead_at"] = "end"
	segs.append(sg)
	_rebuild()
	return ""

## extend one cell at the tail (backward)
func _extend_tail() -> String:
	var first: Dictionary = segs[0]
	if first["dead"] and first.get("dead_at", "end") == "start":
		return "dead"
	var behind := _cell_behind(first)
	var xs: PackedFloat64Array = first["x"]
	var ys: PackedFloat64Array = first["y"]
	var r := rf.step(cells, behind, xs[0], ys[0], true)
	if not r["ok"]:
		blocked_at = behind
		return str(r["status"])
	var ax: PackedFloat64Array = r["xs"]
	var ay: PackedFloat64Array = r["ys"]
	var bx := PackedFloat64Array()
	var by := PackedFloat64Array()
	for i in range(ax.size() - 1, -1, -1):
		bx.append(ax[i]); by.append(ay[i])
	var sg := _seg(behind, bx, by, r["dead_end"], first["cell"])
	sg["dead_at"] = "start"
	segs.push_front(sg)
	s_front += sg["len"]
	for c in cars:
		c[0] += sg["len"]
	_rebuild()
	return ""

func tail_s() -> float:
	return float(cars[-1][0]) - cd(consist.size() - 1)

## move by speed * dt in the current direction; returns the px actually moved
func advance(dt: float) -> float:
	if state == "dwell":
		wait -= dt
		if wait <= 0.0:
			dir = -dir
			state = "run"
		return 0.0
	var want := speed * dt
	var moved := 0.0
	var why := ""
	if dir > 0:
		while path.L - (s_front + cd(0)) < want + 1e-6:
			why = _extend_head()
			if why != "":
				break
		moved = minf(want, path.L - (s_front + cd(0)))
		s_front += moved
	else:
		while tail_s() < want + 1e-6:
			why = _extend_tail()
			if why != "":
				break
		moved = minf(want, tail_s())
		s_front -= moved
	moved = maxf(moved, 0.0)
	odo += moved * dir
	if moved < want - 1e-6:
		if why == "dead":
			state = "dwell"
			wait = dwell
			blocked_time = 0.0
		else:
			if state != "blocked":
				blocked_time = 0.0
			state = "blocked"
			blocked_time += dt
	else:
		state = "run"
		blocked_time = 0.0
	cars = RailFollow.place(path, s_front, consist, VJ)
	_trim()
	return moved

## drop whole cell segments that are no longer under the train (keeps the path short; cells it holds = reserved())
func _trim() -> void:
	var changed := false
	while segs.size() > 1 and tail_s() - segs[0]["len"] > 0.5:
		s_front -= segs[0]["len"]
		segs.pop_front()
		changed = true
		_rebuild()
		cars = RailFollow.place(path, s_front, consist, VJ)
	while segs.size() > 1 and path.L - segs[-1]["len"] > s_front + cd(0) + 0.5:
		segs.pop_back()
		changed = true
		_rebuild()
	if changed:
		cars = RailFollow.place(path, s_front, consist, VJ)

func reverse() -> void:
	dir = -dir
	if state == "dwell":
		state = "run"

## cells the train holds (its path segments): switches in them cannot be thrown
func reserved() -> Array:
	var out := []
	for sg in segs:
		out.append(sg["cell"])
	return out

## sample points along every car body (rear coupler .. front coupler, 0.05 px inside, every <= 4 px): the cells they fall in are occupied
func footprint() -> Array:
	var pts := []
	for i in cars.size():
		var s: float = cars[i][0]
		var c := cd(i) - 0.05     # couplers touching a cell border do not occupy the next cell
		var n := int(ceil(2.0 * c / 4.0))
		for k in n + 1:
			var a := path.at(s - c + 2.0 * c * k / n)
			pts.append([a[0], a[1]])
	return pts

func occupied_cells() -> Dictionary:
	var out := {}
	for q in footprint():
		out[Vector2i(int(floor(q[0] / 16.0)), int(floor(q[1] / 16.0)))] = true
	return out

# ------------------------------------------------------------------ drawing
func _texture(rel: String) -> Texture2D:
	if not _tex.has(rel):
		_tex[rel] = load(R + rel)
	return _tex[rel]

func redraw() -> void:
	while _nodes.size() < cars.size():
		var n := Node2D.new()
		var body := Sprite2D.new()
		body.name = "body"; body.centered = false; body.offset = Vector2(-16, -16); body.hframes = 4
		n.add_child(body)
		add_child(n)
		_nodes.append(n)
	var wf := posmod(int(floor(odo)), 4)
	for i in cars.size():
		var c: Array = cars[i]
		var veh: String = consist[i][0]
		var cg: String = consist[i][1]
		var d: String = c[4]
		var n: Node2D = _nodes[i]
		n.position = Vector2(roundi(float(c[1]) - 16.0) + 16, roundi(float(c[2]) - 16.0) + 16)
		var body: Sprite2D = n.get_node("body")
		body.texture = _texture(VJ["vehicles"][veh]["headings"][d]["sprite"])
		body.frame = wf
		var want := []
		if veh == "hopper" and cg != "":
			want.append([CJ["ores"][cg]["heap_sprites"][d], CJ["hopper"][d]["heap_overlay_tl"]])
		elif veh == "flatbed" and cg != "":
			var items := cg.split(",")
			var slots: Array = CJ["flatbed"][d]["slots"]
			var order := range(slots.size())
			order.sort_custom(func(a, b): return slots[a]["draw_order"] < slots[b]["draw_order"])
			for k in order:
				if k < items.size():
					want.append([CJ["items"][items[k]]["file"], slots[k]["item_tl"]])
		while n.get_child_count() - 1 > want.size():
			var ch := n.get_child(n.get_child_count() - 1)
			n.remove_child(ch); ch.free()
		for k in want.size():
			var sp: Sprite2D
			if n.get_child_count() - 1 > k:
				sp = n.get_child(k + 1)
			else:
				sp = Sprite2D.new(); sp.centered = false; n.add_child(sp)
			sp.texture = _texture(want[k][0])
			sp.position = Vector2(float(want[k][1][0]) - 16.0, float(want[k][1][1]) - 16.0)
