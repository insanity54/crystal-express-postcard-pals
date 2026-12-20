// Track path extraction for Crystal Express: Postcard Pals.
//
// The loop is painted in an LDtk level (client/world/crystal-express.ldtk) using
// the RAILYARD 16x16 track tiles. This module turns that tile layer into a closed
// centreline polyline so the train can follow whatever layout is painted.
//
// Supported loop pieces: straights, tight 16x16 curves and 2x2 smooth-curve stamps.
// Ends/buffers and loose single stamp parts are ignored when tracing the loop.

const GRID = 16;

// Simple 16x16 pieces. ports are tile-local px; pts are sampled from port 0 -> port 1.
const SIMPLE_PIECES = {
  0:  { type: "line", ports: [[8, 0], [8, 16]] }, // straight_ns
  2:  { type: "line", ports: [[0, 8], [16, 8]] }, // straight_ew
  4:  { type: "arc", centre: [16, 0],  radius: 8, start: 180, sweep: -90, ports: [[8, 0], [16, 8]] },  // curve_ne
  5:  { type: "arc", centre: [16, 16], radius: 8, start: -90, sweep: -90, ports: [[16, 8], [8, 16]] }, // curve_es
  6:  { type: "arc", centre: [0, 16],  radius: 8, start: 0,   sweep: -90, ports: [[8, 16], [0, 8]] },  // curve_sw
  7:  { type: "arc", centre: [0, 0],   radius: 8, start: 0,   sweep: 90,  ports: [[8, 0], [0, 8]] },   // curve_nw
};

// 2x2 smooth curve stamps: tile id -> { type, part }.
const STAMP_PARTS = {
  57: { type: "ne", part: "tl" }, 58: { type: "ne", part: "tr" }, 59: { type: "ne", part: "bl" }, 60: { type: "ne", part: "br" },
  61: { type: "es", part: "tl" }, 62: { type: "es", part: "tr" }, 63: { type: "es", part: "bl" }, 64: { type: "es", part: "br" },
  65: { type: "sw", part: "tl" }, 66: { type: "sw", part: "tr" }, 67: { type: "sw", part: "bl" }, 68: { type: "sw", part: "br" },
  69: { type: "nw", part: "tl" }, 70: { type: "nw", part: "tr" }, 71: { type: "nw", part: "bl" }, 72: { type: "nw", part: "br" },
};

// 32x32 pieces (from the 2x2 stamps). ports/centre are block-local px.
const STAMP_PIECES = {
  ne: { centre: [32, 0],  radius: 24, start: 180, sweep: -90, ports: [[8, 0], [32, 24]] },
  es: { centre: [32, 32], radius: 24, start: -90, sweep: -90, ports: [[32, 8], [8, 32]] },
  sw: { centre: [0, 32],  radius: 24, start: 0,   sweep: -90, ports: [[24, 32], [0, 8]] },
  nw: { centre: [0, 0],   radius: 24, start: 0,   sweep: 90,  ports: [[24, 0], [0, 24]] },
};

const PART_OFFSET = { tl: [0, 0], tr: [-16, 0], bl: [0, -16], br: [-16, -16] };

function sampleLine(p0, p1, ox, oy) {
  return [
    { x: ox + p0[0], y: oy + p0[1] },
    { x: ox + p1[0], y: oy + p1[1] },
  ];
}

function sampleArc(centre, radius, startDeg, sweepDeg, ox, oy, stepPx = 0.5) {
  const arcLen = Math.abs(sweepDeg) / 360 * 2 * Math.PI * radius;
  const steps = Math.max(2, Math.ceil(arcLen / stepPx));
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = (startDeg + (sweepDeg * i) / steps) * Math.PI / 180;
    pts.push({
      x: ox + centre[0] + radius * Math.cos(a),
      y: oy + centre[1] + radius * Math.sin(a),
    });
  }
  return pts;
}

function makePiece(def, ox, oy, isArc) {
  const pts = isArc
    ? sampleArc(def.centre, def.radius, def.start, def.sweep, ox, oy)
    : sampleLine(def.ports[0], def.ports[1], ox, oy);
  const ports = def.ports.map((p) => [ox + p[0], oy + p[1]]);
  return { pts, ports };
}

function portKey(x, y) {
  return `${Math.round(x * 2)},${Math.round(y * 2)}`;
}

function signedArea(pts) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

/**
 * Build the main closed loop from an LDtk project object (parsed .ldtk JSON).
 * Returns null if no closed loop can be traced.
 */
export function buildTrackPathFromLdtk(world) {
  const level = world?.levels?.[0];
  if (!level) return null;
  const layer = (level.layerInstances || []).find(
    (l) => l.__type === "Tiles" && Array.isArray(l.gridTiles)
  );
  if (!layer) return null;

  const tileset = world.defs?.tilesets?.[0];
  const tileSize = tileset?.tileGridSize || GRID;
  const cols = tileset?.__cWid || 16;

  const pieces = [];
  const stampGroups = new Map();

  for (const gt of layer.gridTiles) {
    const [sx, sy] = gt.src;
    const id = Math.round(sx / tileSize) + Math.round(sy / tileSize) * cols;

    if (SIMPLE_PIECES[id]) {
      const def = SIMPLE_PIECES[id];
      const ox = gt.px[0];
      const oy = gt.px[1];
      pieces.push(makePiece(def, ox, oy, def.type === "arc"));
      continue;
    }

    const part = STAMP_PARTS[id];
    if (part) {
      const [dx, dy] = PART_OFFSET[part.part];
      const bx = gt.px[0] + dx;
      const by = gt.px[1] + dy;
      const key = `${part.type}@${bx},${by}`;
      let group = stampGroups.get(key);
      if (!group) {
        group = { type: part.type, bx, by, parts: {} };
        stampGroups.set(key, group);
      }
      group.parts[part.part] = true;
    }
  }

  for (const group of stampGroups.values()) {
    const complete = ["tl", "tr", "bl", "br"].every((p) => group.parts[p]);
    if (!complete || !STAMP_PIECES[group.type]) continue;
    pieces.push(makePiece(STAMP_PIECES[group.type], group.bx, group.by, true));
  }

  if (pieces.length === 0) return null;

  // Map each tile-edge connection point to the pieces/ports that touch it.
  const portMap = new Map();
  pieces.forEach((pc, i) => {
    pc.ports.forEach(([x, y], port) => {
      const k = portKey(x, y);
      if (!portMap.has(k)) portMap.set(k, []);
      portMap.get(k).push({ piece: i, port });
    });
  });

  function traceLoop(startPiece) {
    let pieceIdx = startPiece;
    let entryPort = 0;
    const used = new Set();
    const pts = [];

    for (let guard = 0; guard <= pieces.length + 1; guard++) {
      const pc = pieces[pieceIdx];
      const seq = entryPort === 0 ? pc.pts : pc.pts.slice().reverse();
      for (const p of seq) {
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) {
          pts.push({ x: p.x, y: p.y });
        }
      }
      used.add(pieceIdx);

      const exitPort = 1 - entryPort;
      const [ex, ey] = pc.ports[exitPort];
      const conns = portMap.get(portKey(ex, ey)) || [];
      const next = conns.find((c) => !(c.piece === pieceIdx && c.port === exitPort));
      if (!next) return null; // dead end

      if (next.piece === startPiece && next.port === 0) {
        // Closed back into the start port: drop the duplicate closing point.
        if (pts.length > 1) {
          const first = pts[0];
          const last = pts[pts.length - 1];
          if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) pts.pop();
        }
        return { pts, used };
      }
      if (used.has(next.piece)) return null;

      pieceIdx = next.piece;
      entryPort = next.port;
    }
    return null;
  }

  // Trace every loop in the layer and use the longest one as the main line.
  const consumed = new Set();
  let best = null;
  for (let i = 0; i < pieces.length; i++) {
    if (consumed.has(i)) continue;
    const loop = traceLoop(i);
    if (!loop) continue;
    for (const idx of loop.used) consumed.add(idx);
    if (!best || loop.pts.length > best.pts.length) best = loop;
  }
  if (!best) return null;

  let pts = best.pts;

  // Trains run clockwise on screen (positive shoelace area with y down).
  if (signedArea(pts) < 0) pts.reverse();

  // Start the loop at the top-left-most point so t=0 is at the top of the map.
  let startIdx = 0;
  for (let i = 1; i < pts.length; i++) {
    if (
      pts[i].y < pts[startIdx].y - 1e-6 ||
      (Math.abs(pts[i].y - pts[startIdx].y) <= 1e-6 && pts[i].x < pts[startIdx].x)
    ) {
      startIdx = i;
    }
  }
  if (startIdx > 0) pts = pts.slice(startIdx).concat(pts.slice(0, startIdx));

  const n = pts.length;
  const segLen = new Float64Array(n);
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segLen[i] = len;
    cum[i + 1] = cum[i] + len;
  }
  const length = cum[n];

  function pointAt(sIn) {
    if (length <= 0) return { x: 0, y: 0, dx: 1, dy: 0 };
    const s = ((sIn % length) + length) % length;
    // Find segment i such that cum[i] <= s < cum[i + 1].
    let lo = 0;
    let hi = n;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= s) lo = mid;
      else hi = mid;
    }
    const i = Math.min(lo, n - 1);
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const len = segLen[i] || 1e-9;
    const f = Math.min(1, Math.max(0, (s - cum[i]) / len));
    return {
      x: a.x + (b.x - a.x) * f,
      y: a.y + (b.y - a.y) * f,
      dx: (b.x - a.x) / len,
      dy: (b.y - a.y) / len,
    };
  }

  // Walk backwards along the track until the straight-line (chord) distance
  // between the original pivot and the candidate pivot is at least `gap`.
  // Used for coupling cars together (loco->van 25px, van->van 24px).
  function backtrack(s, gap) {
    const target = pointAt(s);
    let q = s - gap;
    for (let guard = 0; guard < 4000; guard++) {
      const p = pointAt(q);
      if (Math.hypot(p.x - target.x, p.y - target.y) >= gap - 1e-6) break;
      q -= 0.25;
    }
    return q;
  }

  return { length, pointAt, backtrack, points: pts, pieceCount: best.used.size };
}
