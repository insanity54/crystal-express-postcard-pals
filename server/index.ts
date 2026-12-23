import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Server, type Socket } from "socket.io";
import { readFileSync, existsSync, statSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { tmpdir } from "node:os";
import { S3Client } from "bun";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Database } from "bun:sqlite";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { buildTrackPathFromLdtk, type TrackPath } from "../client/track.js";
import { containsProfanity } from "./profanity";

const PORT = Number(process.env.PORT || 3000);
const CLIENT_DIR = join(import.meta.dir, "../client");
const VENDOR_DIR = join(import.meta.dir, "../vendor");
const WORLD_FILE = join(CLIENT_DIR, "world/crystal-express.ldtk");
const POSTAGE_FILE = join(import.meta.dir, "../postage.json");

type StampDef = { id: string; name: string; rarity: string; art: string };
type RarityDef = { id: string; name: string; weight: number; color: string; stars?: string[] };
type PackDef = { id: string; name: string; stamps: number; costCrystals: number; description?: string };
const POSTAGE: { rarities: RarityDef[]; stamps: StampDef[]; packs: PackDef[] } = JSON.parse(
  readFileSync(POSTAGE_FILE, "utf8")
);
const stampById = new Map<string, StampDef>(POSTAGE.stamps.map((s) => [s.id, s]));
const stampsByRarity = new Map<string, StampDef[]>();
for (const stamp of POSTAGE.stamps) {
  const list = stampsByRarity.get(stamp.rarity) || [];
  list.push(stamp);
  stampsByRarity.set(stamp.rarity, list);
}

function registerStampDef(def: StampDef) {
  POSTAGE.stamps.push(def);
  stampById.set(def.id, def);
  const list = stampsByRarity.get(def.rarity) || [];
  list.push(def);
  stampsByRarity.set(def.rarity, list);
}

function randomCommonStamp(): StampDef | null {
  const list = stampsByRarity.get("common") || POSTAGE.stamps.filter((s) => s.rarity === "common");
  if (list.length === 0) return null;
  return list[Math.floor(Math.random() * list.length)];
}

function rollRarityDef(): RarityDef {
  const rarities = POSTAGE.rarities;
  const total = rarities.reduce((sum, r) => sum + Math.max(0, Number(r.weight) || 0), 0);
  let roll = Math.random() * (total > 0 ? total : 1);
  for (const r of rarities) {
    roll -= Math.max(0, Number(r.weight) || 0);
    if (roll < 0) return r;
  }
  return rarities[0] || { id: "common", name: "Common", weight: 100, color: "#29adff", stars: ["blue"] };
}

const IS_DEV = process.env.NODE_ENV === "development";
const DAY_MS = 24 * 60 * 60 * 1000;
let timeOffsetMs = 0;
function gameNow(): number {
  return Date.now() + timeOffsetMs;
}

const POST_OFFICE_ID = -1;
const GALLERY_ID = -2;
const ID_OFFICE_ID = -3;
const CLUBHOUSE_ID = -4;
const GALLERY_SLOTS = 99;
const GALLERY_SUBMIT_COST = 5;
const GALLERY_PEDESTAL_MS = 7 * 24 * 60 * 60 * 1000; // 7 day grading period
const MAILBOX_HOLD_MS = 24 * 60 * 60 * 1000; // delivered mail moves to public trash after 24 hours
const CLUBHOUSE_POST_MS = 3 * 24 * 60 * 60 * 1000; // bulletin board post lasts 3 days
const CLUBHOUSE_POST_RP_COST = 1000;
const CLUBHOUSE_POST_TICKET_COST = 1;
const POCKET_SLOTS = 16;
const MAX_POSTCARD_STAMPS = 64;
const MAX_POSTCARD_CANCELS = 64;
const STAMP_LIFT_COST_RP = 100;
const POSTCARD_BUNDLE_COSTS: Record<number, number> = { 1: 3, 5: 12, 15: 27 };
const NAME_CHANGE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // one name change per 7 days
const MAX_POSTAGE_DESIGNS = 999;
const DESIGN_DECLINED_MSG = "The Post Office declined to purchase this design.";
const NAUGHTY_NAME_MESSAGE = "That name is too naughty! Please choose a different name";
const DESIGN_LIMIT_MSG =
  "Thank you for the artwork you’ve created for our stamp program. We’ve greatly appreciated your contribution. At this time, we won’t be commissioning additional artwork, as our current plans and needs have changed.. We're grateful for the work we've done together and wish you all the best. Sincerely, The Post Office.";

// --- BTCPay Server (crystal packs) ---
const BTCPAY_URL = (process.env.BTCPAY_URL || "https://btcpayserver.grimtech.net").replace(/\/+$/, "");
const BTCPAY_STORE_ID =
  process.env.BTCPAY_STORE_ID || "J2ShxwQEDM5qB3EbQfSZLzhpN3WwZ77P2thY4RwrYfcm";
const BTCPAY_API_KEY = (process.env.BTCPAY_API_KEY || "").trim();
const BTCPAY_WEBHOOK_SECRET = (process.env.BTCPAY_WEBHOOK_SECRET || "").trim();
const BTCPAY_POLL_MS = Math.max(5_000, Number(process.env.BTCPAY_POLL_MS || 60_000) || 60_000);
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.APP_URL || "").replace(/\/+$/, "");

// --- Automatic SQLite database backups to Backblaze B2 (S3 API) ---
const B2_BACKUP_BUCKET = (process.env.B2_BUCKET || "cepp2026").trim();
const B2_BACKUP_REGION = (process.env.B2_REGION || "us-west-000").trim();
const B2_BACKUP_ENDPOINT = (
  process.env.B2_ENDPOINT || `https://s3.${B2_BACKUP_REGION}.backblazeb2.com`
).trim();
const B2_BACKUP_KEY_ID = (process.env.B2_KEY_ID || "000d37f13a933b80000000074").trim();
const B2_BACKUP_APPLICATION_KEY = (
  process.env.B2_APPLICATION_KEY || "K00084fQIDf62LjerZCdx9fXZQ39pVQ"
).trim();
const rawBackupPrefix = (process.env.B2_BACKUP_PREFIX || (IS_DEV ? "dev" : "prod"))
  .replace(/^\/+|\/+$/g, "");
const B2_BACKUP_PREFIX = rawBackupPrefix || (IS_DEV ? "dev" : "prod");
const DB_BACKUP_INTERVAL_MS = Math.max(
  60_000,
  Number(process.env.DB_BACKUP_INTERVAL_MS || 6 * 60 * 60 * 1000) || 6 * 60 * 60 * 1000
);
const DB_BACKUP_RETRY_MS = Math.max(
  10_000,
  Number(process.env.DB_BACKUP_RETRY_MS || 15 * 60 * 1000) || 15 * 60 * 1000
);
const DB_BACKUP_STARTUP_DELAY_MS = 5_000;

// --- Auth, passkeys, and security ---
const PASSKEY_COOKIE_NAME = "ce_passkey_session";
const PASSKEY_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const WEBAUTHN_RP_NAME = "Crystal Express: Postcard Pals";
const WEBAUTHN_RP_ID_ENV = (process.env.WEBAUTHN_RP_ID || "").trim();
const ALLOWED_ORIGINS = new Set(
  [PUBLIC_URL, ...(process.env.ALLOWED_ORIGINS || "").split(",")]
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      try {
        return new URL(value).origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean)
);
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self'",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

type CrystalPack = {
  id: string;
  crystals: number;
  amount: string;
  currency: string;
  label: string;
};

const CRYSTAL_PACKS: Record<string, CrystalPack> = {
  p300: { id: "p300", crystals: 300, amount: "1.00", currency: "USD", label: "Pocket Pack" },
  p3000: { id: "p3000", crystals: 3000, amount: "5.00", currency: "USD", label: "Conductor Pack" },
  p30000: { id: "p30000", crystals: 30000, amount: "25.00", currency: "USD", label: "Rail Baron Pack" },
};

// --- Config ---
const CRYSTAL_COST_LETTER = 48;
const CRYSTAL_COST_STATION = 500;
const RP_PER_TICKET = 50;
const BUILD_TIME_MS = 5_000;
const TRAIN_SPEED = 0.00002; // progress per ms around loop (0..1) ~50s per full loop
const STATION_STOP_MS = 4000;
const TOTAL_STATIONS = 3; // Active stations: 0, 3, 5 (stations 1, 2, 4, 6 and 7 removed)
const LEGACY_STATION_SLOTS = 8;
const REMOVED_STATION_IDS = new Set([1, 2, 4, 6, 7]);
const GM_STATION_IDS = new Set([0, 3]); // Only Grand Central and Pine Junction are GM-owned
const STATION_FIRE_AFTER_MS = 6 * 24 * 60 * 60 * 1000; // catches fire after 6 days unvisited
const STATION_EXPLODE_AFTER_MS = 7 * 24 * 60 * 60 * 1000; // explodes on the 7th day
const STATION_VISIT_REFRESH_MS = 60 * 1000;

type Station = {
  id: number;
  name: string;
  t: number; // position on track 0..1
  nx: number; // unit normal from track point toward the station building
  ny: number;
  owner: string | null; // playerId or "GM"
  status: "gm" | "unclaimed" | "building" | "active";
  buildEndsAt?: number;
  lastOwnerVisitAt: number; // gameNow timestamp of last owner visit
  burning: boolean; // player-owned station caught fire after 6 unvisited days
};

type CancelTransform = {
  x: number; // percentage translate of the cancellation mark image
  y: number;
  rot: number; // degrees
};

type CancelLayer = CancelTransform & {
  masked: boolean; // stamp-lifted ink: masked out by the stamp silhouette, leaving edges
};

type Letter = {
  id: string;
  from: string;
  fromName: string;
  fromStationId: number; // station (or Post Office = -1) the sender was at
  toStationId: number;
  imageData: string; // data URL of postcard art side
  stampId: string | null; // topmost/current affixed postage stamp
  stamps: string[]; // stamp stack bottom -> top (stamps can be lifted from the top)
  cancels: CancelLayer[]; // permanent accumulated cancellation marks
  affixedStampId: string | null; // unsent stamp affixed in the editor/draft
  gradeRating: number | null; // finalized crystal grade imprinted on the postage side
  gradedAt: number | null;
  createdAt: number;
  deliveredAt: number | null; // game time the postcard arrived in a mailbox / PO Box
  poBoxOwner: string | null; // player id whose PO Box holds Post Office-addressed mail
  status: "waiting" | "in_transit" | "delivered" | "opened" | "recycled" | "pocketed" | "submitted" | "editing" | "reused" | "sold" | "bulletin" | "destroyed" | "trashed";
};

type CancelledStamp = {
  id: string;
  stampId: string;
  cancel: CancelTransform;
  sourceLetterId: string | null;
  liftedAt: number;
};

type GalleryEntry = {
  id: string;
  from: string; // submitting player id (also credited as the artist on the display card)
  fromName: string;
  imageData: string; // composite postcard PNG data URL
  rating: number; // total crystals committed to this postcard (5 on submission + viewer contributions)
  submittedAt: number;
  expiresAt: number;
  status: "displayed" | "expired";
  releasedLetterId: string | null;
  toStationId: number | null; // postage-side destination snapshot
  stamps: string[]; // postage-side stamp stack snapshot
  cancels: CancelLayer[]; // postage-side cancellation layers snapshot
  deliveryChoice: "po_box" | "random_station"; // where the graded postcard is mailed on completion
};

type ClubhousePost = {
  id: string;
  playerId: string;
  playerName: string;
  letterId: string;
  imageData: string;
  postedAt: number;
  expiresAt: number;
  status: "active" | "expired";
  releasedLetterId: string | null;
};

type PocketCard = {
  slot: number;
  letterId: string;
  from: string;
  fromName: string;
  imageData: string;
  toStationId: number;
  stampId: string | null;
  stamps: string[];
  cancels: CancelLayer[];
  affixedStampId: string | null;
  gradeRating: number | null;
  gradedAt: number | null;
  pocketedAt: number;
};

type Player = {
  id: string;
  sessionId: string;
  name: string;
  crystals: number;
  rp: number;
  tickets: number;
  postcards: number;
  stationIds: number[];
  col: number; // persisted villager appearance / location
  row: number;
  stationId: number;
  ridingTo: number | null;
  aboard: boolean;
  stamps: Record<string, number>; // postage stamp inventory (stampId -> count)
  cancelledStamps: CancelledStamp[]; // lifted collectible cancelled stamps
  soldDesigns: number; // postage designs sold under the current identity (max 999)
  lastNameChangeAt: number; // timestamp of last ID Office name change (0 = never)
  stampOrder: string[]; // persisted Postage-tab stamp ordering
  cancelledOrder: string[]; // persisted cancelled-stamp collectible ordering
  cassetteAutoplay: boolean; // cassette player auto-play setting
  playtimeMs: number; // accumulated connected playtime in milliseconds
};

type TrainState = {
  t: number; // position 0..1
  direction: 1;
  stoppedAtStationId: number | null;
  lastStoppedStationId: number | null;
  stopUntil: number;
  carryingLetterIds: string[];
};

// One villager (from villagers.png: 8 villager types x 11 color rows) per connected player.
// Players stand at a specific station (or ride the train between stations).
type Person = {
  id: string;
  name: string;
  col: number; // 0..7 villager type column in villagers.png
  row: number; // 0..10 color row in villagers.png
  stationId: number; // station where the player stands (last station when aboard)
  ridingTo: number | null; // destination station while waiting/riding, else null
  aboard: boolean; // true while the player is on the train
};

// --- World setup ---
function readWorldJson(): any | null {
  try {
    return JSON.parse(readFileSync(WORLD_FILE, "utf8"));
  } catch (err) {
    console.warn("Could not read LDtk world:", err);
    return null;
  }
}

function loadTrackPath(world: any | null): TrackPath | null {
  if (!world) return null;
  try {
    return buildTrackPathFromLdtk(world);
  } catch (err) {
    console.warn("Could not trace the track path from the LDtk world:", err);
    return null;
  }
}

// --- Layout-aware station auto-placement ---
type Rect = { x: number; y: number; w: number; h: number };
type StationPlacement = { t: number; nx: number; ny: number };

function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w > b.x - pad &&
    a.y < b.y + b.h + pad &&
    a.y + a.h > b.y - pad
  );
}

type LayoutObstacles = {
  width: number;
  height: number;
  trackRects: Rect[];
  decorRects: Rect[];
};

function extractLayoutObstacles(world: any | null): LayoutObstacles {
  const fallback: LayoutObstacles = { width: 416, height: 288, trackRects: [], decorRects: [] };
  if (!world) return fallback;
  const level = world.levels?.[0];
  if (!level) return fallback;
  const width = Number(level.pxWid) || 416;
  const height = Number(level.pxHei) || 288;
  const trackRects: Rect[] = [];
  const decorRects: Rect[] = [];
  for (const li of level.layerInstances || []) {
    if (li.__type === "Tiles" && li.__identifier === "Tracks") {
      const grid = Number(li.__gridSize) || 16;
      for (const gt of li.gridTiles || []) {
        trackRects.push({ x: gt.px[0], y: gt.px[1], w: grid, h: grid });
      }
    } else if (
      li.__type === "Entities" &&
      (li.__identifier === "Trees" || li.__identifier === "Ponds")
    ) {
      for (const ent of li.entityInstances || []) {
        const w = Number(ent.width) || 0;
        const h = Number(ent.height) || 0;
        const piv = Array.isArray(ent.__pivot) ? ent.__pivot : [0, 0];
        const px = Array.isArray(ent.px) ? ent.px : [0, 0];
        decorRects.push({ x: px[0] - piv[0] * w, y: px[1] - piv[1] * h, w, h });
      }
    }
  }
  return { width, height, trackRects, decorRects };
}

// Collapse the traced centreline into straight runs (constant direction).
function straightRuns(path: TrackPath): { dx: number; dy: number; len: number; startS: number }[] {
  const pts = path.points;
  const segs: { dx: number; dy: number; len: number; startS: number }[] = [];
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) continue;
    segs.push({ dx: (b.x - a.x) / len, dy: (b.y - a.y) / len, len, startS: s });
    s += len;
  }
  const runs: { dx: number; dy: number; len: number; startS: number }[] = [];
  let cur: (typeof runs)[number] | null = null;
  for (const seg of segs) {
    if (cur && Math.abs(cur.dx - seg.dx) < 1e-3 && Math.abs(cur.dy - seg.dy) < 1e-3) {
      cur.len += seg.len;
    } else {
      if (cur) runs.push(cur);
      cur = { dx: seg.dx, dy: seg.dy, len: seg.len, startS: seg.startS };
    }
  }
  if (cur) runs.push(cur);
  // Merge a straight run that wraps across the loop start.
  if (runs.length > 1) {
    const first = runs[0];
    const last = runs[runs.length - 1];
    if (Math.abs(first.dx - last.dx) < 1e-3 && Math.abs(first.dy - last.dy) < 1e-3) {
      runs[runs.length - 1] = { ...last, len: last.len + first.len };
      runs.shift();
    }
  }
  return runs;
}

// Pick station spots along straight sections where a 48x48 building fits beside
// the track (inside level bounds, clear of rail tiles, decor and other stations),
// spread around the loop as evenly as possible. Each placement carries its own
// normal so the building can sit on whichever side is free.
function computeStationPlacements(
  path: TrackPath | null,
  layout: LayoutObstacles,
  count = TOTAL_STATIONS
): StationPlacement[] {
  const fallback = (): StationPlacement[] => {
    const out: StationPlacement[] = [];
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      let nx = 0;
      let ny = 1;
      if (path) {
        const p = path.pointAt(t * path.length);
        nx = -p.dy;
        ny = p.dx;
      }
      out.push({ t, nx, ny });
    }
    return out;
  };
  if (!path || !path.points || path.points.length < 2 || path.length <= 0) return fallback();

  const L = path.length;
  const runs = straightRuns(path);

  type Cand = StationPlacement & { s: number; side: number; bx: number; by: number; rect: Rect };

  const buildCandidates = (avoidDecor: boolean): Cand[] => {
    const list: Cand[] = [];
    const seen = new Set<string>();
    for (const run of runs) {
      if (run.len < 8) continue;
      for (let off = 0; off <= run.len; off += 4) {
        const sRaw = run.startS + off;
        const s = ((sRaw % L) + L) % L;
        const p = path.pointAt(sRaw);
        for (const side of [1, -1]) {
          const nx = side * -run.dy;
          const ny = side * run.dx;
          const bx = p.x + nx * 32;
          const by = p.y + ny * 32;
          const rect: Rect = { x: bx - 24, y: by - 24, w: 48, h: 48 };
          if (
            rect.x < 0 ||
            rect.y < 0 ||
            rect.x + rect.w > layout.width ||
            rect.y + rect.h > layout.height
          ) {
            continue;
          }
          let blocked = false;
          for (const tr of layout.trackRects) {
            if (rectsOverlap(rect, tr, -0.75)) {
              blocked = true;
              break;
            }
          }
          if (blocked) continue;
          if (avoidDecor) {
            for (const dr of layout.decorRects) {
              if (rectsOverlap(rect, dr, 2)) {
                blocked = true;
                break;
              }
            }
            if (blocked) continue;
          }
          const key = `${Math.round(bx * 2)},${Math.round(by * 2)},${side}`;
          if (seen.has(key)) continue;
          seen.add(key);
          list.push({ t: s / L, nx, ny, s, side, bx, by, rect });
        }
      }
    }
    return list;
  };

  const pathDist = (a: number, b: number) => {
    const d = Math.abs(a - b);
    return Math.min(d, L - d);
  };

  const trySelect = (cands: Cand[], minPathDist: number, gap: number, seed: Cand): Cand[] | null => {
    const chosen: Cand[] = [seed];
    while (chosen.length < count) {
      let best: Cand | null = null;
      let bestScore = -Infinity;
      for (const c of cands) {
        if (chosen.includes(c)) continue;
        let ok = true;
        for (const ch of chosen) {
          if (pathDist(c.s, ch.s) < minPathDist) {
            ok = false;
            break;
          }
          if (rectsOverlap(c.rect, ch.rect, gap)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        let minD = Infinity;
        for (const ch of chosen) minD = Math.min(minD, pathDist(c.s, ch.s));
        const score = minD + (c.side === 1 ? 0.01 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      if (!best) return null;
      chosen.push(best);
    }
    return chosen;
  };

  const scoreSelection = (sel: Cand[]): number => {
    const sorted = sel.slice().sort((a, b) => a.s - b.s);
    const gaps: number[] = [];
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i].s;
      const b = sorted[(i + 1) % sorted.length].s;
      gaps.push((((b - a) % L) + L) % L);
    }
    const minGap = Math.min(...gaps);
    const avg = L / sorted.length;
    let variance = 0;
    for (const g of gaps) variance += (g - avg) ** 2;
    variance = Math.sqrt(variance / gaps.length);
    const exterior = sel.filter((c) => c.side !== 1).length;
    return minGap * 2 - variance - exterior * 2;
  };

  for (const avoidDecor of [true, false]) {
    const cands = buildCandidates(avoidDecor);
    if (cands.length < count) continue;
    cands.sort((a, b) => a.s - b.s);
    const seedStep = Math.max(1, Math.floor(cands.length / 24));
    const seeds: Cand[] = [];
    for (let i = 0; i < cands.length; i += seedStep) seeds.push(cands[i]);

    let bestSel: Cand[] | null = null;
    let bestScore = -Infinity;
    const avg = L / count;
    const minDistances = [avg * 0.6, avg * 0.45, avg * 0.3, avg * 0.2, avg * 0.1, 0];
    for (const minD of minDistances) {
      for (const gap of [8, 4, 0]) {
        for (const seed of seeds) {
          const sel = trySelect(cands, minD, gap, seed);
          if (!sel) continue;
          const score = scoreSelection(sel);
          if (score > bestScore) {
            bestScore = score;
            bestSel = sel;
          }
        }
      }
      if (bestSel) break; // strictest spacing that still fits all stations
    }

    const result = bestSel as Cand[] | null;
    if (result) {
      return result
        .slice()
        .sort((a, b) => a.s - b.s)
        .map((c) => ({ t: c.t, nx: c.nx, ny: c.ny }));
    }
  }

  return fallback();
}

const WORLD_DATA = readWorldJson();
const TRACK_PATH_DATA = loadTrackPath(WORLD_DATA);
const LAYOUT_DATA = extractLayoutObstacles(WORLD_DATA);

const LEGACY_STATION_PLACEMENTS = computeStationPlacements(
  TRACK_PATH_DATA,
  LAYOUT_DATA,
  LEGACY_STATION_SLOTS
);

function makeLegacyStations(): Station[] {
  // Keep the original 8-slot station layout so remaining station IDs, positions
  // and persisted ownership stay stable while individual stations are removed.
  // Only Grand Central and Pine Junction remain GM-owned; Station 5 is the only
  // remaining player-ownable plot (Stations 4 and Harbor Stop were removed).
  const stationNames: Record<number, string> = {
    0: "Grand Central",
    3: "Pine Junction",
  };
  return LEGACY_STATION_PLACEMENTS.map((pl, i) => {
    const isGM = GM_STATION_IDS.has(i);
    return {
      id: i,
      name: stationNames[i] ?? `Station ${i}`,
      t: pl.t,
      nx: pl.nx,
      ny: pl.ny,
      owner: isGM ? "GM" : null,
      status: isGM ? "gm" : "unclaimed",
      lastOwnerVisitAt: 0,
      burning: false,
    };
  });
}

const legacyStationsForPlacement: Station[] = makeLegacyStations();
const STATION_POSITION_OVERRIDES: Record<number, { t: number; nx: number; ny: number }> = {
  3: { t: 0.33, nx: -1, ny: 0 }, // Pine Junction moved north to 33%
};
const stations: Station[] = legacyStationsForPlacement
  .filter((s) => !REMOVED_STATION_IDS.has(s.id))
  .map((s) => {
    const override = STATION_POSITION_OVERRIDES[s.id];
    return override ? { ...s, ...override } : { ...s };
  });

// --- Post Office: one extra building placed beside the tracks like a station ---
type LocationDef = { id: number; name: string; t: number; nx: number; ny: number };

function computePostOfficePlacement(
  path: TrackPath | null,
  layout: LayoutObstacles,
  stationList: Station[]
): { t: number; nx: number; ny: number } {
  if (!path || !path.points || path.points.length < 2 || path.length <= 0) {
    return { t: 0.25, nx: 1, ny: 0 };
  }
  const L = path.length;
  const FOOTPRINT = 36;
  const half = FOOTPRINT / 2;
  const stationRects: Rect[] = stationList.map((s) => {
    const p = path.pointAt(s.t * L);
    const bx = Math.round(p.x + s.nx * 32);
    const by = Math.round(p.y + s.ny * 32);
    return { x: bx - 24, y: by - 24, w: 48, h: 48 };
  });
  const stationCenters = stationRects.map((r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 }));

  let best: { t: number; nx: number; ny: number } | null = null;
  let bestScore = -Infinity;
  for (let s = 0; s < L; s += 1) {
    const p = path.pointAt(s);
    const pPrev = path.pointAt(s - 1);
    const pNext = path.pointAt(s + 1);
    let dx = pNext.x - pPrev.x;
    let dy = pNext.y - pPrev.y;
    const dl = Math.hypot(dx, dy);
    if (dl < 1e-6) continue;
    dx /= dl;
    dy /= dl;
    // Only near-straight track sections (same criteria as station placement).
    const a = path.pointAt(s - 4);
    const b = path.pointAt(s + 4);
    const ax = b.x - a.x;
    const ay = b.y - a.y;
    const al = Math.hypot(ax, ay) || 1;
    const straight = Math.abs((ax / al) * dx + (ay / al) * dy);
    if (straight < 0.995) continue;
    for (const side of [1, -1]) {
      const nx = side * -dy;
      const ny = side * dx;
      const bx = Math.round(p.x + nx * 32);
      const by = Math.round(p.y + ny * 32);
      const rect: Rect = { x: bx - half, y: by - half, w: FOOTPRINT, h: FOOTPRINT };
      if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > layout.width || rect.y + rect.h > layout.height) {
        continue;
      }
      if (layout.trackRects.some((tr) => rectsOverlap(rect, tr, -0.75))) continue;
      if (layout.decorRects.some((dr) => rectsOverlap(rect, dr, 2))) continue;
      if (stationRects.some((sr) => rectsOverlap(rect, sr, 8))) continue;
      let minD = Infinity;
      for (const c of stationCenters) {
        minD = Math.min(minD, Math.hypot(c.x - bx, c.y - by));
      }
      const t = s / L;
      const score = minD + straight * 2 + (side === 1 ? 0.001 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = { t, nx, ny };
      }
    }
  }
  if (best) return best;
  // Last-resort fallback: keep clear of station centers.
  const p = path.pointAt(0.25 * L);
  return { t: 0.25, nx: -p.dy, ny: p.dx };
}

const postOffice: LocationDef = {
  id: POST_OFFICE_ID,
  name: "Post Office",
  ...computePostOfficePlacement(TRACK_PATH_DATA, LAYOUT_DATA, legacyStationsForPlacement),
};

function computeGalleryPlacement(
  path: TrackPath | null,
  layout: LayoutObstacles,
  stationList: Station[],
  po: LocationDef
): { t: number; nx: number; ny: number } {
  if (!path || !path.points || path.points.length < 2 || path.length <= 0) {
    return { t: 0.84, nx: 0, ny: -1 };
  }
  const L = path.length;
  const FOOTPRINT = 32;
  const half = FOOTPRINT / 2;
  const fixed: { rect: Rect; cx: number; cy: number }[] = [];
  for (const s of stationList) {
    const p = path.pointAt(s.t * L);
    const bx = Math.round(p.x + s.nx * 32);
    const by = Math.round(p.y + s.ny * 32);
    fixed.push({ rect: { x: bx - 24, y: by - 24, w: 48, h: 48 }, cx: bx, cy: by });
  }
  {
    const p = path.pointAt(po.t * L);
    const bx = Math.round(p.x + po.nx * 32);
    const by = Math.round(p.y + po.ny * 32);
    fixed.push({ rect: { x: bx - 18, y: by - 18, w: 36, h: 36 }, cx: bx, cy: by });
  }

  let best: { t: number; nx: number; ny: number } | null = null;
  let bestScore = -Infinity;
  for (let s = 0; s < L; s += 1) {
    const p = path.pointAt(s);
    const pPrev = path.pointAt(s - 1);
    const pNext = path.pointAt(s + 1);
    let dx = pNext.x - pPrev.x;
    let dy = pNext.y - pPrev.y;
    const dl = Math.hypot(dx, dy);
    if (dl < 1e-6) continue;
    dx /= dl;
    dy /= dl;
    const a = path.pointAt(s - 4);
    const b = path.pointAt(s + 4);
    const ax = b.x - a.x;
    const ay = b.y - a.y;
    const al = Math.hypot(ax, ay) || 1;
    const straight = Math.abs((ax / al) * dx + (ay / al) * dy);
    if (straight < 0.995) continue;
    for (const side of [1, -1]) {
      const nx = side * -dy;
      const ny = side * dx;
      const bx = Math.round(p.x + nx * 32);
      const by = Math.round(p.y + ny * 32);
      const rect: Rect = { x: bx - half, y: by - half, w: FOOTPRINT, h: FOOTPRINT };
      // Keep a 2px margin from the level bounds so the gallery is not clipped.
      if (
        rect.x < 2 ||
        rect.y < 2 ||
        rect.x + rect.w > layout.width - 2 ||
        rect.y + rect.h > layout.height - 2
      ) {
        continue;
      }
      if (layout.trackRects.some((tr) => rectsOverlap(rect, tr, -0.75))) continue;
      if (layout.decorRects.some((dr) => rectsOverlap(rect, dr, 2))) continue;
      if (fixed.some((f) => rectsOverlap(rect, f.rect, 4))) continue;
      let minD = Infinity;
      for (const f of fixed) {
        minD = Math.min(minD, Math.hypot(f.cx - bx, f.cy - by));
      }
      const t = s / L;
      const score = minD + straight * 2 + (side === 1 ? 0.001 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = { t, nx, ny };
      }
    }
  }
  if (best) return best;
  return { t: 0.84, nx: 0, ny: -1 };
}

const artGallery: LocationDef = {
  id: GALLERY_ID,
  name: "Art Gallery",
  // Fixed at 14.2% where Station 1 used to sit, just below the top track.
  t: 0.142,
  nx: 0,
  ny: 1,
};
const legacyGalleryForPlacement: LocationDef = {
  id: GALLERY_ID,
  name: "Art Gallery",
  ...computeGalleryPlacement(TRACK_PATH_DATA, LAYOUT_DATA, legacyStationsForPlacement, postOffice),
};

function computeIdOfficePlacement(
  path: TrackPath | null,
  layout: LayoutObstacles,
  stationList: Station[],
  po: LocationDef,
  gallery: LocationDef,
  extraLocations: LocationDef[] = []
): { t: number; nx: number; ny: number } {
  if (!path || !path.points || path.points.length < 2 || path.length <= 0) {
    return { t: 0.55, nx: 0, ny: -1 };
  }
  const L = path.length;
  const FOOTPRINT = 32;
  const half = FOOTPRINT / 2;
  const fixed: { rect: Rect; cx: number; cy: number }[] = [];
  for (const s of stationList) {
    const p = path.pointAt(s.t * L);
    const bx = Math.round(p.x + s.nx * 32);
    const by = Math.round(p.y + s.ny * 32);
    fixed.push({ rect: { x: bx - 24, y: by - 24, w: 48, h: 48 }, cx: bx, cy: by });
  }
  for (const loc of [po, gallery, ...extraLocations]) {
    const p = path.pointAt(loc.t * L);
    const bx = Math.round(p.x + loc.nx * 32);
    const by = Math.round(p.y + loc.ny * 32);
    const footprint = loc.id === POST_OFFICE_ID ? 36 : 32;
    const h = footprint / 2;
    fixed.push({ rect: { x: bx - h, y: by - h, w: footprint, h: footprint }, cx: bx, cy: by });
  }

  let best: { t: number; nx: number; ny: number } | null = null;
  // Existing public buildings use the strict pass. When placing an extra
  // building beyond the existing layout, gradually relax straightness and
  // building separation before falling back to a default track position.
  const passes =
    extraLocations.length > 0
      ? [
          { minStraight: 0.995, pad: 4 },
          { minStraight: 0.985, pad: 2 },
          { minStraight: 0.96, pad: 0 },
        ]
      : [{ minStraight: 0.995, pad: 4 }];
  for (const pass of passes) {
    let bestScore = -Infinity;
    best = null;
    for (let s = 0; s < L; s += 1) {
      const p = path.pointAt(s);
      const pPrev = path.pointAt(s - 1);
      const pNext = path.pointAt(s + 1);
      let dx = pNext.x - pPrev.x;
      let dy = pNext.y - pPrev.y;
      const dl = Math.hypot(dx, dy);
      if (dl < 1e-6) continue;
      dx /= dl;
      dy /= dl;
      const a = path.pointAt(s - 4);
      const b = path.pointAt(s + 4);
      const ax = b.x - a.x;
      const ay = b.y - a.y;
      const al = Math.hypot(ax, ay) || 1;
      const straight = Math.abs((ax / al) * dx + (ay / al) * dy);
      if (straight < pass.minStraight) continue;
      for (const side of [1, -1]) {
        const nx = side * -dy;
        const ny = side * dx;
        const bx = Math.round(p.x + nx * 32);
        const by = Math.round(p.y + ny * 32);
        const rect: Rect = { x: bx - half, y: by - half, w: FOOTPRINT, h: FOOTPRINT };
        if (
          rect.x < 2 ||
          rect.y < 2 ||
          rect.x + rect.w > layout.width - 2 ||
          rect.y + rect.h > layout.height - 2
        ) {
          continue;
        }
        if (layout.trackRects.some((tr) => rectsOverlap(rect, tr, -0.75))) continue;
        if (layout.decorRects.some((dr) => rectsOverlap(rect, dr, 2))) continue;
        if (fixed.some((f) => rectsOverlap(rect, f.rect, pass.pad))) continue;
        let minD = Infinity;
        for (const f of fixed) {
          minD = Math.min(minD, Math.hypot(f.cx - bx, f.cy - by));
        }
        const t = s / L;
        const score = minD + straight * 2 + (side === 1 ? 0.001 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = { t, nx, ny };
        }
      }
    }
    if (best) return best;
  }
  return { t: 0.55, nx: 0, ny: -1 };
}

const idOffice: LocationDef = {
  id: ID_OFFICE_ID,
  name: "ID Office",
  // Fixed along the bottom track, west of Pine Junction so the building and
  // labels stay clearly separated (stop dot 250,264; building centre 250,232).
  t: 0.505,
  nx: 0,
  ny: -1,
};

const crystalClubhouse: LocationDef = {
  id: CLUBHOUSE_ID,
  name: "Crystal Clubhouse",
  // Fixed beside the short lower-left horizontal track run: the stop dot sits
  // near the left end of that run (track point ~114,232) and the building sits
  // to its left at (80,224), in the clear grass pocket left of the curve.
  t: 0.645,
  nx: -1.0762,
  ny: -0.25,
};

function placeById(id: number): LocationDef | undefined {
  if (id === POST_OFFICE_ID) return postOffice;
  if (id === GALLERY_ID) return artGallery;
  if (id === ID_OFFICE_ID) return idOffice;
  if (id === CLUBHOUSE_ID) return crystalClubhouse;
  const s = stations.find((st) => st.id === id);
  return s ? { id: s.id, name: s.name, t: s.t, nx: s.nx, ny: s.ny } : undefined;
}

function placeName(id: number): string {
  return placeById(id)?.name || `Station #${id}`;
}

function humanizedAgo(timestampMs: number, now = gameNow()): string {
  const diff = Math.max(0, now - Number(timestampMs || now));
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} ago`;
  const years = Math.floor(months / 12);
  return `${years} year${years === 1 ? "" : "s"} ago`;
}

function formatCooldownRemaining(ms: number): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / 86400000);
  const hours = Math.floor((remaining % 86400000) / 3600000);
  const minutes = Math.max(1, Math.ceil((remaining % 3600000) / 60000));
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function pocketDesignForSale(p: Player, rawSlot: unknown): { letter: Letter; slot: number } | { error: string } {
  const slot = Number(rawSlot);
  if (!Number.isInteger(slot) || slot < 0 || slot >= POCKET_SLOTS) {
    return { error: "Choose a postcard from your pocket" };
  }
  const pocket = pocketCardsFor(p.id);
  const card = pocket[slot];
  if (!card) return { error: "That pocket slot is empty" };
  const letter = letters.find((l) => l.id === card.letterId);
  if (!letter || letter.status !== "pocketed") {
    return { error: "Postcard not found in your pocket" };
  }
  if (p.soldDesigns >= MAX_POSTAGE_DESIGNS) {
    return { error: DESIGN_LIMIT_MSG };
  }
  if (letter.gradeRating == null || letter.gradeRating < 5) {
    return { error: DESIGN_DECLINED_MSG };
  }
  return { letter, slot };
}

// --- SQLite persistence -----------------------------------------------------
// DATA IS PRECIOUS: this database file must never be deleted or truncated.
// We only ever CREATE TABLE IF NOT EXISTS, INSERT and UPDATE (via upsert).
const DATA_DIR = process.env.DATA_DIR || join(import.meta.dir, "../data");
const DB_PATH = process.env.DB_PATH || join(DATA_DIR, "crystal-express.sqlite");
mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA synchronous = FULL;");
db.exec(`
  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    crystals INTEGER NOT NULL,
    rp INTEGER NOT NULL,
    tickets INTEGER NOT NULL,
    postcards INTEGER NOT NULL DEFAULT 0,
    col INTEGER NOT NULL,
    row INTEGER NOT NULL,
    station_id INTEGER NOT NULL,
    riding_to INTEGER,
    aboard INTEGER NOT NULL DEFAULT 0,
    sold_designs INTEGER NOT NULL DEFAULT 0,
    last_name_change_at INTEGER NOT NULL DEFAULT 0,
    stamp_order_json TEXT NOT NULL DEFAULT '[]',
    cancelled_order_json TEXT NOT NULL DEFAULT '[]',
    cassette_autoplay INTEGER NOT NULL DEFAULT 0,
    playtime_ms INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS stations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    owner TEXT,
    status TEXT NOT NULL,
    build_ends_at INTEGER,
    last_owner_visit_at INTEGER NOT NULL DEFAULT 0,
    burning INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS letters (
    id TEXT PRIMARY KEY,
    from_player TEXT NOT NULL,
    from_name TEXT NOT NULL,
    from_station_id INTEGER NOT NULL,
    to_station_id INTEGER NOT NULL,
    image_data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    affixed_stamp_id TEXT,
    grade_rating INTEGER,
    graded_at INTEGER,
    delivered_at INTEGER,
    po_box_owner TEXT
  );
  CREATE TABLE IF NOT EXISTS world_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS player_stamps (
    player_id TEXT NOT NULL,
    stamp_id TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (player_id, stamp_id)
  );
  CREATE TABLE IF NOT EXISTS gallery_entries (
    id TEXT PRIMARY KEY,
    from_player TEXT NOT NULL,
    from_name TEXT NOT NULL,
    image_data TEXT NOT NULL,
    rating INTEGER NOT NULL,
    submitted_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    released_letter_id TEXT,
    to_station_id INTEGER,
    stamps_json TEXT,
    cancel_json TEXT,
    delivery_choice TEXT DEFAULT 'random_station'
  );
  CREATE TABLE IF NOT EXISTS player_pocket (
    player_id TEXT NOT NULL,
    slot INTEGER NOT NULL,
    letter_id TEXT,
    active INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (player_id, slot)
  );
  CREATE TABLE IF NOT EXISTS player_cancelled_stamps (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    stamp_id TEXT NOT NULL,
    cancel_json TEXT NOT NULL,
    source_letter_id TEXT,
    lifted_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS claimed_names (
    name_key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    player_id TEXT NOT NULL,
    claimed_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS postage_designs (
    id TEXT PRIMARY KEY,
    serial_name TEXT NOT NULL,
    serial_number INTEGER NOT NULL,
    base_name TEXT NOT NULL,
    player_id TEXT NOT NULL,
    art_data TEXT NOT NULL,
    rarity TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(base_name, serial_number)
  );
  CREATE TABLE IF NOT EXISTS clubhouse_posts (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    player_name TEXT NOT NULL,
    letter_id TEXT NOT NULL,
    image_data TEXT NOT NULL,
    posted_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    released_letter_id TEXT
  );
  CREATE TABLE IF NOT EXISTS btcpay_invoices (
    order_id TEXT PRIMARY KEY,
    btcpay_invoice_id TEXT,
    store_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    pack_id TEXT NOT NULL,
    crystals INTEGER NOT NULL,
    amount TEXT NOT NULL,
    currency TEXT NOT NULL,
    checkout_link TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    monitoring_expires_at INTEGER,
    settled_at INTEGER,
    credited_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_btcpay_invoices_invoice_id
    ON btcpay_invoices(btcpay_invoice_id);
  CREATE INDEX IF NOT EXISTS idx_btcpay_invoices_pending
    ON btcpay_invoices(status, monitoring_expires_at);
  CREATE TABLE IF NOT EXISTS passkey_credentials (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports_json TEXT NOT NULL DEFAULT '[]',
    device_type TEXT NOT NULL DEFAULT 'singleDevice',
    backed_up INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_passkey_credentials_player
    ON passkey_credentials(player_id);
  CREATE TABLE IF NOT EXISTS passkey_sessions (
    token_hash TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    revoked_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_passkey_sessions_player
    ON passkey_sessions(player_id);
`);

// Additive migrations (never drops/rewrites existing data): add new metadata columns if missing.
const letterCols = db.query("PRAGMA table_info(letters)").all() as { name: string }[];
for (const [col, def] of [
  ["stamp_id", "TEXT"],
  ["stamps_json", "TEXT"],
  ["cancel_json", "TEXT"],
  ["affixed_stamp_id", "TEXT"],
  ["grade_rating", "INTEGER"],
  ["graded_at", "INTEGER"],
  ["delivered_at", "INTEGER"],
  ["po_box_owner", "TEXT"],
] as const) {
  if (!letterCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE letters ADD COLUMN ${col} ${def}`);
  }
}
const playerCols = db.query("PRAGMA table_info(players)").all() as { name: string }[];
for (const [col, def] of [
  ["postcards", "INTEGER NOT NULL DEFAULT 0"],
  ["sold_designs", "INTEGER NOT NULL DEFAULT 0"],
  ["last_name_change_at", "INTEGER NOT NULL DEFAULT 0"],
  ["stamp_order_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["cancelled_order_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["cassette_autoplay", "INTEGER NOT NULL DEFAULT 0"],
  ["playtime_ms", "INTEGER NOT NULL DEFAULT 0"],
] as const) {
  if (!playerCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE players ADD COLUMN ${col} ${def}`);
  }
}
const stationCols = db.query("PRAGMA table_info(stations)").all() as { name: string }[];
for (const [col, def] of [
  ["last_owner_visit_at", "INTEGER NOT NULL DEFAULT 0"],
  ["burning", "INTEGER NOT NULL DEFAULT 0"],
] as const) {
  if (!stationCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE stations ADD COLUMN ${col} ${def}`);
  }
}
const galleryCols = db.query("PRAGMA table_info(gallery_entries)").all() as { name: string }[];
for (const [col, def] of [
  ["to_station_id", "INTEGER"],
  ["stamps_json", "TEXT"],
  ["cancel_json", "TEXT"],
  ["delivery_choice", "TEXT DEFAULT 'random_station'"],
] as const) {
  if (!galleryCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE gallery_entries ADD COLUMN ${col} ${def}`);
  }
}

// Row 0 of the villager sheet is the unclothed base sprite. Existing players
// are moved onto the first clothed row; all new appearances must use 1..10.
db.exec("UPDATE players SET row = 1 WHERE row < 1 OR row > 10");

type PlayerRow = {
  id: string;
  session_id: string;
  name: string;
  crystals: number;
  rp: number;
  tickets: number;
  postcards: number;
  col: number;
  row: number;
  station_id: number;
  riding_to: number | null;
  aboard: number;
  sold_designs: number;
  last_name_change_at: number;
  stamp_order_json: string;
  cancelled_order_json: string;
  cassette_autoplay: number;
  playtime_ms: number;
};
type StationRow = {
  id: number;
  name: string;
  owner: string | null;
  status: string;
  build_ends_at: number | null;
  last_owner_visit_at: number;
  burning: number;
};
type LetterRow = {
  id: string;
  from_player: string;
  from_name: string;
  from_station_id: number;
  to_station_id: number;
  image_data: string;
  created_at: number;
  status: string;
  stamp_id: string | null;
  stamps_json: string | null;
  cancel_json: string | null;
  affixed_stamp_id: string | null;
  grade_rating: number | null;
  graded_at: number | null;
  delivered_at?: number | null;
  po_box_owner?: string | null;
};
type GalleryEntryRow = {
  id: string;
  from_player: string;
  from_name: string;
  image_data: string;
  rating: number;
  submitted_at: number;
  expires_at: number;
  status: string;
  released_letter_id: string | null;
  to_station_id?: number | null;
  stamps_json?: string | null;
  cancel_json?: string | null;
  delivery_choice?: string | null;
};
type PocketRow = {
  slot: number;
  letter_id: string | null;
  active: number;
  updated_at: number;
};
type CancelledStampRow = {
  id: string;
  player_id: string;
  stamp_id: string;
  cancel_json: string;
  source_letter_id: string | null;
  lifted_at: number;
};
type ClubhousePostRow = {
  id: string;
  player_id: string;
  player_name: string;
  letter_id: string;
  image_data: string;
  posted_at: number;
  expires_at: number;
  status: string;
  released_letter_id: string | null;
};
type BtcpayInvoiceRow = {
  order_id: string;
  btcpay_invoice_id: string | null;
  store_id: string;
  player_id: string;
  pack_id: string;
  crystals: number;
  amount: string;
  currency: string;
  checkout_link: string;
  status: string;
  created_at: number;
  expires_at: number | null;
  monitoring_expires_at: number | null;
  settled_at: number | null;
  credited_at: number | null;
};
type PasskeyCredentialRow = {
  id: string;
  player_id: string;
  public_key: string;
  counter: number;
  transports_json: string;
  device_type: string;
  backed_up: number;
  created_at: number;
  last_used_at: number | null;
};
type PasskeySessionRow = {
  token_hash: string;
  player_id: string;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
  revoked_at: number | null;
};

const findPlayerBySessionStmt = db.query("SELECT * FROM players WHERE session_id = ?");
const insertPlayerStmt = db.query(
  `INSERT INTO players (id, session_id, name, crystals, rp, tickets, postcards, col, row, station_id, riding_to, aboard, sold_designs, last_name_change_at, stamp_order_json, cancelled_order_json, cassette_autoplay, created_at, last_seen_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
const updatePlayerStmt = db.query(
  `UPDATE players SET name = ?, crystals = ?, rp = ?, tickets = ?, postcards = ?, col = ?, row = ?, station_id = ?, riding_to = ?, aboard = ?, sold_designs = ?, last_name_change_at = ?, stamp_order_json = ?, cancelled_order_json = ?, cassette_autoplay = ?, last_seen_at = ?
   WHERE id = ?`
);
const addPlayerPlaytimeStmt = db.query(
  "UPDATE players SET playtime_ms = playtime_ms + ? WHERE id = ?"
);
const upsertStationStmt = db.query(
  `INSERT INTO stations (id, name, owner, status, build_ends_at, last_owner_visit_at, burning) VALUES (?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET name = excluded.name, owner = excluded.owner, status = excluded.status, build_ends_at = excluded.build_ends_at, last_owner_visit_at = excluded.last_owner_visit_at, burning = excluded.burning`
);
const getStationStmt = db.query("SELECT * FROM stations WHERE id = ?");
const upsertLetterStmt = db.query(
  `INSERT INTO letters (id, from_player, from_name, from_station_id, to_station_id, image_data, created_at, status, stamp_id, stamps_json, cancel_json, affixed_stamp_id, grade_rating, graded_at, delivered_at, po_box_owner)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET from_name = excluded.from_name, status = excluded.status, image_data = excluded.image_data, to_station_id = excluded.to_station_id, stamp_id = excluded.stamp_id, stamps_json = excluded.stamps_json, cancel_json = excluded.cancel_json, affixed_stamp_id = excluded.affixed_stamp_id, grade_rating = excluded.grade_rating, graded_at = excluded.graded_at, delivered_at = excluded.delivered_at, po_box_owner = excluded.po_box_owner`
);
const getPlayerStampsStmt = db.query("SELECT stamp_id, count FROM player_stamps WHERE player_id = ?");
const upsertStampCountStmt = db.query(
  `INSERT INTO player_stamps (player_id, stamp_id, count) VALUES (?, ?, ?)
   ON CONFLICT(player_id, stamp_id) DO UPDATE SET count = excluded.count`
);
const allLettersStmt = db.query("SELECT * FROM letters ORDER BY created_at ASC");
const allGalleryStmt = db.query("SELECT * FROM gallery_entries ORDER BY submitted_at ASC");
const getPocketStmt = db.query(
  "SELECT slot, letter_id, active, updated_at FROM player_pocket WHERE player_id = ? AND active = 1 ORDER BY slot ASC"
);
const upsertPocketStmt = db.query(
  `INSERT INTO player_pocket (player_id, slot, letter_id, active, updated_at) VALUES (?, ?, ?, ?, ?)
   ON CONFLICT(player_id, slot) DO UPDATE SET letter_id = excluded.letter_id, active = excluded.active, updated_at = excluded.updated_at`
);
const insertCancelledStampStmt = db.query(
  `INSERT INTO player_cancelled_stamps (id, player_id, stamp_id, cancel_json, source_letter_id, lifted_at)
   VALUES (?, ?, ?, ?, ?, ?)`
);
const getCancelledStampsStmt = db.query(
  "SELECT * FROM player_cancelled_stamps WHERE player_id = ? ORDER BY lifted_at ASC, id ASC"
);
const upsertGalleryStmt = db.query(
  `INSERT INTO gallery_entries (id, from_player, from_name, image_data, rating, submitted_at, expires_at, status, released_letter_id, to_station_id, stamps_json, cancel_json, delivery_choice)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET from_name = excluded.from_name, rating = excluded.rating, expires_at = excluded.expires_at, status = excluded.status, released_letter_id = excluded.released_letter_id, to_station_id = excluded.to_station_id, stamps_json = excluded.stamps_json, cancel_json = excluded.cancel_json, delivery_choice = excluded.delivery_choice`
);
const getClaimedNameStmt = db.query("SELECT * FROM claimed_names WHERE name_key = ?");
const insertClaimedNameStmt = db.query(
  "INSERT OR IGNORE INTO claimed_names (name_key, name, player_id, claimed_at) VALUES (?, ?, ?, ?)"
);
const getPlayerLastSeenStmt = db.query("SELECT last_seen_at FROM players WHERE id = ?");
const allDesignsStmt = db.query("SELECT * FROM postage_designs ORDER BY created_at ASC, id ASC");
const insertDesignStmt = db.query(
  `INSERT INTO postage_designs (id, serial_name, serial_number, base_name, player_id, art_data, rarity, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
);
const allClubhousePostsStmt = db.query("SELECT * FROM clubhouse_posts ORDER BY posted_at ASC, id ASC");
const upsertClubhousePostStmt = db.query(
  `INSERT INTO clubhouse_posts (id, player_id, player_name, letter_id, image_data, posted_at, expires_at, status, released_letter_id)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET player_name = excluded.player_name, image_data = excluded.image_data, expires_at = excluded.expires_at, status = excluded.status, released_letter_id = excluded.released_letter_id`
);
const getWorldStmt = db.query("SELECT value FROM world_state WHERE key = ?");
const setWorldStmt = db.query(
  "INSERT INTO world_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
);
const insertBtcpayInvoiceStmt = db.query(
  `INSERT INTO btcpay_invoices (order_id, btcpay_invoice_id, store_id, player_id, pack_id, crystals, amount, currency, checkout_link, status, created_at, expires_at, monitoring_expires_at, settled_at, credited_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
);
const getBtcpayInvoiceStmt = db.query("SELECT * FROM btcpay_invoices WHERE order_id = ?");
const getBtcpayInvoiceByApiIdStmt = db.query(
  "SELECT * FROM btcpay_invoices WHERE btcpay_invoice_id = ?"
);
const updateBtcpayInvoiceStateStmt = db.query(
  "UPDATE btcpay_invoices SET status = ?, expires_at = ?, monitoring_expires_at = ? WHERE order_id = ?"
);
const creditBtcpayInvoiceStmt = db.query(
  "UPDATE btcpay_invoices SET status = 'Settled', settled_at = COALESCE(settled_at, ?), credited_at = ? WHERE order_id = ? AND credited_at IS NULL"
);
const addPlayerCrystalsStmt = db.query(
  "UPDATE players SET crystals = crystals + ? WHERE id = ?"
);
const pendingBtcpayInvoicesStmt = db.query(
  "SELECT * FROM btcpay_invoices WHERE credited_at IS NULL AND btcpay_invoice_id IS NOT NULL AND status != 'Invalid' AND (monitoring_expires_at IS NULL OR monitoring_expires_at > ?) ORDER BY created_at ASC"
);
const listBtcpayInvoicesByPlayerStmt = db.query(
  "SELECT * FROM btcpay_invoices WHERE player_id = ? ORDER BY created_at DESC LIMIT 25"
);
const findPlayerByIdStmt = db.query("SELECT * FROM players WHERE id = ?");
const countPasskeyCredentialsStmt = db.query(
  "SELECT COUNT(*) AS count FROM passkey_credentials WHERE player_id = ?"
);
const getPasskeyCredentialsForPlayerStmt = db.query(
  "SELECT * FROM passkey_credentials WHERE player_id = ? ORDER BY created_at ASC"
);
const getPasskeyCredentialStmt = db.query("SELECT * FROM passkey_credentials WHERE id = ?");
const upsertPasskeyCredentialStmt = db.query(
  `INSERT INTO passkey_credentials (id, player_id, public_key, counter, transports_json, device_type, backed_up, created_at, last_used_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET public_key = excluded.public_key, counter = excluded.counter, transports_json = excluded.transports_json, device_type = excluded.device_type, backed_up = excluded.backed_up, last_used_at = excluded.last_used_at`
);
const updatePasskeyCounterStmt = db.query(
  "UPDATE passkey_credentials SET counter = ?, device_type = ?, backed_up = ?, last_used_at = ? WHERE id = ? AND player_id = ?"
);
const insertPasskeySessionStmt = db.query(
  "INSERT INTO passkey_sessions (token_hash, player_id, created_at, expires_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)"
);
const getPasskeySessionStmt = db.query("SELECT * FROM passkey_sessions WHERE token_hash = ?");
const touchPasskeySessionStmt = db.query(
  "UPDATE passkey_sessions SET last_seen_at = ? WHERE token_hash = ?"
);
const updatePlayerSessionIdStmt = db.query("UPDATE players SET session_id = ? WHERE id = ?");
{
  const row = getWorldStmt.get("time_offset_ms") as { value: string } | null;
  const saved = Number(row?.value);
  timeOffsetMs = Number.isFinite(saved) && saved > 0 ? saved : 0;
}
let nameChangesTotal = 0;
{
  const row = getWorldStmt.get("name_changes_total") as { value: string } | null;
  const saved = row == null ? NaN : Number(row.value);
  if (Number.isFinite(saved) && saved >= 0) {
    nameChangesTotal = saved;
  } else {
    const backfill = db
      .query("SELECT COUNT(*) AS c FROM players WHERE last_name_change_at > 0")
      .get() as { c: number } | null;
    nameChangesTotal = Math.max(0, Number(backfill?.c) || 0);
    setWorldStmt.run("name_changes_total", String(nameChangesTotal));
  }
}

const players = new Map<string, Player>(); // by stable player id (connected/known this run)
const people = new Map<string, Person>(); // by player id (connected sockets only)
const socketsByPlayer = new Map<string, Set<string>>();
const activePlaySince = new Map<string, number>(); // player id -> start of unflushed online span
const playerRoom = (id: string) => `player:${id}`;

function flushPlaySession(playerId: string, now = Date.now()): void {
  const startedAt = activePlaySince.get(playerId);
  if (startedAt === undefined) return;
  activePlaySince.delete(playerId);
  const elapsed = Math.max(0, Math.floor(now - startedAt));
  if (elapsed <= 0) return;
  addPlayerPlaytimeStmt.run(elapsed, playerId);
  const p = players.get(playerId);
  if (p) p.playtimeMs = Math.max(0, Number(p.playtimeMs) || 0) + elapsed;
}

function flushActivePlaytime(now = Date.now()): void {
  if (activePlaySince.size === 0) return;
  for (const [playerId, startedAt] of activePlaySince) {
    const elapsed = Math.max(0, Math.floor(now - startedAt));
    if (elapsed < 60_000) continue;
    addPlayerPlaytimeStmt.run(elapsed, playerId);
    const p = players.get(playerId);
    if (p) p.playtimeMs = Math.max(0, Number(p.playtimeMs) || 0) + elapsed;
    activePlaySince.set(playerId, now);
  }
}

function parseCancelTransform(raw: string | null | undefined): CancelTransform | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object") return null;
    const x = Number(obj.x);
    const y = Number(obj.y);
    const rot = Number(obj.rot);
    if (![x, y, rot].every(Number.isFinite)) return null;
    return { x, y, rot };
  } catch {
    return null;
  }
}

function parseStamps(raw: string | null | undefined, fallbackStampId: string | null): string[] {
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const stamps = arr.filter((s): s is string => typeof s === "string" && stampById.has(s));
        if (stamps.length > 0) return stamps;
      }
    } catch {}
  }
  return fallbackStampId && stampById.has(fallbackStampId) ? [fallbackStampId] : [];
}

function parseCancelLayers(raw: string | null | undefined, stamps: string[]): CancelLayer[] {
  if (!raw) return [];
  try {
    const val = JSON.parse(raw);
    const arr = Array.isArray(val) ? val : [val];
    const layers: CancelLayer[] = [];
    for (const obj of arr) {
      if (!obj || typeof obj !== "object") continue;
      const x = Number(obj.x);
      const y = Number(obj.y);
      const rot = Number(obj.rot);
      if (![x, y, rot].every(Number.isFinite)) continue;
      layers.push({ x, y, rot, masked: !!obj.masked });
    }
    // Legacy single cancellation object: if no stamps remain (they were lifted
    // before masking existed), treat the cancellation ink as masked to edges.
    if (!Array.isArray(val) && layers.length === 1 && stamps.length === 0) {
      layers[0].masked = true;
    }
    return layers;
  } catch {
    return [];
  }
}

function randomCancelTransform(): CancelTransform {
  const rnd = (min: number, max: number) =>
    Math.round((min + Math.random() * (max - min)) * 100) / 100;
  return { x: rnd(-4, 4), y: rnd(-4, 4), rot: rnd(-8, 8) };
}

// Generate a fresh placement, avoiding exact duplicates across postcards so
// every new postcard/cancellation mark gets its own unique translation + rotation.
function freshCancelTransform(): CancelTransform {
  const taken = new Set(
    letters.flatMap((l) => (Array.isArray(l.cancels) ? l.cancels : [])).map((c) => `${c.x}|${c.y}|${c.rot}`)
  );
  for (let i = 0; i < 50; i++) {
    const c = randomCancelTransform();
    if (!taken.has(`${c.x}|${c.y}|${c.rot}`)) return c;
  }
  const c = randomCancelTransform();
  c.rot = Math.round((c.rot + taken.size * 0.013) * 100) / 100;
  return c;
}

function freshCancelLayer(): CancelLayer {
  return { ...freshCancelTransform(), masked: false };
}

function letterStampsOf(l: Letter): string[] {
  return Array.isArray(l.stamps) ? l.stamps.slice() : l.stampId ? [l.stampId] : [];
}

function setLetterStamps(l: Letter, stamps: string[]) {
  l.stamps = stamps.slice();
  l.stampId = l.stamps.length > 0 ? l.stamps[l.stamps.length - 1] : null;
}

function letterCancelsOf(l: Letter): CancelLayer[] {
  if (!Array.isArray(l.cancels)) l.cancels = [];
  return l.cancels;
}

function ensureLetterCancels(l: Letter): CancelLayer[] {
  const cancels = letterCancelsOf(l);
  if (letterStampsOf(l).length > 0 && cancels.length === 0) {
    cancels.push(freshCancelLayer());
    saveLetter(l);
  }
  return cancels;
}

function liftStampFromLetter(
  p: Player,
  letter: Letter
): { collectible: CancelledStamp; stampName: string; stampsLeft: number } | { error: string } {
  const stamps = letterStampsOf(letter);
  if (stamps.length === 0) return { error: "This postcard has no stamp to lift" };
  const stampId = stamps[stamps.length - 1];
  const meta = stampById.get(stampId);
  if (!meta) return { error: "Stamp not found" };
  if (p.rp < STAMP_LIFT_COST_RP) {
    return { error: `You need ${STAMP_LIFT_COST_RP} RP to lift a stamp` };
  }
  p.rp -= STAMP_LIFT_COST_RP;
  savePlayer(p);
  const cancels = ensureLetterCancels(letter);
  let layer = [...cancels].reverse().find((c) => !c.masked);
  if (!layer) layer = cancels[cancels.length - 1];
  if (!layer) {
    layer = freshCancelLayer();
    cancels.push(layer);
  }
  layer.masked = true;
  setLetterStamps(letter, stamps.slice(0, -1));
  saveLetter(letter);
  const collectible: CancelledStamp = {
    id: randomUUID(),
    stampId,
    cancel: { x: layer.x, y: layer.y, rot: layer.rot },
    sourceLetterId: letter.id,
    liftedAt: gameNow(),
  };
  insertCancelledStampStmt.run(
    collectible.id,
    p.id,
    collectible.stampId,
    JSON.stringify(collectible.cancel),
    collectible.sourceLetterId,
    collectible.liftedAt
  );
  p.cancelledStamps = cancelledStampsFor(p.id);
  if (!Array.isArray(p.cancelledOrder)) p.cancelledOrder = [];
  if (p.cancelledOrder.length > 0 && !p.cancelledOrder.includes(collectible.id)) {
    p.cancelledOrder.push(collectible.id);
  }
  savePlayer(p);
  return { collectible, stampName: meta.name, stampsLeft: letterStampsOf(letter).length };
}

function cancelledStampsFor(playerId: string): CancelledStamp[] {
  return (getCancelledStampsStmt.all(playerId) as CancelledStampRow[]).map((row) => ({
    id: row.id,
    stampId: row.stamp_id,
    cancel: parseCancelTransform(row.cancel_json) || { x: 0, y: 0, rot: 0 },
    sourceLetterId: row.source_letter_id ?? null,
    liftedAt: row.lifted_at,
  }));
}

const letters: Letter[] = ((allLettersStmt.all() as unknown) as LetterRow[]).map((r) => {
  const stamps = parseStamps(r.stamps_json, r.stamp_id ?? null);
  const topStamp = stamps.length > 0 ? stamps[stamps.length - 1] : r.stamp_id ?? null;
  return {
    id: r.id,
    from: r.from_player,
    fromName: r.from_name,
    fromStationId: r.from_station_id,
    toStationId: r.to_station_id,
    imageData: r.image_data,
    createdAt: r.created_at,
    status: r.status as Letter["status"],
    stampId: topStamp,
    stamps,
    cancels: parseCancelLayers(r.cancel_json, stamps),
    affixedStampId: r.affixed_stamp_id ?? null,
    gradeRating: r.grade_rating == null ? null : Number(r.grade_rating),
    gradedAt: r.graded_at == null ? null : Number(r.graded_at),
    deliveredAt: r.delivered_at == null ? null : Number(r.delivered_at),
    poBoxOwner: r.po_box_owner ?? null,
  };
});

const galleryEntries: GalleryEntry[] = ((allGalleryStmt.all() as unknown) as GalleryEntryRow[]).map((r) => {
  const stamps = parseStamps(r.stamps_json ?? null, null);
  return {
    id: r.id,
    from: r.from_player,
    fromName: r.from_name,
    imageData: r.image_data,
    rating: r.rating,
    submittedAt: r.submitted_at,
    expiresAt: Math.min(r.expires_at, r.submitted_at + GALLERY_PEDESTAL_MS),
    status: r.status === "expired" ? "expired" : "displayed",
    releasedLetterId: r.released_letter_id ?? null,
    toStationId:
      r.to_station_id == null || !Number.isFinite(Number(r.to_station_id))
        ? null
        : Number(r.to_station_id),
    stamps,
    cancels: parseCancelLayers(r.cancel_json ?? null, stamps),
    deliveryChoice: r.delivery_choice === "po_box" ? "po_box" : "random_station",
  };
});

function loadTrainT(): number {
  const row = getWorldStmt.get("train_t") as { value: string } | null;
  const t = row ? Number(row.value) : 0;
  return Number.isFinite(t) ? (((t % 1) + 1) % 1) : 0;
}

const train: TrainState = {
  t: loadTrainT(),
  direction: 1,
  stoppedAtStationId: null,
  lastStoppedStationId: null,
  stopUntil: 0,
  carryingLetterIds: [],
};

function savePlayer(p: Player) {
  updatePlayerStmt.run(
    p.name,
    p.crystals,
    p.rp,
    p.tickets,
    p.postcards,
    p.col,
    p.row,
    p.stationId,
    p.ridingTo,
    p.aboard ? 1 : 0,
    Math.max(0, Math.floor(Number(p.soldDesigns) || 0)),
    Math.max(0, Number(p.lastNameChangeAt) || 0),
    JSON.stringify(Array.isArray(p.stampOrder) ? p.stampOrder : []),
    JSON.stringify(Array.isArray(p.cancelledOrder) ? p.cancelledOrder : []),
    p.cassetteAutoplay ? 1 : 0,
    gameNow(),
    p.id
  );
}

function saveStation(s: Station) {
  upsertStationStmt.run(
    s.id,
    s.name,
    s.owner,
    s.status,
    s.buildEndsAt ?? null,
    Math.max(0, Number(s.lastOwnerVisitAt) || 0),
    s.burning ? 1 : 0
  );
}

function saveLetter(l: Letter) {
  const stamps = letterStampsOf(l);
  upsertLetterStmt.run(
    l.id,
    l.from,
    l.fromName,
    l.fromStationId,
    l.toStationId,
    l.imageData,
    l.createdAt,
    l.status,
    l.stampId ?? null,
    JSON.stringify(stamps),
    JSON.stringify(Array.isArray(l.cancels) ? l.cancels : []),
    l.affixedStampId ?? null,
    l.gradeRating ?? null,
    l.gradedAt ?? null,
    l.deliveredAt ?? null,
    l.poBoxOwner ?? null
  );
}

function saveGalleryEntry(e: GalleryEntry) {
  upsertGalleryStmt.run(
    e.id,
    e.from,
    e.fromName,
    e.imageData,
    e.rating,
    e.submittedAt,
    e.expiresAt,
    e.status,
    e.releasedLetterId,
    e.toStationId ?? null,
    JSON.stringify(Array.isArray(e.stamps) ? e.stamps : []),
    JSON.stringify(Array.isArray(e.cancels) ? e.cancels : []),
    e.deliveryChoice === "po_box" ? "po_box" : "random_station"
  );
}

// Existing displayed entries created under the old 20-day grading period are
// capped to the current 7-day grading duration on boot.
for (const e of galleryEntries) {
  const capped = Math.min(e.expiresAt, e.submittedAt + GALLERY_PEDESTAL_MS);
  if (capped !== e.expiresAt) {
    e.expiresAt = capped;
    saveGalleryEntry(e);
  }
}

// Backfill additive mailbox metadata for legacy rows without removing them.
for (const l of letters) {
  let changed = false;
  if (l.toStationId === POST_OFFICE_ID && !l.poBoxOwner) {
    l.poBoxOwner = l.from;
    changed = true;
  }
  if ((l.status === "delivered" || l.status === "opened") && l.deliveredAt == null) {
    l.deliveredAt = l.createdAt;
    changed = true;
  }
  if (changed) saveLetter(l);
}

function pocketCardsFor(playerId: string): (PocketCard | null)[] {
  const slots: (PocketCard | null)[] = new Array(POCKET_SLOTS).fill(null);
  for (const row of getPocketStmt.all(playerId) as PocketRow[]) {
    if (!Number.isInteger(row.slot) || row.slot < 0 || row.slot >= POCKET_SLOTS) continue;
    const letter = letters.find((l) => l.id === row.letter_id);
    if (!letter || letter.status !== "pocketed") continue;
    const stamps = letterStampsOf(letter);
    const cancels = stamps.length > 0 ? ensureLetterCancels(letter) : letterCancelsOf(letter);
    slots[row.slot] = {
      slot: row.slot,
      letterId: letter.id,
      from: letter.from,
      fromName: letter.fromName,
      imageData: letter.imageData,
      toStationId: letter.toStationId,
      stampId: stamps.length > 0 ? stamps[stamps.length - 1] : null,
      stamps,
      cancels: cancels.map((c) => ({ ...c })),
      affixedStampId: letter.affixedStampId ?? null,
      gradeRating: letter.gradeRating ?? null,
      gradedAt: letter.gradedAt ?? null,
      pocketedAt: row.updated_at,
    };
  }
  return slots;
}

function savePocketSlot(playerId: string, slot: number, letterId: string | null, active: boolean) {
  upsertPocketStmt.run(playerId, slot, letterId, active ? 1 : 0, gameNow());
}

function inboxForStation(stationId: number): Letter[] {
  return letters.filter(
    (l) => l.toStationId === stationId && (l.status === "delivered" || l.status === "opened")
  );
}

function poBoxOwnerOf(letter: Letter): string | null {
  if (letter.poBoxOwner) return letter.poBoxOwner;
  return letter.toStationId === POST_OFFICE_ID ? letter.from : null;
}

function inboxForPoBox(playerId: string): Letter[] {
  return letters.filter(
    (l) =>
      l.toStationId === POST_OFFICE_ID &&
      poBoxOwnerOf(l) === playerId &&
      (l.status === "delivered" || l.status === "opened")
  );
}

function trashLetters(): Letter[] {
  return letters.filter((l) => l.status === "trashed");
}

function notifyStationInbox(stationId: number) {
  if (!stationById(stationId)) return;
  const list = inboxForStation(stationId);
  for (const person of people.values()) {
    if (person.aboard || person.stationId !== stationId) continue;
    if (!canUseMailbox(stationId, person.id)) continue;
    io.to(playerRoom(person.id)).emit("station:inbox", { stationId, letters: list });
  }
}

function notifyPoBox(ownerId: string) {
  io.to(playerRoom(ownerId)).emit("pobox:inbox", { letters: inboxForPoBox(ownerId) });
}

function canUsePublicTrashBin(person: Person | undefined): boolean {
  if (!person || person.aboard) return false;
  return person.stationId === POST_OFFICE_ID || !!stationById(person.stationId);
}

function notifyTrash(letterId: string | null = null) {
  const lettersList = trashLetters();
  for (const person of people.values()) {
    if (!canUsePublicTrashBin(person)) continue;
    io.to(playerRoom(person.id)).emit("trash:inbox", { letterId, letters: lettersList });
  }
}

// Delivered mail stays in its station mailbox / PO Box for 24 hours, then
// moves to the unlimited public trash bin at the Post Office.
function expireMailboxes(now = gameNow()): boolean {
  let changed = false;
  const expiredLetterIds: string[] = [];
  for (const l of letters) {
    if (
      (l.status === "delivered" || l.status === "opened") &&
      l.deliveredAt != null &&
      now - l.deliveredAt >= MAILBOX_HOLD_MS
    ) {
      l.status = "trashed";
      saveLetter(l);
      changed = true;
      expiredLetterIds.push(l.id);
      if (l.toStationId === POST_OFFICE_ID) {
        const owner = poBoxOwnerOf(l);
        if (owner) notifyPoBox(owner);
      } else {
        notifyStationInbox(l.toStationId);
      }
    }
  }
  if (changed) {
    notifyTrash();
    io.emit("mail:expired", { letterIds: expiredLetterIds });
  }
  return changed;
}

function mailActionAccessError(
  l: Letter,
  p: Player,
  person: Person | undefined
): string | null {
  if (!person) return "Player not found";
  if (l.status === "trashed") {
    if (!canUsePublicTrashBin(person)) {
      return "You must be at a station or the Post Office to use the public trash bin";
    }
    return null;
  }
  if (l.status !== "delivered" && l.status !== "opened") {
    return "Postcard is not in a mailbox";
  }
  if (l.toStationId === POST_OFFICE_ID) {
    if (poBoxOwnerOf(l) !== p.id) return "Not your PO Box";
    if (person.aboard || person.stationId !== POST_OFFICE_ID) {
      return "You must be at the Post Office to check your PO Box";
    }
    return null;
  }
  if (!canUseMailbox(l.toStationId, p.id)) return "Not your mailbox";
  if (!playerAtLocation(p.id, l.toStationId)) {
    return "You must be at that station to check its mailbox";
  }
  return null;
}

function playerAtLocation(playerId: string, locationId: number): boolean {
  const person = people.get(playerId);
  return !!person && !person.aboard && person.stationId === locationId;
}

function setStampCount(playerId: string, stampId: string, count: number) {
  upsertStampCountStmt.run(playerId, stampId, Math.max(0, Math.floor(count)));
}

function sortedGalleryEntries(now = gameNow()): GalleryEntry[] {
  return galleryEntries
    .filter((e) => e.status === "displayed" && e.expiresAt > now)
    .sort((a, b) => {
      if (b.rating !== a.rating) return b.rating - a.rating;
      if (a.submittedAt !== b.submittedAt) return a.submittedAt - b.submittedAt;
      return a.id.localeCompare(b.id);
    });
}

function galleryState() {
  const active = sortedGalleryEntries();
  const slots: (null | {
    id: string;
    slot: number;
    from: string;
    fromName: string;
    imageData: string;
    rating: number;
    submittedAt: number;
    expiresAt: number;
    toStationId: number | null;
    stamps: string[];
    cancels: CancelLayer[];
    deliveryChoice: "po_box" | "random_station";
  })[] = new Array(GALLERY_SLOTS).fill(null);
  active.slice(0, GALLERY_SLOTS).forEach((e, i) => {
    slots[i] = {
      id: e.id,
      slot: i,
      from: e.from,
      fromName: e.fromName,
      imageData: e.imageData,
      rating: e.rating,
      submittedAt: e.submittedAt,
      expiresAt: e.expiresAt,
      toStationId: e.toStationId ?? null,
      stamps: Array.isArray(e.stamps) ? e.stamps.slice() : [],
      cancels: Array.isArray(e.cancels) ? e.cancels.map((c) => ({ ...c })) : [],
      deliveryChoice: e.deliveryChoice === "po_box" ? "po_box" : "random_station",
    };
  });
  return {
    slots,
    totalSlots: GALLERY_SLOTS,
    activeCount: active.length,
    submitCostCrystals: GALLERY_SUBMIT_COST,
    pedestalMs: GALLERY_PEDESTAL_MS,
    now: gameNow(),
  };
}

function emitGalleryUpdate() {
  const state = galleryState();
  const sent = new Set<string>();
  for (const person of people.values()) {
    if (person.stationId !== GALLERY_ID || person.aboard || sent.has(person.id)) continue;
    sent.add(person.id);
    io.to(playerRoom(person.id)).emit("gallery:state", state);
  }
}

// After the 7-day grading period ends, the postcard is finalized with its grade
// imprint and mailed to the artist's PO Box or a random active/GM station.
function expireGalleryEntries(now = gameNow()): boolean {
  let changed = false;
  for (const e of galleryEntries) {
    if (e.status !== "displayed" || e.expiresAt > now) continue;
    e.status = "expired";
    const sendToPoBox = e.deliveryChoice === "po_box";
    const candidates = stations.filter(
      (s) => s.status === "gm" || s.status === "active" || s.status === "building"
    );
    const pool = candidates.length > 0 ? candidates : stations;
    const dest = sendToPoBox ? null : pool[Math.floor(Math.random() * pool.length)] || stations[0];
    const toStationId = sendToPoBox ? POST_OFFICE_ID : dest ? dest.id : 0;
    const poBoxOwner = sendToPoBox ? e.from : null;
    const commonStamp = randomCommonStamp();
    const releasedStamps = commonStamp ? [commonStamp.id] : [];
    const releasedCancels = commonStamp ? [freshCancelLayer()] : [];
    const letter: Letter = {
      id: randomUUID(),
      from: e.from,
      fromName: e.fromName,
      fromStationId: GALLERY_ID,
      toStationId,
      imageData: e.imageData,
      stampId: commonStamp ? commonStamp.id : null,
      stamps: releasedStamps,
      cancels: releasedCancels,
      affixedStampId: null,
      gradeRating: e.rating,
      gradedAt: e.expiresAt,
      createdAt: now,
      deliveredAt: null,
      poBoxOwner,
      status: "waiting",
    };
    e.releasedLetterId = letter.id;
    letters.push(letter);
    saveLetter(letter);
    saveGalleryEntry(e);
    changed = true;
    if (sendToPoBox) {
      io.to(playerRoom(e.from)).emit("letter:incoming", {
        letterId: letter.id,
        fromName: e.fromName,
        toStationId: POST_OFFICE_ID,
      });
    } else if (dest && dest.owner && dest.owner !== "GM") {
      io.to(playerRoom(dest.owner)).emit("letter:incoming", {
        letterId: letter.id,
        fromName: e.fromName,
        toStationId: dest.id,
      });
    }
  }
  if (changed) {
    broadcastMail();
    emitGalleryUpdate();
    io.emit("mail:count", { count: letters.filter((l) => l.status === "in_transit").length });
  }
  return changed;
}

// --- Crystal Clubhouse bulletin board ---------------------------------------
const activeClubhousePostsStmt = db.query(
  "SELECT * FROM clubhouse_posts WHERE status = 'active' ORDER BY posted_at ASC, id ASC"
);

function clubhousePostFromRow(row: ClubhousePostRow): ClubhousePost {
  return {
    id: row.id,
    playerId: row.player_id,
    playerName: row.player_name,
    letterId: row.letter_id,
    imageData: row.image_data,
    postedAt: row.posted_at,
    expiresAt: row.expires_at,
    status: row.status === "expired" ? "expired" : "active",
    releasedLetterId: row.released_letter_id ?? null,
  };
}

function activeClubhousePosts(now = gameNow()): ClubhousePost[] {
  return ((activeClubhousePostsStmt.all() as unknown) as ClubhousePostRow[])
    .map(clubhousePostFromRow)
    .filter((post) => post.status === "active" && post.expiresAt > now);
}

function clubhouseStateFor(p: Player | undefined) {
  const now = gameNow();
  const locked = !p || (Number(p.crystals) || 0) <= 0;
  return {
    locked,
    posts: locked ? [] : activeClubhousePosts(now).map((post) => ({
      id: post.id,
      playerId: post.playerId,
      playerName: post.playerName,
      imageData: post.imageData,
      postedAt: post.postedAt,
      expiresAt: post.expiresAt,
    })),
    now,
    postDurationMs: CLUBHOUSE_POST_MS,
    rpCost: CLUBHOUSE_POST_RP_COST,
    ticketCost: CLUBHOUSE_POST_TICKET_COST,
    postcardCount: p ? new Set(letters.filter((l) => l.from === p.id).map((l) => l.id)).size : 0,
    crystals: p?.crystals ?? 0,
  };
}

function emitClubhouseUpdate() {
  const sent = new Set<string>();
  for (const person of people.values()) {
    if (person.stationId !== CLUBHOUSE_ID || person.aboard || sent.has(person.id)) continue;
    sent.add(person.id);
    const p = players.get(person.id);
    io.to(playerRoom(person.id)).emit("clubhouse:state", clubhouseStateFor(p));
  }
}

// Keep a bulletin post on display for 3 days, then mail the postcard through
// the normal train delivery flow to a random station mailbox.
function expireClubhousePosts(now = gameNow()): boolean {
  let changed = false;
  const rows = (allClubhousePostsStmt.all() as unknown) as ClubhousePostRow[];
  for (const row of rows) {
    if (row.status !== "active" || row.expires_at > now) continue;
    const post = clubhousePostFromRow(row);
    post.status = "expired";
    const original = letters.find((l) => l.id === post.letterId);
    const candidates = stations.filter(
      (s) => s.status === "gm" || s.status === "active" || s.status === "building"
    );
    const pool = candidates.length > 0 ? candidates : stations;
    const dest = pool[Math.floor(Math.random() * pool.length)] || stations[0];
    const originalStamps = original ? letterStampsOf(original) : [];
    const originalCancels = original ? letterCancelsOf(original).map((c) => ({ ...c })) : [];
    const commonStamp = randomCommonStamp();
    if (commonStamp) {
      originalStamps.push(commonStamp.id);
      originalCancels.push(freshCancelLayer());
    }
    const letter: Letter = {
      id: randomUUID(),
      from: post.playerId,
      fromName: post.playerName,
      fromStationId: CLUBHOUSE_ID,
      toStationId: dest ? dest.id : 0,
      imageData: post.imageData,
      stampId: originalStamps.length > 0 ? originalStamps[originalStamps.length - 1] : null,
      stamps: originalStamps,
      cancels: originalCancels,
      affixedStampId: original?.affixedStampId ?? null,
      gradeRating: original?.gradeRating ?? null,
      gradedAt: original?.gradedAt ?? null,
      createdAt: now,
      deliveredAt: null,
      poBoxOwner: null,
      status: "waiting",
    };
    post.releasedLetterId = letter.id;
    letters.push(letter);
    saveLetter(letter);
    upsertClubhousePostStmt.run(
      post.id,
      post.playerId,
      post.playerName,
      post.letterId,
      post.imageData,
      post.postedAt,
      post.expiresAt,
      post.status,
      post.releasedLetterId
    );
    changed = true;
    if (dest && dest.owner && dest.owner !== "GM") {
      io.to(playerRoom(dest.owner)).emit("letter:incoming", {
        letterId: letter.id,
        fromName: post.playerName,
        toStationId: dest.id,
      });
    }
  }
  if (changed) {
    broadcastMail();
    emitClubhouseUpdate();
    io.emit("mail:count", { count: letters.filter((l) => l.status === "in_transit").length });
  }
  return changed;
}

function saveTrainT() {
  setWorldStmt.run("train_t", String(train.t));
}

// Overlay persisted station ownership/status/names on the LDtk-derived stations.
function syncStationsWithDb() {
  for (const s of stations) {
    const row = getStationStmt.get(s.id) as StationRow | null;
    if (!row) {
      saveStation(s);
      continue;
    }
    s.name = row.name;
    s.owner = row.owner;
    s.status = row.status as Station["status"];
    s.buildEndsAt = row.build_ends_at ?? undefined;
    s.lastOwnerVisitAt = Math.max(0, Number(row.last_owner_visit_at) || 0);
    s.burning = s.owner && s.owner !== "GM" ? !!row.burning : false;
    // Migrate any persisted GM station outside the two GM slots to the
    // player-ownable unclaimed type without deleting its row.
    if (!GM_STATION_IDS.has(s.id) && (s.owner === "GM" || s.status === "gm")) {
      s.owner = null;
      s.status = "unclaimed";
      s.buildEndsAt = undefined;
      s.lastOwnerVisitAt = 0;
      s.burning = false;
      saveStation(s);
      continue;
    }
    if (s.owner && s.owner !== "GM" && s.lastOwnerVisitAt === 0) {
      // Backfill newly added tracking for existing player-owned stations.
      s.lastOwnerVisitAt = gameNow();
      saveStation(s);
    }
    if ((!s.owner || s.owner === "GM") && (s.lastOwnerVisitAt !== 0 || s.burning)) {
      s.lastOwnerVisitAt = 0;
      s.burning = false;
      saveStation(s);
    }
    if (s.status === "building" && !s.buildEndsAt) s.status = "active";
  }
}

function personFromPlayer(p: Player): Person {
  return {
    id: p.id,
    name: p.name,
    col: p.col,
    row: p.row,
    stationId: p.stationId,
    ridingTo: p.ridingTo,
    aboard: p.aboard,
  };
}

function persistPerson(person: Person) {
  const p = players.get(person.id);
  if (!p) return;
  p.name = person.name;
  p.col = person.col;
  p.row = person.row;
  p.stationId = person.stationId;
  p.ridingTo = person.ridingTo;
  p.aboard = person.aboard;
  savePlayer(p);
  markOwnerStationVisit(person, { force: true });
}

function parseIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const val = JSON.parse(raw);
    if (!Array.isArray(val)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of val) {
      if (typeof item !== "string" || !item || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out;
  } catch {
    return [];
  }
}

function playerFromRow(row: PlayerRow): Player {
  const gmStations = stations.filter((s) => s.status === "gm");
  const fallback = gmStations[0] ?? stations[0];
  let stationId = row.station_id;
  if (!placeById(stationId)) stationId = fallback?.id ?? 0;
  let ridingTo = row.riding_to;
  if (ridingTo != null && !placeById(ridingTo)) ridingTo = null;
  let aboard = !!row.aboard;
  if (aboard && ridingTo == null) aboard = false;
  const stamps: Record<string, number> = {};
  for (const sr of getPlayerStampsStmt.all(row.id) as { stamp_id: string; count: number }[]) {
    if (sr.count > 0 && stampById.has(sr.stamp_id)) stamps[sr.stamp_id] = sr.count;
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    name: row.name,
    crystals: row.crystals,
    rp: row.rp,
    tickets: row.tickets,
    postcards: Math.max(0, Number(row.postcards) || 0),
    stationIds: stations.filter((s) => s.owner === row.id).map((s) => s.id),
    col: Math.max(0, Math.min(7, row.col)),
    row: Math.max(1, Math.min(10, row.row)),
    stationId,
    ridingTo,
    aboard,
    stamps,
    cancelledStamps: cancelledStampsFor(row.id),
    soldDesigns: Math.max(0, Math.floor(Number(row.sold_designs) || 0)),
    lastNameChangeAt: Math.max(0, Number(row.last_name_change_at) || 0),
    stampOrder: parseIdList(row.stamp_order_json),
    cancelledOrder: parseIdList(row.cancelled_order_json),
    cassetteAutoplay: !!row.cassette_autoplay,
    playtimeMs: Math.max(0, Number(row.playtime_ms) || 0),
  };
}

function createPlayer(sessionId: string | null): Player {
  const id = randomUUID();
  const sid = sessionId || randomUUID();
  const gmStations = stations.filter((s) => s.status === "gm");
  const pool = gmStations.length > 0 ? gmStations : stations;
  const counts = new Map<number, number>();
  for (const p of people.values()) {
    counts.set(p.stationId, (counts.get(p.stationId) || 0) + 1);
  }
  let minCount = Infinity;
  for (const s of pool) minCount = Math.min(minCount, counts.get(s.id) || 0);
  const choices = pool.filter((s) => (counts.get(s.id) || 0) === minCount);
  const start = choices[Math.floor(Math.random() * choices.length)] ?? stations[0];

  const p: Player = {
    id,
    sessionId: sid,
    name: `Player-${id.slice(0, 4)}`,
    crystals: 1000, // starter crystals for testing
    rp: 100, // starter recycled paper for testing
    tickets: 0,
    postcards: 0,
    stationIds: [],
    col: Math.floor(Math.random() * 8),
    row: 1 + Math.floor(Math.random() * 10),
    stationId: start?.id ?? 0,
    ridingTo: null,
    aboard: false,
    stamps: {},
    cancelledStamps: [],
    soldDesigns: 0,
    lastNameChangeAt: 0,
    stampOrder: [],
    cancelledOrder: [],
    cassetteAutoplay: false,
    playtimeMs: 0,
  };
  const now = gameNow();
  insertPlayerStmt.run(
    p.id,
    p.sessionId,
    p.name,
    p.crystals,
    p.rp,
    p.tickets,
    p.postcards,
    p.col,
    p.row,
    p.stationId,
    p.ridingTo,
    p.aboard ? 1 : 0,
    p.soldDesigns,
    p.lastNameChangeAt,
    JSON.stringify(p.stampOrder),
    JSON.stringify(p.cancelledOrder),
    p.cassetteAutoplay ? 1 : 0,
    now,
    now
  );
  insertClaimedNameStmt.run(p.name.trim().toLowerCase(), p.name, p.id, now);
  return p;
}

function findOrCreatePlayer(sessionId: string | null): Player {
  const row = sessionId ? (findPlayerBySessionStmt.get(sessionId) as PlayerRow | null) : null;
  if (row) {
    if (passkeyCountForPlayer(row.id) === 0) {
      return playerFromRow(row);
    }
    // A passkey-protected account cannot be entered with a stored guest token.
    return createPlayer(null);
  }
  return createPlayer(sessionId);
}

function passkeyCountForPlayer(playerId: string): number {
  const row = countPasskeyCredentialsStmt.get(playerId) as { count?: number } | null;
  return Math.max(0, Number(row?.count) || 0);
}

function loadPlayerById(playerId: string): Player | null {
  const existing = players.get(playerId);
  if (existing) return existing;
  const row = findPlayerByIdStmt.get(playerId) as PlayerRow | null;
  return row ? playerFromRow(row) : null;
}

function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function parseCookies(header: string | string[] | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  const raw = Array.isArray(header) ? header.join("; ") : header || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

function issuePasskeySession(playerId: string): { token: string; expiresAt: number } {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashOpaqueToken(token);
  const now = Date.now();
  const expiresAt = now + PASSKEY_SESSION_TTL_MS;
  insertPasskeySessionStmt.run(tokenHash, playerId, now, expiresAt, now);
  return { token, expiresAt };
}

function lookupPasskeySession(token: string): { tokenHash: string; row: PasskeySessionRow } | null {
  if (!token) return null;
  const tokenHash = hashOpaqueToken(token);
  const row = getPasskeySessionStmt.get(tokenHash) as PasskeySessionRow | null;
  if (!row || row.revoked_at || row.expires_at <= Date.now()) return null;
  touchPasskeySessionStmt.run(Date.now(), tokenHash);
  return { tokenHash, row };
}

function passkeyCookieHeader(req: IncomingMessage, token: string): string {
  const secure = requestOrigin(req).startsWith("https://") ? "; Secure" : "";
  const maxAge = Math.floor(PASSKEY_SESSION_TTL_MS / 1000);
  return `${PASSKEY_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function extractGuestSessionToken(req: IncomingMessage): string {
  const authorization = req.headers.authorization;
  if (typeof authorization === "string" && authorization.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim().slice(0, 128);
  }
  const header = req.headers["x-session-id"];
  if (typeof header === "string") return header.trim().slice(0, 128);
  return "";
}

type RequestAuth = { mode: "passkey" | "guest"; player: Player; tokenHash?: string };

function resolveRequestAuth(req: IncomingMessage): RequestAuth | null {
  const cookies = parseCookies(req.headers.cookie);
  const passkeyToken = cookies[PASSKEY_COOKIE_NAME];
  if (passkeyToken) {
    const session = lookupPasskeySession(passkeyToken);
    if (session) {
      const player = loadPlayerById(session.row.player_id);
      if (player) return { mode: "passkey", player, tokenHash: session.tokenHash };
    }
  }
  const guestToken = extractGuestSessionToken(req);
  if (guestToken) {
    const row = findPlayerBySessionStmt.get(guestToken) as PlayerRow | null;
    if (row && passkeyCountForPlayer(row.id) === 0) {
      return { mode: "guest", player: players.get(row.id) ?? playerFromRow(row) };
    }
  }
  return null;
}

function resolveSocketAuth(
  cookieHeader: string | string[] | undefined,
  guestSessionId: string
): RequestAuth {
  const cookies = parseCookies(cookieHeader);
  const passkeyToken = cookies[PASSKEY_COOKIE_NAME];
  if (passkeyToken) {
    const session = lookupPasskeySession(passkeyToken);
    if (session) {
      const player = loadPlayerById(session.row.player_id);
      if (player) return { mode: "passkey", player, tokenHash: session.tokenHash };
    }
  }
  return { mode: "guest", player: findOrCreatePlayer(guestSessionId || null) };
}

function firstHeaderValue(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value || "").split(",")[0].trim();
}

function requestHost(req: IncomingMessage): string {
  return firstHeaderValue(req.headers["x-forwarded-host"]) || String(req.headers.host || "");
}

function requestIp(req: IncomingMessage): string {
  return (
    firstHeaderValue(req.headers["x-forwarded-for"]) ||
    String(req.socket?.remoteAddress || "unknown")
  );
}

function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (ALLOWED_ORIGINS.has(parsed.origin)) return true;
    if (host && parsed.host === host) return true;
    return false;
  } catch {
    return false;
  }
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function allowRateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, value] of rateBuckets) {
      if (value.resetAt <= now) rateBuckets.delete(bucketKey);
    }
  }
  return bucket.count <= limit;
}

function cleanRequestedName(raw: unknown): string {
  return String(raw ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24)
    .trim();
}

function validateRequestedName(
  raw: unknown
): { ok: true; name: string; key: string } | { ok: false; error: string } {
  const name = cleanRequestedName(raw);
  if (!name) return { ok: false, error: "Enter a name" };
  if (containsProfanity(name)) return { ok: false, error: NAUGHTY_NAME_MESSAGE };
  if (!/^[A-Za-z0-9 _.'-]+$/.test(name)) {
    return {
      ok: false,
      error:
        "Names can only use letters, numbers, spaces, apostrophes, periods, underscores and hyphens",
    };
  }
  return { ok: true, name, key: name.toLowerCase() };
}

function nameAvailabilityError(
  p: Player,
  name: string,
  key: string,
  now = gameNow()
): string | null {
  if (key === p.name.trim().toLowerCase()) {
    return "That is already your name.";
  }
  if (p.lastNameChangeAt && now - p.lastNameChangeAt < NAME_CHANGE_COOLDOWN_MS) {
    const remaining = NAME_CHANGE_COOLDOWN_MS - (now - p.lastNameChangeAt);
    return `You can only change your name once every 7 days. Try again in ${formatCooldownRemaining(remaining)}.`;
  }
  const claimed = getClaimedNameStmt.get(key) as
    | { name_key: string; name: string; player_id: string; claimed_at: number }
    | null;
  if (claimed) {
    const seen = getPlayerLastSeenStmt.get(claimed.player_id) as { last_seen_at: number } | null;
    const lastSeen = seen?.last_seen_at ?? now;
    return `Imposter! I saw ${claimed.name} ${humanizedAgo(lastSeen, now)}. You're not them!`;
  }
  return null;
}

type WebAuthnFlow = {
  kind: "register" | "login";
  playerId: string;
  challenge: string;
  origin: string;
  rpID: string;
  expiresAt: number;
};

const webauthnFlows = new Map<string, WebAuthnFlow>();

function pruneWebAuthnFlows(now = Date.now()): void {
  for (const [id, flow] of webauthnFlows) {
    if (flow.expiresAt <= now) webauthnFlows.delete(id);
  }
}

function storeWebAuthnFlow(flow: Omit<WebAuthnFlow, "expiresAt">): string {
  pruneWebAuthnFlows();
  if (webauthnFlows.size > 500) {
    const oldest = webauthnFlows.keys().next().value;
    if (oldest) webauthnFlows.delete(oldest);
  }
  const flowId = randomUUID();
  webauthnFlows.set(flowId, { ...flow, expiresAt: Date.now() + PASSKEY_CHALLENGE_TTL_MS });
  return flowId;
}

function takeWebAuthnFlow(
  flowId: string,
  kind: WebAuthnFlow["kind"],
  playerId: string
): WebAuthnFlow | null {
  const flow = webauthnFlows.get(flowId);
  if (!flow) return null;
  if (flow.expiresAt <= Date.now()) {
    webauthnFlows.delete(flowId);
    return null;
  }
  if (flow.kind !== kind || flow.playerId !== playerId) return null;
  webauthnFlows.delete(flowId);
  return flow;
}

function webauthnConfigForRequest(req: IncomingMessage): { origin: string; rpID: string } {
  const origin = requestOrigin(req);
  let rpID = WEBAUTHN_RP_ID_ENV;
  if (!rpID) {
    try {
      rpID = new URL(origin).hostname;
    } catch {
      rpID = "localhost";
    }
  }
  return { origin, rpID };
}

function playerAtIdOffice(playerId: string): Player | null {
  const person = people.get(playerId);
  if (!person || person.stationId !== ID_OFFICE_ID || person.aboard) return null;
  return players.get(playerId) ?? loadPlayerById(playerId);
}

// Backfill the claimed-names registry for players created before it existed.
for (const row of db.query("SELECT id, name FROM players").all() as { id: string; name: string }[]) {
  const clean = String(row.name || "").trim();
  if (clean) insertClaimedNameStmt.run(clean.toLowerCase(), clean, row.id, gameNow());
}

// Load player-designed stamps that were sold to the Post Office into the
// circulation catalog (available from postage packs just like built-ins).
type PostageDesignRow = {
  id: string;
  serial_name: string;
  serial_number: number;
  base_name: string;
  player_id: string;
  art_data: string;
  rarity: string;
  created_at: number;
};
for (const row of allDesignsStmt.all() as unknown as PostageDesignRow[]) {
  if (!row || !row.id || !row.art_data) continue;
  const rarity = POSTAGE.rarities.some((r) => r.id === row.rarity)
    ? row.rarity
    : POSTAGE.rarities[0]?.id || "common";
  if (stampById.has(row.id)) continue;
  registerStampDef({ id: row.id, name: row.serial_name, rarity, art: row.art_data });
}

function socketPlayer(socket: Socket): Player {
  const p = players.get(socket.data.playerId);
  if (!p) throw new Error("player not loaded");
  return p;
}

function peopleList(): Person[] {
  return Array.from(people.values());
}

// Letters waiting at their origin station to be picked up by the train.
function mailSummary(): { waiting: Record<number, number> } {
  const waiting: Record<number, number> = {};
  for (const l of letters) {
    if (l.status === "waiting") {
      waiting[l.fromStationId] = (waiting[l.fromStationId] || 0) + 1;
    }
  }
  return { waiting };
}

function broadcastMail() {
  io.emit("mail:update", mailSummary());
}

syncStationsWithDb();

function stationById(id: number): Station | undefined {
  return stations.find((s) => s.id === id);
}

function markOwnerStationVisit(person: Person | undefined, { force = false } = {}): boolean {
  if (!person || person.aboard) return false;
  const s = stationById(person.stationId);
  if (!s || !s.owner || s.owner === "GM" || s.owner !== person.id) return false;
  if (s.burning) return false;
  const now = gameNow();
  if (!s.lastOwnerVisitAt || force || now - s.lastOwnerVisitAt >= STATION_VISIT_REFRESH_MS) {
    s.lastOwnerVisitAt = now;
    saveStation(s);
    return true;
  }
  return false;
}

function destroyStationMail(stationId: number): string[] {
  const destroyed: string[] = [];
  for (const l of letters) {
    const inMailbox =
      l.toStationId === stationId &&
      (l.status === "delivered" || l.status === "opened" || l.status === "in_transit");
    const waitingHere = l.fromStationId === stationId && l.status === "waiting";
    if (!inMailbox && !waitingHere) continue;
    l.status = "destroyed";
    saveLetter(l);
    destroyed.push(l.id);
  }
  return destroyed;
}

function explodeStation(s: Station, now = gameNow()) {
  const oldOwner = s.owner;
  const oldName = s.name;
  const destroyedLetterIds = destroyStationMail(s.id);
  s.owner = null;
  s.status = "unclaimed";
  s.name = `Station ${s.id}`;
  delete s.buildEndsAt;
  s.lastOwnerVisitAt = 0;
  s.burning = false;
  saveStation(s);
  if (oldOwner) {
    const ownerPlayer = players.get(oldOwner);
    if (ownerPlayer) {
      ownerPlayer.stationIds = ownerPlayer.stationIds.filter((id) => id !== s.id);
      io.to(playerRoom(oldOwner)).emit("player:update", ownerPlayer);
    }
  }
  if (destroyedLetterIds.length > 0) broadcastMail();
  io.emit("mail:count", { count: letters.filter((l) => l.status === "in_transit").length });
  io.emit("station:exploded", {
    stationId: s.id,
    name: oldName,
    ownerId: oldOwner,
    destroyedLetterIds,
  });
  io.emit("station:update", s);
}

function updateStationFires(now = gameNow()) {
  for (const s of stations) {
    if (!s.owner || s.owner === "GM") continue;
    const ownerPerson = people.get(s.owner);
    const ownerPresent = !!(ownerPerson && !ownerPerson.aboard && ownerPerson.stationId === s.id);
    if (!s.burning && ownerPresent) {
      if (!s.lastOwnerVisitAt || now - s.lastOwnerVisitAt >= STATION_VISIT_REFRESH_MS) {
        s.lastOwnerVisitAt = now;
        saveStation(s);
      }
    }
    if (!s.lastOwnerVisitAt) {
      s.lastOwnerVisitAt = now;
      saveStation(s);
    }
    const age = now - s.lastOwnerVisitAt;
    if (age >= STATION_EXPLODE_AFTER_MS) {
      explodeStation(s, now);
      continue;
    }
    if (!s.burning && age >= STATION_FIRE_AFTER_MS) {
      s.burning = true;
      saveStation(s);
      io.emit("station:update", s);
    }
  }
}

// Called whenever the train stops at a station:
// - delivers in-transit letters addressed here
// - picks up waiting letters created here
// - lets riding players off and waiting players on
function handleTrainStop(stationId: number) {
  let lettersChanged = false;
  for (const l of letters) {
    if (l.status === "in_transit" && l.toStationId === stationId) {
      l.status = "delivered";
      l.deliveredAt = gameNow();
      saveLetter(l);
      lettersChanged = true;
      if (l.toStationId === POST_OFFICE_ID) {
        const owner = poBoxOwnerOf(l);
        if (owner) notifyPoBox(owner);
      } else {
        notifyStationInbox(l.toStationId);
      }
    } else if (l.status === "waiting" && l.fromStationId === stationId) {
      l.status = "in_transit";
      saveLetter(l);
      lettersChanged = true;
    }
  }

  const stationName = placeName(stationId);
  let peopleChanged = false;
  for (const person of people.values()) {
    if (person.aboard && person.ridingTo === stationId) {
      // Arrived at their destination station.
      person.stationId = stationId;
      person.ridingTo = null;
      person.aboard = false;
      persistPerson(person);
      peopleChanged = true;
      io.to(playerRoom(person.id)).emit("travel:update", { message: `Arrived at ${stationName}!` });
    } else if (!person.aboard && person.ridingTo != null && person.stationId === stationId) {
      // Boarding the train at their current station.
      person.aboard = true;
      persistPerson(person);
      peopleChanged = true;
      const destName = placeName(person.ridingTo);
      io.to(playerRoom(person.id)).emit("travel:update", { message: `All aboard! Riding the train to ${destName}.` });
    }
  }

  if (lettersChanged) broadcastMail();
  if (peopleChanged) io.emit("people:update", peopleList());
  return lettersChanged || peopleChanged;
}

function distanceForward(from: number, to: number) {
  // forward distance along the loop from `from` to `to`
  return (to - from + 1) % 1;
}

// --- Train simulation ---
let lastTick = gameNow();
function tick() {
  const now = gameNow();
  const dt = Math.min(now - lastTick, 500); // clamp to avoid huge jumps after pause
  lastTick = now;

  // finish builds
  for (const s of stations) {
    if (s.status === "building" && s.buildEndsAt && now >= s.buildEndsAt) {
      s.status = "active";
      delete s.buildEndsAt;
      saveStation(s);
      io.emit("station:update", s);
    }
  }

  updateStationFires(now);

  if (train.stoppedAtStationId !== null) {
    if (now >= train.stopUntil) {
      // nudge past current stop so we don't immediately re-trigger it
      const stopped = placeById(train.stoppedAtStationId);
      train.lastStoppedStationId = train.stoppedAtStationId;
      train.t = (((stopped?.t ?? train.t) + 0.002) % 1);
      train.stoppedAtStationId = null;
      train.stopUntil = 0;
    }
    return;
  }

  const prevT = train.t;
  train.t = (train.t + TRAIN_SPEED * dt) % 1;

  // find stops crossed this tick (in forward direction): stations + post office
  type StopPoint = { id: number; t: number; station?: Station };
  const stopPoints: StopPoint[] = stations.map((s) => ({ id: s.id, t: s.t, station: s }));
  stopPoints.push({ id: postOffice.id, t: postOffice.t });
  stopPoints.push({ id: artGallery.id, t: artGallery.t });
  stopPoints.push({ id: idOffice.id, t: idOffice.t });
  stopPoints.push({ id: crystalClubhouse.id, t: crystalClubhouse.t });

  let chosen: StopPoint | null = null;
  let chosenDist = Infinity;
  const moved = distanceForward(prevT, train.t);
  for (const loc of stopPoints) {
    const d = distanceForward(prevT, loc.t);
    // crossed if the stop lies within the segment we moved this tick (small epsilon)
    const crossed = d <= moved + 0.000001;
    if (!crossed) continue;
    // don't immediately re-stop at the stop we just left
    if (train.lastStoppedStationId === loc.id && d < 0.003) continue;

    const hasDelivery = letters.some(
      (l) => l.status === "in_transit" && l.toStationId === loc.id
    );
    const hasMailPickup = letters.some(
      (l) => l.status === "waiting" && l.fromStationId === loc.id
    );
    const hasRiders = Array.from(people.values()).some((p) =>
      p.aboard ? p.ridingTo === loc.id : p.ridingTo != null && p.stationId === loc.id
    );
    const isActive = loc.station
      ? loc.station.status === "gm" || loc.station.status === "active" || loc.station.status === "building"
      : false;
    if (isActive || hasDelivery || hasMailPickup || hasRiders) {
      if (d < chosenDist) {
        chosenDist = d;
        chosen = loc;
      }
    }
  }

  // clear lastStopped once we've moved far enough away
  if (train.lastStoppedStationId !== null) {
    const last = placeById(train.lastStoppedStationId);
    if (last && distanceForward(last.t, train.t) > 0.01) {
      train.lastStoppedStationId = null;
    }
  }

  if (chosen) {
    train.t = chosen.t;
    train.stoppedAtStationId = chosen.id;
    train.stopUntil = now + STATION_STOP_MS;
    train.lastStoppedStationId = chosen.id;
    handleTrainStop(chosen.id);
    saveTrainT();
    io.emit("train:stopped", { stationId: chosen.id, t: train.t });
  }
}

setInterval(tick, 100);

// --- BTCPay Server integration ---
type BtcpayInvoiceApi = {
  id?: string;
  storeId?: string;
  amount?: string;
  currency?: string;
  status?: string;
  checkoutLink?: string;
  expirationTime?: number;
  monitoringExpiration?: number;
};

const invoiceSyncInFlight = new Map<string, Promise<BtcpayInvoiceRow | null>>();

async function btcpayRequest(path: string, method = "GET", body?: unknown): Promise<any> {
  if (!BTCPAY_API_KEY) throw new Error("BTCPay API key is not configured");
  const res = await fetch(`${BTCPAY_URL}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `token ${BTCPAY_API_KEY}`,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`BTCPay HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  return await res.json();
}

function createBtcpayInvoice(input: {
  pack: CrystalPack;
  playerId: string;
  orderId: string;
  redirectURL: string;
}): Promise<BtcpayInvoiceApi> {
  return btcpayRequest(
    `/stores/${encodeURIComponent(BTCPAY_STORE_ID)}/invoices`,
    "POST",
    {
      amount: input.pack.amount,
      currency: input.pack.currency,
      metadata: {
        orderId: input.orderId,
        playerId: input.playerId,
        packId: input.pack.id,
        crystals: String(input.pack.crystals),
        itemDesc: `${input.pack.label} - ${input.pack.crystals} crystals`,
      },
      checkout: {
        speedPolicy: "MediumSpeed",
        redirectURL: input.redirectURL,
        redirectAutomatically: true,
        defaultLanguage: "en",
      },
    }
  );
}

function fetchBtcpayInvoice(apiInvoiceId: string): Promise<BtcpayInvoiceApi> {
  return btcpayRequest(
    `/stores/${encodeURIComponent(BTCPAY_STORE_ID)}/invoices/${encodeURIComponent(apiInvoiceId)}`
  );
}

function applyInvoiceCredit(row: BtcpayInvoiceRow, settledAtMs: number): boolean {
  const creditTx = db.transaction(
    (orderId: string, playerId: string, crystals: number, settledAt: number) => {
      const invoiceChange = creditBtcpayInvoiceStmt.run(settledAt, Date.now(), orderId);
      if (invoiceChange.changes === 0) return false;
      const playerChange = addPlayerCrystalsStmt.run(crystals, playerId);
      if (playerChange.changes === 0) {
        throw new Error(`Player not found while crediting order ${orderId}`);
      }
      return true;
    }
  );
  const applied = creditTx(row.order_id, row.player_id, row.crystals, settledAtMs);
  if (!applied) return false;
  const p = players.get(row.player_id);
  if (p) {
    p.crystals += row.crystals;
    io.to(playerRoom(p.id)).emit("player:update", p);
    io.to(playerRoom(p.id)).emit("btcpay:credited", {
      orderId: row.order_id,
      packId: row.pack_id,
      crystals: row.crystals,
      amount: row.amount,
      currency: row.currency,
      balance: p.crystals,
    });
  }
  return true;
}

function syncBtcpayInvoice(orderId: string): Promise<BtcpayInvoiceRow | null> {
  const inflight = invoiceSyncInFlight.get(orderId);
  if (inflight) return inflight;
  const task = (async () => {
    const row = getBtcpayInvoiceStmt.get(orderId) as BtcpayInvoiceRow | null;
    if (!row) return null;
    if (row.credited_at || !row.btcpay_invoice_id || row.status === "Invalid") return row;
    if (row.monitoring_expires_at && row.monitoring_expires_at <= Date.now()) return row;
    try {
      const invoice = await fetchBtcpayInvoice(row.btcpay_invoice_id);
      const status =
        typeof invoice.status === "string" && invoice.status ? invoice.status : row.status;
      const expiresAt = Number.isFinite(Number(invoice.expirationTime))
        ? Number(invoice.expirationTime) * 1000
        : row.expires_at;
      const monitoringExpiresAt = Number.isFinite(Number(invoice.monitoringExpiration))
        ? Number(invoice.monitoringExpiration) * 1000
        : row.monitoring_expires_at;
      if (status === "Settled") {
        applyInvoiceCredit(row, Date.now());
      } else if (
        status !== row.status ||
        expiresAt !== row.expires_at ||
        monitoringExpiresAt !== row.monitoring_expires_at
      ) {
        updateBtcpayInvoiceStateStmt.run(status, expiresAt, monitoringExpiresAt, row.order_id);
      }
    } catch (err) {
      console.error(
        `BTCPay invoice sync failed for ${orderId}:`,
        err instanceof Error ? err.message : err
      );
    }
    return (getBtcpayInvoiceStmt.get(orderId) as BtcpayInvoiceRow | null) || row;
  })().finally(() => {
    invoiceSyncInFlight.delete(orderId);
  });
  invoiceSyncInFlight.set(orderId, task);
  return task;
}

let btcpayPollBusy = false;
async function pollPendingBtcpayInvoices(): Promise<void> {
  if (btcpayPollBusy || !BTCPAY_API_KEY) return;
  btcpayPollBusy = true;
  try {
    const rows = pendingBtcpayInvoicesStmt.all(Date.now()) as BtcpayInvoiceRow[];
    for (const row of rows) {
      await syncBtcpayInvoice(row.order_id);
    }
  } catch (err) {
    console.error("BTCPay pending invoice poll failed:", err instanceof Error ? err.message : err);
  } finally {
    btcpayPollBusy = false;
  }
}

function invoiceStatusPayload(row: BtcpayInvoiceRow) {
  return {
    ok: true,
    orderId: row.order_id,
    invoiceId: row.btcpay_invoice_id,
    packId: row.pack_id,
    status: row.status,
    credited: !!row.credited_at,
    crystals: row.crystals,
    amount: row.amount,
    currency: row.currency,
    settledAt: row.settled_at,
    creditedAt: row.credited_at,
  };
}

function requestOrigin(req: IncomingMessage): string {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = firstHeaderValue(req.headers["x-forwarded-proto"]) || "http";
  const host = firstHeaderValue(req.headers["x-forwarded-host"]) || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

async function parseJsonRequest(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  try {
    const raw = (await readRequestBuffer(req, limit)).toString("utf8");
    const parsed = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid-json");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof Error && err.message === "request body too large") throw err;
    throw new Error("invalid-json");
  }
}

function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
  );
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
}

function readRequestBuffer(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const fail = (err: Error) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > limit) {
        req.resume();
        fail(new Error("request body too large"));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => fail(err));
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string | string[]>
): void {
  if (res.writableEnded) return;
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  }
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

async function handlePasskeyRegisterOptions(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const auth = resolveRequestAuth(req);
  if (!auth) return sendJson(res, 401, { error: "Authentication required" });
  if (!allowRateLimit(`passkey-reg-options:${auth.player.id}`, 20, 60_000)) {
    return sendJson(res, 429, { error: "Too many passkey requests. Try again shortly." });
  }
  const player = playerAtIdOffice(auth.player.id);
  if (!player) {
    return sendJson(res, 403, {
      error: "You must be at the ID Office to set up a passkey",
    });
  }
  const { origin, rpID } = webauthnConfigForRequest(req);
  const credentials = getPasskeyCredentialsForPlayerStmt.all(
    player.id
  ) as PasskeyCredentialRow[];
  try {
    const options = await generateRegistrationOptions({
      rpName: WEBAUTHN_RP_NAME,
      rpID,
      userName: player.name,
      userID: new TextEncoder().encode(player.id),
      userDisplayName: player.name,
      timeout: 60_000,
      attestationType: "none",
      excludeCredentials: credentials.map((credential) => ({
        id: credential.id,
        transports: parseStringArray(credential.transports_json),
      })),
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "preferred",
      },
    });
    const flowId = storeWebAuthnFlow({
      kind: "register",
      playerId: player.id,
      challenge: options.challenge,
      origin,
      rpID,
    });
    return sendJson(res, 200, { ok: true, flowId, options });
  } catch (err) {
    console.error("Passkey registration options failed:", err);
    return sendJson(res, 500, { error: "Could not create passkey options" });
  }
}

async function handlePasskeyRegisterVerify(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const auth = resolveRequestAuth(req);
  if (!auth) return sendJson(res, 401, { error: "Authentication required" });
  if (!allowRateLimit(`passkey-reg-verify:${auth.player.id}`, 20, 60_000)) {
    return sendJson(res, 429, { error: "Too many passkey requests. Try again shortly." });
  }
  const player = playerAtIdOffice(auth.player.id);
  if (!player) {
    return sendJson(res, 403, {
      error: "You must be at the ID Office to set up a passkey",
    });
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = await parseJsonRequest(req);
  } catch (err) {
    if (err instanceof Error && err.message === "invalid-json") {
      return sendJson(res, 400, { error: "Invalid JSON" });
    }
    throw err;
  }
  const flowId = typeof parsed.flowId === "string" ? parsed.flowId : "";
  const response = parsed.response as RegistrationResponseJSON | undefined;
  if (!flowId || !response || typeof response !== "object") {
    return sendJson(res, 400, { error: "Passkey response missing" });
  }
  const flow = takeWebAuthnFlow(flowId, "register", player.id);
  if (!flow) {
    return sendJson(res, 400, { error: "Passkey setup expired. Please try again." });
  }
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: flow.challenge,
      expectedOrigin: flow.origin,
      expectedRPID: flow.rpID,
      requireUserVerification: false,
    });
  } catch (err) {
    console.error("Passkey registration verification failed:", err);
    return sendJson(res, 400, { error: "Passkey verification failed" });
  }
  if (!verification.verified || !verification.registrationInfo) {
    return sendJson(res, 400, { error: "Passkey verification failed" });
  }
  const info = verification.registrationInfo;
  const credentialId = info.credential.id;
  const existing = getPasskeyCredentialStmt.get(credentialId) as PasskeyCredentialRow | null;
  if (existing && existing.player_id !== player.id) {
    return sendJson(res, 409, {
      error: "That passkey is already registered to another account",
    });
  }
  const now = Date.now();
  upsertPasskeyCredentialStmt.run(
    credentialId,
    player.id,
    Buffer.from(info.credential.publicKey).toString("base64url"),
    info.credential.counter,
    JSON.stringify(info.credential.transports ?? []),
    info.credentialDeviceType,
    info.credentialBackedUp ? 1 : 0,
    now,
    now
  );
  if (auth.mode === "guest") {
    const freshSessionId = randomUUID();
    updatePlayerSessionIdStmt.run(freshSessionId, player.id);
    player.sessionId = freshSessionId;
  }
  const session = issuePasskeySession(player.id);
  return sendJson(
    res,
    200,
    {
      ok: true,
      credentialId,
      authMode: "passkey",
      passkeyCount: passkeyCountForPlayer(player.id),
    },
    { "Set-Cookie": passkeyCookieHeader(req, session.token) }
  );
}

async function handlePasskeyLoginOptions(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const auth = resolveRequestAuth(req);
  if (!auth) return sendJson(res, 401, { error: "Authentication required" });
  if (!allowRateLimit(`passkey-login-options:${auth.player.id}`, 20, 60_000)) {
    return sendJson(res, 429, { error: "Too many passkey requests. Try again shortly." });
  }
  const player = playerAtIdOffice(auth.player.id);
  if (!player) {
    return sendJson(res, 403, {
      error: "You must be at the ID Office to sign in with a passkey",
    });
  }
  const { origin, rpID } = webauthnConfigForRequest(req);
  try {
    const options = await generateAuthenticationOptions({
      rpID,
      timeout: 60_000,
      userVerification: "preferred",
    });
    const flowId = storeWebAuthnFlow({
      kind: "login",
      playerId: player.id,
      challenge: options.challenge,
      origin,
      rpID,
    });
    return sendJson(res, 200, { ok: true, flowId, options });
  } catch (err) {
    console.error("Passkey login options failed:", err);
    return sendJson(res, 500, { error: "Could not create passkey options" });
  }
}

async function handlePasskeyLoginVerify(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const auth = resolveRequestAuth(req);
  if (!auth) return sendJson(res, 401, { error: "Authentication required" });
  if (!allowRateLimit(`passkey-login-verify:${auth.player.id}`, 20, 60_000)) {
    return sendJson(res, 429, { error: "Too many passkey requests. Try again shortly." });
  }
  const player = playerAtIdOffice(auth.player.id);
  if (!player) {
    return sendJson(res, 403, {
      error: "You must be at the ID Office to sign in with a passkey",
    });
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = await parseJsonRequest(req);
  } catch (err) {
    if (err instanceof Error && err.message === "invalid-json") {
      return sendJson(res, 400, { error: "Invalid JSON" });
    }
    throw err;
  }
  const flowId = typeof parsed.flowId === "string" ? parsed.flowId : "";
  const response = parsed.response as AuthenticationResponseJSON | undefined;
  if (!flowId || !response || typeof response !== "object") {
    return sendJson(res, 400, { error: "Passkey response missing" });
  }
  const flow = takeWebAuthnFlow(flowId, "login", player.id);
  if (!flow) {
    return sendJson(res, 400, { error: "Passkey sign-in expired. Please try again." });
  }
  const credentialId = typeof response.id === "string" ? response.id : "";
  const credential = credentialId
    ? (getPasskeyCredentialStmt.get(credentialId) as PasskeyCredentialRow | null)
    : null;
  if (!credential) {
    return sendJson(res, 400, { error: "Passkey not recognized" });
  }
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: flow.challenge,
      expectedOrigin: flow.origin,
      expectedRPID: flow.rpID,
      credential: {
        id: credential.id,
        publicKey: new Uint8Array(Buffer.from(credential.public_key, "base64url")),
        counter: credential.counter,
        transports: parseStringArray(credential.transports_json),
      },
      requireUserVerification: false,
    });
  } catch (err) {
    console.error("Passkey login verification failed:", err);
    return sendJson(res, 400, { error: "Passkey verification failed" });
  }
  if (!verification.verified) {
    return sendJson(res, 400, { error: "Passkey verification failed" });
  }
  const info = verification.authenticationInfo;
  if (!loadPlayerById(credential.player_id)) {
    return sendJson(res, 400, { error: "Passkey account not found" });
  }
  updatePasskeyCounterStmt.run(
    info.newCounter,
    info.credentialDeviceType,
    info.credentialBackedUp ? 1 : 0,
    Date.now(),
    credential.id,
    credential.player_id
  );
  const session = issuePasskeySession(credential.player_id);
  return sendJson(
    res,
    200,
    { ok: true, playerId: credential.player_id, authMode: "passkey" },
    { "Set-Cookie": passkeyCookieHeader(req, session.token) }
  );
}

function promEscapeLabel(value: string): string {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function promNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return String(rounded);
}

type PromSample = { labels?: Record<string, string>; value: number };

function promMetric(
  name: string,
  help: string,
  type: "gauge" | "counter",
  samples: PromSample[]
): string {
  const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`];
  for (const sample of samples) {
    const labels = sample.labels
      ? `{${Object.entries(sample.labels)
          .map(([key, value]) => `${key}="${promEscapeLabel(value)}"`)
          .join(",")}}`
      : "";
    lines.push(`${name}${labels} ${promNumber(sample.value)}`);
  }
  return lines.join("\n");
}

function scalarQuery(sql: string, ...params: any[]): number {
  const row = db.query(sql).get(...params) as Record<string, unknown> | null;
  if (!row) return 0;
  const value = Object.values(row)[0];
  return Number(value) || 0;
}

function renderPrometheusMetrics(): string {
  const nowMs = Date.now();
  const nowGame = gameNow();
  const totalPlayers = scalarQuery("SELECT COUNT(*) AS c FROM players");
  const active24h = scalarQuery(
    "SELECT COUNT(*) AS c FROM players WHERE last_seen_at >= ?",
    nowGame - DAY_MS
  );
  const active7d = scalarQuery(
    "SELECT COUNT(*) AS c FROM players WHERE last_seen_at >= ?",
    nowGame - 7 * DAY_MS
  );
  const passkeyAccounts = scalarQuery(
    "SELECT COUNT(DISTINCT player_id) AS c FROM passkey_credentials"
  );
  const passkeyCredentials = scalarQuery("SELECT COUNT(*) AS c FROM passkey_credentials");

  let activePlayMs = 0;
  for (const startedAt of activePlaySince.values()) {
    activePlayMs += Math.max(0, nowMs - startedAt);
  }
  const persistedPlayMs = scalarQuery(
    "SELECT COALESCE(SUM(playtime_ms), 0) AS total FROM players"
  );
  const totalPlaytimeMs = persistedPlayMs + activePlayMs;
  const averagePlaytimeSeconds = totalPlayers > 0 ? totalPlaytimeMs / 1000 / totalPlayers : 0;

  const totalPostcards = scalarQuery("SELECT COUNT(*) AS c FROM letters");
  const postcardStatuses = db
    .query("SELECT status, COUNT(*) AS c FROM letters GROUP BY status ORDER BY status")
    .all() as { status: string; c: number }[];
  const postcardsInTrash = scalarQuery(
    "SELECT COUNT(*) AS c FROM letters WHERE status = 'trashed'"
  );
  const postcardsInMailboxes = scalarQuery(
    "SELECT COUNT(*) AS c FROM letters WHERE to_station_id != ? AND status IN ('delivered', 'opened')",
    POST_OFFICE_ID
  );
  const postcardsInPoBoxes = scalarQuery(
    "SELECT COUNT(*) AS c FROM letters WHERE to_station_id = ? AND status IN ('delivered', 'opened')",
    POST_OFFICE_ID
  );

  const stampsInventory = scalarQuery(
    "SELECT COALESCE(SUM(count), 0) AS total FROM player_stamps"
  );
  const stampsCollectibles = scalarQuery(
    "SELECT COUNT(*) AS c FROM player_cancelled_stamps"
  );
  const stampsTotal = stampsInventory + stampsCollectibles;
  const stampsCatalog = POSTAGE.stamps.length;
  const playerPostageDesigns = scalarQuery(
    "SELECT COUNT(*) AS c FROM postage_designs"
  );

  const galleryEntriesTotal = scalarQuery("SELECT COUNT(*) AS c FROM gallery_entries");
  const galleryEntriesActive = scalarQuery(
    "SELECT COUNT(*) AS c FROM gallery_entries WHERE status = 'displayed' AND expires_at > ?",
    nowGame
  );
  const clubhousePostsTotal = scalarQuery("SELECT COUNT(*) AS c FROM clubhouse_posts");
  const clubhousePostsActive = scalarQuery(
    "SELECT COUNT(*) AS c FROM clubhouse_posts WHERE status = 'active' AND expires_at > ?",
    nowGame
  );
  const claimedNames = scalarQuery("SELECT COUNT(*) AS c FROM claimed_names");
  const ownedStations = scalarQuery(
    "SELECT COUNT(*) AS c FROM stations WHERE owner IS NOT NULL AND owner != 'GM'"
  );

  const balances = db
    .query(
      `SELECT COALESCE(SUM(crystals), 0) AS crystals,
              COALESCE(SUM(rp), 0) AS rp,
              COALESCE(SUM(tickets), 0) AS tickets,
              COALESCE(SUM(postcards), 0) AS postcards
       FROM players`
    )
    .get() as {
    crystals: number;
    rp: number;
    tickets: number;
    postcards: number;
  };

  const paid = db
    .query(
      `SELECT COUNT(*) AS count,
              COUNT(DISTINCT player_id) AS payers,
              COALESCE(SUM(crystals), 0) AS crystals
       FROM btcpay_invoices
       WHERE credited_at IS NOT NULL`
    )
    .get() as { count: number; payers: number; crystals: number };
  const pendingPayments = scalarQuery(
    "SELECT COUNT(*) AS c FROM btcpay_invoices WHERE credited_at IS NULL AND status IN ('New', 'Processing')"
  );
  const uncreditedInvoices = scalarQuery(
    "SELECT COUNT(*) AS c FROM btcpay_invoices WHERE credited_at IS NULL AND status IN ('Expired', 'Invalid')"
  );
  const incomeRows = db
    .query(
      `SELECT currency, COALESCE(SUM(CAST(amount AS REAL)), 0) AS income
       FROM btcpay_invoices
       WHERE credited_at IS NOT NULL
       GROUP BY currency
       ORDER BY currency`
    )
    .all() as { currency: string; income: number }[];
  const paymentPackRows = db
    .query(
      `SELECT pack_id, COUNT(*) AS count
       FROM btcpay_invoices
       WHERE credited_at IS NOT NULL
       GROUP BY pack_id
       ORDER BY pack_id`
    )
    .all() as { pack_id: string; count: number }[];

  const paidCount = Number(paid?.count) || 0;
  const payingPlayers = Number(paid?.payers) || 0;
  const crystalsSold = Number(paid?.crystals) || 0;
  const conversionRate = totalPlayers > 0 ? payingPlayers / totalPlayers : 0;

  const blocks = [
    promMetric(
      "crystal_express_players_online",
      "Number of distinct players currently connected.",
      "gauge",
      [{ value: people.size }]
    ),
    promMetric(
      "crystal_express_players_total",
      "Total player accounts created.",
      "gauge",
      [{ value: totalPlayers }]
    ),
    promMetric(
      "crystal_express_players_active_24h",
      "Player accounts seen in the last 24 game hours.",
      "gauge",
      [{ value: active24h }]
    ),
    promMetric(
      "crystal_express_players_active_7d",
      "Player accounts seen in the last 7 game days.",
      "gauge",
      [{ value: active7d }]
    ),
    promMetric(
      "crystal_express_passkey_accounts",
      "Player accounts with at least one passkey credential.",
      "gauge",
      [{ value: passkeyAccounts }]
    ),
    promMetric(
      "crystal_express_passkey_credentials",
      "Total registered passkey credentials.",
      "gauge",
      [{ value: passkeyCredentials }]
    ),
    promMetric(
      "crystal_express_playtime_seconds_total",
      "Total connected playtime across all players, including active sessions.",
      "gauge",
      [{ value: totalPlaytimeMs / 1000 }]
    ),
    promMetric(
      "crystal_express_average_playtime_seconds",
      "Average connected playtime per player account in seconds.",
      "gauge",
      [{ value: averagePlaytimeSeconds }]
    ),
    promMetric(
      "crystal_express_postcards_total",
      "Total postcard records created across all statuses.",
      "gauge",
      [{ value: totalPostcards }]
    ),
    promMetric(
      "crystal_express_postcards_by_status",
      "Postcard records grouped by lifecycle status.",
      "gauge",
      postcardStatuses.map((row) => ({
        labels: { status: row.status },
        value: Number(row.c) || 0,
      }))
    ),
    promMetric(
      "crystal_express_postcards_in_trash",
      "Postcards currently sitting in the Post Office public trash bin.",
      "gauge",
      [{ value: postcardsInTrash }]
    ),
    promMetric(
      "crystal_express_postcards_in_art_gallery",
      "Postcards currently displayed on Art Gallery pedestals.",
      "gauge",
      [{ value: galleryEntriesActive }]
    ),
    promMetric(
      "crystal_express_postcards_in_mailboxes",
      "Postcards currently waiting in station mailboxes.",
      "gauge",
      [{ value: postcardsInMailboxes }]
    ),
    promMetric(
      "crystal_express_postcards_in_po_boxes",
      "Postcards currently waiting in player PO boxes.",
      "gauge",
      [{ value: postcardsInPoBoxes }]
    ),
    promMetric(
      "crystal_express_stamps_total",
      "Total stamps currently held by players, including inventory and lifted collectibles.",
      "gauge",
      [{ value: stampsTotal }]
    ),
    promMetric(
      "crystal_express_stamps_inventory",
      "Total stamps in player inventories.",
      "gauge",
      [{ value: stampsInventory }]
    ),
    promMetric(
      "crystal_express_stamps_collectibles",
      "Total lifted cancelled stamps kept as collectibles.",
      "gauge",
      [{ value: stampsCollectibles }]
    ),
    promMetric(
      "crystal_express_stamps_catalog",
      "Total stamp definitions in the live postage catalog.",
      "gauge",
      [{ value: stampsCatalog }]
    ),
    promMetric(
      "crystal_express_player_postage_designs_total",
      "Total player-designed postage stamps sold into circulation.",
      "counter",
      [{ value: playerPostageDesigns }]
    ),
    promMetric(
      "crystal_express_gallery_entries_total",
      "Total Art Gallery postcard submissions.",
      "gauge",
      [{ value: galleryEntriesTotal }]
    ),
    promMetric(
      "crystal_express_gallery_entries_active",
      "Art Gallery postcards currently on display.",
      "gauge",
      [{ value: galleryEntriesActive }]
    ),
    promMetric(
      "crystal_express_clubhouse_posts_total",
      "Total Crystal Clubhouse bulletin board posts.",
      "gauge",
      [{ value: clubhousePostsTotal }]
    ),
    promMetric(
      "crystal_express_clubhouse_posts_active",
      "Bulletin board posts currently active.",
      "gauge",
      [{ value: clubhousePostsActive }]
    ),
    promMetric(
      "crystal_express_claimed_names_total",
      "Total player names claimed in the registry.",
      "gauge",
      [{ value: claimedNames }]
    ),
    promMetric(
      "crystal_express_name_changes_total",
      "Total successful player name changes.",
      "counter",
      [{ value: nameChangesTotal }]
    ),
    promMetric(
      "crystal_express_stations_owned",
      "Stations owned by players.",
      "gauge",
      [{ value: ownedStations }]
    ),
    promMetric(
      "crystal_express_crystals_balance_total",
      "Total crystals held in player balances.",
      "gauge",
      [{ value: Number(balances?.crystals) || 0 }]
    ),
    promMetric(
      "crystal_express_rp_balance_total",
      "Total recycled paper held in player balances.",
      "gauge",
      [{ value: Number(balances?.rp) || 0 }]
    ),
    promMetric(
      "crystal_express_tickets_balance_total",
      "Total train tickets held in player balances.",
      "gauge",
      [{ value: Number(balances?.tickets) || 0 }]
    ),
    promMetric(
      "crystal_express_blank_postcards_total",
      "Total blank postcards held in player inventories.",
      "gauge",
      [{ value: Number(balances?.postcards) || 0 }]
    ),
    promMetric(
      "crystal_express_crystal_payments_total",
      "Count of credited crystal pack payments.",
      "counter",
      [{ value: paidCount }]
    ),
    promMetric(
      "crystal_express_crystal_payments_pending",
      "Count of crystal invoices awaiting payment or confirmation.",
      "gauge",
      [{ value: pendingPayments }]
    ),
    promMetric(
      "crystal_express_crystal_payments_uncredited",
      "Count of expired or invalid crystal invoices without a credit.",
      "gauge",
      [{ value: uncreditedInvoices }]
    ),
    promMetric(
      "crystal_express_crystal_payers",
      "Count of distinct player accounts with at least one credited payment.",
      "gauge",
      [{ value: payingPlayers }]
    ),
    promMetric(
      "crystal_express_payment_conversion_rate",
      "Credited paying accounts divided by total player accounts.",
      "gauge",
      [{ value: conversionRate }]
    ),
    promMetric(
      "crystal_express_crystals_sold_total",
      "Total crystals granted through credited payments.",
      "counter",
      [{ value: crystalsSold }]
    ),
    promMetric(
      "crystal_express_crystal_payments_by_pack_total",
      "Credited crystal payments grouped by pack id.",
      "counter",
      paymentPackRows.map((row) => ({
        labels: { pack: row.pack_id },
        value: Number(row.count) || 0,
      }))
    ),
    promMetric(
      "crystal_express_income_total",
      "Total credited payment income grouped by currency.",
      "counter",
      incomeRows.map((row) => ({
        labels: { currency: row.currency },
        value: Number(row.income) || 0,
      }))
    ),
    promMetric(
      "crystal_express_average_income_per_payer",
      "Credited income divided by distinct paying accounts, grouped by currency.",
      "gauge",
      incomeRows.map((row) => ({
        labels: { currency: row.currency },
        value: payingPlayers > 0 ? (Number(row.income) || 0) / payingPlayers : 0,
      }))
    ),
  ];
  return `${blocks.join("\n")}\n`;
}

// --- Static file server ---
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".ldtk": "application/json",
  ".ico": "image/x-icon",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
};

const httpServer = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);
  applySecurityHeaders(res);
  try {
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
      if (!isAllowedOrigin(origin, requestHost(req))) {
        return sendJson(res, 403, { error: "Origin not allowed" });
      }
    }
    if (url.pathname === "/metrics" && req.method === "GET") {
      res.writeHead(200, {
        "content-type": "text/plain; version=0.0.4; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(renderPrometheusMetrics());
      return;
    }

    if (url.pathname === "/api/packs" && req.method === "GET") {
      return sendJson(res, 200, {
        packs: Object.values(CRYSTAL_PACKS).map((p) => ({
          id: p.id,
          crystals: p.crystals,
          label: `${p.crystals} Crystals`,
          name: p.label,
          amount: p.amount,
          currency: p.currency,
        })),
        btcpay: BTCPAY_URL,
      });
    }

    if (url.pathname === "/api/btcpay/create-invoice" && req.method === "POST") {
      const auth = resolveRequestAuth(req);
      if (!auth) return sendJson(res, 401, { error: "Authentication required" });
      if (
        !allowRateLimit(`invoice:${auth.player.id}`, 10, 60_000) ||
        !allowRateLimit(`invoice-ip:${requestIp(req)}`, 30, 60_000)
      ) {
        return sendJson(res, 429, { error: "Too many invoice requests. Try again shortly." });
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = await parseJsonRequest(req, 8 * 1024);
      } catch (err) {
        if (err instanceof Error && err.message === "invalid-json") {
          return sendJson(res, 400, { error: "Invalid JSON" });
        }
        throw err;
      }
      const pack = CRYSTAL_PACKS[String(parsed.packId || "")];
      if (!pack) return sendJson(res, 400, { error: "Unknown crystal pack" });
      const player = players.get(auth.player.id);
      if (!player) return sendJson(res, 400, { error: "Player not connected" });
      const person = people.get(player.id);
      if (!person || person.stationId !== CLUBHOUSE_ID || person.aboard) {
        return sendJson(res, 403, {
          error: "You must be at the Crystal Clubhouse to buy crystals",
        });
      }
      if (!BTCPAY_API_KEY) {
        return sendJson(res, 503, { error: "BTCPay is not configured" });
      }
      const orderId = randomUUID();
      const redirectURL = `${requestOrigin(req)}/?invoice=${encodeURIComponent(orderId)}`;
      let created: BtcpayInvoiceApi;
      try {
        created = await createBtcpayInvoice({ pack, playerId: player.id, orderId, redirectURL });
      } catch (err) {
        console.error(
          "BTCPay create invoice failed:",
          err instanceof Error ? err.message : String(err)
        );
        return sendJson(res, 502, { error: "Could not create BTCPay invoice" });
      }
      if (
        !created ||
        typeof created.id !== "string" ||
        !created.id ||
        typeof created.checkoutLink !== "string" ||
        !created.checkoutLink
      ) {
        console.error("BTCPay create invoice returned an invalid invoice");
        return sendJson(res, 502, { error: "BTCPay returned an invalid invoice" });
      }
      const now = Date.now();
      const expiresAt = Number.isFinite(Number(created.expirationTime))
        ? Number(created.expirationTime) * 1000
        : now + 15 * 60 * 1000;
      const monitoringExpiresAt = Number.isFinite(Number(created.monitoringExpiration))
        ? Number(created.monitoringExpiration) * 1000
        : now + 24 * 60 * 60 * 1000;
      const initialStatus =
        typeof created.status === "string" && created.status ? created.status : "New";
      try {
        insertBtcpayInvoiceStmt.run(
          orderId,
          created.id,
          BTCPAY_STORE_ID,
          player.id,
          pack.id,
          pack.crystals,
          pack.amount,
          pack.currency,
          created.checkoutLink,
          initialStatus,
          now,
          expiresAt,
          monitoringExpiresAt
        );
      } catch (err) {
        console.error(
          "Failed to persist BTCPay invoice:",
          err instanceof Error ? err.message : String(err)
        );
        return sendJson(res, 500, { error: "Could not record BTCPay invoice" });
      }
      return sendJson(res, 200, {
        ok: true,
        orderId,
        invoiceId: created.id,
        checkoutLink: created.checkoutLink,
        packId: pack.id,
        crystals: pack.crystals,
        amount: pack.amount,
        currency: pack.currency,
        status: initialStatus,
      });
    }

    if (url.pathname === "/api/btcpay/invoices" && req.method === "GET") {
      const auth = resolveRequestAuth(req);
      if (!auth) return sendJson(res, 401, { error: "Authentication required" });
      if (!allowRateLimit(`invoice-history:${auth.player.id}`, 60, 60_000)) {
        return sendJson(res, 429, { error: "Too many requests. Try again shortly." });
      }
      const playerId = auth.player.id;
      let rows = listBtcpayInvoicesByPlayerStmt.all(playerId) as BtcpayInvoiceRow[];
      const now = Date.now();
      const toSync = rows
        .filter(
          (row) =>
            !row.credited_at &&
            row.btcpay_invoice_id &&
            row.status !== "Invalid" &&
            (!row.monitoring_expires_at || row.monitoring_expires_at > now)
        )
        .slice(0, 5);
      if (toSync.length > 0 && BTCPAY_API_KEY) {
        await Promise.allSettled(toSync.map((row) => syncBtcpayInvoice(row.order_id)));
        rows = listBtcpayInvoicesByPlayerStmt.all(playerId) as BtcpayInvoiceRow[];
      }
      return sendJson(res, 200, {
        ok: true,
        invoices: rows.map((row) => ({
          orderId: row.order_id,
          invoiceId: row.btcpay_invoice_id,
          packId: row.pack_id,
          packName: CRYSTAL_PACKS[row.pack_id]?.label || row.pack_id,
          crystals: row.crystals,
          amount: row.amount,
          currency: row.currency,
          status: row.status,
          credited: !!row.credited_at,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          settledAt: row.settled_at,
          creditedAt: row.credited_at,
          checkoutLink: row.checkout_link,
        })),
      });
    }

    if (url.pathname.startsWith("/api/btcpay/order/") && req.method === "GET") {
      const auth = resolveRequestAuth(req);
      if (!auth) return sendJson(res, 401, { error: "Authentication required" });
      if (!allowRateLimit(`order-status:${auth.player.id}`, 180, 60_000)) {
        return sendJson(res, 429, { error: "Too many status requests. Try again shortly." });
      }
      let orderId = "";
      try {
        orderId = decodeURIComponent(url.pathname.slice("/api/btcpay/order/".length));
      } catch {
        return sendJson(res, 400, { error: "Invalid order id" });
      }
      const existing = getBtcpayInvoiceStmt.get(orderId) as BtcpayInvoiceRow | null;
      if (!existing || existing.player_id !== auth.player.id) {
        return sendJson(res, 404, { error: "Invoice not found" });
      }
      const synced = await syncBtcpayInvoice(orderId);
      if (!synced) return sendJson(res, 404, { error: "Invoice not found" });
      return sendJson(res, 200, invoiceStatusPayload(synced));
    }

    if (url.pathname === "/api/passkey/register/options" && req.method === "POST") {
      return await handlePasskeyRegisterOptions(req, res);
    }
    if (url.pathname === "/api/passkey/register/verify" && req.method === "POST") {
      return await handlePasskeyRegisterVerify(req, res);
    }
    if (url.pathname === "/api/passkey/login/options" && req.method === "POST") {
      return await handlePasskeyLoginOptions(req, res);
    }
    if (url.pathname === "/api/passkey/login/verify" && req.method === "POST") {
      return await handlePasskeyLoginVerify(req, res);
    }

    if (url.pathname === "/api/btcpay/webhook" && req.method === "POST") {
      const raw = await readRequestBuffer(req, 256 * 1024);
      if (BTCPAY_WEBHOOK_SECRET) {
        const sigHeader = String(req.headers["btcpay-sig"] || "");
        const signatures = sigHeader
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const expected = Buffer.from(
          "sha256=" + createHmac("sha256", BTCPAY_WEBHOOK_SECRET).update(raw).digest("hex")
        );
        const valid = signatures.some((sig) => {
          const buf = Buffer.from(sig);
          return buf.length === expected.length && timingSafeEqual(buf, expected);
        });
        if (!valid) return sendJson(res, 401, { error: "Invalid webhook signature" });
      }
      let payload: any;
      try {
        payload = JSON.parse(raw.toString("utf8") || "{}");
      } catch {
        return sendJson(res, 400, { error: "Invalid JSON" });
      }
      const invoiceId =
        typeof payload?.invoiceId === "string"
          ? payload.invoiceId
          : typeof payload?.data?.invoiceId === "string"
            ? payload.data.invoiceId
            : "";
      const storeId =
        typeof payload?.storeId === "string"
          ? payload.storeId
          : typeof payload?.data?.storeId === "string"
            ? payload.data.storeId
            : "";
      if (!invoiceId) return sendJson(res, 400, { error: "Missing invoiceId" });
      if (storeId && storeId !== BTCPAY_STORE_ID) {
        return sendJson(res, 400, { error: "Unknown store" });
      }
      if (!BTCPAY_API_KEY) {
        return sendJson(res, 503, { error: "BTCPay is not configured" });
      }
      // Never credit from the webhook payload itself: always verify with BTCPay.
      const row = getBtcpayInvoiceByApiIdStmt.get(invoiceId) as BtcpayInvoiceRow | null;
      if (!row) return sendJson(res, 200, { ok: true, ignored: true });
      const synced = await syncBtcpayInvoice(row.order_id);
      return sendJson(res, 200, {
        ok: true,
        status: synced?.status || row.status,
        credited: !!synced?.credited_at,
      });
    }

    if (url.pathname.startsWith("/api/")) {
      return sendJson(res, 404, { error: "Not found" });
    }

    // Static files
    const isVendor = url.pathname.startsWith("/vendor/");
    const filePath = isVendor
      ? url.pathname.slice("/vendor/".length)
      : url.pathname === "/"
        ? "/index.html"
        : url.pathname;
    // prevent path traversal
    const safePath = join(isVendor ? VENDOR_DIR : CLIENT_DIR, filePath.replace(/\.\./g, ""));
    if (existsSync(safePath) && statSync(safePath).isFile()) {
      const ext = extname(safePath);
      res.writeHead(200, { "content-type": mime[ext] || "application/octet-stream" });
      res.end(readFileSync(safePath));
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === "request body too large") {
      return sendJson(res, 413, { error: "Request body too large" });
    }
    console.error("HTTP request failed:", err);
    sendJson(res, 500, { error: "Internal server error" });
  }
});

const io = new Server(httpServer, {
  allowRequest: (req, callback) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isAllowedOrigin(origin, req.headers.host)) {
      callback("Origin not allowed", false);
      return;
    }
    const ip =
      firstHeaderValue(req.headers["x-forwarded-for"]) ||
      String(req.socket?.remoteAddress || "unknown");
    if (!allowRateLimit(`socket:${ip}`, 120, 60_000)) {
      callback("Too many connections", false);
      return;
    }
    callback(null, true);
  },
});

io.on("connection", (socket) => {
  const rawSession =
    socket.handshake.auth && typeof socket.handshake.auth.sessionId === "string"
      ? socket.handshake.auth.sessionId.trim().slice(0, 64)
      : "";
  const auth = resolveSocketAuth(socket.handshake.headers.cookie, rawSession);
  const player = auth.player;
  socket.data.playerId = player.id;
  socket.data.authMode = auth.mode;
  players.set(player.id, player);

  let socketSet = socketsByPlayer.get(player.id);
  if (!socketSet) {
    socketSet = new Set<string>();
    socketsByPlayer.set(player.id, socketSet);
  }
  socketSet.add(socket.id);
  if (socketSet.size === 1) activePlaySince.set(player.id, Date.now());
  socket.join(playerRoom(player.id));

  if (!people.has(player.id)) {
    people.set(player.id, personFromPlayer(player));
  }
  savePlayer(player); // last_seen_at
  markOwnerStationVisit(people.get(player.id), { force: true });

  socket.emit("init", {
    player,
    sessionId: auth.mode === "guest" ? player.sessionId : null,
    auth: {
      mode: auth.mode,
      passkeyCount: passkeyCountForPlayer(player.id),
    },
    stations,
    postOffice,
    postOfficeId: POST_OFFICE_ID,
    gallery: artGallery,
    galleryConfig: {
      slots: GALLERY_SLOTS,
      submitCostCrystals: GALLERY_SUBMIT_COST,
      pedestalMs: GALLERY_PEDESTAL_MS,
    },
    idOffice,
    idOfficeConfig: {
      nameChangeCooldownMs: NAME_CHANGE_COOLDOWN_MS,
      maxDesigns: MAX_POSTAGE_DESIGNS,
    },
    clubhouse: crystalClubhouse,
    clubhouseConfig: {
      postDurationMs: CLUBHOUSE_POST_MS,
      rpCost: CLUBHOUSE_POST_RP_COST,
      ticketCost: CLUBHOUSE_POST_TICKET_COST,
    },
    postage: POSTAGE,
    pocket: pocketCardsFor(player.id),
    train,
    people: peopleList(),
    mail: mailSummary(),
    letters: letters.filter(
      (l) =>
        l.from === player.id ||
        stationOwnedBy(l.toStationId, player.id) ||
        (l.toStationId === POST_OFFICE_ID && poBoxOwnerOf(l) === player.id) ||
        l.status === "trashed"
    ),
    config: { CRYSTAL_COST_LETTER, CRYSTAL_COST_STATION, RP_PER_TICKET, BUILD_TIME_MS, TRAIN_SPEED, POCKET_SLOTS },
    serverNow: gameNow(),
    timeOffsetMs,
    dev: { enabled: IS_DEV },
  });
  io.emit("people:update", peopleList());

  socket.on("dev:time-skip", ({ days }: { days?: number } = {}) => {
    if (!IS_DEV) return;
    const amount = Number(days);
    if (![1, 3, 5, 7].includes(amount)) {
      return socket.emit("error:msg", "Invalid time skip duration");
    }
    timeOffsetMs += amount * DAY_MS;
    setWorldStmt.run("time_offset_ms", String(timeOffsetMs));
    updateStationFires();
    expireGalleryEntries();
    expireClubhousePosts();
    expireMailboxes();
    io.emit("time:update", {
      serverNow: gameNow(),
      timeOffsetMs,
      skippedDays: amount,
    });
  });

  socket.on("cassette:set-autoplay", ({ enabled }: { enabled?: boolean } = {}) => {
    const p = socketPlayer(socket);
    p.cassetteAutoplay = !!enabled;
    savePlayer(p);
    socket.emit("player:update", p);
  });

  socket.on("clubhouse:browse", () => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.stationId !== CLUBHOUSE_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the Crystal Clubhouse to view the bulletin board");
    }
    expireClubhousePosts();
    socket.emit("clubhouse:state", clubhouseStateFor(p));
  });

  socket.on("clubhouse:post", ({ slot, payment }: { slot?: number; payment?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.stationId !== CLUBHOUSE_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the Crystal Clubhouse to post on the bulletin board");
    }
    if ((Number(p.crystals) || 0) <= 0) {
      return socket.emit("error:msg", "You need at least 1 crystal to enter the Crystal Clubhouse");
    }
    expireClubhousePosts();
    const pocketSlot = Number(slot);
    if (!Number.isInteger(pocketSlot) || pocketSlot < 0 || pocketSlot >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a postcard from your pocket to post");
    }
    const pocket = pocketCardsFor(p.id);
    const card = pocket[pocketSlot];
    if (!card) return socket.emit("error:msg", "That pocket slot is empty");
    const letter = letters.find((l) => l.id === card.letterId);
    if (!letter || letter.status !== "pocketed") {
      return socket.emit("error:msg", "Postcard not found in your pocket");
    }
    if (payment !== "rp" && payment !== "ticket") {
      return socket.emit("error:msg", "Choose 1000 RP or 1 ticket to post");
    }
    if (payment === "rp") {
      if (p.rp < CLUBHOUSE_POST_RP_COST) {
        return socket.emit("error:msg", `Not enough RP (need ${CLUBHOUSE_POST_RP_COST})`);
      }
      p.rp -= CLUBHOUSE_POST_RP_COST;
    } else {
      if (p.tickets < CLUBHOUSE_POST_TICKET_COST) {
        return socket.emit("error:msg", "You need 1 ticket to post on the bulletin board");
      }
      p.tickets -= CLUBHOUSE_POST_TICKET_COST;
    }
    const now = gameNow();
    const post: ClubhousePost = {
      id: randomUUID(),
      playerId: p.id,
      playerName: p.name,
      letterId: letter.id,
      imageData: letter.imageData,
      postedAt: now,
      expiresAt: now + CLUBHOUSE_POST_MS,
      status: "active",
      releasedLetterId: null,
    };
    upsertClubhousePostStmt.run(
      post.id,
      post.playerId,
      post.playerName,
      post.letterId,
      post.imageData,
      post.postedAt,
      post.expiresAt,
      post.status,
      post.releasedLetterId
    );
    letter.status = "bulletin";
    saveLetter(letter);
    savePocketSlot(p.id, pocketSlot, null, false);
    savePlayer(p);
    socket.emit("player:update", p);
    io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
    socket.emit("clubhouse:posted", {
      postId: post.id,
      slot: pocketSlot,
      expiresAt: post.expiresAt,
      crystals: p.crystals,
      rp: p.rp,
      tickets: p.tickets,
    });
    emitClubhouseUpdate();
  });

  socket.on("idoffice:set-appearance", ({ col, row }: { col?: number; row?: number } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person || person.stationId !== ID_OFFICE_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the ID Office to change your appearance");
    }
    const c = Number(col);
    const r = Number(row);
    if (!Number.isInteger(c) || c < 0 || c > 7 || !Number.isInteger(r) || r < 1 || r > 10) {
      return socket.emit("error:msg", "Invalid appearance");
    }
    p.col = c;
    p.row = r;
    person.col = c;
    person.row = r;
    persistPerson(person);
    socket.emit("player:update", p);
    io.emit("people:update", peopleList());
    socket.emit("idoffice:appearance-set", { col: c, row: r });
  });

  socket.on("idoffice:check-name", ({ name }: { name?: string } = {}, ack?: (result: { ok: boolean; error?: string }) => void) => {
    if (typeof ack !== "function") return;
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person || person.stationId !== ID_OFFICE_ID || person.aboard) {
      ack({ ok: false, error: "You must be at the ID Office to change your name" });
      return;
    }
    if (!allowRateLimit(`namecheck:${p.id}`, 30, 60_000)) {
      ack({ ok: false, error: "Too many name checks. Try again in a minute." });
      return;
    }
    const validation = validateRequestedName(name);
    if (!validation.ok) {
      ack({ ok: false, error: validation.error });
      return;
    }
    const error = nameAvailabilityError(p, validation.name, validation.key);
    if (error) {
      ack({ ok: false, error });
      return;
    }
    ack({ ok: true });
  });

  socket.on("idoffice:rename", ({ name }: { name?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person || person.stationId !== ID_OFFICE_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the ID Office to change your name");
    }
    if (!allowRateLimit(`rename:${p.id}`, 10, 60_000)) {
      return socket.emit("error:msg", "Too many name change attempts. Try again in a minute.");
    }
    const validation = validateRequestedName(name);
    if (!validation.ok) return socket.emit("error:msg", validation.error);
    const requested = validation.name;
    const key = validation.key;
    const now = gameNow();
    const availabilityError = nameAvailabilityError(p, requested, key, now);
    if (availabilityError) return socket.emit("error:msg", availabilityError);
    insertClaimedNameStmt.run(key, requested, p.id, now);
    nameChangesTotal += 1;
    setWorldStmt.run("name_changes_total", String(nameChangesTotal));
    p.name = requested;
    p.soldDesigns = 0; // new identity starts a fresh Post Office sale history
    p.lastNameChangeAt = now;
    person.name = p.name;
    persistPerson(person);
    socket.emit("player:update", p);
    io.emit("people:update", peopleList());
    socket.emit("idoffice:renamed", { name: p.name });
  });

  socket.on("station:claim", ({ stationId }: { stationId: number }) => {
    const p = socketPlayer(socket);
    const s = stationById(Number(stationId));
    if (!s) return socket.emit("error:msg", "Station not found");
    if (s.status !== "unclaimed") return socket.emit("error:msg", "Station not available");
    if (p.crystals < CRYSTAL_COST_STATION) return socket.emit("error:msg", "Not enough crystals (need 500)");
    p.crystals -= CRYSTAL_COST_STATION;
    s.owner = p.id;
    s.status = "building";
    s.buildEndsAt = gameNow() + BUILD_TIME_MS;
    s.lastOwnerVisitAt = gameNow();
    s.burning = false;
    p.stationIds.push(s.id);
    s.name = `${p.name}'s Station`;
    saveStation(s);
    savePlayer(p);
    io.emit("station:update", s);
    socket.emit("player:update", p);
  });

  socket.on("postage:buy", ({ packId }: { packId: string }) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.stationId !== POST_OFFICE_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the Post Office to buy postage packs");
    }
    const pack = POSTAGE.packs.find((pk) => pk.id === packId);
    if (!pack) return socket.emit("error:msg", "Unknown postage pack");
    if (p.crystals < pack.costCrystals) {
      return socket.emit("error:msg", `Not enough crystals (need ${pack.costCrystals})`);
    }
    const rarities = POSTAGE.rarities.filter((r) => (stampsByRarity.get(r.id) || []).length > 0);
    const rarityRank = new Map(rarities.map((r, i) => [r.id, i]));
    const totalWeight = rarities.reduce((sum, r) => sum + r.weight, 0);
    const rollOne = (): StampDef => {
      let roll = Math.random() * totalWeight;
      let chosenRarity = rarities[rarities.length - 1];
      for (const r of rarities) {
        roll -= r.weight;
        if (roll <= 0) {
          chosenRarity = r;
          break;
        }
      }
      const list = stampsByRarity.get(chosenRarity.id) || [];
      return list[Math.floor(Math.random() * list.length)];
    };

    p.crystals -= pack.costCrystals;
    const gained: string[] = [];
    for (let i = 0; i < pack.stamps; i++) {
      const stamp = rollOne();
      gained.push(stamp.id);
      p.stamps[stamp.id] = (p.stamps[stamp.id] || 0) + 1;
    }
    const ordered = gained
      .slice()
      .sort(
        (a, b) =>
          (rarityRank.get(stampById.get(a)?.rarity || "") ?? rarities.length) -
          (rarityRank.get(stampById.get(b)?.rarity || "") ?? rarities.length)
      );
    if (!Array.isArray(p.stampOrder)) p.stampOrder = [];
    if (p.stampOrder.length > 0) {
      for (const sid of new Set(ordered)) {
        if (!p.stampOrder.includes(sid)) p.stampOrder.push(sid);
      }
    }
    // persist each stamp count
    for (const sid of new Set(ordered)) setStampCount(p.id, sid, p.stamps[sid] || 0);
    savePlayer(p);
    socket.emit("player:update", p);
    socket.emit("postage:result", { packId: pack.id, stamps: ordered, crystals: p.crystals });
  });

  socket.on("postage:reorder", ({ kind, ids }: { kind?: string; ids?: unknown } = {}) => {
    const p = socketPlayer(socket);
    if (kind !== "stamps" && kind !== "cancelled") return;
    const incoming = Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 100)
      : [];
    const next: string[] = [];
    const seen = new Set<string>();
    const push = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      next.push(id);
    };
    if (kind === "stamps") {
      for (const id of incoming) if (stampById.has(id)) push(id);
      for (const id of Array.isArray(p.stampOrder) ? p.stampOrder : []) if (stampById.has(id)) push(id);
      for (const id of Object.keys(p.stamps)) if (stampById.has(id)) push(id);
      p.stampOrder = next;
    } else {
      const valid = new Set(p.cancelledStamps.map((c) => c.id));
      for (const id of incoming) if (valid.has(id)) push(id);
      for (const id of Array.isArray(p.cancelledOrder) ? p.cancelledOrder : []) if (valid.has(id)) push(id);
      for (const id of p.cancelledStamps.map((c) => c.id)) if (valid.has(id)) push(id);
      p.cancelledOrder = next;
    }
    savePlayer(p);
    socket.emit("player:update", p);
  });

  socket.on("postoffice:offer-design", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.stationId !== POST_OFFICE_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the Post Office to sell postage designs");
    }
    const resolved = pocketDesignForSale(p, slot);
    if ("error" in resolved) return socket.emit("error:msg", resolved.error);
    socket.emit("postoffice:design-offer", {
      slot: resolved.slot,
      letterId: resolved.letter.id,
      imageData: resolved.letter.imageData,
      grade: resolved.letter.gradeRating,
    });
  });

  socket.on(
    "postoffice:sell-design",
    ({ slot, letterId, artData }: { slot?: number; letterId?: string; artData?: string } = {}) => {
      const p = socketPlayer(socket);
      const person = people.get(p.id);
      if (!person) return socket.emit("error:msg", "Player not found");
      if (person.stationId !== POST_OFFICE_ID || person.aboard) {
        return socket.emit("error:msg", "You must be at the Post Office to sell postage designs");
      }
      const resolved = pocketDesignForSale(p, slot);
      if ("error" in resolved) return socket.emit("error:msg", resolved.error);
      if (typeof letterId !== "string" || (letterId && letterId !== resolved.letter.id)) {
        return socket.emit("error:msg", "Postcard not found in your pocket");
      }
      if (
        typeof artData !== "string" ||
        !/^data:image\/(png|svg\+xml);base64,/.test(artData) ||
        artData.length < 50 ||
        artData.length > 500000
      ) {
        return socket.emit("error:msg", "Invalid stamp artwork");
      }
      const rarity = rollRarityDef();
      const serialNumber = p.soldDesigns + 1;
      const serialName = `${p.name} ${String(serialNumber).padStart(3, "0")}`;
      const id = `custom-${randomUUID()}`;
      const stamp: StampDef = { id, name: serialName, rarity: rarity.id, art: artData };
      const grade = Math.max(0, Math.floor(Number(resolved.letter.gradeRating) || 0));
      const payout = grade;
      insertDesignStmt.run(
        id,
        serialName,
        serialNumber,
        p.name,
        p.id,
        artData,
        rarity.id,
        gameNow()
      );
      registerStampDef(stamp);
      p.soldDesigns = serialNumber;
      p.crystals += payout;
      resolved.letter.status = "sold";
      saveLetter(resolved.letter);
      savePocketSlot(p.id, resolved.slot, null, false);
      savePlayer(p);
      socket.emit("player:update", p);
      io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
      socket.emit("postoffice:design-sold", {
        stamp,
        serial: serialName,
        rarity: stamp.rarity,
        rarityName: rarity.name,
        grade,
        payout,
        crystals: p.crystals,
        slot: resolved.slot,
      });
      io.emit("postage:catalog", POSTAGE);
    }
  );

  socket.on("gallery:browse", () => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.stationId !== GALLERY_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the Art Gallery to browse the display pedestals");
    }
    expireGalleryEntries();
    socket.emit("gallery:state", galleryState());
  });

  socket.on("gallery:submit", ({ slot, deliveryChoice }: { slot?: number; deliveryChoice?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.stationId !== GALLERY_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the Art Gallery to submit a postcard");
    }
    if (
      deliveryChoice !== undefined &&
      deliveryChoice !== null &&
      deliveryChoice !== "po_box" &&
      deliveryChoice !== "random_station"
    ) {
      return socket.emit("error:msg", "Choose a grading completion destination");
    }
    const chosenDelivery = deliveryChoice === "po_box" ? "po_box" : "random_station";
    expireGalleryEntries();
    const now = gameNow();
    if (sortedGalleryEntries(now).length >= GALLERY_SLOTS) {
      return socket.emit("error:msg", "The Art Gallery is full (99 pedestals) - try again after a postcard expires");
    }
    const pocketSlot = Number(slot);
    if (!Number.isInteger(pocketSlot) || pocketSlot < 0 || pocketSlot >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a postcard from your pocket to submit");
    }
    const pocket = pocketCardsFor(p.id);
    const card = pocket[pocketSlot];
    if (!card) return socket.emit("error:msg", "That pocket slot is empty");
    const letter = letters.find((l) => l.id === card.letterId);
    if (!letter || letter.status !== "pocketed") {
      return socket.emit("error:msg", "Postcard not found in your pocket");
    }
    if (p.crystals < GALLERY_SUBMIT_COST) {
      return socket.emit("error:msg", `Not enough crystals (need ${GALLERY_SUBMIT_COST})`);
    }
    p.crystals -= GALLERY_SUBMIT_COST;
    const entry: GalleryEntry = {
      id: randomUUID(),
      from: letter.from,
      fromName: letter.fromName,
      imageData: letter.imageData,
      rating: GALLERY_SUBMIT_COST, // the submission payment seeds the postcard's rating
      submittedAt: now,
      expiresAt: now + GALLERY_PEDESTAL_MS,
      status: "displayed",
      releasedLetterId: null,
      toStationId: letter.toStationId,
      stamps: letterStampsOf(letter),
      cancels: letterCancelsOf(letter).map((c) => ({ ...c })),
      deliveryChoice: chosenDelivery,
    };
    galleryEntries.push(entry);
    saveGalleryEntry(entry);
    letter.status = "submitted";
    saveLetter(letter);
    savePocketSlot(p.id, pocketSlot, null, false);
    savePlayer(p);
    socket.emit("player:update", p);
    io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
    const gallerySlot = sortedGalleryEntries(now).findIndex((e) => e.id === entry.id);
    socket.emit("gallery:submitted", {
      entryId: entry.id,
      slot: gallerySlot,
      rating: entry.rating,
      expiresAt: entry.expiresAt,
      deliveryChoice: entry.deliveryChoice,
      crystals: p.crystals,
    });
    emitGalleryUpdate();
  });

  socket.on("gallery:contribute", ({ entryId, amount }: { entryId?: string; amount?: number }) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.stationId !== GALLERY_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the Art Gallery to contribute crystals to a postcard");
    }
    expireGalleryEntries();
    const entry = galleryEntries.find((e) => e.id === entryId && e.status === "displayed");
    if (!entry) return socket.emit("error:msg", "That postcard is no longer on display");
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt === 0 || Math.abs(amt) > 1000) {
      return socket.emit("error:msg", "Invalid crystal contribution");
    }
    const cost = Math.abs(amt);
    if (p.crystals < cost) {
      return socket.emit("error:msg", `Not enough crystals (need ${cost})`);
    }
    p.crystals -= cost;
    entry.rating += amt; // positive upvotes raise rating, negative downvotes lower it
    saveGalleryEntry(entry);
    savePlayer(p);
    socket.emit("player:update", p);
    const gallerySlot = sortedGalleryEntries().findIndex((e) => e.id === entry.id);
    socket.emit("gallery:contributed", {
      entryId: entry.id,
      amount: amt,
      rating: entry.rating,
      slot: gallerySlot,
      crystals: p.crystals,
    });
    emitGalleryUpdate();
  });

  socket.on("letter:send", ({ toStationId, imageData, toRandom, stampId, reusedLetterId }: { toStationId?: number; imageData: string; toRandom?: boolean; stampId?: string; reusedLetterId?: string }) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.aboard) return socket.emit("error:msg", "You're on the train - wait until you arrive to send postcards");
    if (!imageData || typeof imageData !== "string" || imageData.length < 50) {
      return socket.emit("error:msg", "Draw a postcard first");
    }
    const stamp = typeof stampId === "string" ? stampById.get(stampId) : undefined;
    if (!stamp) return socket.emit("error:msg", "Affix a postage stamp before sending your postcard");
    const have = p.stamps[stamp.id] || 0;
    if (have < 1) return socket.emit("error:msg", "You don't have that stamp in your inventory");
    let targetId = toStationId;
    if (toRandom || targetId === undefined || targetId === null) {
      const candidates = stations.filter((s) => s.status === "gm" || s.status === "active");
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      targetId = pick?.id ?? 0;
    }
    const resolvedTargetId = Number(targetId);
    let targetStation: Station | null = null;
    if (resolvedTargetId !== POST_OFFICE_ID) {
      const target = stationById(resolvedTargetId);
      if (!target || (target.status !== "gm" && target.status !== "active" && target.status !== "building")) {
        return socket.emit("error:msg", "Destination station not available");
      }
      targetStation = target;
    }
    const targetLocationId = resolvedTargetId === POST_OFFICE_ID ? POST_OFFICE_ID : targetStation!.id;
    // If this postcard was loaded from the pocket, resolve it before consuming
    // the newly affixed stamp, and enforce the 64-stamp / 64-cancellation limit.
    let reusedLetter: Letter | null = null;
    let reusedSlot = -1;
    if (typeof reusedLetterId === "string" && reusedLetterId) {
      const pocket = pocketCardsFor(p.id);
      const slotIdx = pocket.findIndex((c) => c && c.letterId === reusedLetterId);
      if (slotIdx >= 0) {
        const oldLetter = letters.find((l) => l.id === reusedLetterId);
        if (oldLetter && oldLetter.status === "pocketed") {
          reusedLetter = oldLetter;
          reusedSlot = slotIdx;
        }
      }
    }
    const oldStamps = reusedLetter ? letterStampsOf(reusedLetter) : [];
    const oldCancels = reusedLetter ? ensureLetterCancels(reusedLetter) : [];
    if (
      reusedLetter &&
      (oldStamps.length >= MAX_POSTCARD_STAMPS || oldCancels.length >= MAX_POSTCARD_CANCELS)
    ) {
      return socket.emit(
        "error:msg",
        "This postcard is damaged and unfit to send through the mail."
      );
    }
    if (!reusedLetter) {
      if (p.postcards < 1) return socket.emit("error:msg", "You are out of postcards!");
      p.postcards -= 1;
    }
    // Sending a postcard costs no crystals - the affixed stamp is consumed instead.
    p.stamps[stamp.id] = have - 1;
    setStampCount(p.id, stamp.id, have - 1);
    // Reused pocket postcards keep all previous stamps and cancellation marks;
    // the new stamp and a new random cancellation mark are added atop the stacks.
    const letter: Letter = {
      id: randomUUID(),
      from: p.id,
      fromName: p.name,
      fromStationId: person.stationId,
      toStationId: targetLocationId,
      imageData,
      stampId: stamp.id,
      stamps: [...oldStamps, stamp.id],
      cancels: [...oldCancels.map((c) => ({ ...c })), freshCancelLayer()],
      affixedStampId: null,
      gradeRating: reusedLetter ? reusedLetter.gradeRating ?? null : null,
      gradedAt: reusedLetter ? reusedLetter.gradedAt ?? null : null,
      createdAt: gameNow(),
      deliveredAt: null,
      poBoxOwner: targetLocationId === POST_OFFICE_ID ? p.id : null,
      status: "waiting",
    };
    letters.push(letter);
    saveLetter(letter);
    if (reusedLetter && reusedSlot >= 0) {
      reusedLetter.status = "reused";
      saveLetter(reusedLetter);
      savePocketSlot(p.id, reusedSlot, null, false);
      io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
    }
    savePlayer(p);
    socket.emit("player:update", p);
    socket.emit("letter:sent", {
      letterId: letter.id,
      fromStationId: letter.fromStationId,
      toStationId: targetLocationId,
    });
    broadcastMail();
    // notify station owner if online
    if (targetStation?.owner && targetStation.owner !== "GM") {
      io.to(playerRoom(targetStation.owner)).emit("letter:incoming", { letterId: letter.id, fromName: p.name, toStationId: targetStation.id });
    }
    io.emit("mail:count", { count: letters.filter((l) => l.status === "in_transit").length });
  });

  socket.on("player:travel", ({ toStationId }: { toStationId: number }) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.aboard) return socket.emit("error:msg", "You're already aboard the train");
    if (person.ridingTo != null) return socket.emit("error:msg", "You're already waiting for a train");
    const dest = placeById(Number(toStationId));
    if (!dest) return socket.emit("error:msg", "Station not found");
    if (dest.id === person.stationId) return socket.emit("error:msg", "You're already there");
    if (p.tickets < 1) {
      return socket.emit("error:msg", "You need 1 ticket to travel (exchange 50 RP for a ticket)");
    }
    p.tickets -= 1;
    person.ridingTo = dest.id;
    persistPerson(person);
    socket.emit("player:update", p);
    io.emit("people:update", peopleList());
    const hereName = placeName(person.stationId);
    socket.emit("travel:update", {
      message: `Ticket used! Wait at ${hereName} for the train to ${dest.name}.`,
    });
  });

  socket.on("letter:open", ({ letterId }: { letterId: string }) => {
    const p = socketPlayer(socket);
    expireMailboxes();
    const l = letters.find((x) => x.id === letterId);
    if (!l) return socket.emit("error:msg", "Postcard not found");
    const accessError = mailActionAccessError(l, p, people.get(p.id));
    if (accessError) return socket.emit("error:msg", accessError);
    if (l.status === "delivered") {
      l.status = "opened";
      saveLetter(l);
      if (l.toStationId === POST_OFFICE_ID) {
        const owner = poBoxOwnerOf(l);
        if (owner) notifyPoBox(owner);
      } else {
        notifyStationInbox(l.toStationId);
      }
    }
    socket.emit("letter:content", l);
  });

  socket.on("letter:recycle", ({ letterId }: { letterId: string }) => {
    const p = socketPlayer(socket);
    expireMailboxes();
    const l = letters.find((x) => x.id === letterId);
    if (!l) return socket.emit("error:msg", "Postcard not found");
    const accessError = mailActionAccessError(l, p, people.get(p.id));
    if (accessError) return socket.emit("error:msg", accessError);
    const wasTrashed = l.status === "trashed";
    const destinationId = l.toStationId;
    const owner = poBoxOwnerOf(l);
    l.status = "recycled";
    saveLetter(l);
    p.rp += 10; // recycle yields RP
    savePlayer(p);
    socket.emit("player:update", p);
    socket.emit("letter:recycled", { letterId, rp: p.rp });
    if (wasTrashed) notifyTrash(letterId);
    else if (destinationId === POST_OFFICE_ID) {
      if (owner) notifyPoBox(owner);
    } else notifyStationInbox(destinationId);
  });

  socket.on("letter:pocket", ({ letterId }: { letterId: string }) => {
    const p = socketPlayer(socket);
    expireMailboxes();
    const l = letters.find((x) => x.id === letterId);
    if (!l) return socket.emit("error:msg", "Postcard not found");
    const accessError = mailActionAccessError(l, p, people.get(p.id));
    if (accessError) return socket.emit("error:msg", accessError);
    if (l.status !== "delivered" && l.status !== "opened" && l.status !== "trashed") {
      return socket.emit("error:msg", "Only delivered postcards can be pocketed");
    }
    const wasTrashed = l.status === "trashed";
    const destinationId = l.toStationId;
    const owner = poBoxOwnerOf(l);
    const pocket = pocketCardsFor(p.id);
    const freeSlot = pocket.findIndex((x) => !x);
    if (freeSlot < 0) {
      return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} postcards)`);
    }
    l.status = "pocketed";
    saveLetter(l);
    savePocketSlot(p.id, freeSlot, l.id, true);
    socket.emit("letter:pocketed", { letterId: l.id, slot: freeSlot });
    io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
    if (wasTrashed) notifyTrash(l.id);
    else if (destinationId === POST_OFFICE_ID) {
      if (owner) notifyPoBox(owner);
    } else notifyStationInbox(destinationId);
  });

  socket.on("pocket:edit", ({ slot, eraseGrade }: { slot?: number; eraseGrade?: boolean } = {}) => {
    const p = socketPlayer(socket);
    const slotIdx = Number(slot);
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a postcard from your pocket");
    }
    const pocket = pocketCardsFor(p.id);
    const card = pocket[slotIdx];
    if (!card) return socket.emit("error:msg", "That pocket slot is empty");
    const letter = letters.find((l) => l.id === card.letterId);
    if (!letter || letter.status !== "pocketed") {
      return socket.emit("error:msg", "Postcard not found in your pocket");
    }
    if (letter.gradeRating != null && eraseGrade) {
      letter.gradeRating = null;
      letter.gradedAt = null;
      saveLetter(letter);
      io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
    }
    // Keep the card in the pocket while it is open in the editor. It is only
    // removed (marked reused) when the player actually sends it.
    const stamps = letterStampsOf(letter);
    const cancels = stamps.length > 0 ? ensureLetterCancels(letter) : letterCancelsOf(letter);
    socket.emit("pocket:editing", {
      slot: slotIdx,
      letterId: letter.id,
      from: letter.from,
      fromName: letter.fromName,
      imageData: letter.imageData,
      toStationId: letter.toStationId,
      stampId: stamps.length > 0 ? stamps[stamps.length - 1] : null,
      stamps,
      cancels: cancels.map((c) => ({ ...c })),
      affixedStampId: letter.affixedStampId ?? null,
      gradeRating: letter.gradeRating ?? null,
      gradedAt: letter.gradedAt ?? null,
    });
  });

  socket.on("postcard:pocket", ({ imageData, reusedLetterId, toStationId, affixedStampId }: { imageData?: string; reusedLetterId?: string; toStationId?: number; affixedStampId?: string | null }) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (!imageData || typeof imageData !== "string" || imageData.length < 50) {
      return socket.emit("error:msg", "Draw a postcard first");
    }
    const requestedDest = Number(toStationId);
    const dest = Number.isInteger(requestedDest) ? placeById(requestedDest) : undefined;
    const fallbackDest = stations.find((s) => s.status === "gm" || s.status === "active") || stations[0];
    const affixed =
      typeof affixedStampId === "string" &&
      stampById.has(affixedStampId) &&
      (p.stamps[affixedStampId] || 0) > 0
        ? affixedStampId
        : null;
    let letter: Letter | null = null;
    let slotIdx = -1;
    let reused = false;
    if (typeof reusedLetterId === "string" && reusedLetterId) {
      const pocket = pocketCardsFor(p.id);
      slotIdx = pocket.findIndex((c) => c && c.letterId === reusedLetterId);
      if (slotIdx < 0) return socket.emit("error:msg", "Postcard not found in your pocket");
      const existing = letters.find((l) => l.id === reusedLetterId);
      if (!existing || existing.status !== "pocketed") {
        return socket.emit("error:msg", "Postcard not found in your pocket");
      }
      letter = existing;
      reused = true;
    } else {
      if (p.postcards < 1) return socket.emit("error:msg", "You are out of postcards!");
      const pocket = pocketCardsFor(p.id);
      slotIdx = pocket.findIndex((c) => !c);
      if (slotIdx < 0) return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} postcards)`);
      p.postcards -= 1;
      savePlayer(p);
      letter = {
        id: randomUUID(),
        from: p.id,
        fromName: p.name,
        fromStationId: person.stationId,
        toStationId: dest ? dest.id : fallbackDest ? fallbackDest.id : 0,
        imageData,
        stampId: null,
        stamps: [],
        cancels: [],
        affixedStampId: affixed,
        gradeRating: null,
        gradedAt: null,
        createdAt: gameNow(),
        deliveredAt: null,
        poBoxOwner:
          (dest ? dest.id : fallbackDest ? fallbackDest.id : 0) === POST_OFFICE_ID ? p.id : null,
        status: "pocketed",
      };
      letters.push(letter);
      saveLetter(letter);
      savePocketSlot(p.id, slotIdx, letter.id, true);
    }
    if (reused && letter) {
      letter.imageData = imageData;
      if (dest) {
        letter.toStationId = dest.id;
        letter.poBoxOwner = dest.id === POST_OFFICE_ID ? p.id : null;
      }
      letter.affixedStampId = affixed;
      saveLetter(letter);
    }
    if (!reused) socket.emit("player:update", p);
    io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
    if (letter) {
      socket.emit("postcard:pocketed", {
        letterId: letter.id,
        slot: slotIdx,
        updated: reused,
        postcards: p.postcards,
      });
    }
  });

  socket.on("postcard:buy", ({ quantity }: { quantity?: number }) => {
    const p = socketPlayer(socket);
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || !POSTCARD_BUNDLE_COSTS[qty]) {
      return socket.emit("error:msg", "Invalid postcard bundle");
    }
    const cost = POSTCARD_BUNDLE_COSTS[qty];
    if (p.rp < cost) {
      return socket.emit("error:msg", `Need ${cost} RP to buy ${qty} postcard${qty === 1 ? "" : "s"}`);
    }
    p.rp -= cost;
    p.postcards += qty;
    savePlayer(p);
    socket.emit("player:update", p);
    socket.emit("postcard:bought", { quantity: qty, cost, rp: p.rp, postcards: p.postcards });
  });

  socket.on("pocket:lift-stamp", ({ slot, letterId }: { slot?: number; letterId?: string }) => {
    const p = socketPlayer(socket);
    const pocket = pocketCardsFor(p.id);
    let card: PocketCard | null | undefined = null;
    let slotIdx = -1;
    if (typeof letterId === "string" && letterId) {
      slotIdx = pocket.findIndex((c) => c && c.letterId === letterId);
      if (slotIdx >= 0) card = pocket[slotIdx];
    } else {
      const idx = Number(slot);
      if (!Number.isInteger(idx) || idx < 0 || idx >= POCKET_SLOTS) {
        return socket.emit("error:msg", "Choose a postcard from your pocket");
      }
      slotIdx = idx;
      card = pocket[idx];
    }
    if (!card) return socket.emit("error:msg", "That pocket slot is empty");
    const letter = letters.find((l) => l.id === card.letterId);
    if (!letter || letter.status !== "pocketed") {
      return socket.emit("error:msg", "Postcard not found in your pocket");
    }
    const lifted = liftStampFromLetter(p, letter);
    if ("error" in lifted) return socket.emit("error:msg", lifted.error);
    io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
    socket.emit("player:update", p);
    socket.emit("pocket:stamp-lifted", {
      slot: slotIdx,
      letterId: letter.id,
      stampName: lifted.stampName,
      cancelledStamp: lifted.collectible,
      stampsLeft: lifted.stampsLeft,
      stamps: letterStampsOf(letter),
      cancels: letter.cancels.map((c) => ({ ...c })),
      rp: p.rp,
    });
  });

  socket.on("pocket:recycle", ({ slot }: { slot?: number }) => {
    const p = socketPlayer(socket);
    const slotIdx = Number(slot);
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a postcard from your pocket");
    }
    const pocket = pocketCardsFor(p.id);
    const card = pocket[slotIdx];
    if (!card) return socket.emit("error:msg", "That pocket slot is empty");
    const letter = letters.find((l) => l.id === card.letterId);
    if (!letter || letter.status !== "pocketed") {
      return socket.emit("error:msg", "Postcard not found in your pocket");
    }
    letter.status = "recycled";
    saveLetter(letter);
    savePocketSlot(p.id, slotIdx, null, false);
    p.rp += 10;
    savePlayer(p);
    socket.emit("player:update", p);
    io.to(playerRoom(p.id)).emit("pocket:update", pocketCardsFor(p.id));
    socket.emit("pocket:recycled", { slot: slotIdx, rp: p.rp });
  });

  socket.on("station:put-out-fire", ({ stationId }: { stationId?: number } = {}) => {
    const p = socketPlayer(socket);
    const s = stationById(Number(stationId));
    if (!s) return socket.emit("error:msg", "Station not found");
    const person = people.get(p.id);
    if (!person || person.aboard || person.stationId !== s.id) {
      return socket.emit("error:msg", "You must be at this station to put out the fire");
    }
    if (s.owner !== p.id) {
      return socket.emit("error:msg", "Only the station owner can put out the fire");
    }
    if (!s.burning) return socket.emit("error:msg", "This station is not on fire");
    const now = gameNow();
    if (now - s.lastOwnerVisitAt >= STATION_EXPLODE_AFTER_MS) {
      explodeStation(s, now);
      return;
    }
    s.burning = false;
    s.lastOwnerVisitAt = now;
    saveStation(s);
    io.emit("station:update", s);
    socket.emit("station:fire-out", { stationId: s.id });
  });

  socket.on("station:collect", ({ stationId }: { stationId: number }) => {
    const p = socketPlayer(socket);
    const sid = Number(stationId);
    const station = stationById(sid);
    if (!station) return socket.emit("error:msg", "Station not found");
    if (!canUseMailbox(sid, p.id)) return socket.emit("error:msg", "Not your mailbox");
    if (!playerAtLocation(p.id, sid)) {
      return socket.emit("error:msg", "You must be at that station to check its mailbox");
    }
    expireMailboxes();
    socket.emit("station:inbox", { stationId: sid, letters: inboxForStation(sid) });
  });

  socket.on("pobox:collect", () => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.aboard || person.stationId !== POST_OFFICE_ID) {
      return socket.emit("error:msg", "You must be at the Post Office to check your PO Box");
    }
    expireMailboxes();
    socket.emit("pobox:inbox", { letters: inboxForPoBox(p.id) });
  });

  socket.on("trash:collect", () => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (!canUsePublicTrashBin(person)) {
      return socket.emit("error:msg", "You must be at a station or the Post Office to use the public trash bin");
    }
    expireMailboxes();
    socket.emit("trash:inbox", { letters: trashLetters() });
  });

  socket.on("rp:exchange", () => {
    const p = socketPlayer(socket);
    if (p.rp < RP_PER_TICKET) return socket.emit("error:msg", `Need ${RP_PER_TICKET} RP for 1 ticket`);
    p.rp -= RP_PER_TICKET;
    p.tickets += 1;
    savePlayer(p);
    socket.emit("player:update", p);
    socket.emit("rp:exchanged", { rp: p.rp, tickets: p.tickets });
  });

  socket.on("minigame:reward", ({ rpEarned }: { rpEarned: number }) => {
    const p = socketPlayer(socket);
    const amount = Math.max(0, Math.min(50, Math.floor(Number(rpEarned) || 0)));
    p.rp += amount;
    savePlayer(p);
    socket.emit("player:update", p);
  });

  socket.on("minigame:crystal-reward", () => {
    const p = socketPlayer(socket);
    p.crystals += 1;
    savePlayer(p);
    socket.emit("player:update", p);
    socket.emit("minigame:crystal-rewarded", { crystals: p.crystals });
  });

  socket.on("minigame:shift-complete", () => {
    const p = socketPlayer(socket);
    p.crystals += 1;
    savePlayer(p);
    socket.emit("player:update", p);
    socket.emit("minigame:shift-complete", { crystals: p.crystals });
  });

  socket.on("disconnect", () => {
    const pid = socket.data.playerId as string | undefined;
    if (!pid) return;
    const set = socketsByPlayer.get(pid);
    if (set) {
      set.delete(socket.id);
      if (set.size > 0) return;
      socketsByPlayer.delete(pid);
      flushPlaySession(pid);
    }
    const person = people.get(pid);
    if (person) persistPerson(person);
    if (people.delete(pid)) io.emit("people:update", peopleList());
    const p = players.get(pid);
    if (p) savePlayer(p);
  });
});

function stationOwnedBy(stationId: number, playerId: string): boolean {
  const s = stationById(stationId);
  return !!s && s.owner === playerId;
}

// A station's mailbox can be used by its owner, and by anyone for GM stations.
function canUseMailbox(stationId: number, playerId: string): boolean {
  const s = stationById(stationId);
  return !!s && (s.owner === playerId || s.owner === "GM");
}

// --- Automatic database backups ---------------------------------------------
let lastDbBackupAt = 0;
{
  const row = getWorldStmt.get("last_db_backup_at") as { value: string } | null;
  const saved = Number(row?.value);
  if (Number.isFinite(saved) && saved > 0) {
    lastDbBackupAt = Math.min(saved, Date.now());
  }
}
let dbBackupClient: S3Client | null = null;
let dbBackupTimer: ReturnType<typeof setTimeout> | null = null;
let dbBackupRunning = false;

function getDbBackupClient(): S3Client | null {
  if (!B2_BACKUP_KEY_ID || !B2_BACKUP_APPLICATION_KEY) return null;
  if (!dbBackupClient) {
    dbBackupClient = new S3Client({
      accessKeyId: B2_BACKUP_KEY_ID,
      secretAccessKey: B2_BACKUP_APPLICATION_KEY,
      bucket: B2_BACKUP_BUCKET,
      region: B2_BACKUP_REGION,
      endpoint: B2_BACKUP_ENDPOINT,
    });
  }
  return dbBackupClient;
}

function nextDbBackupKey(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${B2_BACKUP_PREFIX}/crystal-express-${stamp}.sqlite`;
}

async function backupDatabaseToB2(reason = "scheduled"): Promise<boolean> {
  const client = getDbBackupClient();
  if (!client) {
    console.error("[db-backup] Backblaze B2 credentials are not configured");
    return false;
  }
  const backupDir = mkdtempSync(join(tmpdir(), "cepp-db-backup-"));
  const backupPath = join(backupDir, "crystal-express.sqlite");
  try {
    db.query("VACUUM INTO ?").run(backupPath);
    const size = statSync(backupPath).size;
    if (!size) throw new Error("Backup file is empty");
    const key = nextDbBackupKey();
    const payload = readFileSync(backupPath);
    const uploaded = await client.write(key, payload, {
      type: "application/vnd.sqlite3",
    });
    if (uploaded !== payload.length) {
      throw new Error(`Uploaded ${uploaded} bytes, expected ${payload.length}`);
    }
    console.log(`[db-backup] uploaded ${key} (${payload.length} bytes) to B2 bucket ${B2_BACKUP_BUCKET}`);
    return true;
  } catch (err) {
    console.error(
      `[db-backup] ${reason} backup failed:`,
      err instanceof Error ? err.message : err
    );
    return false;
  } finally {
    rmSync(backupDir, { recursive: true, force: true });
  }
}

async function runScheduledDbBackup(): Promise<void> {
  if (dbBackupRunning) return;
  dbBackupRunning = true;
  let ok = false;
  try {
    ok = await backupDatabaseToB2("scheduled");
  } finally {
    dbBackupRunning = false;
  }
  if (ok) {
    lastDbBackupAt = Date.now();
    try {
      setWorldStmt.run("last_db_backup_at", String(lastDbBackupAt));
    } catch (err) {
      console.error(
        "[db-backup] failed to persist last_db_backup_at:",
        err instanceof Error ? err.message : err
      );
    }
    scheduleDbBackup();
  } else {
    scheduleDbBackup(DB_BACKUP_RETRY_MS);
  }
}

function scheduleDbBackup(delayOverrideMs?: number): void {
  if (dbBackupTimer) clearTimeout(dbBackupTimer);
  let delay = delayOverrideMs;
  if (delay == null) {
    delay = lastDbBackupAt
      ? Math.max(1_000, lastDbBackupAt + DB_BACKUP_INTERVAL_MS - Date.now())
      : DB_BACKUP_STARTUP_DELAY_MS;
  }
  dbBackupTimer = setTimeout(() => {
    dbBackupTimer = null;
    void runScheduledDbBackup();
  }, delay);
}

// Persist the train position periodically (precious world state).
setInterval(saveTrainT, 1000);
setInterval(() => flushActivePlaytime(), 60_000);
scheduleDbBackup();

// Finalize gallery postcards whose 7-day grading run has ended, and mail
// bulletin-board postcards whose 3-day display period has ended.
setInterval(() => {
  expireGalleryEntries();
  expireClubhousePosts();
  expireMailboxes();
}, 30_000);

// Broadcast train position at ~15fps
setInterval(() => {
  io.emit("train:tick", {
    t: train.t,
    stoppedAtStationId: train.stoppedAtStationId,
    stopUntil: train.stopUntil,
    carrying: letters.filter((l) => l.status === "in_transit").length,
  });
}, 66);

expireGalleryEntries();
expireClubhousePosts();
expireMailboxes();
updateStationFires();
setInterval(() => {
  void pollPendingBtcpayInvoices();
}, BTCPAY_POLL_MS);
httpServer.listen(PORT, () => {
  console.log(`Crystal Express: Postcard Pals running on http://localhost:${PORT}`);
  void pollPendingBtcpayInvoices();
});
