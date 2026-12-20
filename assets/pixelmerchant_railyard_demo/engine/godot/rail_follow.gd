## RAILYARD rail_follow.gd: moves trains along the track using ONLY tile data: each track cell's custom data `name` + `frame`
## (TileSet custom data layers) and res://railyard/data/track.json (routes, centreline polylines, switch open_routes, stamp
## part segments). GDScript port of the pack's reference follower (follow.py); positions agree within 0.01 px (QA).
##   var rf = preload("res://rail_follow.gd").new()
##   var cells = rf.cells_from_layer($track)                   # Vector2i -> [piece name, frame]
##   var r = rf.trace(cells, Vector2i(10, 3), [176.0, 56.0])     # {"x": PackedFloat64Array, "y": ..., "status": "closed"}
##   var path = rf.make_path(r["x"], r["y"]); var at = path.at(12.5)   # [x, y, heading_deg]
## All maths is in float64 (not Vector2, which is float32). Units: px, x right, y down, heading 0 = east, 90 = south.
extends RefCounted

const EPS := 0.02
var TJ: Dictionary
var P: Dictionary
var S: Dictionary
var _seg_cache := {}

func _init(track_json := "res://railyard/data/track.json") -> void:
	TJ = JSON.parse_string(FileAccess.get_file_as_string(track_json))
	P = TJ["pieces"]
	S = TJ["stamps"]

## Vector2i cell -> [piece name, frame] read from the tiles' custom data (any TileMapLayer painted with railyard_tiles.tres)
func cells_from_layer(layer: TileMapLayer) -> Dictionary:
	var out := {}
	for c in layer.get_used_cells():
		var cell := cell_from_layer(layer, c)
		if not cell.is_empty():
			out[c] = cell
	return out

func cell_from_layer(layer: TileMapLayer, c: Vector2i) -> Array:
	var td := layer.get_cell_tile_data(c)
	if td == null:
		return []
	var nm := str(td.get_custom_data("name"))
	if not P.has(nm):
		return []
	return [nm, int(td.get_custom_data("frame"))]

static func _k2(x: float, y: float) -> String:
	return "%.2f,%.2f" % [x, y]

## [[xs, ys, open], ...] in tile px for one cell (port of follow.tile_segments)
func tile_segments(pid: String, frame: int) -> Array:
	var key := "%s#%d" % [pid, frame]
	if _seg_cache.has(key):
		return _seg_cache[key]
	var p: Dictionary = P[pid]
	var out := []
	if p.has("stamp_parts"):
		var seen := {}
		for sp in p["stamp_parts"]:
			var st: Dictionary = S[sp["stamp"]]
			var segs: Dictionary = st["part_segments"][sp["part"]]["segments"]
			var opn = null
			if st.has("frames_info"):
				opn = st["frames_info"][frame if int(p["frames"]) > 1 else 0]["open_routes"]
			for r in segs:
				var pl: Array = segs[r]
				var a := _k2(pl[0][0], pl[0][1])
				var b := _k2(pl[-1][0], pl[-1][1])
				var k := a + "|" + b if a < b else b + "|" + a
				if seen.has(k):
					continue
				seen[k] = true
				out.append([_xs(pl, 0), _xs(pl, 1), true if (opn == null or int(p["frames"]) == 1) else (r in opn)])
	else:
		var opn = null
		if p.has("frames_info"):
			opn = p["frames_info"][frame]["open_routes"]
		for r in p["polylines"]:
			var pl: Array = p["polylines"][r]
			out.append([_xs(pl, 0), _xs(pl, 1), true if opn == null else (r in opn)])
	_seg_cache[key] = out
	return out

static func _xs(pl: Array, i: int) -> PackedFloat64Array:
	var o := PackedFloat64Array()
	for q in pl:
		o.append(float(q[i]))
	return o

static func is_dead_end(pid: String) -> bool:
	return pid.contains("_end_") or pid.contains("_buffer_")

## One cell step from global point (px, py) on the border of `cur`. strict = also refuse a single route that is not open
## (trailing through a switch set the other way, or blades moving); follow.py is the non-strict rule.
## -> {"ok": bool, "xs", "ys" (global, starting at (px, py)), "dead_end": bool, "next": Vector2i, "status": String}
func step(cells: Dictionary, cur: Vector2i, px: float, py: float, strict := false) -> Dictionary:
	if not cells.has(cur):
		return {"ok": false, "status": "off_track"}
	var pid: String = cells[cur][0]
	var f: int = cells[cur][1]
	var ox := cur.x * 16.0
	var oy := cur.y * 16.0
	var cands := []
	for sg in tile_segments(pid, f):
		var xs: PackedFloat64Array = sg[0]
		var ys: PackedFloat64Array = sg[1]
		var n := xs.size()
		if _hyp(xs[0] + ox - px, ys[0] + oy - py) < EPS:
			var ax := PackedFloat64Array(); var ay := PackedFloat64Array()
			for i in n:
				ax.append(xs[i] + ox); ay.append(ys[i] + oy)
			cands.append([ax, ay, sg[2]])
		elif _hyp(xs[n - 1] + ox - px, ys[n - 1] + oy - py) < EPS:
			var ax := PackedFloat64Array(); var ay := PackedFloat64Array()
			for i in range(n - 1, -1, -1):
				ax.append(xs[i] + ox); ay.append(ys[i] + oy)
			cands.append([ax, ay, sg[2]])
	var ok := []
	if cands.size() > 1 or strict:
		for c in cands:
			if c[2]:
				ok.append(c)
	else:
		ok = cands
	if ok.size() != 1:
		return {"ok": false, "status": "blocked(%d cand, %d open) at (%d, %d)" % [cands.size(), ok.size(), cur.x, cur.y]}
	var ax: PackedFloat64Array = ok[0][0]
	var ay: PackedFloat64Array = ok[0][1]
	var m := ax.size()
	var qx := ax[m - 1]
	var qy := ay[m - 1]
	var dx := ax[m - 1] - ax[m - 2]
	var dy := ay[m - 1] - ay[m - 2]
	var dl := _hyp(dx, dy)
	dx /= dl; dy /= dl
	var nxt := Vector2i(int(floor((qx + dx * 0.05) / 16.0)), int(floor((qy + dy * 0.05) / 16.0)))
	return {"ok": true, "xs": ax, "ys": ay, "dead_end": is_dead_end(pid), "next": nxt, "status": "ok", "pid": pid}

static func _hyp(a: float, b: float) -> float:
	return sqrt(a * a + b * b)

static func _r3(v: float) -> float:
	return snappedf(v, 0.001)

## follow.trace: from global point `entry` on the border of `cell` until the path closes, dead-ends or leaves the track
func trace(cells: Dictionary, cell: Vector2i, entry: Array, max_cells := 10000, strict := false) -> Dictionary:
	var xs := PackedFloat64Array([float(entry[0])])
	var ys := PackedFloat64Array([float(entry[1])])
	var cur := cell
	var px := float(entry[0])
	var py := float(entry[1])
	var sx := _r3(px)
	var sy := _r3(py)
	var n := 0
	var status := "off_track"
	var cells_seen := []
	while n < max_cells:
		n += 1
		var r := step(cells, cur, px, py, strict)
		if not r["ok"]:
			status = r["status"]
			break
		cells_seen.append(cur)
		var ax: PackedFloat64Array = r["xs"]
		var ay: PackedFloat64Array = r["ys"]
		for i in range(1, ax.size()):
			xs.append(ax[i]); ys.append(ay[i])
		px = ax[ax.size() - 1]; py = ay[ay.size() - 1]
		if r["dead_end"]:
			status = "dead_end"
			break
		var nxt: Vector2i = r["next"]
		if nxt == cell and _r3(px) == sx and _r3(py) == sy:
			status = "closed"
			break
		cur = nxt
	return {"x": xs, "y": ys, "status": status, "cells": cells_seen}

func make_path(xs: PackedFloat64Array, ys: PackedFloat64Array) -> RailPath:
	return RailPath.new(xs, ys)

## Polyline with arc length (port of follow.Path). at(d) -> [x, y, heading_deg]; d is clamped to [0, L].
class RailPath:
	var px: PackedFloat64Array
	var py: PackedFloat64Array
	var c: PackedFloat64Array
	var L := 0.0
	func _init(xs: PackedFloat64Array, ys: PackedFloat64Array) -> void:
		px = xs; py = ys; c = PackedFloat64Array([0.0])
		var acc := 0.0
		for i in range(1, px.size()):
			acc += sqrt((px[i] - px[i - 1]) * (px[i] - px[i - 1]) + (py[i] - py[i - 1]) * (py[i] - py[i - 1]))
			c.append(acc)
		L = acc
	func at(d: float) -> Array:
		d = minf(maxf(d, 0.0), L)
		var i := c.bsearch(d, false) - 1
		i = mini(i, px.size() - 2)
		var t := (d - c[i]) / maxf(c[i + 1] - c[i], 1e-9)
		var vx := px[i + 1] - px[i]
		var vy := py[i + 1] - py[i]
		return [px[i] + vx * t, py[i] + vy * t, fposmod(rad_to_deg(atan2(vy, vx)), 360.0)]

## previews_b5a.place / TRAIN_SPACING.md: cars back from the front pivot at arc length s_front; pivot-to-pivot chord =
## coupler_dist(front car) + coupler_dist(rear car), found by stepping back 0.05 px. consist = [[vehicle, cargo], ...]
## -> [[s, x, y, heading_deg, dir], ...]
static func place(path: RailPath, s_front: float, consist: Array, VJ: Dictionary) -> Array:
	var out := []
	var s := s_front
	var prev := ""
	for car in consist:
		var nm: String = car[0]
		if prev != "":
			var gap: float = float(VJ["vehicles"][prev]["coupler_dist"]) + float(VJ["vehicles"][nm]["coupler_dist"])
			var p0 := path.at(s)
			var q := s - gap
			while true:
				var p1 := path.at(q)
				if sqrt((p1[0] - p0[0]) * (p1[0] - p0[0]) + (p1[1] - p0[1]) * (p1[1] - p0[1])) >= gap - 1e-3 or q < -gap - 50.0:
					break
				q -= 0.05
			s = q
		var a := path.at(s)
		var nd: int = VJ["dirs_by_angle"].size()   # 8 in the full kit (45 deg steps), 4 in the free demo (90 deg steps)
		var d: String = VJ["dirs_by_angle"][posmod(int(round_half_even(a[2] / (360.0 / nd))), nd)]
		out.append([s, a[0], a[1], a[2], d])
		prev = nm
	return out

## Python round(): halves go to the even neighbour (matches the reference heading pick exactly at 22.5 deg boundaries)
static func round_half_even(v: float) -> float:
	var r := roundf(v)
	if absf(v - floorf(v) - 0.5) < 1e-12:
		r = floorf(v) if int(floorf(v)) % 2 == 0 else floorf(v) + 1.0
	return r
