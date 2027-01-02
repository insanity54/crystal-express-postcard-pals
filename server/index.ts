import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Server, type Socket } from "socket.io";
import { readFileSync, existsSync, statSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { tmpdir } from "node:os";
import { S3Client } from "bun";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { execFileSync } from "node:child_process";
import { inflateSync } from "node:zlib";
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

type StampDef = { id: string; name: string; rarity: string; art: string; playerMade?: boolean };
type RarityDef = { id: string; name: string; weight: number; color: string; stars?: string[] };
type PackDef = { id: string; name: string; stamps: number; costCrystals: number; description?: string };
type PostageCatalog = {
  rarities: RarityDef[];
  stamps: StampDef[];
  packs: PackDef[];
  gweirdoDiscontinuedAt: number;
  playerDesignDropWeight: number;
};
const GWEIRDO_DISCONTINUED_AT = Date.parse("2027-06-01T00:00:00Z");
const PLAYER_DESIGN_DROP_WEIGHT = 1.3;
const STARTER_CASSETTE_ID = "cassette-001";
const CMC_ITEM_PRICE_STAMPS = 1;
const CMC_MAX_ITEMS = 5;
const CATALOG_RECYCLE_RP = 5;
const MAX_MAILORDER_FORM_ROWS = CMC_MAX_ITEMS;
const POSTCARD_PAPERS = ["alpha", "dummy", "biz"] as const;
type BuiltinPostcardPaper = (typeof POSTCARD_PAPERS)[number];
type PostcardPaper = string;
const PRINTING_SHOP_ID = -5;
const PAPER_STYLE_ALPHA = "alpha";
const PAPER_STYLE_DUMMY = "dummy";
const PAPER_STYLE_BIZ = "biz";
const CUSTOM_PAPER_PREFIX = "custom:";
const PAPER_SHEET_RP_COST = 5;
const PAPER_STACK_MAX = 64;
const CARDSTOCK_SHEETS_PER_POSTCARD = 4;
const PAPER_RECYCLE_RP_PER_SHEET = 1;
const BLANK_POSTCARD_PRICE_RP = 12;
const CUSTOM_PAPER_PRICE_RP = 25;
const PRINT_BATCH_POSTCARDS = 8;
const PRINT_BATCH_RP_COST = 25;
const BLANK_POSTCARD_BUNDLE_MAX = 9999;
const KIOSK_PRICE_MAX_RP = 1000000;
const BOOK_RECYCLE_RP = 10;
const ID_VOICE_IDS = [1, 2, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16] as const;
const ID_VOICE_ID_SET = new Set<number>(ID_VOICE_IDS);
function normalizeVoiceId(value: unknown): number {
  const n = Number(value);
  return ID_VOICE_ID_SET.has(n) ? n : 1;
}
const BUILTIN_PAPER_STYLES: Record<string, { id: string; name: string; art: string; postage: string; priceRp: number | null }> = {
  alpha: {
    id: "alpha",
    name: "Alpha",
    art: "/assets/postcard-alpha-art-side.png",
    postage: "/assets/postcard-alpha-postage-side.png",
    priceRp: BLANK_POSTCARD_PRICE_RP,
  },
  dummy: {
    id: "dummy",
    name: "Dummy",
    art: "/assets/postcard-dummy-art-side.png",
    postage: "/assets/postcard-dummy-postage-side.png",
    priceRp: BLANK_POSTCARD_PRICE_RP,
  },
  biz: {
    id: "biz",
    name: "Biz",
    art: "/assets/postcard-biz-art-side.png",
    postage: "/assets/postcard-biz-postage-side.png",
    priceRp: null,
  },
};
const CUSTOM_PAPER_BASE_ART = "/assets/postcard-custom-blank-art-side.png";
const CUSTOM_PAPER_POSTAGE = "/assets/postcard-custom-blank-postage-side.png";
const CASSETTE_SEEDS: Array<{
  id: string;
  name: string;
  art: string;
  tracks: Array<{ title: string; src: string; credits: string }>;
  validPeriod?: { type: "annual"; start: string; end: string };
}> = [
  {
    id: "cassette-001",
    name: "Crystal Express Mix",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "There's No Rush",
        src: "/assets/music/opll_theres_no_rush_clean.mp3",
        credits: "Mega Pixel Music Lab - https://opengameart.org/content/theres-no-rush",
      },
      {
        title: "Bubble Gum Groovin' (Looping)",
        src: "/assets/music/bubble_gum_groovin_looping.mp3",
        credits: "Eric Matyas - https://opengameart.org/content/bubble-gum-groovin-looping",
      },
      {
        title: "Jungle Groove Grove",
        src: "/assets/music/jungle_groove_grove.mp3",
        credits: "Christovix - https://opengameart.org/content/jungle-groove-grove",
      },
    ],
  },
  {
    id: "aext7",
    name: "AEXT7 Cassette Tape",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "Lil Davy Jones Loop",
        src: "/assets/music/lil-davy-jones-loop.mp3",
        credits: "jackie-makes-noiz - CC0 - https://freesound.org/people/jackie-makes-noiz/sounds/545745/",
      },
      {
        title: "First Light Particles",
        src: "/assets/music/first-light-particles.mp3",
        credits: "Yoiyami - CC0 - https://opengameart.org/content/first-light-particles-cc0-atmospheric-pianoambient-track",
      },
    ],
  },
  {
    id: "holizna",
    name: "Holizna Cassette Tape",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "Level 1",
        src: "/assets/music/holizna-cc0-level1.mp3",
        credits: "Holizna CC0 - https://freemusicarchive.org/music/holiznacc0/chiptunes",
      },
      {
        title: "NPC Theme",
        src: "/assets/music/holizna-cc0-npc-theme.mp3",
        credits: "Holizna CC0 - https://freemusicarchive.org/music/holiznacc0/chiptunes",
      },
      {
        title: "Level 2",
        src: "/assets/music/holizna-cc0-level-2.mp3",
        credits: "Holizna CC0 - https://freemusicarchive.org/music/holiznacc0/chiptunes",
      },
    ],
  },
  {
    id: "cinema",
    name: "Cinema Cassette Tape",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "Video Game Blockbuster",
        src: "/assets/music/rafael-krux-video-game-blockbuster.mp3",
        credits: "Rafael Krux - CC0 - FreePD - https://web.archive.org/web/20250212162128/https://freepd.com/epic.php",
      },
    ],
  },
  {
    id: "blue-lava",
    name: "Blue Lava",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "Firefly Stream Loop 1",
        src: "/assets/music/blue-lava-firefly-stream-loop1.mp3",
        credits: "Blue Lava - https://blue-lava.itch.io/melodic-autumn-free-music-pack",
      },
      {
        title: "Autumn Valley",
        src: "/assets/music/autumn-valley.mp3",
        credits: "Blue Lava - https://blue-lava.itch.io/melodic-autumn-free-music-pack",
      },
    ],
  },
  {
    id: "all-good-things",
    name: "All Good Things Cassette Tape",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "Jamuary 2024 17",
        src: "/assets/music/chris-grimmett-jamuary2024-17.mp3",
        credits: "Chris Grimmett - CC0 - https://grimtech.net/music/",
      },
    ],
  },
  {
    id: "dance",
    name: "Dance Cassette Tape",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "Heavenly 02",
        src: "/assets/music/heavenly-02.mp3",
        credits: "Chris Grimmett - CC0 - https://grimtech.net/music/",
      },
      {
        title: "Poupi's Incredible Adventures: Disco Cat",
        src: "/assets/music/soundza-poupis-incredible-adventures-disco-cat.mp3",
        credits: "Loyalty Freak Music - CC0 - https://opengameart.org/content/poupis-incredible-adventures-full-album",
      },
    ],
  },
  {
    id: "x-mas",
    name: "X-Mas Cassette Tape",
    art: "/assets/casette.png",
    validPeriod: { type: "annual", start: "fourth_friday_november", end: "jan_6" },
    tracks: [
      {
        title: "Crimmus 04",
        src: "/assets/music/chris-grimmett-crimmus-04.mp3",
        credits: "Chris Grimmett - CC0 - https://grimtech.net/music/",
      },
    ],
  },
  {
    id: "chillinest",
    name: "Chillinest Cassette Tape",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "Buy Something! Shop Theme",
        src: "/assets/music/soundza-buy-something-shop-theme.mp3",
        credits: "CC0",
      },
      {
        title: "Meadow Thoughts",
        src: "/assets/music/meadow-thoughts.mp3",
        credits: "Écrivain - CC0 - https://opengameart.org/users/%C3%A9crivain",
      },
    ],
  },
  {
    id: "boxx",
    name: "Boxx Cassette Tape",
    art: "/assets/casette.png",
    tracks: [
      {
        title: "5 Chiptunes (Action) - Level 1",
        src: "/assets/music/lib-level-one.mp3",
        credits: "SubspaceAudio (Juhani Junkala) - CC0 - https://opengameart.org/content/5-chiptunes-action",
      },
    ],
  },
];
const POSTAGE: PostageCatalog = {
  ...JSON.parse(readFileSync(POSTAGE_FILE, "utf8")),
  gweirdoDiscontinuedAt: GWEIRDO_DISCONTINUED_AT,
  playerDesignDropWeight: PLAYER_DESIGN_DROP_WEIGHT,
};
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

function isStampDropEligible(stamp: StampDef, now = gameNow()): boolean {
  return !!stamp.playerMade || now < GWEIRDO_DISCONTINUED_AT;
}

function stampDropWeight(stamp: StampDef): number {
  return stamp.playerMade ? PLAYER_DESIGN_DROP_WEIGHT : 1;
}

function weightedStampPick(list: StampDef[]): StampDef | null {
  if (list.length === 0) return null;
  const total = list.reduce((sum, stamp) => sum + stampDropWeight(stamp), 0);
  if (total <= 0) return list[Math.floor(Math.random() * list.length)];
  let roll = Math.random() * total;
  for (const stamp of list) {
    roll -= stampDropWeight(stamp);
    if (roll <= 0) return stamp;
  }
  return list[list.length - 1];
}

function randomCommonStamp(now = gameNow()): StampDef | null {
  const common = (
    stampsByRarity.get("common") || POSTAGE.stamps.filter((s) => s.rarity === "common")
  ).filter((stamp) => isStampDropEligible(stamp, now));
  if (common.length > 0) return weightedStampPick(common);
  if (now >= GWEIRDO_DISCONTINUED_AT) {
    const eligible = POSTAGE.stamps.filter((stamp) => isStampDropEligible(stamp, now));
    return weightedStampPick(eligible);
  }
  return null;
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
const PUBLIC_MAIL_BUILDING_IDS = new Set<number>([GALLERY_ID, ID_OFFICE_ID, CLUBHOUSE_ID, PRINTING_SHOP_ID]);
function isPublicMailBuilding(id: number): boolean {
  return PUBLIC_MAIL_BUILDING_IDS.has(id);
}
const GALLERY_SLOTS = 99;
const GALLERY_SUBMIT_COST = 5;
const GALLERY_PEDESTAL_MS = 7 * 24 * 60 * 60 * 1000; // 7 day grading period
const MAILBOX_HOLD_MS = 3.5 * DAY_MS; // delivered mail moves to public trash after 3.5 days
const CLUBHOUSE_POST_MS = 3 * 24 * 60 * 60 * 1000; // bulletin board post lasts 3 days
const CLUBHOUSE_POST_RP_COST = 1000;
const CLUBHOUSE_POST_TICKET_COST = 1;
const POCKET_SLOTS = 16;
const MAX_POSTCARD_STAMPS = 64;
const MAX_POSTCARD_CANCELS = 64;
const STAMP_LIFT_COST_RP = 1;
const NAME_CHANGE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // one name change per 7 days
const MAX_POSTAGE_DESIGNS = 999;
const DESIGN_SALE_BASE_PAYOUT = 5;
const DESIGN_SALE_MAX_PAYOUT = 20;
const DESIGN_SALE_MAX_RATING = 200;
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
const PAYPAL_API_BASE = (
  process.env.PAYPAL_API_BASE ||
  (process.env.PAYPAL_ENV === "sandbox" || process.env.PAYPAL_MODE === "sandbox"
    ? "https://api-m.sandbox.paypal.com"
    : "https://api-m.paypal.com")
).replace(/\/+$/, "");
const PAYPAL_CLIENT_ID = (process.env.PAYPAL_CLIENT_ID || "").trim();
const PAYPAL_CLIENT_SECRET = (process.env.PAYPAL_CLIENT_SECRET || "").trim();
const PAYPAL_POLL_MS = Math.max(5_000, Number(process.env.PAYPAL_POLL_MS || 60_000) || 60_000);
const PAYPAL_ORDER_TTL_MS = 3 * 60 * 60 * 1000;
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.APP_URL || "").replace(/\/+$/, "");
const BUNNY_PULL_ZONE_ID = Math.max(0, Number(process.env.BUNNY_PULL_ZONE_ID || 7277765) || 0);
const BUNNY_API_KEY = (process.env.BUNNY_API_KEY || "").trim();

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
const BITCOIN_DISCOUNT_PERCENT = 15;
function bitcoinDiscountedAmount(amount: string): string {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return amount;
  return (Math.round(numeric * (100 - BITCOIN_DISCOUNT_PERCENT)) / 100).toFixed(2);
}

// --- Config ---
const CRYSTAL_COST_LETTER = 48;
const CRYSTAL_COST_STATION = 500;
const RP_PER_TICKET = 50;
const KRAKEN_BTC_USD_URL = "https://api.kraken.com/0/public/Ticker?pair=XBTUSD";
const PRICE_REFRESH_MS = Math.max(
  1_000,
  Number(process.env.PRICE_REFRESH_MS || 12 * 60 * 60 * 1000) || 12 * 60 * 60 * 1000
);
const PRICE_HISTORY_LIMIT = 240;
const BUILD_TIME_MS = 5_000;
const TRAIN_SPEED = 0.00002; // progress per ms around loop (0..1) ~50s per full loop
const TRAIN_BLOCKS = 12; // fixed track blocks: at most one train per occupied block
const TRAIN_SPAN_PX = 96; // approximate train length along the rails for block reservation
const STATION_STOP_MS = 4000;
const TOTAL_STATIONS = 3; // Active stations: 0, 3, 5 (marker-added IDs 8-13 are optional player plots)
const LEGACY_STATION_SLOTS = 8;
const REMOVED_STATION_IDS = new Set([1, 2, 4, 6, 7]);
const GM_STATION_IDS = new Set([0, 3]); // Only Grand Central and Pine Junction are GM-owned
const STATION_FIRE_AFTER_MS = 6 * 24 * 60 * 60 * 1000; // catches fire after 6 days unvisited
const STATION_EXPLODE_AFTER_MS = 7 * 24 * 60 * 60 * 1000; // explodes on the 7th day
const STATION_VISIT_REFRESH_MS = 60 * 1000;
const STATION_DISPLAY_CAPACITY = 16;

type DisplayItem = {
  id: string;
  kind: "stamp" | "postcard";
  stampId?: string;
  letterId?: string;
};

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
  display: DisplayItem[]; // owner-managed long-term display case (no expiry)
};

type CancelTransform = {
  x: number; // percentage translate of the cancellation mark image
  y: number;
  rot: number; // degrees
};

type CancelLayer = CancelTransform & {
  masked: boolean; // stamp-lifted ink: masked out by the stamp silhouette, leaving edges
};

type MailorderError =
  | { sent: number; required: number }
  | { kind: "return_to_sender" };

type Letter = {
  id: string;
  from: string;
  fromName: string;
  fromStationId: number; // station (or Post Office = -1) the sender was at
  toStationId: number;
  imageData: string; // data URL of postcard art side
  paper: PostcardPaper; // postcard paper/layout type
  stampId: string | null; // topmost/current affixed postage stamp
  stamps: string[]; // stamp stack bottom -> top (stamps can be lifted from the top)
  cancels: CancelLayer[]; // permanent accumulated cancellation marks
  postageSlots: (string | null)[]; // Biz mailorder postage slots (4 entries)
  mailorderForm: string[]; // CMC item ids in form row order
  mailorderError: MailorderError | null; // underpaid or return-to-sender note
  affixedStampId: string | null; // unsent stamp affixed in the editor/draft
  gradeRating: number | null; // finalized crystal grade imprinted on the postage side
  gradedAt: number | null;
  createdAt: number;
  deliveredAt: number | null; // game time the postcard arrived in a mailbox / PO Box
  poBoxOwner: string | null; // player id whose PO Box holds Post Office-addressed mail
  status: "waiting" | "in_transit" | "delivered" | "opened" | "recycled" | "pocketed" | "displayed" | "submitted" | "editing" | "reused" | "sold" | "bulletin" | "destroyed" | "trashed" | "mailorder";
};

type CancelledStamp = {
  id: string;
  stampId: string;
  cancel: CancelTransform;
  sourceLetterId: string | null;
  liftedAt: number;
};

type CassetteTrack = {
  title: string;
  src: string;
  credits: string;
};

type CassetteDef = {
  id: string;
  name: string;
  art: string;
  tracks: CassetteTrack[];
  validPeriod: { type: "annual"; start: string; end: string } | null;
  createdAt: number;
};

type PlayerBook = {
  id: string;
  playerId: string;
  seriesKey: string;
  kind: "gweirdo" | "player";
  name: string;
  purchasedAt: number;
  packageId?: string | null;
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
  paper: PostcardPaper;
  toStationId: number;
  stampId: string | null;
  stamps: string[];
  cancels: CancelLayer[];
  postageSlots: (string | null)[];
  mailorderForm: string[];
  mailorderError: MailorderError | null;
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
  bizPostcards: number;
  stationIds: number[];
  col: number; // persisted villager appearance / location
  row: number;
  voiceId: number; // selected laugh voice number
  stationId: number;
  ridingTo: number | null;
  aboard: boolean;
  ridingTrainId: number | null;
  stamps: Record<string, number>; // postage stamp inventory (stampId -> count)
  cancelledStamps: CancelledStamp[]; // lifted collectible cancelled stamps
  soldDesigns: number; // postage designs sold under the current identity (max 999)
  lastNameChangeAt: number; // timestamp of last ID Office name change (0 = never)
  stampOrder: string[]; // persisted Postage-tab stamp ordering
  cancelledOrder: string[]; // persisted cancelled-stamp collectible ordering
  cassetteAutoplay: boolean; // cassette player auto-play setting
  catalogPickupDay: string; // UTC YYYY-MM-DD of last catalog pickup
  playtimeMs: number; // accumulated connected playtime in milliseconds
};

type PlayerPackage = {
  id: string;
  playerId: string;
  kind: "book" | "cassette";
  refId: string;
  name: string;
  fromStationId: number;
  toStationId: number;
  status: "waiting" | "in_transit" | "delivered" | "pocketed" | "equipped" | "picked_up" | "trashed" | "recycled";
  createdAt: number;
  deliveredAt: number | null;
  pocketedAt: number | null;
  equippedAt: number | null;
  pickedUpAt: number | null;
  trashedAt: number | null;
  trashLocationId: number | null;
};

type TrainState = {
  id: number;
  t: number; // position 0..1
  direction: 1;
  stoppedAtStationId: number | null;
  lastStoppedStationId: number | null;
  stopUntil: number;
  carryingLetterIds: string[];
  carryingPackageIds: string[];
};

// One villager (from villagers.png: 8 villager types x 11 color rows) per connected player.
// Players stand at a specific station (or ride the train between stations).
type Person = {
  id: string;
  name: string;
  col: number; // 0..7 villager type column in villagers.png
  row: number; // 0..10 color row in villagers.png
  voiceId: number; // selected laugh voice number
  stationId: number; // station where the player stands (last station when aboard)
  ridingTo: number | null; // destination station while waiting/riding, else null
  aboard: boolean; // true while the player is on the train
  trainId: number | null; // train the player is aboard (0 red, 1 blue), else null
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

type BuildingMarker = { identifier: string; x: number; y: number };

function readBuildingMarkers(world: any | null): Map<string, BuildingMarker> {
  const out = new Map<string, BuildingMarker>();
  const level = world?.levels?.[0];
  if (!level) return out;
  for (const layer of level.layerInstances || []) {
    if (layer.__type !== "Entities" || layer.__identifier !== "Buildings") continue;
    for (const ent of layer.entityInstances || []) {
      const identifier = String(ent?.__identifier || "");
      if (!identifier) continue;
      const px = Array.isArray(ent.px) ? ent.px : null;
      if (!px || px.length < 2) continue;
      const w = Number(ent.width) || 16;
      const h = Number(ent.height) || 16;
      const piv = Array.isArray(ent.__pivot) ? ent.__pivot : [0, 0];
      const x = Number(px[0]) + (0.5 - Number(piv[0] || 0)) * w;
      const y = Number(px[1]) + (0.5 - Number(piv[1] || 0)) * h;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      out.set(identifier, { identifier, x, y });
    }
  }
  return out;
}

const BUILDING_MARKERS = readBuildingMarkers(WORLD_DATA);

function placementFromMarker(marker: BuildingMarker | undefined): { t: number; nx: number; ny: number } | null {
  if (!marker || !TRACK_PATH_DATA || !TRACK_PATH_DATA.points?.length) return null;
  const path = TRACK_PATH_DATA;
  const L = path.length;
  if (L <= 0) return null;
  let bestS = 0;
  let bestDist = Infinity;
  for (let s = 0; s < L; s += 1) {
    const p = path.pointAt(s);
    const d = Math.hypot(marker.x - p.x, marker.y - p.y);
    if (d < bestDist) {
      bestDist = d;
      bestS = s;
    }
  }
  const p = path.pointAt(bestS);
  let nx = marker.x - p.x;
  let ny = marker.y - p.y;
  const len = Math.hypot(nx, ny);
  if (len < 1e-6) {
    nx = -p.dy;
    ny = p.dx;
  } else {
    nx /= len;
    ny /= len;
  }
  return { t: bestS / L, nx, ny };
}

function markerPlacement(identifier: string): { t: number; nx: number; ny: number } | null {
  return placementFromMarker(BUILDING_MARKERS.get(identifier));
}

const STATION_MARKER_DEFS: Array<{ marker: string; id: number; name: string }> = [
  { marker: "GrandCentral", id: 0, name: "Grand Central" },
  { marker: "PineJunction", id: 3, name: "Pine Junction" },
  { marker: "Station5", id: 5, name: "Station 5" },
  { marker: "Station8", id: 8, name: "Station 8" },
  { marker: "Station9", id: 9, name: "Station 9" },
  { marker: "Station10", id: 10, name: "Station 10" },
  { marker: "Station11", id: 11, name: "Station 11" },
  { marker: "Station12", id: 12, name: "Station 12" },
  { marker: "Station13", id: 13, name: "Station 13" },
];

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
      display: [],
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

// LDtk building markers override fallback placement for existing stations and
// add optional northern player plots 8-13 when their marker is present.
for (const station of stations) {
  const def = STATION_MARKER_DEFS.find((item) => item.id === station.id);
  if (!def) continue;
  const placement = markerPlacement(def.marker);
  if (placement) {
    station.t = placement.t;
    station.nx = placement.nx;
    station.ny = placement.ny;
  }
}
for (const def of STATION_MARKER_DEFS) {
  if (stations.some((station) => station.id === def.id)) continue;
  const placement = markerPlacement(def.marker);
  if (!placement) continue;
  stations.push({
    id: def.id,
    name: def.name,
    t: placement.t,
    nx: placement.nx,
    ny: placement.ny,
    owner: null,
    status: "unclaimed",
    lastOwnerVisitAt: 0,
    burning: false,
    display: [],
  });
}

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
  ...(markerPlacement("PostOffice") || {}),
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
  ...(markerPlacement("ArtGallery") || {}),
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
  ...(markerPlacement("IdOffice") || {}),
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
  ...(markerPlacement("CrystalClubhouse") || {}),
};

const printingShop: LocationDef = {
  id: PRINTING_SHOP_ID,
  name: "Printing Shop",
  ...computeIdOfficePlacement(TRACK_PATH_DATA, LAYOUT_DATA, legacyStationsForPlacement, postOffice, artGallery, [
    idOffice,
    crystalClubhouse,
  ]),
  ...(markerPlacement("PrintingShop") || {}),
};

function placeById(id: number): LocationDef | undefined {
  if (id === POST_OFFICE_ID) return postOffice;
  if (id === GALLERY_ID) return artGallery;
  if (id === ID_OFFICE_ID) return idOffice;
  if (id === CLUBHOUSE_ID) return crystalClubhouse;
  if (id === PRINTING_SHOP_ID) return printingShop;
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

// Linear payout from 5 crystals at rating 5 to 20 crystals at rating 200.
function designSalePayout(rating: number): number {
  const r = Math.max(DESIGN_SALE_BASE_PAYOUT, Math.min(DESIGN_SALE_MAX_RATING, Number(rating) || 0));
  const progress =
    (r - DESIGN_SALE_BASE_PAYOUT) /
    (DESIGN_SALE_MAX_RATING - DESIGN_SALE_BASE_PAYOUT);
  return (
    DESIGN_SALE_BASE_PAYOUT +
    Math.floor(progress * (DESIGN_SALE_MAX_PAYOUT - DESIGN_SALE_BASE_PAYOUT))
  );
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
  if (letter.paper === "biz" || letter.gradeRating == null || letter.gradeRating < 5) {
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
    biz_postcards INTEGER NOT NULL DEFAULT 0,
    col INTEGER NOT NULL,
    row INTEGER NOT NULL,
    voice_id INTEGER NOT NULL DEFAULT 1,
    station_id INTEGER NOT NULL,
    riding_to INTEGER,
    aboard INTEGER NOT NULL DEFAULT 0,
    riding_train_id INTEGER,
    sold_designs INTEGER NOT NULL DEFAULT 0,
    last_name_change_at INTEGER NOT NULL DEFAULT 0,
    stamp_order_json TEXT NOT NULL DEFAULT '[]',
    cancelled_order_json TEXT NOT NULL DEFAULT '[]',
    cassette_autoplay INTEGER NOT NULL DEFAULT 0,
    catalog_pickup_day TEXT NOT NULL DEFAULT '',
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
    burning INTEGER NOT NULL DEFAULT 0,
    display_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS letters (
    id TEXT PRIMARY KEY,
    from_player TEXT NOT NULL,
    from_name TEXT NOT NULL,
    from_station_id INTEGER NOT NULL,
    to_station_id INTEGER NOT NULL,
    image_data TEXT NOT NULL,
    paper TEXT NOT NULL DEFAULT 'alpha',
    postage_slots_json TEXT NOT NULL DEFAULT '[]',
    mailorder_form_json TEXT NOT NULL DEFAULT '[]',
    mailorder_error_json TEXT NOT NULL DEFAULT '',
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
    kind TEXT NOT NULL DEFAULT 'postcard',
    letter_id TEXT,
    item_ref TEXT,
    stack_count INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (player_id, slot)
  );
  CREATE TABLE IF NOT EXISTS paper_styles (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    name TEXT NOT NULL,
    art_data TEXT NOT NULL,
    postage_data TEXT NOT NULL,
    price_rp INTEGER NOT NULL DEFAULT 25,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    finalized_at INTEGER,
    kiosk_listed INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS pocket_trash_items (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    detail TEXT,
    item_ref TEXT,
    count INTEGER NOT NULL DEFAULT 1,
    trash_location_id INTEGER,
    trashed_at INTEGER NOT NULL,
    restored_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS player_cancelled_stamps (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    stamp_id TEXT NOT NULL,
    cancel_json TEXT NOT NULL,
    source_letter_id TEXT,
    lifted_at INTEGER NOT NULL,
    book_id TEXT,
    book_slot INTEGER
  );
  CREATE TABLE IF NOT EXISTS cassettes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    art TEXT NOT NULL,
    tracks_json TEXT NOT NULL DEFAULT '[]',
    valid_period_json TEXT,
    created_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS player_cassettes (
    player_id TEXT NOT NULL,
    cassette_id TEXT NOT NULL,
    acquired_at INTEGER NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (player_id, cassette_id)
  );
  CREATE TABLE IF NOT EXISTS player_catalogs (
    player_id TEXT NOT NULL,
    issue_date TEXT NOT NULL,
    delivered_at INTEGER NOT NULL,
    pocketed_at INTEGER,
    opened_at INTEGER,
    recycled_at INTEGER,
    trashed_at INTEGER,
    trash_location_id INTEGER,
    free_postcard_granted_at INTEGER,
    biz_postcard_detached_at INTEGER,
    PRIMARY KEY (player_id, issue_date)
  );
  CREATE TABLE IF NOT EXISTS player_catalog_copies (
    player_id TEXT NOT NULL,
    copy_ref TEXT NOT NULL,
    issue_date TEXT NOT NULL,
    order_form_detached_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (player_id, copy_ref)
  );
  CREATE INDEX IF NOT EXISTS idx_player_catalog_copies_issue
    ON player_catalog_copies(player_id, issue_date);
  CREATE TABLE IF NOT EXISTS player_packages (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref_id TEXT NOT NULL,
    name TEXT NOT NULL,
    from_station_id INTEGER NOT NULL,
    to_station_id INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    delivered_at INTEGER,
    pocketed_at INTEGER,
    equipped_at INTEGER,
    picked_up_at INTEGER,
    trashed_at INTEGER,
    trash_location_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS player_books (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL,
    series_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    purchased_at INTEGER NOT NULL,
    package_id TEXT,
    equipped INTEGER NOT NULL DEFAULT 1,
    UNIQUE (player_id, series_key)
  );
  CREATE TABLE IF NOT EXISTS player_book_slots (
    book_id TEXT NOT NULL,
    slot_index INTEGER NOT NULL,
    player_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    stamp_id TEXT NOT NULL,
    cancelled_stamp_id TEXT,
    placed_at INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (book_id, slot_index)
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
  CREATE TABLE IF NOT EXISTS price_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fetched_at INTEGER NOT NULL,
    btc_usd REAL NOT NULL,
    source TEXT NOT NULL DEFAULT 'kraken'
  );
  CREATE INDEX IF NOT EXISTS idx_price_snapshots_fetched_at
    ON price_snapshots(fetched_at);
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
  CREATE TABLE IF NOT EXISTS paypal_orders (
    order_id TEXT PRIMARY KEY,
    paypal_order_id TEXT,
    player_id TEXT NOT NULL,
    pack_id TEXT NOT NULL,
    crystals INTEGER NOT NULL,
    amount TEXT NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL,
    approve_link TEXT,
    capture_id TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    settled_at INTEGER,
    credited_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_paypal_orders_paypal_id
    ON paypal_orders(paypal_order_id);
  CREATE INDEX IF NOT EXISTS idx_paypal_orders_pending
    ON paypal_orders(status, credited_at);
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
  ["paper", "TEXT NOT NULL DEFAULT 'alpha'"],
  ["postage_slots_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["mailorder_form_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["mailorder_error_json", "TEXT NOT NULL DEFAULT ''"],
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
  ["catalog_pickup_day", "TEXT NOT NULL DEFAULT ''"],
  ["playtime_ms", "INTEGER NOT NULL DEFAULT 0"],
  ["biz_postcards", "INTEGER NOT NULL DEFAULT 0"],
  ["voice_id", "INTEGER NOT NULL DEFAULT 1"],
  ["riding_train_id", "INTEGER"],
] as const) {
  if (!playerCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE players ADD COLUMN ${col} ${def}`);
  }
}
const cancelledStampCols = db.query("PRAGMA table_info(player_cancelled_stamps)").all() as { name: string }[];
for (const [col, def] of [
  ["book_id", "TEXT"],
  ["book_slot", "INTEGER"],
] as const) {
  if (!cancelledStampCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE player_cancelled_stamps ADD COLUMN ${col} ${def}`);
  }
}
const playerCassetteCols = db.query("PRAGMA table_info(player_cassettes)").all() as { name: string }[];
if (!playerCassetteCols.some((c) => c.name === "quantity")) {
  db.exec("ALTER TABLE player_cassettes ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1");
}
const pocketCols = db.query("PRAGMA table_info(player_pocket)").all() as { name: string }[];
for (const [col, def] of [
  ["kind", "TEXT NOT NULL DEFAULT 'postcard'"],
  ["item_ref", "TEXT"],
  ["stack_count", "INTEGER NOT NULL DEFAULT 0"],
] as const) {
  if (!pocketCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE player_pocket ADD COLUMN ${col} ${def}`);
  }
}
const paperStyleCols = db.query("PRAGMA table_info(paper_styles)").all() as { name: string }[];
for (const [col, def] of [
  ["finalized_at", "INTEGER"],
  ["kiosk_listed", "INTEGER NOT NULL DEFAULT 0"],
] as const) {
  if (!paperStyleCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE paper_styles ADD COLUMN ${col} ${def}`);
  }
}
const playerBookCols = db.query("PRAGMA table_info(player_books)").all() as { name: string }[];
for (const [col, def] of [
  ["package_id", "TEXT"],
  ["equipped", "INTEGER NOT NULL DEFAULT 1"],
] as const) {
  if (!playerBookCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE player_books ADD COLUMN ${col} ${def}`);
  }
}
const pocketTrashCols = db.query("PRAGMA table_info(pocket_trash_items)").all() as { name: string }[];
for (const [col, def] of [
  ["item_ref", "TEXT"],
  ["restored_at", "INTEGER"],
] as const) {
  if (!pocketTrashCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE pocket_trash_items ADD COLUMN ${col} ${def}`);
  }
}
const catalogCols = db.query("PRAGMA table_info(player_catalogs)").all() as { name: string }[];
for (const [col, def] of [
  ["recycled_at", "INTEGER"],
  ["trashed_at", "INTEGER"],
  ["trash_location_id", "INTEGER"],
  ["free_postcard_granted_at", "INTEGER"],
  ["biz_postcard_detached_at", "INTEGER"],
] as const) {
  if (!catalogCols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE player_catalogs ADD COLUMN ${col} ${def}`);
  }
}
const stationCols = db.query("PRAGMA table_info(stations)").all() as { name: string }[];
for (const [col, def] of [
  ["last_owner_visit_at", "INTEGER NOT NULL DEFAULT 0"],
  ["burning", "INTEGER NOT NULL DEFAULT 0"],
  ["display_json", "TEXT NOT NULL DEFAULT '[]'"],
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
  biz_postcards: number;
  col: number;
  row: number;
  voice_id: number;
  station_id: number;
  riding_to: number | null;
  aboard: number;
  riding_train_id: number | null;
  sold_designs: number;
  last_name_change_at: number;
  stamp_order_json: string;
  cancelled_order_json: string;
  cassette_autoplay: number;
  catalog_pickup_day: string;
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
  display_json: string;
};
type LetterRow = {
  id: string;
  from_player: string;
  from_name: string;
  from_station_id: number;
  to_station_id: number;
  image_data: string;
  paper: string;
  created_at: number;
  status: string;
  stamp_id: string | null;
  stamps_json: string | null;
  cancel_json: string | null;
  postage_slots_json: string | null;
  mailorder_form_json: string | null;
  mailorder_error_json: string | null;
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
  kind: string;
  letter_id: string | null;
  item_ref: string | null;
  stack_count: number;
  active: number;
  updated_at: number;
};
type PaperStyleRow = {
  id: string;
  owner_id: string;
  name: string;
  art_data: string;
  postage_data: string;
  price_rp: number;
  created_at: number;
  updated_at: number;
  active: number;
  finalized_at?: number | null;
  kiosk_listed?: number | null;
};
type CancelledStampRow = {
  id: string;
  player_id: string;
  stamp_id: string;
  cancel_json: string;
  source_letter_id: string | null;
  lifted_at: number;
  book_id?: string | null;
  book_slot?: number | null;
};
type CassetteRow = {
  id: string;
  name: string;
  art: string;
  tracks_json: string;
  valid_period_json: string | null;
  created_at: number;
};
type PlayerCatalogRow = {
  player_id: string;
  issue_date: string;
  delivered_at: number;
  pocketed_at: number | null;
  opened_at: number | null;
  recycled_at: number | null;
  trashed_at: number | null;
  trash_location_id: number | null;
  free_postcard_granted_at: number | null;
  biz_postcard_detached_at: number | null;
};
type PlayerPackageRow = {
  id: string;
  player_id: string;
  kind: string;
  ref_id: string;
  name: string;
  from_station_id: number;
  to_station_id: number;
  status: string;
  created_at: number;
  delivered_at: number | null;
  pocketed_at: number | null;
  equipped_at: number | null;
  picked_up_at: number | null;
  trashed_at: number | null;
  trash_location_id: number | null;
};
type PlayerBookRow = {
  id: string;
  player_id: string;
  series_key: string;
  kind: string;
  name: string;
  purchased_at: number;
  package_id?: string | null;
  equipped?: number | null;
};
type BookSlotRow = {
  book_id: string;
  slot_index: number;
  kind: string;
  stamp_id: string;
  cancelled_stamp_id: string | null;
  placed_at: number;
  cancel_json?: string | null;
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
type PaypalOrderRow = {
  order_id: string;
  paypal_order_id: string | null;
  player_id: string;
  pack_id: string;
  crystals: number;
  amount: string;
  currency: string;
  status: string;
  approve_link: string | null;
  capture_id: string | null;
  created_at: number;
  expires_at: number | null;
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
  `INSERT INTO players (id, session_id, name, crystals, rp, tickets, postcards, biz_postcards, col, row, voice_id, station_id, riding_to, aboard, riding_train_id, sold_designs, last_name_change_at, stamp_order_json, cancelled_order_json, cassette_autoplay, catalog_pickup_day, created_at, last_seen_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
const updatePlayerStmt = db.query(
  `UPDATE players SET name = ?, crystals = ?, rp = ?, tickets = ?, postcards = ?, biz_postcards = ?, col = ?, row = ?, voice_id = ?, station_id = ?, riding_to = ?, aboard = ?, riding_train_id = ?, sold_designs = ?, last_name_change_at = ?, stamp_order_json = ?, cancelled_order_json = ?, cassette_autoplay = ?, catalog_pickup_day = ?, last_seen_at = ?
   WHERE id = ?`
);
const addPlayerPlaytimeStmt = db.query(
  "UPDATE players SET playtime_ms = playtime_ms + ? WHERE id = ?"
);
const upsertStationStmt = db.query(
  `INSERT INTO stations (id, name, owner, status, build_ends_at, last_owner_visit_at, burning, display_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET name = excluded.name, owner = excluded.owner, status = excluded.status, build_ends_at = excluded.build_ends_at, last_owner_visit_at = excluded.last_owner_visit_at, burning = excluded.burning, display_json = excluded.display_json`
);
const getStationStmt = db.query("SELECT * FROM stations WHERE id = ?");
const upsertLetterStmt = db.query(
  `INSERT INTO letters (id, from_player, from_name, from_station_id, to_station_id, image_data, paper, created_at, status, stamp_id, stamps_json, cancel_json, postage_slots_json, mailorder_form_json, mailorder_error_json, affixed_stamp_id, grade_rating, graded_at, delivered_at, po_box_owner)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET from_name = excluded.from_name, from_station_id = excluded.from_station_id, status = excluded.status, image_data = excluded.image_data, paper = excluded.paper, to_station_id = excluded.to_station_id, stamp_id = excluded.stamp_id, stamps_json = excluded.stamps_json, cancel_json = excluded.cancel_json, postage_slots_json = excluded.postage_slots_json, mailorder_form_json = excluded.mailorder_form_json, mailorder_error_json = excluded.mailorder_error_json, affixed_stamp_id = excluded.affixed_stamp_id, grade_rating = excluded.grade_rating, graded_at = excluded.graded_at, delivered_at = excluded.delivered_at, po_box_owner = excluded.po_box_owner`
);
const getPlayerStampsStmt = db.query("SELECT stamp_id, count FROM player_stamps WHERE player_id = ?");
const upsertStampCountStmt = db.query(
  `INSERT INTO player_stamps (player_id, stamp_id, count) VALUES (?, ?, ?)
   ON CONFLICT(player_id, stamp_id) DO UPDATE SET count = excluded.count`
);
const allLettersStmt = db.query("SELECT * FROM letters ORDER BY created_at ASC");
const allGalleryStmt = db.query("SELECT * FROM gallery_entries ORDER BY submitted_at ASC");
const getPocketStmt = db.query(
  "SELECT slot, kind, letter_id, item_ref, stack_count, active, updated_at FROM player_pocket WHERE player_id = ? AND active = 1 ORDER BY slot ASC"
);
const upsertPocketStmt = db.query(
  `INSERT INTO player_pocket (player_id, slot, kind, letter_id, item_ref, stack_count, active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(player_id, slot) DO UPDATE SET kind = excluded.kind, letter_id = excluded.letter_id, item_ref = excluded.item_ref, stack_count = excluded.stack_count, active = excluded.active, updated_at = excluded.updated_at`
);
const getPaperStyleStmt = db.query("SELECT * FROM paper_styles WHERE id = ?");
const allPaperStylesStmt = db.query("SELECT * FROM paper_styles ORDER BY created_at ASC, id ASC");
const ownerPaperStylesStmt = db.query(
  "SELECT * FROM paper_styles WHERE owner_id = ? AND active = 1 ORDER BY created_at ASC, id ASC"
);
const insertPaperStyleStmt = db.query(
  `INSERT INTO paper_styles (id, owner_id, name, art_data, postage_data, price_rp, created_at, updated_at, active)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
);
const updatePaperStyleArtStmt = db.query(
  "UPDATE paper_styles SET art_data = ?, postage_data = ?, updated_at = ?, finalized_at = NULL, kiosk_listed = 0 WHERE id = ? AND owner_id = ? AND active = 1"
);
const finalizePaperStyleStmt = db.query(
  "UPDATE paper_styles SET finalized_at = COALESCE(finalized_at, ?), updated_at = ? WHERE id = ? AND owner_id = ? AND active = 1"
);
const updatePaperStyleKioskStmt = db.query(
  "UPDATE paper_styles SET price_rp = ?, kiosk_listed = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND active = 1"
);
const insertPocketTrashStmt = db.query(
  `INSERT INTO pocket_trash_items (id, player_id, kind, name, detail, item_ref, count, trash_location_id, trashed_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
const pocketTrashForLocationStmt = db.query(
  "SELECT * FROM pocket_trash_items WHERE trash_location_id = ? AND restored_at IS NULL ORDER BY trashed_at DESC"
);
const getPocketTrashStmt = db.query("SELECT * FROM pocket_trash_items WHERE id = ?");
const markPocketTrashRestoredStmt = db.query(
  "UPDATE pocket_trash_items SET restored_at = ? WHERE id = ?"
);
const clearCatalogTrashLocationStmt = db.query(
  "UPDATE player_catalogs SET trash_location_id = NULL WHERE player_id = ? AND issue_date = ?"
);
const getTrashedCatalogStmt = db.query(
  "SELECT * FROM player_catalogs WHERE player_id = ? AND issue_date = ? AND trashed_at IS NOT NULL AND trash_location_id = ?"
);
const insertPackageStmt = db.query(
  `INSERT INTO player_packages (id, player_id, kind, ref_id, name, from_station_id, to_station_id, status, created_at, delivered_at, pocketed_at, equipped_at, picked_up_at, trashed_at, trash_location_id)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(id) DO UPDATE SET status = excluded.status, delivered_at = excluded.delivered_at, pocketed_at = excluded.pocketed_at, equipped_at = excluded.equipped_at, picked_up_at = excluded.picked_up_at, trashed_at = excluded.trashed_at, trash_location_id = excluded.trash_location_id`
);
const allPackagesStmt = db.query("SELECT * FROM player_packages ORDER BY created_at ASC, id ASC");
const insertCancelledStampStmt = db.query(
  `INSERT INTO player_cancelled_stamps (id, player_id, stamp_id, cancel_json, source_letter_id, lifted_at)
   VALUES (?, ?, ?, ?, ?, ?)`
);
const getCancelledStampsStmt = db.query(
  "SELECT * FROM player_cancelled_stamps WHERE player_id = ? AND (book_id IS NULL OR book_id = '') ORDER BY lifted_at ASC, id ASC"
);
const updateCancelledStampBookStmt = db.query(
  "UPDATE player_cancelled_stamps SET book_id = ?, book_slot = ? WHERE id = ? AND player_id = ?"
);
const insertCassetteStmt = db.query(
  `INSERT OR IGNORE INTO cassettes (id, name, art, tracks_json, valid_period_json, created_at)
   VALUES (?, ?, ?, ?, ?, ?)`
);
const allCassettesStmt = db.query("SELECT * FROM cassettes ORDER BY created_at ASC, id ASC");
const getUserCassettesStmt = db.query(
  `SELECT c.* FROM cassettes c INNER JOIN player_cassettes pc ON pc.cassette_id = c.id
   WHERE pc.player_id = ? AND pc.quantity > 0 ORDER BY CASE WHEN c.id = 'cassette-001' THEN 0 ELSE 1 END, pc.acquired_at ASC, c.id ASC`
);
const insertPlayerCassetteStmt = db.query(
  "INSERT OR IGNORE INTO player_cassettes (player_id, cassette_id, acquired_at) VALUES (?, ?, ?)"
);
const purchasePlayerCassetteStmt = db.query(
  `INSERT INTO player_cassettes (player_id, cassette_id, acquired_at, quantity) VALUES (?, ?, ?, 1)
   ON CONFLICT(player_id, cassette_id) DO UPDATE SET acquired_at = excluded.acquired_at, quantity = player_cassettes.quantity + 1`
);
const decrementPlayerCassetteStmt = db.query(
  "UPDATE player_cassettes SET quantity = quantity - 1 WHERE player_id = ? AND cassette_id = ? AND quantity > 0"
);
const insertPlayerCatalogStmt = db.query(
  "INSERT OR IGNORE INTO player_catalogs (player_id, issue_date, delivered_at) VALUES (?, ?, ?)"
);
const getPlayerCatalogsStmt = db.query(
  "SELECT * FROM player_catalogs WHERE player_id = ? ORDER BY issue_date DESC"
);
const getUnpocketedCatalogsStmt = db.query(
  "SELECT * FROM player_catalogs WHERE player_id = ? AND pocketed_at IS NULL ORDER BY issue_date DESC"
);
const getPlayerCatalogStmt = db.query(
  "SELECT * FROM player_catalogs WHERE player_id = ? AND issue_date = ?"
);
const pocketPlayerCatalogStmt = db.query(
  "UPDATE player_catalogs SET pocketed_at = ? WHERE player_id = ? AND issue_date = ? AND pocketed_at IS NULL"
);
const openPlayerCatalogStmt = db.query(
  "UPDATE player_catalogs SET opened_at = ? WHERE player_id = ? AND issue_date = ?"
);
const getCatalogCopyStmt = db.query(
  "SELECT * FROM player_catalog_copies WHERE player_id = ? AND copy_ref = ?"
);
const insertCatalogCopyDetachedStmt = db.query(
  "INSERT OR IGNORE INTO player_catalog_copies (player_id, copy_ref, issue_date, order_form_detached_at, created_at) VALUES (?, ?, ?, ?, ?)"
);
const markLegacyCatalogRowDetachedStmt = db.query(
  "UPDATE player_catalogs SET biz_postcard_detached_at = COALESCE(biz_postcard_detached_at, ?), free_postcard_granted_at = COALESCE(free_postcard_granted_at, ?) WHERE player_id = ? AND issue_date = ?"
);
const recyclePlayerCatalogStmt = db.query(
  "UPDATE player_catalogs SET recycled_at = ? WHERE player_id = ? AND issue_date = ? AND pocketed_at IS NOT NULL AND trashed_at IS NULL AND recycled_at IS NULL"
);
const trashPlayerCatalogStmt = db.query(
  "UPDATE player_catalogs SET trashed_at = ?, trash_location_id = ? WHERE player_id = ? AND issue_date = ? AND pocketed_at IS NOT NULL AND trashed_at IS NULL AND recycled_at IS NULL"
);
const trashedCatalogsForLocationStmt = db.query(
  "SELECT * FROM player_catalogs WHERE trashed_at IS NOT NULL AND trash_location_id = ? ORDER BY trashed_at DESC"
);
const getPlayerBookStmt = db.query("SELECT * FROM player_books WHERE id = ? AND player_id = ?");
const getPlayerBookBySeriesStmt = db.query(
  "SELECT * FROM player_books WHERE player_id = ? AND series_key = ?"
);
const getPlayerBooksStmt = db.query(
  "SELECT * FROM player_books WHERE player_id = ? AND equipped = 1 ORDER BY purchased_at ASC, id ASC"
);
const getPlayerBookByPackageStmt = db.query(
  "SELECT * FROM player_books WHERE player_id = ? AND package_id = ? ORDER BY purchased_at DESC, id DESC LIMIT 1"
);
const insertPlayerBookStmt = db.query(
  `INSERT INTO player_books (id, player_id, series_key, kind, name, purchased_at, package_id, equipped)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
);
const setPlayerBookEquippedStmt = db.query(
  "UPDATE player_books SET equipped = ?, package_id = COALESCE(package_id, ?) WHERE id = ? AND player_id = ?"
);
const getActiveBookSlotStmt = db.query(
  "SELECT * FROM player_book_slots WHERE book_id = ? AND slot_index = ? AND active = 1"
);
const upsertBookSlotStmt = db.query(
  `INSERT INTO player_book_slots (book_id, slot_index, player_id, kind, stamp_id, cancelled_stamp_id, placed_at, active)
   VALUES (?, ?, ?, ?, ?, ?, ?, 1)
   ON CONFLICT(book_id, slot_index) DO UPDATE SET player_id = excluded.player_id, kind = excluded.kind, stamp_id = excluded.stamp_id, cancelled_stamp_id = excluded.cancelled_stamp_id, placed_at = excluded.placed_at, active = 1`
);
const deactivateBookSlotStmt = db.query(
  "UPDATE player_book_slots SET active = 0 WHERE book_id = ? AND slot_index = ? AND player_id = ?"
);
const activeBookSlotsForPlayerStmt = db.query(
  `SELECT s.book_id, s.slot_index, s.kind, s.stamp_id, s.cancelled_stamp_id, s.placed_at, c.cancel_json
   FROM player_book_slots s
   LEFT JOIN player_cancelled_stamps c ON c.id = s.cancelled_stamp_id
   WHERE s.player_id = ? AND s.active = 1
   ORDER BY s.book_id ASC, s.slot_index ASC`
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
const insertPaypalOrderStmt = db.query(
  `INSERT INTO paypal_orders (order_id, paypal_order_id, player_id, pack_id, crystals, amount, currency, status, approve_link, capture_id, created_at, expires_at, settled_at, credited_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)`
);
const getPaypalOrderStmt = db.query("SELECT * FROM paypal_orders WHERE order_id = ?");
const updatePaypalOrderStateStmt = db.query(
  "UPDATE paypal_orders SET status = ?, approve_link = COALESCE(?, approve_link) WHERE order_id = ?"
);
const completePaypalOrderStmt = db.query(
  "UPDATE paypal_orders SET status = 'COMPLETED', settled_at = COALESCE(settled_at, ?), capture_id = COALESCE(?, capture_id) WHERE order_id = ?"
);
const creditPaypalOrderStmt = db.query(
  "UPDATE paypal_orders SET status = 'COMPLETED', settled_at = COALESCE(settled_at, ?), credited_at = ? WHERE order_id = ? AND credited_at IS NULL"
);
const pendingPaypalOrdersStmt = db.query(
  "SELECT * FROM paypal_orders WHERE credited_at IS NULL AND paypal_order_id IS NOT NULL AND status NOT IN ('VOIDED', 'EXPIRED', 'CANCELLED') AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at ASC"
);
const listPaypalOrdersByPlayerStmt = db.query(
  "SELECT * FROM paypal_orders WHERE player_id = ? ORDER BY created_at DESC LIMIT 25"
);
const insertPriceSnapshotStmt = db.query(
  "INSERT INTO price_snapshots (fetched_at, btc_usd, source) VALUES (?, ?, ?)"
);
const latestPriceSnapshotStmt = db.query(
  "SELECT fetched_at, btc_usd FROM price_snapshots ORDER BY fetched_at DESC, id DESC LIMIT 1"
);
const priceHistoryStmt = db.query(
  "SELECT fetched_at, btc_usd FROM (SELECT id, fetched_at, btc_usd FROM price_snapshots ORDER BY fetched_at DESC, id DESC LIMIT ?) ORDER BY fetched_at ASC, id ASC"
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
const cassettes: CassetteDef[] = [];
const playerStampSeries = new Map<string, { baseName: string; stamps: Array<{ id: string; serialNumber: number }> }>();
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

function normalizePostageSlots(value: unknown): (string | null)[] {
  const slots: (string | null)[] = [null, null, null, null, null];
  let arr: unknown = value;
  if (typeof value === "string") {
    try {
      arr = JSON.parse(value);
    } catch {
      return slots;
    }
  }
  if (!Array.isArray(arr)) return slots;
  for (let i = 0; i < 5; i++) {
    const id = arr[i];
    if (typeof id === "string" && stampById.has(id)) slots[i] = id;
  }
  return slots;
}

function parsePostageSlots(raw: unknown): (string | null)[] {
  return normalizePostageSlots(raw);
}

function normalizeMailorderForm(value: unknown): string[] {
  let arr: unknown = value;
  if (typeof value === "string") {
    try {
      arr = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  const out: string[] = [];
  for (const entry of arr) {
    if (typeof entry !== "string" || !entry) continue;
    if (out.includes(entry)) continue;
    out.push(entry);
    if (out.length >= MAX_MAILORDER_FORM_ROWS) break;
  }
  return out;
}

function normalizeMailorderError(value: unknown): MailorderError | null {
  let obj: unknown = value;
  if (typeof value === "string") {
    if (!value) return null;
    try {
      obj = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") return null;
  if ((obj as Record<string, unknown>).kind === "return_to_sender") {
    return { kind: "return_to_sender" };
  }
  const sent = Number((obj as Record<string, unknown>).sent);
  const required = Number((obj as Record<string, unknown>).required);
  if (!Number.isFinite(sent) || !Number.isFinite(required)) return null;
  return { sent: Math.max(0, Math.floor(sent)), required: Math.max(0, Math.floor(required)) };
}

function parseMailorderForm(raw: unknown): string[] {
  return normalizeMailorderForm(raw);
}

function parseMailorderError(raw: unknown): MailorderError | null {
  return normalizeMailorderError(raw);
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
    paper: normalizePostcardPaper(r.paper),
    createdAt: r.created_at,
    status: r.status as Letter["status"],
    stampId: topStamp,
    stamps,
    cancels: parseCancelLayers(r.cancel_json, stamps),
    postageSlots: parsePostageSlots(r.postage_slots_json),
    mailorderForm: parseMailorderForm(r.mailorder_form_json),
    mailorderError: parseMailorderError(r.mailorder_error_json),
    affixedStampId: r.affixed_stamp_id ?? null,
    gradeRating: r.grade_rating == null ? null : Number(r.grade_rating),
    gradedAt: r.graded_at == null ? null : Number(r.graded_at),
    deliveredAt: r.delivered_at == null ? null : Number(r.delivered_at),
    poBoxOwner: r.po_box_owner ?? null,
  };
});

function packageFromRow(row: PlayerPackageRow): PlayerPackage {
  return {
    id: row.id,
    playerId: row.player_id,
    kind: row.kind === "book" ? "book" : "cassette",
    refId: row.ref_id,
    name: row.name,
    fromStationId: Number(row.from_station_id),
    toStationId: Number(row.to_station_id),
    status: row.status as PlayerPackage["status"],
    createdAt: Number(row.created_at) || 0,
    deliveredAt: row.delivered_at == null ? null : Number(row.delivered_at),
    pocketedAt: row.pocketed_at == null ? null : Number(row.pocketed_at),
    equippedAt: row.equipped_at == null ? null : Number(row.equipped_at),
    pickedUpAt: row.picked_up_at == null ? null : Number(row.picked_up_at),
    trashedAt: row.trashed_at == null ? null : Number(row.trashed_at),
    trashLocationId: row.trash_location_id == null ? null : Number(row.trash_location_id),
  };
}

const packages: PlayerPackage[] = ((allPackagesStmt.all() as unknown) as PlayerPackageRow[]).map(packageFromRow);

function savePackage(pkg: PlayerPackage) {
  insertPackageStmt.run(
    pkg.id,
    pkg.playerId,
    pkg.kind,
    pkg.refId,
    pkg.name,
    pkg.fromStationId,
    pkg.toStationId,
    pkg.status,
    pkg.createdAt,
    pkg.deliveredAt,
    pkg.pocketedAt,
    pkg.equippedAt,
    pkg.pickedUpAt,
    pkg.trashedAt,
    pkg.trashLocationId
  );
}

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

function normalizeTrainT(t: number): number {
  return ((t % 1) + 1) % 1;
}

function loadTrainT(key: string): number | null {
  const row = getWorldStmt.get(key) as { value: string } | null;
  if (!row) return null;
  const t = Number(row.value);
  return Number.isFinite(t) ? normalizeTrainT(t) : null;
}

function trainSpanT(): number {
  const length = TRACK_PATH_DATA?.length || 1906;
  return Math.min(0.25, TRAIN_SPAN_PX / length);
}

function trainBlockIndex(t: number): number {
  return Math.min(TRAIN_BLOCKS - 1, Math.floor(normalizeTrainT(t) * TRAIN_BLOCKS));
}

function trainOccupiedBlocks(tr: TrainState): Set<number> {
  const blocks = new Set<number>();
  const span = trainSpanT();
  for (let i = 0; i <= 8; i++) {
    blocks.add(trainBlockIndex(tr.t - span * (i / 8)));
  }
  return blocks;
}

function isBlockOccupiedByOther(tr: TrainState, blockIndex: number): boolean {
  for (const other of trains) {
    if (other === tr) continue;
    if (trainOccupiedBlocks(other).has(blockIndex)) return true;
  }
  return false;
}

const firstTrainT = loadTrainT("train_t") ?? 0;
const storedSecondTrainT = loadTrainT("train2_t");
const trains: TrainState[] = [
  {
    id: 0,
    t: firstTrainT,
    direction: 1,
    stoppedAtStationId: null,
    lastStoppedStationId: null,
    stopUntil: 0,
    carryingLetterIds: [],
    carryingPackageIds: [],
  },
  {
    id: 1,
    t: storedSecondTrainT != null ? storedSecondTrainT : normalizeTrainT(firstTrainT + 0.5),
    direction: 1,
    stoppedAtStationId: null,
    lastStoppedStationId: null,
    stopUntil: 0,
    carryingLetterIds: [],
    carryingPackageIds: [],
  },
];
// Legacy in-transit letters belong to the original train until delivered.
for (const l of letters) {
  if (l.status === "in_transit") trains[0].carryingLetterIds.push(l.id);
}
for (const pkg of packages) {
  if (pkg.status === "in_transit") trains[0].carryingPackageIds.push(pkg.id);
}

function trainSnapshot(tr: TrainState) {
  return {
    id: tr.id,
    t: tr.t,
    direction: tr.direction,
    stoppedAtStationId: tr.stoppedAtStationId,
    stopUntil: tr.stopUntil,
    carrying: tr.carryingLetterIds.length + tr.carryingPackageIds.length,
  };
}

function savePlayer(p: Player) {
  updatePlayerStmt.run(
    p.name,
    p.crystals,
    p.rp,
    p.tickets,
    p.postcards,
    p.bizPostcards,
    p.col,
    p.row,
    normalizeVoiceId(p.voiceId),
    p.stationId,
    p.ridingTo,
    p.aboard ? 1 : 0,
    p.aboard && (p.ridingTrainId === 0 || p.ridingTrainId === 1) ? p.ridingTrainId : null,
    Math.max(0, Math.floor(Number(p.soldDesigns) || 0)),
    Math.max(0, Number(p.lastNameChangeAt) || 0),
    JSON.stringify(Array.isArray(p.stampOrder) ? p.stampOrder : []),
    JSON.stringify(Array.isArray(p.cancelledOrder) ? p.cancelledOrder : []),
    p.cassetteAutoplay ? 1 : 0,
    String(p.catalogPickupDay || ""),
    gameNow(),
    p.id
  );
}

function parseDisplayItems(raw: string | null | undefined): DisplayItem[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const items: DisplayItem[] = [];
    for (const obj of arr) {
      if (!obj || typeof obj !== "object") continue;
      const id = typeof obj.id === "string" && obj.id ? obj.id.slice(0, 80) : null;
      if (!id) continue;
      if (obj.kind === "stamp" && typeof obj.stampId === "string" && obj.stampId) {
        items.push({ id, kind: "stamp", stampId: obj.stampId });
      } else if (obj.kind === "postcard" && typeof obj.letterId === "string" && obj.letterId) {
        items.push({ id, kind: "postcard", letterId: obj.letterId });
      }
      if (items.length >= STATION_DISPLAY_CAPACITY) break;
    }
    return items;
  } catch {
    return [];
  }
}

function saveStation(s: Station) {
  upsertStationStmt.run(
    s.id,
    s.name,
    s.owner,
    s.status,
    s.buildEndsAt ?? null,
    Math.max(0, Number(s.lastOwnerVisitAt) || 0),
    s.burning ? 1 : 0,
    JSON.stringify(Array.isArray(s.display) ? s.display : [])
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
    l.paper,
    l.createdAt,
    l.status,
    l.stampId ?? null,
    JSON.stringify(stamps),
    JSON.stringify(Array.isArray(l.cancels) ? l.cancels : []),
    JSON.stringify(parsePostageSlots(l.postageSlots)),
    JSON.stringify(parseMailorderForm(l.mailorderForm)),
    l.mailorderError ? JSON.stringify(parseMailorderError(l.mailorderError)) : "",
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

function normalizePostcardPaper(value: unknown): PostcardPaper {
  const raw = String(value || "");
  if (raw === "biz" || raw === "dummy" || raw === "alpha") return raw;
  if (raw.startsWith(CUSTOM_PAPER_PREFIX)) return raw;
  return "alpha";
}

function builtinPaperStyleView(id: string) {
  const meta = BUILTIN_PAPER_STYLES[id];
  if (!meta) return null;
  return {
    id: meta.id,
    name: meta.name,
    art: meta.art,
    postage: meta.postage,
    priceRp: meta.priceRp,
    custom: false,
    ownerId: null,
  };
}

function customPaperStyleView(row: PaperStyleRow) {
  if (!row || !row.active) return null;
  return {
    id: row.id,
    name: row.name,
    art: row.art_data,
    postage: row.postage_data || CUSTOM_PAPER_POSTAGE,
    priceRp: Math.max(0, Number(row.price_rp) || CUSTOM_PAPER_PRICE_RP),
    custom: true,
    ownerId: row.owner_id,
    finalized: row.finalized_at != null,
    finalizedAt: row.finalized_at ?? null,
    listed: !!row.kiosk_listed,
    inventory: blankPostcardInventoryCount(row.owner_id, row.id),
  };
}

function paperStyleViewById(id: string) {
  const builtin = builtinPaperStyleView(id);
  if (builtin) return builtin;
  if (!id.startsWith(CUSTOM_PAPER_PREFIX)) return null;
  const row = getPaperStyleStmt.get(id) as PaperStyleRow | null;
  return row ? customPaperStyleView(row) : null;
}

function paperStylesPayload() {
  const list: Array<Record<string, unknown>> = [];
  for (const id of POSTCARD_PAPERS) {
    const meta = builtinPaperStyleView(id);
    if (meta) list.push(meta);
  }
  for (const row of allPaperStylesStmt.all() as unknown as PaperStyleRow[]) {
    const meta = customPaperStyleView(row);
    if (meta) list.push(meta);
  }
  return list;
}

function readBuiltinPaperAssignments(): Record<string, number> {
  const row = getWorldStmt.get("builtin_paper_assignments") as { value: string } | null;
  if (!row) return {};
  try {
    const parsed = JSON.parse(String(row.value || "{}"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = n;
    }
    return out;
  } catch {
    return {};
  }
}

function paperShopCandidateLocations(): number[] {
  const out = [POST_OFFICE_ID, GALLERY_ID];
  for (const s of stations) {
    if (s.status === "gm" || s.owner === "GM") out.push(s.id);
  }
  return [...new Set(out)];
}

function ensureBuiltinPaperAssignments(): Record<string, number> {
  const candidates = paperShopCandidateLocations();
  const existing = readBuiltinPaperAssignments();
  const result: Record<string, number> = {};
  const used = new Set<number>();
  for (const id of [PAPER_STYLE_ALPHA, PAPER_STYLE_DUMMY]) {
    const loc = existing[id];
    if (Number.isInteger(loc) && candidates.includes(loc) && !used.has(loc)) {
      result[id] = loc;
      used.add(loc);
    }
  }
  const remainingLocations = candidates.filter((loc) => !used.has(loc));
  for (const id of [PAPER_STYLE_ALPHA, PAPER_STYLE_DUMMY]) {
    if (result[id] !== undefined) continue;
    const loc =
      remainingLocations.length > 0
        ? remainingLocations.splice(Math.floor(Math.random() * remainingLocations.length), 1)[0]
        : candidates[Math.floor(Math.random() * candidates.length)];
    result[id] = loc;
    used.add(loc);
  }
  setWorldStmt.run("builtin_paper_assignments", JSON.stringify(result));
  return result;
}

function paperShopOffersForLocation(locationId: number) {
  const offers: Array<Record<string, unknown>> = [];
  const assignments = ensureBuiltinPaperAssignments();
  for (const id of [PAPER_STYLE_ALPHA, PAPER_STYLE_DUMMY]) {
    if (assignments[id] !== locationId) continue;
    const meta = builtinPaperStyleView(id);
    if (meta) {
      offers.push({
        styleId: meta.id,
        name: meta.name,
        art: meta.art,
        priceRp: meta.priceRp || BLANK_POSTCARD_PRICE_RP,
        ownerId: null,
        custom: false,
      });
    }
  }
  const station = stations.find((s) => s.id === locationId);
  if (station && station.owner && station.owner !== "GM" && station.status === "active") {
    for (const row of ownerPaperStylesStmt.all(station.owner) as unknown as PaperStyleRow[]) {
      const meta = customPaperStyleView(row);
      if (!meta || !meta.finalized || !meta.listed) continue;
      offers.push({
        styleId: meta.id,
        name: meta.name,
        art: meta.art,
        postage: meta.postage,
        priceRp: meta.priceRp,
        ownerId: meta.ownerId,
        custom: true,
        inventory: meta.inventory,
      });
    }
  }
  return offers;
}

function paperShopsPayload() {
  const payload: Record<string, Array<Record<string, unknown>>> = {};
  const locationIds = new Set<number>(paperShopCandidateLocations());
  for (const s of stations) {
    if (s.owner && s.owner !== "GM" && s.status === "active") locationIds.add(s.id);
  }
  for (const loc of locationIds) {
    const offers = paperShopOffersForLocation(loc);
    if (offers.length > 0) payload[String(loc)] = offers;
  }
  return payload;
}

function emitPaperCatalogUpdate() {
  io.emit("paperStyles:update", paperStylesPayload());
  io.emit("paperShops:update", paperShopsPayload());
}

const XEROX_SFX_DURATION_MS = 1660;
const styleCopyNextAt = new Map<string, number>();

function consumePaperStyleItems(playerId: string, styleId: string): boolean {
  let changed = false;
  for (const row of pocketActiveRows(playerId)) {
    if ((row.kind || "postcard") !== "paper_style") continue;
    if (String(row.item_ref || "") !== styleId) continue;
    clearPocketSlot(playerId, row.slot);
    changed = true;
  }
  return changed;
}

function completeStyleCopyJob(playerId: string, styleId: string) {
  const p = players.get(playerId) || loadPlayerById(playerId);
  if (!p) return;
  const row = getPaperStyleStmt.get(styleId) as PaperStyleRow | null;
  if (!row || !row.active || row.owner_id !== p.id) {
    p.rp += PRINT_BATCH_RP_COST;
    savePlayer(p);
    io.to(playerRoom(p.id)).emit("player:update", p);
    io.to(playerRoom(p.id)).emit("error:msg", "Could not create postcards from that paper style; RP refunded.");
    return;
  }
  const now = gameNow();
  finalizePaperStyleStmt.run(now, now, styleId, p.id);
  const consumedStyle = consumePaperStyleItems(p.id, styleId);
  const person = people.get(p.id);
  const atPrintingShop = !!person && !person.aboard && person.stationId === PRINTING_SHOP_ID;
  const added = atPrintingShop ? addBlankPostcardBatch(p.id, styleId, PRINT_BATCH_POSTCARDS) : null;
  if (added) {
    emitPocketUpdate(p.id);
    emitPaperCatalogUpdate();
    io.to(playerRoom(p.id)).emit("paper:design-copied", {
      styleId,
      name: row.name,
      count: PRINT_BATCH_POSTCARDS,
      cost: PRINT_BATCH_RP_COST,
      rp: p.rp,
      slot: added.slot,
      message: `Created ${PRINT_BATCH_POSTCARDS} postcards from ${row.name} for ${PRINT_BATCH_RP_COST} RP.`,
    });
    return;
  }
  insertPocketTrashStmt.run(
    randomUUID(),
    p.id,
    "blank_postcard",
    "Postcard",
    `${row.name} x${PRINT_BATCH_POSTCARDS}`,
    styleId,
    PRINT_BATCH_POSTCARDS,
    PRINTING_SHOP_ID,
    now
  );
  if (consumedStyle) emitPocketUpdate(p.id);
  emitPaperCatalogUpdate();
  notifyTrash();
  const message = atPrintingShop
    ? `Your pocket is full - ${PRINT_BATCH_POSTCARDS} postcards from ${row.name} were placed in the Printing Shop trash.`
    : `${PRINT_BATCH_POSTCARDS} postcards from ${row.name} were placed in the Printing Shop trash.`;
  io.to(playerRoom(p.id)).emit("paper:design-copied", {
    styleId,
    name: row.name,
    count: PRINT_BATCH_POSTCARDS,
    cost: PRINT_BATCH_RP_COST,
    rp: p.rp,
    slot: null,
    trashed: true,
    message,
  });
}

function updateCustomPaperStyleFromLetter(
  p: Player,
  paperId: string,
  imageData: string,
  postageImageData?: string
) {
  if (!paperId.startsWith(CUSTOM_PAPER_PREFIX)) return;
  const row = getPaperStyleStmt.get(paperId) as PaperStyleRow | null;
  if (!row || !row.active || row.owner_id !== p.id) return;
  const postageData =
    typeof postageImageData === "string" && postageImageData.length > 50
      ? postageImageData
      : row.postage_data || CUSTOM_PAPER_POSTAGE;
  if (row.art_data === imageData && (row.postage_data || CUSTOM_PAPER_POSTAGE) === postageData) {
    return;
  }
  updatePaperStyleArtStmt.run(imageData, postageData, gameNow(), paperId, p.id);
  emitPaperCatalogUpdate();
}

function findBlankPostcardRow(p: Player, paper: string, blankSlot: unknown): PocketRow | null {
  const style = normalizePostcardPaper(paper);
  if (blankSlot !== undefined && blankSlot !== null) {
    const slot = Number(blankSlot);
    if (Number.isInteger(slot) && slot >= 0 && slot < POCKET_SLOTS) {
      const row = pocketRowAt(p.id, slot);
      if (row && (row.kind || "postcard") === "blank_postcard" && String(row.item_ref || "") === style) {
        return row;
      }
    }
  }
  return (
    pocketActiveRows(p.id).find(
      (row) => (row.kind || "postcard") === "blank_postcard" && String(row.item_ref || "") === style
    ) || null
  );
}

function addPaperSheetToPocket(playerId: string): number {
  const rows = pocketActiveRows(playerId);
  const existing = rows.find((row) => row.kind === "paper" && Number(row.stack_count) < PAPER_STACK_MAX);
  if (existing) {
    savePocketStack(playerId, existing.slot, "paper", null, Number(existing.stack_count) + 1);
    return existing.slot;
  }
  const slot = firstFreePocketSlot(playerId);
  if (slot < 0) return -1;
  savePocketStack(playerId, slot, "paper", null, 1);
  return slot;
}

function pocketStackRow(p: Player, rawSlot: unknown, kind: "paper" | "blank_postcard" | "paper_style") {
  const slot = Number(rawSlot);
  if (!Number.isInteger(slot) || slot < 0 || slot >= POCKET_SLOTS) return null;
  const row = pocketRowAt(p.id, slot);
  if (!row || (row.kind || "postcard") !== kind) return null;
  return row;
}

function trashPocketStack(
  p: Player,
  row: PocketRow,
  kind: string,
  name: string,
  detail: string,
  count: number,
  itemRef: string | null = null
) {
  const person = people.get(p.id);
  const locationId = person ? person.stationId : null;
  insertPocketTrashStmt.run(
    randomUUID(),
    p.id,
    kind,
    name,
    detail,
    itemRef,
    Math.max(1, Math.floor(count)),
    locationId,
    gameNow()
  );
  clearPocketSlot(p.id, row.slot);
  emitPocketUpdate(p.id);
  notifyTrash();
}

function creditPlayerRp(playerId: string, amount: number) {
  const value = Math.max(0, Math.floor(Number(amount) || 0));
  if (!value) return;
  const online = players.get(playerId);
  if (online) {
    online.rp += value;
    savePlayer(online);
    io.to(playerRoom(playerId)).emit("player:update", online);
    return;
  }
  const offline = loadPlayerById(playerId);
  if (offline) {
    offline.rp += value;
    savePlayer(offline);
  }
}

function blankPostcardStackCount(row: PocketRow | null): number {
  if (!row) return 0;
  return Math.max(1, Math.floor(Number(row.stack_count) || 1));
}

function consumeBlankPostcardRow(playerId: string, row: PocketRow) {
  const styleId = String(row.item_ref || "alpha");
  const count = blankPostcardStackCount(row);
  if (count > 1) {
    savePocketStack(playerId, row.slot, "blank_postcard", styleId, count - 1);
  } else {
    clearPocketSlot(playerId, row.slot);
  }
}

function blankPostcardRowsForStyle(playerId: string, styleId: string): PocketRow[] {
  return pocketActiveRows(playerId).filter(
    (row) =>
      (row.kind || "postcard") === "blank_postcard" &&
      String(row.item_ref || "alpha") === styleId &&
      blankPostcardStackCount(row) > 0
  );
}

function blankPostcardInventoryCount(playerId: string, styleId: string): number {
  return blankPostcardRowsForStyle(playerId, styleId).reduce(
    (sum, row) => sum + blankPostcardStackCount(row),
    0
  );
}

function consumeOneBlankPostcardOfStyle(playerId: string, styleId: string): boolean {
  const rows = blankPostcardRowsForStyle(playerId, styleId);
  if (rows.length === 0) return false;
  consumeBlankPostcardRow(playerId, rows[0]);
  return true;
}

function addBlankPostcardBatch(playerId: string, styleId: string, amount: number): { slot: number } | null {
  const addTotal = Math.max(1, Math.floor(Number(amount) || 1));
  const rows = pocketActiveRows(playerId);
  const updates: Array<{ slot: number; count: number }> = [];
  let remaining = addTotal;
  const existing = rows.find(
    (row) =>
      (row.kind || "postcard") === "blank_postcard" &&
      String(row.item_ref || "alpha") === styleId &&
      blankPostcardStackCount(row) < BLANK_POSTCARD_BUNDLE_MAX
  );
  if (existing) {
    const current = blankPostcardStackCount(existing);
    const add = Math.min(remaining, BLANK_POSTCARD_BUNDLE_MAX - current);
    if (add > 0) {
      updates.push({ slot: existing.slot, count: current + add });
      remaining -= add;
    }
  }
  if (remaining > 0) {
    const used = new Set(rows.map((row) => row.slot));
    const freeSlots: number[] = [];
    for (let slot = 0; slot < POCKET_SLOTS; slot++) {
      if (!used.has(slot)) freeSlots.push(slot);
    }
    const needed = Math.ceil(remaining / BLANK_POSTCARD_BUNDLE_MAX);
    if (freeSlots.length < needed) return null;
    for (let i = 0; i < needed; i++) {
      const add = Math.min(remaining, BLANK_POSTCARD_BUNDLE_MAX);
      updates.push({ slot: freeSlots[i], count: add });
      remaining -= add;
    }
  }
  if (updates.length === 0) return null;
  for (const update of updates) {
    savePocketStack(playerId, update.slot, "blank_postcard", styleId, update.count);
  }
  return { slot: updates[0].slot };
}

function addCardstockBatchToPocket(playerId: string, amount: number): boolean {
  const addTotal = Math.max(1, Math.floor(Number(amount) || 1));
  const rows = pocketActiveRows(playerId);
  const updates: Array<{ slot: number; count: number }> = [];
  let remaining = addTotal;
  for (const row of rows) {
    if ((row.kind || "postcard") !== "paper") continue;
    const current = Math.max(1, Math.floor(Number(row.stack_count) || 1));
    if (current >= PAPER_STACK_MAX) continue;
    const add = Math.min(remaining, PAPER_STACK_MAX - current);
    if (add > 0) {
      updates.push({ slot: row.slot, count: current + add });
      remaining -= add;
    }
    if (remaining <= 0) break;
  }
  if (remaining > 0) {
    const used = new Set(rows.map((row) => row.slot));
    const freeSlots: number[] = [];
    for (let slot = 0; slot < POCKET_SLOTS; slot++) {
      if (!used.has(slot)) freeSlots.push(slot);
    }
    const needed = Math.ceil(remaining / PAPER_STACK_MAX);
    if (freeSlots.length < needed) return false;
    for (let i = 0; i < needed; i++) {
      const add = Math.min(remaining, PAPER_STACK_MAX);
      updates.push({ slot: freeSlots[i], count: add });
      remaining -= add;
    }
  }
  if (updates.length === 0) return false;
  for (const update of updates) {
    savePocketStack(playerId, update.slot, "paper", null, update.count);
  }
  return true;
}

function resolveTrashedBlankStyleId(itemRef: unknown, detail: unknown): string | null {
  const ref = String(itemRef || "");
  if (ref && paperStyleViewById(ref)) return ref;
  const name = String(detail || "").replace(/\s+x\d+\s*$/i, "").trim();
  if (!name) return null;
  if (name.toLowerCase() === PAPER_STYLE_ALPHA) return PAPER_STYLE_ALPHA;
  if (name.toLowerCase() === PAPER_STYLE_DUMMY) return PAPER_STYLE_DUMMY;
  const rows = allPaperStylesStmt.all() as unknown as PaperStyleRow[];
  const found =
    rows.find((row) => row.active && row.name === name) ||
    rows.find((row) => row.active && row.name.toLowerCase() === name.toLowerCase());
  return found ? found.id : null;
}

function playerPocketHasStyleDesign(playerId: string, styleId: string): boolean {
  return pocketActiveRows(playerId).some(
    (row) =>
      (row.kind || "postcard") === "paper_style" &&
      String(row.item_ref || "") === styleId
  );
}

function ownedActiveStationForPlayer(p: Player): Station | null {
  const person = people.get(p.id);
  if (!person || person.aboard) return null;
  const station = stations.find((entry) => entry.id === person.stationId);
  if (
    !station ||
    station.status !== "active" ||
    !station.owner ||
    station.owner === "GM" ||
    station.owner !== p.id
  ) {
    return null;
  }
  return station;
}

function pocketActiveRows(playerId: string): PocketRow[] {
  return (getPocketStmt.all(playerId) as PocketRow[]).filter(
    (row) => Number.isInteger(row.slot) && row.slot >= 0 && row.slot < POCKET_SLOTS
  );
}

function pocketRowAt(playerId: string, slot: number): PocketRow | null {
  return pocketActiveRows(playerId).find((row) => row.slot === slot) ?? null;
}

function firstFreePocketSlot(playerId: string): number {
  const used = new Set(pocketActiveRows(playerId).map((row) => row.slot));
  for (let slot = 0; slot < POCKET_SLOTS; slot++) {
    if (!used.has(slot)) return slot;
  }
  return -1;
}

function pocketCardFromRow(row: PocketRow): PocketCard | null {
  if ((row.kind || "postcard") !== "postcard") return null;
  const letter = letters.find((l) => l.id === row.letter_id);
  if (!letter || letter.status !== "pocketed") return null;
  const stamps = letterStampsOf(letter);
  const cancels = stamps.length > 0 ? ensureLetterCancels(letter) : letterCancelsOf(letter);
  return {
    slot: row.slot,
    letterId: letter.id,
    from: letter.from,
    fromName: letter.fromName,
    imageData: letter.imageData,
    paper: letter.paper,
    toStationId: letter.toStationId,
    stampId: stamps.length > 0 ? stamps[stamps.length - 1] : null,
    stamps,
    cancels: cancels.map((c) => ({ ...c })),
    postageSlots: parsePostageSlots(letter.postageSlots),
    mailorderForm: parseMailorderForm(letter.mailorderForm),
    mailorderError: parseMailorderError(letter.mailorderError),
    affixedStampId: letter.affixedStampId ?? null,
    gradeRating: letter.gradeRating ?? null,
    gradedAt: letter.gradedAt ?? null,
    pocketedAt: row.updated_at,
  };
}

function pocketCardsFor(playerId: string): (PocketCard | null)[] {
  const slots: (PocketCard | null)[] = new Array(POCKET_SLOTS).fill(null);
  for (const row of pocketActiveRows(playerId)) {
    const card = pocketCardFromRow(row);
    if (card) slots[row.slot] = card;
  }
  return slots;
}

function catalogPocketRefMatches(ref: unknown, issueDate: string): boolean {
  const value = String(ref || "");
  return value === issueDate || value.startsWith(`extra:${issueDate}:`);
}

function pocketHasCatalog(playerId: string, issueDate: string): boolean {
  return pocketActiveRows(playerId).some(
    (row) => (row.kind || "postcard") === "catalog" && catalogPocketRefMatches(row.item_ref, issueDate)
  );
}

function pocketCatalogSlot(playerId: string, issueDate: string): number {
  const rows = pocketActiveRows(playerId);
  const exact = rows.find(
    (candidate) =>
      (candidate.kind || "postcard") === "catalog" && String(candidate.item_ref || "") === issueDate
  );
  if (exact) return exact.slot;
  const extra = rows.find(
    (candidate) =>
      (candidate.kind || "postcard") === "catalog" &&
      String(candidate.item_ref || "").startsWith(`extra:${issueDate}:`)
  );
  return extra ? extra.slot : -1;
}

function catalogActionRow(playerId: string, issueDate: string, rawSlot: unknown): PocketRow | null {
  const rows = pocketActiveRows(playerId);
  const slot = Number(rawSlot);
  if (Number.isInteger(slot) && slot >= 0 && slot < POCKET_SLOTS) {
    const row = rows.find((candidate) => candidate.slot === slot);
    if (row && (row.kind || "postcard") === "catalog" && catalogPocketRefMatches(row.item_ref, issueDate)) {
      return row;
    }
  }
  return rows.find((row) => (row.kind || "postcard") === "catalog" && catalogPocketRefMatches(row.item_ref, issueDate)) || null;
}

function catalogCopyRefForRow(row: PocketRow, issueDate: string): string {
  const ref = String(row.item_ref || "");
  return ref === issueDate || ref.startsWith(`extra:${issueDate}:`) ? ref : issueDate;
}

function catalogCopyIsDetached(playerId: string, copyRef: string): boolean {
  return !!getCatalogCopyStmt.get(playerId, copyRef);
}

function pocketItemsFor(playerId: string) {
  const slots: Array<Record<string, unknown> | null> = new Array(POCKET_SLOTS).fill(null);
  for (const row of pocketActiveRows(playerId)) {
    const kind = row.kind || "postcard";
    if (kind === "postcard") {
      const card = pocketCardFromRow(row);
      if (card) slots[row.slot] = { ...card, kind: "postcard" };
      continue;
    }
    if (kind === "cassette") {
      const pkg = packages.find(
        (entry) =>
          entry.id === row.item_ref && entry.playerId === playerId && entry.status === "pocketed"
      );
      if (!pkg) continue;
      const cassette = cassettes.find((entry) => entry.id === pkg.refId);
      if (!cassette) continue;
      slots[row.slot] = {
        kind: "cassette",
        slot: row.slot,
        packageId: pkg.id,
        cassetteId: cassette.id,
        name: cassette.name,
        art: cassette.art,
        trackCount: cassette.tracks.length,
        pocketedAt: row.updated_at,
      };
      continue;
    }
    if (kind === "catalog") {
      const rawRef = String(row.item_ref || "");
      const isExtra = rawRef.startsWith("extra:");
      const issueDate = isExtra ? rawRef.split(":")[1] || "" : rawRef;
      const catalog = issueDate ? (getPlayerCatalogStmt.get(playerId, issueDate) as PlayerCatalogRow | null) : null;
      if (!catalog) continue;
      if (!isExtra && (catalog.trashed_at != null || catalog.recycled_at != null)) continue;
      slots[row.slot] = {
        kind: "catalog",
        slot: row.slot,
        issueDate: catalog.issue_date,
        extra: isExtra,
        deliveredAt: Number(catalog.delivered_at) || 0,
        openedAt: catalog.opened_at == null ? null : Number(catalog.opened_at),
        pocketedAt: row.updated_at,
      };
      continue;
    }
    if (kind === "book") {
      const pkg = packages.find(
        (entry) =>
          entry.id === row.item_ref &&
          entry.playerId === playerId &&
          entry.kind === "book" &&
          entry.status === "pocketed"
      );
      if (!pkg) continue;
      const def = bookDefinitionFor(pkg.refId);
      if (!def) continue;
      const firstStamp = def.stampIds.length > 0 ? stampById.get(def.stampIds[0]) : null;
      slots[row.slot] = {
        kind: "book",
        slot: row.slot,
        packageId: pkg.id,
        refId: pkg.refId,
        seriesKey: pkg.refId,
        name: pkg.name || def.name,
        slotCount: def.stampIds.length,
        art: firstStamp?.art || "/assets/stamp.png",
        updatedAt: row.updated_at,
      };
      continue;
    }
    if (kind === "paper") {
      const count = Math.max(1, Math.floor(Number(row.stack_count) || 1));
      slots[row.slot] = {
        kind: "paper",
        slot: row.slot,
        count,
        updatedAt: row.updated_at,
      };
      continue;
    }
    if (kind === "paper_style") {
      const styleId = String(row.item_ref || "");
      if (!styleId || !paperStyleViewById(styleId)) continue;
      slots[row.slot] = {
        kind: "paper_style",
        slot: row.slot,
        styleId,
        updatedAt: row.updated_at,
      };
      continue;
    }
    if (kind === "blank_postcard") {
      const styleId = String(row.item_ref || "alpha");
      if (!paperStyleViewById(styleId)) continue;
      slots[row.slot] = {
        kind: "blank_postcard",
        slot: row.slot,
        styleId,
        count: Math.max(1, Math.floor(Number(row.stack_count) || 1)),
        updatedAt: row.updated_at,
      };
    }
  }
  return slots;
}

function emitPocketUpdate(playerId: string) {
  io.to(playerRoom(playerId)).emit("pocket:update", pocketItemsFor(playerId));
}

function savePocketSlot(playerId: string, slot: number, letterId: string | null, active: boolean) {
  upsertPocketStmt.run(playerId, slot, "postcard", letterId, null, 0, active ? 1 : 0, gameNow());
}

function savePocketItem(playerId: string, slot: number, kind: "cassette" | "catalog" | "book", refId: string) {
  upsertPocketStmt.run(playerId, slot, kind, null, refId, 0, 1, gameNow());
}

function savePocketStack(
  playerId: string,
  slot: number,
  kind: "paper" | "blank_postcard" | "paper_style",
  refId: string | null,
  count: number
) {
  upsertPocketStmt.run(playerId, slot, kind, null, refId, Math.max(0, Math.floor(count)), 1, gameNow());
}

function clearPocketSlot(playerId: string, slot: number) {
  upsertPocketStmt.run(playerId, slot, "postcard", null, null, 0, 0, gameNow());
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
  if (!stationById(stationId) && !isPublicMailBuilding(stationId)) return;
  const list = inboxForStation(stationId);
  for (const person of people.values()) {
    if (person.aboard || person.stationId !== stationId) continue;
    if (!canUseMailbox(stationId, person.id)) continue;
    io.to(playerRoom(person.id)).emit("station:inbox", { stationId, letters: list });
  }
}

function packageView(pkg: PlayerPackage) {
  return {
    id: pkg.id,
    kind: pkg.kind,
    refId: pkg.refId,
    name: pkg.name,
    fromStationId: pkg.fromStationId,
    toStationId: pkg.toStationId,
    status: pkg.status,
    createdAt: pkg.createdAt,
    deliveredAt: pkg.deliveredAt,
  };
}

function deliveredPackagesForPlayer(playerId: string) {
  return packages
    .filter((pkg) => pkg.playerId === playerId && pkg.status === "delivered")
    .sort((a, b) => (a.deliveredAt || a.createdAt) - (b.deliveredAt || b.createdAt))
    .map(packageView);
}

function trashedItemsForLocation(locationId: number) {
  const items: Array<Record<string, unknown>> = [];
  for (const pkg of packages) {
    if (pkg.status !== "trashed" || pkg.trashLocationId !== locationId) continue;
    items.push({
      kind: pkg.kind === "book" ? "book" : "cassette",
      id: pkg.id,
      name: pkg.name,
      trashedAt: pkg.trashedAt,
    });
  }
  for (const row of trashedCatalogsForLocationStmt.all(locationId) as unknown as PlayerCatalogRow[]) {
    items.push({
      kind: "catalog",
      id: `${row.player_id}:${row.issue_date}`,
      name: "Chippy's Mailorder Catalog",
      issueDate: row.issue_date,
      trashedAt: row.trashed_at,
    });
  }
  for (const row of pocketTrashForLocationStmt.all(locationId) as unknown as Array<{
    id: string;
    kind: string;
    name: string;
    detail: string | null;
    item_ref: string | null;
    count: number;
    trashed_at: number;
  }>) {
    items.push({
      kind: row.kind,
      id: row.id,
      name: row.name,
      detail: row.detail || "",
      itemRef: row.item_ref || "",
      count: Number(row.count) || 1,
      trashedAt: row.trashed_at,
    });
  }
  return items;
}

function notifyPoBox(ownerId: string) {
  io.to(playerRoom(ownerId)).emit("pobox:inbox", {
    letters: inboxForPoBox(ownerId),
    catalogs: unpocketedCatalogsForPlayer(ownerId),
    packages: deliveredPackagesForPlayer(ownerId),
  });
}

function canUsePublicTrashBin(person: Person | undefined): boolean {
  if (!person || person.aboard) return false;
  return person.stationId === POST_OFFICE_ID || !!placeById(person.stationId);
}

function notifyTrash(letterId: string | null = null) {
  const lettersList = trashLetters();
  for (const person of people.values()) {
    if (!canUsePublicTrashBin(person)) continue;
    io.to(playerRoom(person.id)).emit("trash:inbox", {
      letterId,
      letters: lettersList,
      items: trashedItemsForLocation(person.stationId),
    });
  }
}

// Delivered mail stays in its station mailbox / PO Box for 3.5 days, then
// moves to the unlimited public trash bin.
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
      return "You must be at a building to use the public trash bin";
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
    return "You must be at that building to check its mailbox";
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
      paper: "alpha",
      stampId: commonStamp ? commonStamp.id : null,
      stamps: releasedStamps,
      cancels: releasedCancels,
      postageSlots: [null, null, null, null, null],
      mailorderForm: [],
      mailorderError: null,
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
    posts: locked ? [] : activeClubhousePosts(now).map((post) => {
      const original = letters.find((l) => l.id === post.letterId);
      return {
        id: post.id,
        playerId: post.playerId,
        playerName: post.playerName,
        imageData: post.imageData,
        paper: original?.paper || "alpha",
        postedAt: post.postedAt,
        expiresAt: post.expiresAt,
        fromName: original?.fromName || post.playerName,
        toStationId: original?.toStationId ?? null,
        stamps: original ? letterStampsOf(original) : [],
        cancels: original ? letterCancelsOf(original).map((c) => ({ ...c })) : [],
        postageSlots: parsePostageSlots(original?.postageSlots),
        mailorderForm: parseMailorderForm(original?.mailorderForm),
        mailorderError: parseMailorderError(original?.mailorderError),
        gradeRating: original?.gradeRating ?? null,
      };
    }),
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
      paper: original?.paper || "alpha",
      stampId: originalStamps.length > 0 ? originalStamps[originalStamps.length - 1] : null,
      stamps: originalStamps,
      cancels: originalCancels,
      postageSlots: parsePostageSlots(original?.postageSlots),
      mailorderForm: parseMailorderForm(original?.mailorderForm),
      mailorderError: parseMailorderError(original?.mailorderError),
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
  setWorldStmt.run("train_t", String(trains[0].t));
  setWorldStmt.run("train2_t", String(trains[1].t));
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
    s.display = parseDisplayItems(row.display_json);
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
    voiceId: normalizeVoiceId(p.voiceId),
    stationId: p.stationId,
    ridingTo: p.ridingTo,
    aboard: p.aboard,
    trainId: p.aboard ? p.ridingTrainId : null,
  };
}

function persistPerson(person: Person) {
  const p = players.get(person.id);
  if (!p) return;
  p.name = person.name;
  p.col = person.col;
  p.row = person.row;
  p.voiceId = normalizeVoiceId(person.voiceId);
  p.stationId = person.stationId;
  p.ridingTo = person.ridingTo;
  p.aboard = person.aboard;
  p.ridingTrainId = person.aboard ? person.trainId : null;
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
  let ridingTrainId = row.riding_train_id == null ? null : Number(row.riding_train_id);
  if (!Number.isInteger(ridingTrainId) || (ridingTrainId !== 0 && ridingTrainId !== 1)) {
    ridingTrainId = null;
  }
  if (aboard && ridingTrainId == null) ridingTrainId = 0;
  if (!aboard) ridingTrainId = null;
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
    bizPostcards: Math.max(0, Number(row.biz_postcards) || 0),
    stationIds: stations.filter((s) => s.owner === row.id).map((s) => s.id),
    col: Math.max(0, Math.min(7, row.col)),
    row: Math.max(1, Math.min(10, row.row)),
    voiceId: normalizeVoiceId(row.voice_id),
    stationId,
    ridingTo,
    aboard,
    ridingTrainId,
    stamps,
    cancelledStamps: cancelledStampsFor(row.id),
    soldDesigns: Math.max(0, Math.floor(Number(row.sold_designs) || 0)),
    lastNameChangeAt: Math.max(0, Number(row.last_name_change_at) || 0),
    stampOrder: parseIdList(row.stamp_order_json),
    cancelledOrder: parseIdList(row.cancelled_order_json),
    cassetteAutoplay: !!row.cassette_autoplay,
    catalogPickupDay: String(row.catalog_pickup_day || ""),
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
    bizPostcards: 0,
    stationIds: [],
    col: Math.floor(Math.random() * 8),
    row: 1 + Math.floor(Math.random() * 10),
    voiceId: 1,
    stationId: start?.id ?? 0,
    ridingTo: null,
    aboard: false,
    ridingTrainId: null,
    stamps: {},
    cancelledStamps: [],
    soldDesigns: 0,
    lastNameChangeAt: 0,
    stampOrder: [],
    cancelledOrder: [],
    cassetteAutoplay: false,
    catalogPickupDay: "",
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
    p.bizPostcards,
    p.col,
    p.row,
    p.voiceId,
    p.stationId,
    p.ridingTo,
    p.aboard ? 1 : 0,
    p.aboard && (p.ridingTrainId === 0 || p.ridingTrainId === 1) ? p.ridingTrainId : null,
    p.soldDesigns,
    p.lastNameChangeAt,
    JSON.stringify(p.stampOrder),
    JSON.stringify(p.cancelledOrder),
    p.cassetteAutoplay ? 1 : 0,
    p.catalogPickupDay,
    now,
    now
  );
  insertClaimedNameStmt.run(p.name.trim().toLowerCase(), p.name, p.id, now);
  insertPlayerCassetteStmt.run(p.id, STARTER_CASSETTE_ID, now);
  ensureCurrentCatalogForPlayer(p.id, now);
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
const LEGACY_RARITY_IDS: Record<string, string> = {
  prime: "uncommon",
  "rare-prime": "rare",
};
function normalizeRarityId(raw: string): string {
  if (POSTAGE.rarities.some((r) => r.id === raw)) return raw;
  const mapped = LEGACY_RARITY_IDS[raw];
  if (mapped && POSTAGE.rarities.some((r) => r.id === mapped)) return mapped;
  return POSTAGE.rarities[0]?.id || "common";
}
for (const row of allDesignsStmt.all() as unknown as PostageDesignRow[]) {
  if (!row || !row.id || !row.art_data) continue;
  const rarity = normalizeRarityId(row.rarity);
  if (!stampById.has(row.id)) {
    registerStampDef({ id: row.id, name: row.serial_name, rarity, art: row.art_data, playerMade: true });
  }
  const baseName = String(row.base_name || "").trim();
  if (baseName) {
    let series = playerStampSeries.get(baseName);
    if (!series) {
      series = { baseName, stamps: [] };
      playerStampSeries.set(baseName, series);
    }
    if (!series.stamps.some((stamp) => stamp.id === row.id)) {
      series.stamps.push({ id: row.id, serialNumber: Number(row.serial_number) || 0 });
    }
  }
}

function utcDayKey(ts = gameNow()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function fourthFridayNovemberUtcStart(year: number): number {
  const nov1 = new Date(Date.UTC(year, 10, 1));
  const dow = nov1.getUTCDay();
  const firstFridayDay = 1 + ((5 - dow + 7) % 7);
  return Date.UTC(year, 10, firstFridayDay + 21, 0, 0, 0, 0);
}

function cassetteAvailableOn(cassette: CassetteDef, now = gameNow()): boolean {
  const vp = cassette.validPeriod;
  if (!vp) return true;
  if (vp.type === "annual" && vp.start === "fourth_friday_november" && vp.end === "jan_6") {
    const date = new Date(now);
    const year = date.getUTCFullYear();
    const thisStart = fourthFridayNovemberUtcStart(year);
    const thisEnd = Date.UTC(year + 1, 0, 7, 0, 0, 0, 0);
    if (now >= thisStart && now < thisEnd) return true;
    const prevStart = fourthFridayNovemberUtcStart(year - 1);
    const prevEnd = Date.UTC(year, 0, 7, 0, 0, 0, 0);
    return now >= prevStart && now < prevEnd;
  }
  return true;
}

function parseCassetteTracks(raw: string | null | undefined): CassetteTrack[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: CassetteTrack[] = [];
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const src = typeof item.src === "string" ? item.src.trim() : "";
      const credits = typeof item.credits === "string" ? item.credits.trim() : "";
      if (title && src) out.push({ title, src, credits });
    }
    return out;
  } catch {
    return [];
  }
}

function parseValidPeriod(raw: string | null | undefined): CassetteDef["validPeriod"] {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object") return null;
    if (obj.type !== "annual") return null;
    if (typeof obj.start !== "string" || typeof obj.end !== "string") return null;
    return { type: "annual", start: obj.start, end: obj.end };
  } catch {
    return null;
  }
}

function cassetteFromRow(row: CassetteRow): CassetteDef {
  return {
    id: row.id,
    name: row.name,
    art: row.art || "/assets/casette.png",
    tracks: parseCassetteTracks(row.tracks_json),
    validPeriod: parseValidPeriod(row.valid_period_json),
    createdAt: Number(row.created_at) || 0,
  };
}

function seedAndLoadCassettes() {
  for (let i = 0; i < CASSETTE_SEEDS.length; i++) {
    const seed = CASSETTE_SEEDS[i];
    insertCassetteStmt.run(
      seed.id,
      seed.name,
      seed.art,
      JSON.stringify(seed.tracks),
      seed.validPeriod ? JSON.stringify(seed.validPeriod) : null,
      i + 1
    );
  }
  cassettes.length = 0;
  for (const row of allCassettesStmt.all() as unknown as CassetteRow[]) {
    cassettes.push(cassetteFromRow(row));
  }
  const playerRows = db.query("SELECT id FROM players").all() as { id: string }[];
  const now = gameNow();
  for (const row of playerRows) {
    if (!cassettes.some((c) => c.id === STARTER_CASSETTE_ID)) break;
    insertPlayerCassetteStmt.run(row.id, STARTER_CASSETTE_ID, now);
  }
}

function playerCassettesFor(playerId: string): CassetteDef[] {
  return (getUserCassettesStmt.all(playerId) as unknown as CassetteRow[]).map(cassetteFromRow);
}

function emitCassettesUpdate(playerId: string) {
  io.to(playerRoom(playerId)).emit("cassettes:update", playerCassettesFor(playerId));
}

function gweirdoBookStampIds(): string[] {
  return POSTAGE.stamps
    .filter((stamp) => !stamp.playerMade && /^[0-9]{3}$/.test(stamp.id))
    .map((stamp) => stamp.id)
    .sort((a, b) => a.localeCompare(b));
}

function seriesStampIds(series: { stamps: Array<{ id: string; serialNumber: number }> }): string[] {
  return series.stamps
    .slice()
    .sort((a, b) => a.serialNumber - b.serialNumber || a.id.localeCompare(b.id))
    .map((stamp) => stamp.id);
}

function bookDefinitionFor(seriesKey: string): {
  seriesKey: string;
  kind: "gweirdo" | "player";
  name: string;
  stampIds: string[];
} | null {
  const baseSeriesKey = String(seriesKey || "").split("#")[0];
  if (baseSeriesKey === "gweirdo") {
    return {
      seriesKey: baseSeriesKey,
      kind: "gweirdo",
      name: "Gweirdo Stamp Collector Book",
      stampIds: gweirdoBookStampIds(),
    };
  }
  if (baseSeriesKey.startsWith("player:")) {
    const baseName = baseSeriesKey.slice("player:".length);
    const series = playerStampSeries.get(baseName);
    if (!series) return null;
    return {
      seriesKey: baseSeriesKey,
      kind: "player",
      name: `${baseName} Stamp Collector Book`,
      stampIds: seriesStampIds(series),
    };
  }
  return null;
}

function uniqueBookSeriesKey(playerId: string, baseSeriesKey: string): string {
  if (!getPlayerBookBySeriesStmt.get(playerId, baseSeriesKey)) return baseSeriesKey;
  for (let i = 0; i < 20; i++) {
    const candidate = `${baseSeriesKey}#${randomUUID().slice(0, 8)}`;
    if (!getPlayerBookBySeriesStmt.get(playerId, candidate)) return candidate;
  }
  return `${baseSeriesKey}#${randomUUID()}`;
}

function playerBookRows(playerId: string): PlayerBook[] {
  return (getPlayerBooksStmt.all(playerId) as unknown as PlayerBookRow[]).map((row) => ({
    id: row.id,
    playerId: row.player_id,
    seriesKey: row.series_key,
    kind: row.kind === "gweirdo" ? "gweirdo" : "player",
    name: row.name,
    purchasedAt: row.purchased_at,
    packageId: row.package_id ?? null,
  }));
}

function collectorBooksStateFor(playerId: string) {
  const books = playerBookRows(playerId);
  const slotRows = activeBookSlotsForPlayerStmt.all(playerId) as unknown as BookSlotRow[];
  const slotsByBook = new Map<string, Map<number, BookSlotRow>>();
  for (const row of slotRows) {
    let map = slotsByBook.get(row.book_id);
    if (!map) {
      map = new Map<number, BookSlotRow>();
      slotsByBook.set(row.book_id, map);
    }
    map.set(Number(row.slot_index), row);
  }
  return books.flatMap((book) => {
    const def = bookDefinitionFor(book.seriesKey);
    if (!def) return [];
    const filled = slotsByBook.get(book.id) || new Map<number, BookSlotRow>();
    return [{
      id: book.id,
      seriesKey: book.seriesKey,
      kind: book.kind,
      name: book.name,
      stampIds: def.stampIds,
      slots: def.stampIds.map((stampId, index) => {
        const slot = filled.get(index);
        if (!slot) {
          return {
            index,
            stampId,
            filled: false,
            kind: null,
            cancelledStampId: null,
            cancel: null,
          };
        }
        return {
          index,
          stampId: slot.stamp_id,
          filled: true,
          kind: slot.kind === "cancelled" ? "cancelled" : "stamp",
          cancelledStampId: slot.cancelled_stamp_id ?? null,
          cancel: slot.cancelled_stamp_id
            ? parseCancelTransform(slot.cancel_json ?? null)
            : null,
        };
      }),
    }];
  });
}

function emitCollectorBooksUpdate(playerId: string) {
  io.to(playerRoom(playerId)).emit("collectorBooks:update", collectorBooksStateFor(playerId));
}

function catalogItemsFor(p: Player) {
  const now = gameNow();
  const items: Array<Record<string, unknown>> = [];
  const gweirdoIds = gweirdoBookStampIds();
  const gweirdoFirst = gweirdoIds.length > 0 ? stampById.get(gweirdoIds[0]) : null;
  items.push({
    id: "book:gweirdo",
    kind: "book",
    bookKind: "gweirdo",
    seriesKey: "gweirdo",
    name: "Gweirdo Stamp Collector Book",
    formName: "Gweirdo (Book)",
    priceStamps: CMC_ITEM_PRICE_STAMPS,
    desc: `${gweirdoIds.length} slot collector book`,
    slotCount: gweirdoIds.length,
    art: gweirdoFirst?.art || "/assets/stamp.png",
  });
  const seriesNames = [...playerStampSeries.keys()].sort((a, b) => a.localeCompare(b));
  for (const baseName of seriesNames) {
    const ids = bookDefinitionFor(`player:${baseName}`)?.stampIds || [];
    if (ids.length < 3) continue;
    const seriesKey = `player:${baseName}`;
    const firstStamp = stampById.get(ids[0]);
    items.push({
      id: `book:${seriesKey}`,
      kind: "book",
      bookKind: "player",
      seriesKey,
      name: `${baseName} Stamp Collector Book`,
      formName: `${baseName} (Book)`,
      priceStamps: CMC_ITEM_PRICE_STAMPS,
      desc: `${ids.length} slot collector book`,
      slotCount: ids.length,
      art: firstStamp?.art || "/assets/stamp.png",
    });
  }
  for (const cassette of cassettes) {
    const catalogEligible = cassette.tracks.length >= 3 || !!cassette.validPeriod;
    if (!catalogEligible) continue;
    if (!cassetteAvailableOn(cassette, now)) continue;
    const tapeSeries = cassette.name
      .replace(/\s+Cassette(\s+Tape)?$/i, "")
      .replace(/\s+Tape$/i, "")
      .trim() || cassette.name;
    items.push({
      id: `cassette:${cassette.id}`,
      kind: "cassette",
      cassetteId: cassette.id,
      name: cassette.name,
      formName: `${tapeSeries} (Tape)`,
      priceStamps: CMC_ITEM_PRICE_STAMPS,
      desc: `${cassette.tracks.length} track cassette`,
      trackCount: cassette.tracks.length,
      art: cassette.art,
    });
  }
  return items.slice(0, CMC_MAX_ITEMS);
}

function latestTuesdayIssueDate(now = gameNow()): string {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const dow = new Date(midnight).getUTCDay();
  const daysSinceTuesday = (dow - 2 + 7) % 7;
  return new Date(midnight - daysSinceTuesday * DAY_MS).toISOString().slice(0, 10);
}

function catalogBizAttached(row: PlayerCatalogRow): boolean {
  return (
    row.pocketed_at != null &&
    row.recycled_at == null &&
    row.trashed_at == null &&
    !catalogCopyIsDetached(row.player_id, row.issue_date)
  );
}

function playerCatalogIssue(row: PlayerCatalogRow, playerId = row.player_id) {
  return {
    issueDate: row.issue_date,
    deliveredAt: Number(row.delivered_at) || 0,
    pocketedAt: row.pocketed_at == null ? null : Number(row.pocketed_at),
    openedAt: row.opened_at == null ? null : Number(row.opened_at),
    recycledAt: row.recycled_at == null ? null : Number(row.recycled_at),
    trashedAt: row.trashed_at == null ? null : Number(row.trashed_at),
    inPocket: pocketHasCatalog(playerId, row.issue_date),
    bizAttached: catalogBizAttached(row),
  };
}

function catalogsForPlayer(playerId: string) {
  return (getPlayerCatalogsStmt.all(playerId) as unknown as PlayerCatalogRow[]).map((row) =>
    playerCatalogIssue(row, playerId)
  );
}

function unpocketedCatalogsForPlayer(playerId: string) {
  return (getUnpocketedCatalogsStmt.all(playerId) as unknown as PlayerCatalogRow[]).map((row) =>
    playerCatalogIssue(row, playerId)
  );
}

function ensurePocketCatalogRows(playerId: string) {
  const rows = db
    .query(
      "SELECT * FROM player_catalogs WHERE player_id = ? AND pocketed_at IS NOT NULL AND recycled_at IS NULL AND trashed_at IS NULL ORDER BY issue_date ASC"
    )
    .all(playerId) as unknown as PlayerCatalogRow[];
  for (const row of rows) {
    if (pocketHasCatalog(playerId, row.issue_date)) continue;
    const slot = firstFreePocketSlot(playerId);
    if (slot < 0) break;
    savePocketItem(playerId, slot, "catalog", row.issue_date);
  }
}

function migrateLegacyCustomPaperStyles() {
  db.run(
    "UPDATE paper_styles SET art_data = ?, postage_data = ?, updated_at = ? WHERE art_data = ? AND postage_data = ?",
    [
      CUSTOM_PAPER_BASE_ART,
      CUSTOM_PAPER_POSTAGE,
      gameNow(),
      "/assets/postcard-alpha-art-side.png",
      "/assets/postcard-alpha-postage-side.png",
    ]
  );
}

function migratePaperStylesFinalization() {
  const marker = getWorldStmt.get("paper_styles_finalization_v1") as { value: string } | null;
  if (marker) return;
  const now = gameNow();
  db.run(
    "UPDATE paper_styles SET finalized_at = COALESCE(finalized_at, created_at), kiosk_listed = 1, price_rp = CASE WHEN price_rp > 0 THEN price_rp ELSE ? END WHERE active = 1",
    [CUSTOM_PAPER_PRICE_RP]
  );
  setWorldStmt.run("paper_styles_finalization_v1", String(now));
}

function serializedPaperStyleName(ownerName: string, serial: number): string {
  const raw = Math.max(0, Math.floor(Number(serial) || 0));
  const n = raw % 1000;
  return `${ownerName} paper ${String(n).padStart(3, "0")}`;
}

function migratePaperStyleSerialNames() {
  const marker = getWorldStmt.get("paper_style_serial_names_v1") as { value: string } | null;
  if (marker) return;
  const rows = db
    .query("SELECT id, owner_id FROM paper_styles ORDER BY owner_id ASC, created_at ASC, id ASC")
    .all() as Array<{ id: string; owner_id: string }>;
  const ownerNameStmt = db.query("SELECT name FROM players WHERE id = ?");
  const updateNameStmt = db.query("UPDATE paper_styles SET name = ? WHERE id = ?");
  const counts = new Map<string, number>();
  for (const row of rows) {
    const count = (counts.get(row.owner_id) || 0) + 1;
    counts.set(row.owner_id, count);
    const owner = ownerNameStmt.get(row.owner_id) as { name: string } | null;
    const ownerName = String(owner?.name || "Player").trim() || "Player";
    updateNameStmt.run(serializedPaperStyleName(ownerName, count), row.id);
  }
  setWorldStmt.run("paper_style_serial_names_v1", String(gameNow()));
}

function migratePocketCardboardToCardstock() {
  const rows = db
    .query(
      "SELECT player_id, slot, stack_count FROM player_pocket WHERE active = 1 AND kind = 'cardboard' ORDER BY player_id ASC, slot ASC"
    )
    .all() as Array<{ player_id: string; slot: number; stack_count: number }>;
  for (const row of rows) {
    const sheets = Math.max(1, Number(row.stack_count) || 1) * CARDSTOCK_SHEETS_PER_POSTCARD;
    clearPocketSlot(row.player_id, row.slot);
    for (let i = 0; i < sheets; i++) addPaperSheetToPocket(row.player_id);
  }
}

function migrateLegacyBlankPostcards() {
  const marker = getWorldStmt.get("legacy_blank_postcards_v2") as { value: string } | null;
  if (marker) return;
  const rows = db.query("SELECT id, postcards, biz_postcards FROM players").all() as Array<{
    id: string;
    postcards: number;
    biz_postcards: number;
  }>;
  for (const row of rows) {
    const grants: Array<[string, number]> = [
      [PAPER_STYLE_ALPHA, Math.max(0, Math.floor(Number(row.postcards) || 0))],
      [PAPER_STYLE_BIZ, Math.max(0, Math.floor(Number(row.biz_postcards) || 0))],
    ];
    for (const [styleId, count] of grants) {
      for (let i = 0; i < count; i++) {
        const slot = firstFreePocketSlot(row.id);
        if (slot < 0) break;
        savePocketStack(row.id, slot, "blank_postcard", styleId, 1);
      }
    }
  }
  setWorldStmt.run("legacy_blank_postcards_v2", String(gameNow()));
}

function migrateLegacyPocketCatalogPostcards() {
  // Old rows already granted their Biz postcard at pickup, so mark them detached.
  db.run(
    "UPDATE player_catalogs SET biz_postcard_detached_at = free_postcard_granted_at WHERE pocketed_at IS NOT NULL AND free_postcard_granted_at IS NOT NULL AND biz_postcard_detached_at IS NULL"
  );
}

function migrateCatalogCopyBizState() {
  // Original copies use issue_date as their copy_ref. Extra copies start unattached
  // and get their own row only when their order form is detached.
  db.run(
    `INSERT OR IGNORE INTO player_catalog_copies (player_id, copy_ref, issue_date, order_form_detached_at, created_at)
     SELECT player_id, issue_date, issue_date,
            COALESCE(biz_postcard_detached_at, free_postcard_granted_at),
            COALESCE(biz_postcard_detached_at, free_postcard_granted_at, delivered_at)
     FROM player_catalogs
     WHERE COALESCE(biz_postcard_detached_at, free_postcard_granted_at) IS NOT NULL`
  );
}

function ensureCurrentCatalogForPlayer(playerId: string, now = gameNow()) {
  insertPlayerCatalogStmt.run(playerId, latestTuesdayIssueDate(now), now);
}

function deliverWeeklyCatalogs(now = gameNow(), notify = true): string {
  const issueDate = latestTuesdayIssueDate(now);
  const playerRows = db.query("SELECT id FROM players").all() as { id: string }[];
  for (const row of playerRows) {
    insertPlayerCatalogStmt.run(row.id, issueDate, now);
  }
  if (notify) {
    for (const p of players.values()) {
      const catalogs = catalogsForPlayer(p.id);
      io.to(playerRoom(p.id)).emit("catalogs:update", catalogs);
      io.to(playerRoom(p.id)).emit("pobox:inbox", {
        letters: inboxForPoBox(p.id),
        catalogs: catalogs.filter((c) => !c.inPocket),
        packages: deliveredPackagesForPlayer(p.id),
      });
    }
  }
  return issueDate;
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
  for (const pkg of packages) {
    if (pkg.status === "waiting") {
      waiting[pkg.fromStationId] = (waiting[pkg.fromStationId] || 0) + 1;
    }
  }
  return { waiting };
}

function broadcastMail() {
  io.emit("mail:update", mailSummary());
}

seedAndLoadCassettes();
migrateLegacyPocketCatalogPostcards();
migrateCatalogCopyBizState();
migrateLegacyBlankPostcards();
migratePocketCardboardToCardstock();
migrateLegacyCustomPaperStyles();
migratePaperStylesFinalization();
migratePaperStyleSerialNames();
deliverWeeklyCatalogs(gameNow(), false);
syncStationsWithDb();
ensureBuiltinPaperAssignments();

function stationById(id: number): Station | undefined {
  return stations.find((s) => s.id === id);
}

type StationDisplayView =
  | { id: string; kind: "stamp"; stampId: string }
  | {
      id: string;
      kind: "postcard";
      letterId: string;
      imageData: string;
      paper: PostcardPaper;
      fromName: string;
      toStationId: number;
      stamps: string[];
      cancels: CancelLayer[];
      postageSlots: (string | null)[];
      mailorderForm: string[];
      mailorderError: MailorderError | null;
      affixedStampId: string | null;
      gradeRating: number | null;
    };

function publicStation(s: Station) {
  const display: StationDisplayView[] = (Array.isArray(s.display) ? s.display : []).flatMap(
    (item): StationDisplayView[] => {
    if (item.kind === "stamp") {
      if (!item.stampId || !stampById.has(item.stampId)) return [];
      return [{ id: item.id, kind: "stamp" as const, stampId: item.stampId }];
    }
    if (item.kind === "postcard") {
      const letter = letters.find((l) => l.id === item.letterId && l.status === "displayed");
      if (!letter) return [];
      const stamps = letterStampsOf(letter);
      return [{
        id: item.id,
        kind: "postcard" as const,
        letterId: letter.id,
        imageData: letter.imageData,
        paper: letter.paper,
        fromName: letter.fromName,
        toStationId: letter.toStationId,
        stamps,
        cancels: letterCancelsOf(letter).map((c) => ({ ...c })),
        postageSlots: parsePostageSlots(letter.postageSlots),
        mailorderForm: parseMailorderForm(letter.mailorderForm),
        mailorderError: parseMailorderError(letter.mailorderError),
        affixedStampId: letter.affixedStampId ?? null,
        gradeRating: letter.gradeRating ?? null,
      }];
    }
      return [];
    }
  );
  return { ...s, display };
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

function returnStationDisplayCase(s: Station, ownerId: string | null, now: number) {
  if (!Array.isArray(s.display) || s.display.length === 0) {
    s.display = [];
    return;
  }
  const owner = ownerId ? loadPlayerById(ownerId) : null;
  let ownerChanged = false;
  let pocketChanged = false;
  for (const item of s.display) {
    if (item.kind === "stamp" && item.stampId && stampById.has(item.stampId) && owner) {
      owner.stamps[item.stampId] = (owner.stamps[item.stampId] || 0) + 1;
      setStampCount(owner.id, item.stampId, owner.stamps[item.stampId]);
      if (!Array.isArray(owner.stampOrder)) owner.stampOrder = [];
      if (!owner.stampOrder.includes(item.stampId)) owner.stampOrder.push(item.stampId);
      ownerChanged = true;
    } else if (item.kind === "postcard" && item.letterId && owner) {
      const letter = letters.find((l) => l.id === item.letterId && l.status === "displayed");
      if (!letter) continue;
      letter.status = "pocketed";
      saveLetter(letter);
      const freeSlot = firstFreePocketSlot(owner.id);
      if (freeSlot >= 0) {
        savePocketSlot(owner.id, freeSlot, letter.id, true);
      } else {
        letter.status = "delivered";
        letter.fromStationId = s.id;
        letter.toStationId = POST_OFFICE_ID;
        letter.poBoxOwner = owner.id;
        letter.deliveredAt = now;
        saveLetter(letter);
        if (players.has(owner.id)) notifyPoBox(owner.id);
      }
      pocketChanged = true;
    }
  }
  if (owner) {
    if (ownerChanged) savePlayer(owner);
    if (players.has(owner.id)) {
      if (ownerChanged) io.to(playerRoom(owner.id)).emit("player:update", owner);
      if (pocketChanged) emitPocketUpdate(owner.id);
    }
  }
  s.display = [];
}

function explodeStation(s: Station, now = gameNow()) {
  const oldOwner = s.owner;
  const oldName = s.name;
  returnStationDisplayCase(s, oldOwner, now);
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
  io.emit("station:update", publicStation(s));
  emitPaperCatalogUpdate();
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
      io.emit("station:update", publicStation(s));
    }
  }
}

// --- Chippy's Mailorder Catalog (CMC) processing -------------------------
const MAILORDER_FORM_OFFSET_X = 16;
const MAILORDER_FORM_OFFSET_Y = 16;
const MAILORDER_FORM_TABLE_TOP = 30;
const MAILORDER_FORM_ROW_AREA = 142;
const MAILORDER_FORM_ORDER_CELL_X = 224;
const MAILORDER_FORM_ORDER_CELL_RIGHT = 260;

function mailorderRowHeight(itemCount: number): number {
  const n = Math.max(1, Math.floor(Number(itemCount) || 0));
  return Math.max(10, Math.min(28, Math.floor(MAILORDER_FORM_ROW_AREA / n)));
}

function mailorderOrderBoxes(itemCount: number) {
  const count = Math.max(0, Math.floor(Number(itemCount) || 0));
  const rowH = mailorderRowHeight(count);
  const boxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  for (let i = 0; i < count; i++) {
    const rowY = MAILORDER_FORM_TABLE_TOP + i * rowH;
    boxes.push({
      x1: MAILORDER_FORM_OFFSET_X + MAILORDER_FORM_ORDER_CELL_X + 1,
      y1: MAILORDER_FORM_OFFSET_Y + rowY + 1,
      x2: MAILORDER_FORM_OFFSET_X + MAILORDER_FORM_ORDER_CELL_RIGHT - 1,
      y2: MAILORDER_FORM_OFFSET_Y + rowY + rowH - 1,
    });
  }
  return boxes;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

type DecodedPng = { width: number; height: number; channels: number; data: Buffer };

function decodePngDataUrl(dataUrl: string): DecodedPng | null {
  try {
    const match = /^data:image\/png;base64,([\s\S]+)$/.exec(dataUrl);
    if (!match) return null;
    const buf = Buffer.from(match[1], "base64");
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    if (buf.length < 8) return null;
    for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) return null;
    let pos = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idats: Buffer[] = [];
    while (pos + 8 <= buf.length) {
      const length = buf.readUInt32BE(pos);
      const type = buf.toString("ascii", pos + 4, pos + 8);
      pos += 8;
      const chunk = buf.subarray(pos, pos + length);
      pos += length + 4;
      if (type === "IHDR" && chunk.length >= 13) {
        width = chunk.readUInt32BE(0);
        height = chunk.readUInt32BE(4);
        bitDepth = chunk[8];
        colorType = chunk[9];
        interlace = chunk[12];
      } else if (type === "IDAT") {
        idats.push(chunk);
      } else if (type === "IEND") {
        break;
      }
    }
    if (!width || !height || bitDepth !== 8 || interlace !== 0) return null;
    const channels =
      colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
    if (!channels) return null;
    const raw = inflateSync(Buffer.concat(idats));
    const stride = width * channels;
    const out = Buffer.alloc(stride * height);
    let offset = 0;
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
      if (offset >= raw.length) return null;
      const filter = raw[offset++];
      if (offset + stride > raw.length) return null;
      const row = raw.subarray(offset, offset + stride);
      offset += stride;
      const cur = Buffer.alloc(stride);
      for (let i = 0; i < stride; i++) {
        const a = i >= channels ? cur[i - channels] : 0;
        const b = prev[i];
        const c = i >= channels ? prev[i - channels] : 0;
        let val = row[i];
        if (filter === 1) val += a;
        else if (filter === 2) val += b;
        else if (filter === 3) val += Math.floor((a + b) / 2);
        else if (filter === 4) val += paethPredictor(a, b, c);
        cur[i] = val & 255;
      }
      cur.copy(out, y * stride);
      prev = cur;
    }
    return { width, height, channels, data: out };
  } catch {
    return null;
  }
}

function mailorderBoxFilled(img: DecodedPng, box: { x1: number; y1: number; x2: number; y2: number }): boolean {
  for (let y = Math.max(0, box.y1); y <= Math.min(img.height - 1, box.y2); y++) {
    for (let x = Math.max(0, box.x1); x <= Math.min(img.width - 1, box.x2); x++) {
      const idx = (y * img.width + x) * img.channels;
      const r = img.data[idx];
      const g = img.data[idx + 1];
      const b = img.data[idx + 2];
      const a = img.channels === 4 ? img.data[idx + 3] : 255;
      if (a < 32) continue;
      if (r >= 232 && g >= 218 && b >= 200) continue; // white/cream
      if (r >= 248 && g >= 195 && g <= 214 && b >= 160 && b <= 182) continue; // peach form background
      return true;
    }
  }
  return false;
}

function addStampsToPlayer(player: Player, stampIds: string[]) {
  const counts = new Map<string, number>();
  for (const id of stampIds) {
    if (!stampById.has(id)) continue;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  if (counts.size === 0) return;
  for (const [id, count] of counts) {
    player.stamps[id] = (player.stamps[id] || 0) + count;
    setStampCount(player.id, id, player.stamps[id]);
    if (Array.isArray(player.stampOrder) && !player.stampOrder.includes(id)) player.stampOrder.push(id);
  }
  savePlayer(player);
  if (players.has(player.id)) io.to(playerRoom(player.id)).emit("player:update", player);
}

function createCatalogPackage(playerId: string, item: Record<string, unknown>, now = gameNow()): PlayerPackage | null {
  const kind = item.kind === "book" ? "book" : item.kind === "cassette" ? "cassette" : null;
  if (!kind) return null;
  const refId = kind === "book" ? String(item.seriesKey || "") : String(item.cassetteId || "");
  if (!refId) return null;
  const pkg: PlayerPackage = {
    id: randomUUID(),
    playerId,
    kind,
    refId,
    name: String(item.name || "Mailorder Item"),
    fromStationId: CLUBHOUSE_ID,
    toStationId: POST_OFFICE_ID,
    status: "waiting",
    createdAt: now,
    deliveredAt: null,
    pocketedAt: null,
    equippedAt: null,
    pickedUpAt: null,
    trashedAt: null,
    trashLocationId: null,
  };
  packages.push(pkg);
  savePackage(pkg);
  return pkg;
}

function analyzeMailorderLetter(letter: Letter, player: Player) {
  const form = parseMailorderForm(letter.mailorderForm);
  const png = decodePngDataUrl(letter.imageData);
  const items = catalogItemsFor(player);
  const byId = new Map(items.map((item) => [String(item.id), item]));
  const ordered: Array<Record<string, unknown>> = [];
  if (png && png.width >= 296 && png.height >= 206 && form.length > 0) {
    const boxes = mailorderOrderBoxes(form.length);
    for (let i = 0; i < form.length; i++) {
      const box = boxes[i];
      if (!box || !mailorderBoxFilled(png, box)) continue;
      const item = byId.get(form[i]);
      if (item) ordered.push(item);
    }
  }
  const required = ordered.reduce(
    (sum, item) => sum + Math.max(0, Math.floor(Number(item.priceStamps) || 0)),
    0
  );
  const sent = parsePostageSlots(letter.postageSlots).filter(Boolean).length;
  return { ordered, required, sent };
}

function processMailorderLetter(letter: Letter, now = gameNow()) {
  if (letter.paper !== "biz") {
    letter.mailorderError = { kind: "return_to_sender" };
    letter.status = "waiting";
    letter.fromStationId = CLUBHOUSE_ID;
    letter.toStationId = POST_OFFICE_ID;
    letter.poBoxOwner = letter.from;
    letter.deliveredAt = null;
    saveLetter(letter);
    io.to(playerRoom(letter.from)).emit("postcard:returned-to-sender", {
      letterId: letter.id,
      message:
        "Return to Sender: regular postcards cannot be delivered to Chippy's Mailorder Catalog. Check your PO Box.",
    });
    return { changed: true, packagesCreated: 0 };
  }
  const sender = loadPlayerById(letter.from);
  if (!sender) {
    letter.status = "mailorder";
    saveLetter(letter);
    return { changed: true, packagesCreated: 0 };
  }
  const analysis = analyzeMailorderLetter(letter, sender);
  const postageIds = parsePostageSlots(letter.postageSlots).filter(
    (id): id is string => typeof id === "string" && id.length > 0
  );
  const returnPostcard = (error: { sent: number; required: number } | null) => {
    addStampsToPlayer(sender, postageIds);
    letter.mailorderError = error;
    letter.status = "waiting";
    letter.fromStationId = CLUBHOUSE_ID;
    letter.toStationId = POST_OFFICE_ID;
    letter.poBoxOwner = letter.from;
    letter.deliveredAt = null;
    saveLetter(letter);
    if (error) {
      io.to(playerRoom(letter.from)).emit("mailorder:underpaid", {
        letterId: letter.id,
        sent: analysis.sent,
        required: analysis.required,
      });
    }
    return { changed: true, packagesCreated: 0 };
  };
  if (analysis.ordered.length === 0) return returnPostcard(null);
  if (analysis.sent < analysis.required) {
    return returnPostcard({ sent: analysis.sent, required: analysis.required });
  }
  let packagesCreated = 0;
  for (const item of analysis.ordered) {
    if (createCatalogPackage(letter.from, item, now)) packagesCreated++;
  }
  letter.mailorderError = null;
  letter.status = "mailorder";
  saveLetter(letter);
  io.to(playerRoom(letter.from)).emit("mailorder:processed", {
    letterId: letter.id,
    items: analysis.ordered.map((item) => ({
      id: item.id,
      name: item.name,
      priceStamps: item.priceStamps,
    })),
    sent: analysis.sent,
    required: analysis.required,
  });
  return { changed: true, packagesCreated };
}

// Called whenever the train stops at a station:
// - delivers in-transit letters addressed here
// - picks up waiting letters created here
// - lets riding players off and waiting players on
function handleTrainStop(stationId: number, tr: TrainState) {
  let lettersChanged = false;
  let packagesChanged = false;
  const deliveredIds = new Set<string>();
  const deliveredPackageIds = new Set<string>();
  for (const l of letters) {
    const carriedByAnyTrain = trains.some((t) => t.carryingLetterIds.includes(l.id));
    const carriedByThisTrain = tr.carryingLetterIds.includes(l.id);
    if (
      l.status === "in_transit" &&
      l.toStationId === stationId &&
      (carriedByThisTrain || !carriedByAnyTrain)
    ) {
      deliveredIds.add(l.id);
      lettersChanged = true;
      if (stationId === CLUBHOUSE_ID) {
        const result = processMailorderLetter(l, gameNow());
        if (result.packagesCreated > 0) packagesChanged = true;
      } else {
        l.status = "delivered";
        l.deliveredAt = gameNow();
        saveLetter(l);
        if (l.toStationId === POST_OFFICE_ID) {
          const owner = poBoxOwnerOf(l);
          if (owner) notifyPoBox(owner);
        } else {
          notifyStationInbox(l.toStationId);
        }
      }
    } else if (l.status === "waiting" && l.fromStationId === stationId) {
      l.status = "in_transit";
      if (!tr.carryingLetterIds.includes(l.id)) tr.carryingLetterIds.push(l.id);
      saveLetter(l);
      lettersChanged = true;
    }
  }
  if (deliveredIds.size > 0) {
    tr.carryingLetterIds = tr.carryingLetterIds.filter((id) => !deliveredIds.has(id));
  }
  for (const pkg of packages) {
    const carriedByAnyTrain = trains.some((t) => t.carryingPackageIds.includes(pkg.id));
    const carriedByThisTrain = tr.carryingPackageIds.includes(pkg.id);
    if (
      pkg.status === "in_transit" &&
      pkg.toStationId === stationId &&
      (carriedByThisTrain || !carriedByAnyTrain)
    ) {
      pkg.status = "delivered";
      pkg.deliveredAt = gameNow();
      savePackage(pkg);
      deliveredPackageIds.add(pkg.id);
      packagesChanged = true;
      if (pkg.toStationId === POST_OFFICE_ID) {
        notifyPoBox(pkg.playerId);
      }
    } else if (pkg.status === "waiting" && pkg.fromStationId === stationId) {
      pkg.status = "in_transit";
      if (!tr.carryingPackageIds.includes(pkg.id)) tr.carryingPackageIds.push(pkg.id);
      savePackage(pkg);
      packagesChanged = true;
    }
  }
  if (deliveredPackageIds.size > 0) {
    tr.carryingPackageIds = tr.carryingPackageIds.filter((id) => !deliveredPackageIds.has(id));
  }

  const stationName = placeName(stationId);
  let peopleChanged = false;
  for (const person of people.values()) {
    if (person.aboard && person.trainId === tr.id && person.ridingTo === stationId) {
      // Arrived at their destination station on the train they boarded.
      person.stationId = stationId;
      person.ridingTo = null;
      person.aboard = false;
      person.trainId = null;
      persistPerson(person);
      peopleChanged = true;
      io.to(playerRoom(person.id)).emit("travel:update", { message: `Arrived at ${stationName}!` });
    } else if (!person.aboard && person.ridingTo != null && person.stationId === stationId) {
      // Boarding this train at their current station.
      person.aboard = true;
      person.trainId = tr.id;
      persistPerson(person);
      peopleChanged = true;
      const destName = placeName(person.ridingTo);
      io.to(playerRoom(person.id)).emit("travel:update", { message: `All aboard! Riding the train to ${destName}.` });
    }
  }

  if (lettersChanged || packagesChanged) broadcastMail();
  if (peopleChanged) io.emit("people:update", peopleList());
  return lettersChanged || packagesChanged || peopleChanged;
}

function distanceForward(from: number, to: number) {
  // forward distance along the loop from `from` to `to`
  return (to - from + 1) % 1;
}

// --- Train simulation ---
type StopPoint = { id: number; t: number; station?: Station };

function tickTrain(tr: TrainState, now: number, dt: number, stopPoints: StopPoint[]) {
  if (tr.stoppedAtStationId !== null) {
    if (now >= tr.stopUntil) {
      // nudge past current stop so we don't immediately re-trigger it
      const stopped = placeById(tr.stoppedAtStationId);
      const nextT = normalizeTrainT((stopped?.t ?? tr.t) + 0.002);
      const fromBlock = trainBlockIndex(tr.t);
      const toBlock = trainBlockIndex(nextT);
      if (toBlock !== fromBlock && isBlockOccupiedByOther(tr, toBlock)) {
        tr.stopUntil = now;
        return;
      }
      tr.lastStoppedStationId = tr.stoppedAtStationId;
      tr.t = nextT;
      tr.stoppedAtStationId = null;
      tr.stopUntil = 0;
    }
    return;
  }

  const prevT = tr.t;
  const nextT = normalizeTrainT(prevT + TRAIN_SPEED * dt);
  const fromBlock = trainBlockIndex(prevT);
  const toBlock = trainBlockIndex(nextT);
  // Block signaling: hold before entering a block occupied by another train.
  if (toBlock !== fromBlock && isBlockOccupiedByOther(tr, toBlock)) return;
  tr.t = nextT;

  let chosen: StopPoint | null = null;
  let chosenDist = Infinity;
  const moved = distanceForward(prevT, tr.t);
  for (const loc of stopPoints) {
    const d = distanceForward(prevT, loc.t);
    // crossed if the stop lies within the segment we moved this tick (small epsilon)
    const crossed = d <= moved + 0.000001;
    if (!crossed) continue;
    // don't immediately re-stop at the stop we just left
    if (tr.lastStoppedStationId === loc.id && d < 0.003) continue;

    const hasDelivery =
      letters.some(
        (l) =>
          l.status === "in_transit" &&
          l.toStationId === loc.id &&
          (tr.carryingLetterIds.includes(l.id) ||
            !trains.some((t) => t.carryingLetterIds.includes(l.id)))
      ) ||
      packages.some(
        (pkg) =>
          pkg.status === "in_transit" &&
          pkg.toStationId === loc.id &&
          (tr.carryingPackageIds.includes(pkg.id) ||
            !trains.some((t) => t.carryingPackageIds.includes(pkg.id)))
      );
    const hasMailPickup =
      letters.some((l) => l.status === "waiting" && l.fromStationId === loc.id) ||
      packages.some((pkg) => pkg.status === "waiting" && pkg.fromStationId === loc.id);
    const hasRiders = Array.from(people.values()).some((p) =>
      p.aboard
        ? p.trainId === tr.id && p.ridingTo === loc.id
        : p.ridingTo != null && p.stationId === loc.id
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
  if (tr.lastStoppedStationId !== null) {
    const last = placeById(tr.lastStoppedStationId);
    if (last && distanceForward(last.t, tr.t) > 0.01) {
      tr.lastStoppedStationId = null;
    }
  }

  if (chosen) {
    tr.t = chosen.t;
    tr.stoppedAtStationId = chosen.id;
    tr.stopUntil = now + STATION_STOP_MS;
    tr.lastStoppedStationId = chosen.id;
    handleTrainStop(chosen.id, tr);
    saveTrainT();
    io.emit("train:stopped", { trainId: tr.id, stationId: chosen.id, t: tr.t });
  }
}

let lastTick = gameNow();
let lastCatalogIssueDate = latestTuesdayIssueDate(lastTick);
function tick() {
  const now = gameNow();
  const dt = Math.min(now - lastTick, 500); // clamp to avoid huge jumps after pause
  lastTick = now;
  const currentIssueDate = latestTuesdayIssueDate(now);
  if (currentIssueDate !== lastCatalogIssueDate) {
    lastCatalogIssueDate = currentIssueDate;
    deliverWeeklyCatalogs(now, true);
  }

  // finish builds
  for (const s of stations) {
    if (s.status === "building" && s.buildEndsAt && now >= s.buildEndsAt) {
      s.status = "active";
      delete s.buildEndsAt;
      saveStation(s);
      io.emit("station:update", publicStation(s));
      emitPaperCatalogUpdate();
    }
  }

  updateStationFires(now);

  const stopPoints: StopPoint[] = stations.map((s) => ({ id: s.id, t: s.t, station: s }));
  stopPoints.push({ id: postOffice.id, t: postOffice.t });
  stopPoints.push({ id: artGallery.id, t: artGallery.t });
  stopPoints.push({ id: idOffice.id, t: idOffice.t });
  stopPoints.push({ id: crystalClubhouse.id, t: crystalClubhouse.t });
  stopPoints.push({ id: printingShop.id, t: printingShop.t });

  for (const tr of trains) tickTrain(tr, now, dt, stopPoints);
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

function markBtcpayInvoiceInvalid(apiInvoiceId: string): Promise<BtcpayInvoiceApi> {
  return btcpayRequest(`/invoices/${encodeURIComponent(apiInvoiceId)}/status`, "POST", {
    status: "Invalid",
  });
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

// --- PayPal checkout ---
type PaypalOrderApi = {
  id?: string;
  status?: string;
  links?: Array<{ rel?: string; href?: string }>;
  purchase_units?: Array<{
    payments?: { captures?: Array<{ id?: string; status?: string }> };
  }>;
};

function paypalConfigured(): boolean {
  return !!(PAYPAL_CLIENT_ID && PAYPAL_CLIENT_SECRET);
}

let paypalTokenCache: { token: string; expiresAt: number } = { token: "", expiresAt: 0 };

async function paypalAccessToken(force = false): Promise<string> {
  if (!paypalConfigured()) throw new Error("PayPal is not configured");
  if (!force && paypalTokenCache.token && Date.now() < paypalTokenCache.expiresAt - 30_000) {
    return paypalTokenCache.token;
  }
  const basic = Buffer.from(`${PAYPAL_CLIENT_ID}:${PAYPAL_CLIENT_SECRET}`).toString("base64");
  const res = await fetch(`${PAYPAL_API_BASE}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok) throw new Error(`PayPal auth HTTP ${res.status}: ${text.slice(0, 300)}`);
  let data: any = null;
  try {
    data = JSON.parse(text || "{}");
  } catch {
    data = null;
  }
  const token = typeof data?.access_token === "string" ? data.access_token : "";
  if (!token) throw new Error("PayPal auth response missing access_token");
  const expiresIn = Math.max(60, Number(data?.expires_in) || 3600);
  paypalTokenCache = { token, expiresAt: Date.now() + expiresIn * 1000 };
  return token;
}

async function paypalRequest(
  path: string,
  method = "GET",
  body?: unknown,
  extraHeaders: Record<string, string> = {}
): Promise<any> {
  if (!paypalConfigured()) throw new Error("PayPal is not configured");
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await paypalAccessToken(attempt > 0);
    const res = await fetch(`${PAYPAL_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text().catch(() => "");
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.status === 401 && attempt === 0) continue;
    if (!res.ok) throw new Error(`PayPal HTTP ${res.status}: ${text.slice(0, 300)}`);
    return data;
  }
  throw new Error("PayPal request failed");
}

function paypalApprovalLink(order: PaypalOrderApi | null): string {
  const links = Array.isArray(order?.links) ? order.links : [];
  const link = links.find(
    (entry) =>
      entry &&
      (entry.rel === "approve" || entry.rel === "payer-action") &&
      typeof entry.href === "string" &&
      entry.href
  );
  return link ? String(link.href) : "";
}

function paypalCaptureId(order: PaypalOrderApi | null): string | null {
  const captures = order?.purchase_units?.[0]?.payments?.captures;
  if (Array.isArray(captures)) {
    for (const capture of captures) {
      if (capture && typeof capture.id === "string" && capture.id) return capture.id;
    }
  }
  return null;
}

function createPaypalOrderApi(input: {
  pack: CrystalPack;
  orderId: string;
  returnURL: string;
  cancelURL: string;
}): Promise<PaypalOrderApi> {
  return paypalRequest(
    "/v2/checkout/orders",
    "POST",
    {
      intent: "CAPTURE",
      purchase_units: [
        {
          reference_id: input.orderId,
          custom_id: input.orderId,
          invoice_id: input.orderId,
          description: `${input.pack.label} - ${input.pack.crystals} crystals`,
          amount: {
            currency_code: input.pack.currency,
            value: input.pack.amount,
          },
        },
      ],
      application_context: {
        brand_name: "Crystal Express: Postcard Pals",
        locale: "en-US",
        shipping_preference: "NO_SHIPPING",
        user_action: "PAY_NOW",
        return_url: input.returnURL,
        cancel_url: input.cancelURL,
      },
    },
    { "PayPal-Request-Id": input.orderId }
  );
}

function fetchPaypalOrderApi(apiOrderId: string): Promise<PaypalOrderApi> {
  return paypalRequest(`/v2/checkout/orders/${encodeURIComponent(apiOrderId)}`);
}

function capturePaypalOrderApi(apiOrderId: string, requestId: string): Promise<PaypalOrderApi> {
  return paypalRequest(
    `/v2/checkout/orders/${encodeURIComponent(apiOrderId)}/capture`,
    "POST",
    {},
    { "PayPal-Request-Id": requestId }
  );
}

function applyPaypalCredit(row: PaypalOrderRow, settledAtMs: number): boolean {
  const creditTx = db.transaction(
    (orderId: string, playerId: string, crystals: number, settledAt: number) => {
      const orderChange = creditPaypalOrderStmt.run(settledAt, Date.now(), orderId);
      if (orderChange.changes === 0) return false;
      const playerChange = addPlayerCrystalsStmt.run(crystals, playerId);
      if (playerChange.changes === 0) {
        throw new Error(`Player not found while crediting PayPal order ${orderId}`);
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
    io.to(playerRoom(p.id)).emit("paypal:credited", {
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

const paypalSyncInFlight = new Map<string, Promise<PaypalOrderRow | null>>();

function syncPaypalOrder(orderId: string): Promise<PaypalOrderRow | null> {
  const inflight = paypalSyncInFlight.get(orderId);
  if (inflight) return inflight;
  const task = (async () => {
    const row = getPaypalOrderStmt.get(orderId) as PaypalOrderRow | null;
    if (!row) return null;
    if (
      !paypalConfigured() ||
      row.credited_at ||
      !row.paypal_order_id ||
      row.status === "VOIDED" ||
      row.status === "EXPIRED" ||
      row.status === "CANCELLED"
    ) {
      return row;
    }
    if (row.expires_at && row.expires_at <= Date.now() && row.status !== "APPROVED") {
      return row;
    }
    try {
      let apiOrder = await fetchPaypalOrderApi(row.paypal_order_id);
      let status =
        typeof apiOrder?.status === "string" && apiOrder.status ? apiOrder.status : row.status;
      let captureId = paypalCaptureId(apiOrder);
      if (status === "APPROVED") {
        try {
          apiOrder = await capturePaypalOrderApi(row.paypal_order_id, row.order_id);
          if (typeof apiOrder?.status === "string" && apiOrder.status) status = apiOrder.status;
          captureId = paypalCaptureId(apiOrder) || captureId;
        } catch (err) {
          const refreshed = await fetchPaypalOrderApi(row.paypal_order_id);
          const refreshedStatus =
            typeof refreshed?.status === "string" && refreshed.status
              ? refreshed.status
              : status;
          if (refreshedStatus !== "COMPLETED") throw err;
          apiOrder = refreshed;
          status = refreshedStatus;
          captureId = paypalCaptureId(refreshed) || captureId;
        }
      }
      if (status === "COMPLETED") {
        const now = Date.now();
        completePaypalOrderStmt.run(now, captureId, row.order_id);
        applyPaypalCredit(row, now);
      } else {
        const approvalLink = paypalApprovalLink(apiOrder) || row.approve_link;
        if (
          status !== row.status ||
          (approvalLink && approvalLink !== (row.approve_link || ""))
        ) {
          updatePaypalOrderStateStmt.run(status, approvalLink, row.order_id);
        }
      }
    } catch (err) {
      console.error(
        `PayPal order sync failed for ${orderId}:`,
        err instanceof Error ? err.message : err
      );
    }
    return (getPaypalOrderStmt.get(orderId) as PaypalOrderRow | null) || row;
  })().finally(() => {
    paypalSyncInFlight.delete(orderId);
  });
  paypalSyncInFlight.set(orderId, task);
  return task;
}

let paypalPollBusy = false;
async function pollPendingPaypalOrders(): Promise<void> {
  if (paypalPollBusy || !paypalConfigured()) return;
  paypalPollBusy = true;
  try {
    const rows = pendingPaypalOrdersStmt.all(Date.now()) as PaypalOrderRow[];
    for (const row of rows) {
      await syncPaypalOrder(row.order_id);
    }
  } catch (err) {
    console.error("PayPal pending order poll failed:", err instanceof Error ? err.message : err);
  } finally {
    paypalPollBusy = false;
  }
}

function paypalStatusPayload(row: PaypalOrderRow) {
  return {
    ok: true,
    provider: "paypal",
    orderId: row.order_id,
    paypalOrderId: row.paypal_order_id,
    packId: row.pack_id,
    status: row.status,
    credited: !!row.credited_at,
    crystals: row.crystals,
    amount: row.amount,
    currency: row.currency,
    settledAt: row.settled_at,
    creditedAt: row.credited_at,
    checkoutLink: row.approve_link,
  };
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
      "crystal_express_build_info",
      "Build version and source hashes of the running server (always 1).",
      "gauge",
      [
        {
          labels: {
            version: BUILD_INFO.version,
            commit: BUILD_INFO.commit,
            server: BUILD_INFO.server,
            main_js: BUILD_INFO.mainJs,
            style_css: BUILD_INFO.styleCss,
          },
          value: 1,
        },
      ]
    ),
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

// --- BTC/USD price snapshots (Kraken, refreshed every 12 hours) ---
function priceState() {
  const rows = priceHistoryStmt.all(PRICE_HISTORY_LIMIT) as
    | Array<{ fetched_at: number; btc_usd: number }>
    | null;
  const history = (rows || [])
    .map((row) => ({
      t: Number(row.fetched_at),
      btcUsd: Number(row.btc_usd),
    }))
    .filter((point) => Number.isFinite(point.t) && Number.isFinite(point.btcUsd) && point.btcUsd > 0);
  const latest = history.length > 0 ? history[history.length - 1] : null;
  return {
    source: "kraken",
    btcUsd: latest ? latest.btcUsd : null,
    updatedAt: latest ? latest.t : null,
    refreshIntervalMs: PRICE_REFRESH_MS,
    history,
  };
}

async function fetchKrakenBtcUsd(): Promise<number> {
  const res = await fetch(KRAKEN_BTC_USD_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Kraken HTTP ${res.status}`);
  const payload: any = await res.json();
  if (Array.isArray(payload?.error) && payload.error.length > 0) {
    throw new Error(`Kraken error: ${payload.error.join(", ")}`);
  }
  const result = payload?.result && typeof payload.result === "object" ? payload.result : {};
  const key = Object.keys(result).find((name) => /XBT|BTC/i.test(name)) || Object.keys(result)[0];
  const entry = key ? result[key] : null;
  const price = Number(Array.isArray(entry?.c) ? entry.c[0] : entry?.c);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("Kraken response did not include a BTC/USD price");
  }
  return price;
}

let priceRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let priceRefreshInFlight: Promise<boolean> | null = null;

async function refreshBtcUsdPrice(): Promise<boolean> {
  if (priceRefreshInFlight) return priceRefreshInFlight;
  priceRefreshInFlight = (async () => {
    try {
      const btcUsd = await fetchKrakenBtcUsd();
      const fetchedAt = Date.now();
      insertPriceSnapshotStmt.run(fetchedAt, btcUsd, "kraken");
      io.emit("prices:update", priceState());
      console.log(`[prices] Kraken BTC/USD ${btcUsd} at ${new Date(fetchedAt).toISOString()}`);
      return true;
    } catch (err) {
      console.error("[prices] Kraken BTC/USD refresh failed:", err instanceof Error ? err.message : err);
      return false;
    } finally {
      priceRefreshInFlight = null;
    }
  })();
  return priceRefreshInFlight;
}

function schedulePriceRefresh(delayMs: number): void {
  if (priceRefreshTimer) clearTimeout(priceRefreshTimer);
  const delay = Math.max(1_000, delayMs);
  priceRefreshTimer = setTimeout(() => {
    priceRefreshTimer = null;
    void refreshBtcUsdPrice().finally(() => schedulePriceRefresh(PRICE_REFRESH_MS));
  }, delay);
}

function startPriceRefreshLoop(): void {
  const latest = latestPriceSnapshotStmt.get() as { fetched_at: number; btc_usd: number } | null;
  const now = Date.now();
  if (!latest) {
    void refreshBtcUsdPrice().finally(() => schedulePriceRefresh(PRICE_REFRESH_MS));
    return;
  }
  const elapsed = now - Number(latest.fetched_at);
  if (!Number.isFinite(elapsed) || elapsed >= PRICE_REFRESH_MS) {
    void refreshBtcUsdPrice().finally(() => schedulePriceRefresh(PRICE_REFRESH_MS));
  } else {
    schedulePriceRefresh(PRICE_REFRESH_MS - elapsed);
  }
}

// --- Static asset versioning and BunnyCDN cache purging ---
const MAIN_JS_FILE = join(CLIENT_DIR, "main.js");
const STYLE_CSS_FILE = join(CLIENT_DIR, "style.css");

function fileAssetVersion(path: string): string {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12);
  } catch {
    return "";
  }
}

const ASSET_VERSIONS = {
  mainJs: fileAssetVersion(MAIN_JS_FILE),
  styleCss: fileAssetVersion(STYLE_CSS_FILE),
};

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof pkg.version === "string" ? pkg.version.trim() : "";
  } catch {
    return "";
  }
}

function resolveBuildCommit(): string {
  const envCommit = [
    process.env.GIT_COMMIT,
    process.env.SOURCE_COMMIT,
    process.env.SOURCE_COMMIT_SHA,
    process.env.COOLIFY_COMMIT,
    process.env.COOLIFY_SOURCE_COMMIT,
    process.env.COOLIFY_COMMIT_SHA,
    process.env.GITHUB_SHA,
    process.env.COMMIT_SHA,
  ]
    .map((value) => (value || "").trim())
    .find(Boolean);
  if (envCommit) return envCommit.slice(0, 64);
  try {
    const out = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: join(import.meta.dir, ".."),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    return out ? out.slice(0, 64) : "unknown";
  } catch {
    return "unknown";
  }
}

const BUILD_INFO = {
  version:
    (process.env.APP_VERSION || readPackageVersion()).trim().slice(0, 64) || "unknown",
  commit: resolveBuildCommit(),
  server: fileAssetVersion(join(import.meta.dir, "index.ts")) || "unknown",
  mainJs: ASSET_VERSIONS.mainJs || "unknown",
  styleCss: ASSET_VERSIONS.styleCss || "unknown",
};

function renderVersionedIndexHtml(raw: string): string {
  let html = raw;
  if (ASSET_VERSIONS.styleCss) {
    html = html.replace(
      /href="\/style\.css(?:\?[^"]*)?"/,
      `href="/style.css?v=${ASSET_VERSIONS.styleCss}"`
    );
  }
  if (ASSET_VERSIONS.mainJs) {
    html = html.replace(
      /src="\/main\.js(?:\?[^"]*)?"/,
      `src="/main.js?v=${ASSET_VERSIONS.mainJs}"`
    );
  }
  return html;
}

let bunnyPurgeStarted = false;

async function purgeBunnyPullZone(reason: string): Promise<boolean> {
  if (!BUNNY_API_KEY || !BUNNY_PULL_ZONE_ID) {
    console.warn("[bunny] purge skipped: BUNNY_API_KEY or BUNNY_PULL_ZONE_ID is not configured");
    return false;
  }
  try {
    const res = await fetch(
      `https://api.bunny.net/pullzone/${BUNNY_PULL_ZONE_ID}/purgeCache`,
      {
        method: "POST",
        headers: {
          AccessKey: BUNNY_API_KEY,
          "Content-Type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    console.log(`[bunny] purged pull zone ${BUNNY_PULL_ZONE_ID} (${reason})`);
    return true;
  } catch (err) {
    console.error(
      `[bunny] purge failed (${reason}):`,
      err instanceof Error ? err.message : err
    );
    return false;
  }
}

function maybePurgeBunnyOnDeploy(): void {
  if (bunnyPurgeStarted || IS_DEV) return;
  bunnyPurgeStarted = true;
  void purgeBunnyPullZone("deploy");
}

function staticCacheControl(pathname: string, searchParams: URLSearchParams): string {
  if (pathname === "/" || pathname === "/index.html") {
    return "no-cache, max-age=0, must-revalidate";
  }
  if (pathname === "/main.js" || pathname === "/style.css") {
    const expected = pathname === "/main.js" ? ASSET_VERSIONS.mainJs : ASSET_VERSIONS.styleCss;
    if (expected && searchParams.get("v") === expected) {
      return "public, max-age=31536000, immutable";
    }
    return "no-cache, max-age=0, must-revalidate";
  }
  if (pathname.startsWith("/assets/") || pathname.startsWith("/vendor/")) {
    return IS_DEV ? "no-cache" : "public, max-age=86400";
  }
  return "no-cache, max-age=0, must-revalidate";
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

    if (url.pathname === "/api/prices" && req.method === "GET") {
      return sendJson(res, 200, priceState());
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
          bitcoinAmount: bitcoinDiscountedAmount(p.amount),
          bitcoinDiscountPercent: BITCOIN_DISCOUNT_PERCENT,
        })),
        btcpay: BTCPAY_URL,
        paypal: paypalConfigured(),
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
      const btcpayAmount = bitcoinDiscountedAmount(pack.amount);
      let created: BtcpayInvoiceApi;
      try {
        created = await createBtcpayInvoice({
          pack: { ...pack, amount: btcpayAmount },
          playerId: player.id,
          orderId,
          redirectURL,
        });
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
          btcpayAmount,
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
        amount: btcpayAmount,
        regularAmount: pack.amount,
        discountPercent: BITCOIN_DISCOUNT_PERCENT,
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

    if (
      url.pathname.startsWith("/api/btcpay/order/") &&
      url.pathname.endsWith("/cancel") &&
      req.method === "POST"
    ) {
      const auth = resolveRequestAuth(req);
      if (!auth) return sendJson(res, 401, { error: "Authentication required" });
      if (!allowRateLimit(`order-cancel:${auth.player.id}`, 30, 60_000)) {
        return sendJson(res, 429, { error: "Too many cancel requests. Try again shortly." });
      }
      let orderId = "";
      try {
        const raw = url.pathname.slice(
          "/api/btcpay/order/".length,
          url.pathname.length - "/cancel".length
        );
        orderId = decodeURIComponent(raw);
      } catch {
        return sendJson(res, 400, { error: "Invalid order id" });
      }
      const existing = getBtcpayInvoiceStmt.get(orderId) as BtcpayInvoiceRow | null;
      if (!existing || existing.player_id !== auth.player.id) {
        return sendJson(res, 404, { error: "Invoice not found" });
      }
      const synced = await syncBtcpayInvoice(orderId);
      if (!synced) return sendJson(res, 404, { error: "Invoice not found" });
      if (synced.credited_at) {
        return sendJson(res, 409, { error: "Order is already paid and credited" });
      }
      if (synced.status === "Invalid") {
        return sendJson(res, 200, {
          ok: true,
          orderId: synced.order_id,
          status: "Invalid",
          credited: false,
          message: "BTCPay invoice cancelled. No payment will be credited.",
        });
      }
      if (synced.status !== "New") {
        return sendJson(res, 409, {
          error: "This BTCPay invoice can no longer be cancelled",
        });
      }
      if (!BTCPAY_API_KEY || !synced.btcpay_invoice_id) {
        return sendJson(res, 503, { error: "BTCPay is not configured" });
      }
      let updated: BtcpayInvoiceApi;
      try {
        updated = await markBtcpayInvoiceInvalid(synced.btcpay_invoice_id);
      } catch (err) {
        console.error(
          "BTCPay cancel invoice failed:",
          err instanceof Error ? err.message : String(err)
        );
        return sendJson(res, 502, { error: "Could not cancel BTCPay invoice" });
      }
      const nextStatus =
        typeof updated?.status === "string" && updated.status ? updated.status : "Invalid";
      updateBtcpayInvoiceStateStmt.run(
        nextStatus,
        synced.expires_at,
        synced.monitoring_expires_at,
        synced.order_id
      );
      return sendJson(res, 200, {
        ok: true,
        orderId: synced.order_id,
        status: nextStatus,
        credited: false,
        message: "BTCPay invoice cancelled. No payment will be credited.",
      });
    }

    if (url.pathname === "/api/paypal/create-order" && req.method === "POST") {
      const auth = resolveRequestAuth(req);
      if (!auth) return sendJson(res, 401, { error: "Authentication required" });
      if (
        !allowRateLimit(`paypal-order:${auth.player.id}`, 10, 60_000) ||
        !allowRateLimit(`paypal-order-ip:${requestIp(req)}`, 30, 60_000)
      ) {
        return sendJson(res, 429, { error: "Too many checkout requests. Try again shortly." });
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
      if (!paypalConfigured()) {
        return sendJson(res, 503, { error: "PayPal is not configured" });
      }
      const orderId = randomUUID();
      const origin = requestOrigin(req);
      const returnURL = `${origin}/?paypal_order=${encodeURIComponent(orderId)}`;
      const cancelURL = `${origin}/?paypal_cancel=${encodeURIComponent(orderId)}`;
      let created: PaypalOrderApi;
      try {
        created = await createPaypalOrderApi({ pack, orderId, returnURL, cancelURL });
      } catch (err) {
        console.error(
          "PayPal create order failed:",
          err instanceof Error ? err.message : String(err)
        );
        return sendJson(res, 502, { error: "Could not create PayPal order" });
      }
      const paypalOrderId = typeof created?.id === "string" ? created.id : "";
      const checkoutLink = paypalApprovalLink(created);
      if (!paypalOrderId || !checkoutLink) {
        console.error("PayPal create order returned an invalid order");
        return sendJson(res, 502, { error: "PayPal returned an invalid order" });
      }
      const now = Date.now();
      const initialStatus =
        typeof created?.status === "string" && created.status ? created.status : "CREATED";
      try {
        insertPaypalOrderStmt.run(
          orderId,
          paypalOrderId,
          player.id,
          pack.id,
          pack.crystals,
          pack.amount,
          pack.currency,
          initialStatus,
          checkoutLink,
          now,
          now + PAYPAL_ORDER_TTL_MS
        );
      } catch (err) {
        console.error(
          "Failed to persist PayPal order:",
          err instanceof Error ? err.message : String(err)
        );
        return sendJson(res, 500, { error: "Could not record PayPal order" });
      }
      return sendJson(res, 200, {
        ok: true,
        orderId,
        paypalOrderId,
        checkoutLink,
        packId: pack.id,
        crystals: pack.crystals,
        amount: pack.amount,
        currency: pack.currency,
        status: initialStatus,
      });
    }

    if (url.pathname === "/api/paypal/orders" && req.method === "GET") {
      const auth = resolveRequestAuth(req);
      if (!auth) return sendJson(res, 401, { error: "Authentication required" });
      if (!allowRateLimit(`paypal-history:${auth.player.id}`, 60, 60_000)) {
        return sendJson(res, 429, { error: "Too many requests. Try again shortly." });
      }
      const playerId = auth.player.id;
      let rows = listPaypalOrdersByPlayerStmt.all(playerId) as PaypalOrderRow[];
      const now = Date.now();
      const toSync = rows
        .filter(
          (row) =>
            !row.credited_at &&
            row.paypal_order_id &&
            row.status !== "VOIDED" &&
            row.status !== "EXPIRED" &&
            row.status !== "CANCELLED" &&
            (!row.expires_at || row.expires_at > now)
        )
        .slice(0, 5);
      if (toSync.length > 0 && paypalConfigured()) {
        await Promise.allSettled(toSync.map((row) => syncPaypalOrder(row.order_id)));
        rows = listPaypalOrdersByPlayerStmt.all(playerId) as PaypalOrderRow[];
      }
      return sendJson(res, 200, {
        ok: true,
        orders: rows.map((row) => ({
          provider: "paypal",
          orderId: row.order_id,
          paypalOrderId: row.paypal_order_id,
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
          checkoutLink: row.approve_link,
        })),
      });
    }

    if (url.pathname.startsWith("/api/paypal/order/") && req.method === "GET") {
      const auth = resolveRequestAuth(req);
      if (!auth) return sendJson(res, 401, { error: "Authentication required" });
      if (!allowRateLimit(`paypal-order-status:${auth.player.id}`, 180, 60_000)) {
        return sendJson(res, 429, { error: "Too many status requests. Try again shortly." });
      }
      let orderId = "";
      try {
        orderId = decodeURIComponent(url.pathname.slice("/api/paypal/order/".length));
      } catch {
        return sendJson(res, 400, { error: "Invalid order id" });
      }
      const existing = getPaypalOrderStmt.get(orderId) as PaypalOrderRow | null;
      if (!existing || existing.player_id !== auth.player.id) {
        return sendJson(res, 404, { error: "PayPal order not found" });
      }
      const synced = await syncPaypalOrder(orderId);
      if (!synced) return sendJson(res, 404, { error: "PayPal order not found" });
      return sendJson(res, 200, paypalStatusPayload(synced));
    }

    if (
      url.pathname.startsWith("/api/paypal/order/") &&
      url.pathname.endsWith("/cancel") &&
      req.method === "POST"
    ) {
      const auth = resolveRequestAuth(req);
      if (!auth) return sendJson(res, 401, { error: "Authentication required" });
      if (!allowRateLimit(`paypal-cancel:${auth.player.id}`, 30, 60_000)) {
        return sendJson(res, 429, { error: "Too many cancel requests. Try again shortly." });
      }
      let orderId = "";
      try {
        const raw = url.pathname.slice(
          "/api/paypal/order/".length,
          url.pathname.length - "/cancel".length
        );
        orderId = decodeURIComponent(raw);
      } catch {
        return sendJson(res, 400, { error: "Invalid order id" });
      }
      const existing = getPaypalOrderStmt.get(orderId) as PaypalOrderRow | null;
      if (!existing || existing.player_id !== auth.player.id) {
        return sendJson(res, 404, { error: "PayPal order not found" });
      }
      if (existing.credited_at) {
        return sendJson(res, 409, { error: "Order is already paid and credited" });
      }
      if (existing.status === "CANCELLED") {
        return sendJson(res, 200, {
          ok: true,
          orderId: existing.order_id,
          status: "CANCELLED",
          credited: false,
          message: "PayPal order cancelled. No payment will be captured.",
        });
      }
      if (
        existing.status === "COMPLETED" ||
        existing.status === "VOIDED" ||
        existing.status === "EXPIRED"
      ) {
        return sendJson(res, 409, { error: "This PayPal order can no longer be cancelled" });
      }
      updatePaypalOrderStateStmt.run("CANCELLED", existing.approve_link, existing.order_id);
      return sendJson(res, 200, {
        ok: true,
        orderId: existing.order_id,
        status: "CANCELLED",
        credited: false,
        message: "PayPal order cancelled. No payment will be captured.",
      });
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
      res.writeHead(200, {
        "content-type": mime[ext] || "application/octet-stream",
        "cache-control": staticCacheControl(url.pathname, url.searchParams),
      });
      if (url.pathname === "/" || url.pathname === "/index.html") {
        res.end(renderVersionedIndexHtml(readFileSync(safePath, "utf8")));
        return;
      }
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
  ensureCurrentCatalogForPlayer(player.id);
  ensurePocketCatalogRows(player.id);

  socket.emit("init", {
    player,
    sessionId: auth.mode === "guest" ? player.sessionId : null,
    auth: {
      mode: auth.mode,
      passkeyCount: passkeyCountForPlayer(player.id),
    },
    stations: stations.map(publicStation),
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
      voiceIds: ID_VOICE_IDS,
    },
    clubhouse: crystalClubhouse,
    clubhouseConfig: {
      postDurationMs: CLUBHOUSE_POST_MS,
      rpCost: CLUBHOUSE_POST_RP_COST,
      ticketCost: CLUBHOUSE_POST_TICKET_COST,
    },
    printingShop,
    printingShopConfig: {
      paperSheetRpCost: PAPER_SHEET_RP_COST,
      paperStackMax: PAPER_STACK_MAX,
      postcardPaperSheetsRequired: CARDSTOCK_SHEETS_PER_POSTCARD,
      customPaperPriceRp: CUSTOM_PAPER_PRICE_RP,
      printBatchPostcards: PRINT_BATCH_POSTCARDS,
      printBatchRpCost: PRINT_BATCH_RP_COST,
    },
    paperStyles: paperStylesPayload(),
    paperShops: paperShopsPayload(),
    postage: POSTAGE,
    prices: priceState(),
    cassettes: playerCassettesFor(player.id),
    collectorBooks: collectorBooksStateFor(player.id),
    catalogs: catalogsForPlayer(player.id),
    cmcItems: catalogItemsFor(player),
    pocket: pocketItemsFor(player.id),
    train: trainSnapshot(trains[0]),
    trains: trains.map(trainSnapshot),
    people: peopleList(),
    mail: mailSummary(),
    letters: letters.filter(
      (l) =>
        l.from === player.id ||
        stationOwnedBy(l.toStationId, player.id) ||
        (l.toStationId === POST_OFFICE_ID && poBoxOwnerOf(l) === player.id) ||
        l.status === "trashed"
    ),
    config: { CRYSTAL_COST_LETTER, CRYSTAL_COST_STATION, RP_PER_TICKET, BUILD_TIME_MS, TRAIN_SPEED, POCKET_SLOTS, STATION_FIRE_AFTER_MS, STATION_EXPLODE_AFTER_MS, STATION_DISPLAY_CAPACITY },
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
    const newIssueDate = latestTuesdayIssueDate(gameNow());
    if (newIssueDate !== lastCatalogIssueDate) {
      lastCatalogIssueDate = newIssueDate;
      deliverWeeklyCatalogs(gameNow(), true);
    }
    io.emit("time:update", {
      serverNow: gameNow(),
      timeOffsetMs,
      skippedDays: amount,
    });
  });

  socket.on("dev:give-rp", () => {
    if (!IS_DEV) return;
    const p = socketPlayer(socket);
    p.rp += 100;
    savePlayer(p);
    socket.emit("player:update", p);
    socket.emit("dev:rp-given", { rp: p.rp });
  });

  socket.on("dev:random-postcard", () => {
    if (!IS_DEV) return;
    const pool = letters.filter(
      (l) => typeof l.imageData === "string" && l.imageData.length > 0
    );
    if (pool.length === 0) {
      return socket.emit("dev:random-postcard-result", { imageData: null });
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    socket.emit("dev:random-postcard-result", { imageData: pick.imageData });
  });

  socket.on("cassette:set-autoplay", ({ enabled }: { enabled?: boolean } = {}) => {
    const p = socketPlayer(socket);
    p.cassetteAutoplay = !!enabled;
    savePlayer(p);
    socket.emit("player:update", p);
  });

  socket.on("cassette:pocket", ({ cassetteId }: { cassetteId?: string } = {}) => {
    const p = socketPlayer(socket);
    const id = String(cassetteId || "");
    const cassette = cassettes.find((entry) => entry.id === id);
    if (!cassette) return socket.emit("error:msg", "That cassette is no longer available");
    const owned = (getUserCassettesStmt.all(p.id) as unknown as CassetteRow[]).some((row) => row.id === id);
    if (!owned) return socket.emit("error:msg", "You do not own that cassette");
    const slot = firstFreePocketSlot(p.id);
    if (slot < 0) {
      return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    }
    const now = gameNow();
    const decremented = decrementPlayerCassetteStmt.run(p.id, id);
    if (!decremented || Number(decremented.changes) < 1) {
      return socket.emit("error:msg", "You do not own that cassette");
    }
    let pkg = [...packages]
      .reverse()
      .find(
        (entry) =>
          entry.playerId === p.id &&
          entry.kind === "cassette" &&
          entry.refId === id &&
          entry.status === "equipped"
      );
    if (pkg) {
      pkg.status = "pocketed";
      pkg.pocketedAt = now;
      pkg.equippedAt = null;
      savePackage(pkg);
    } else {
      const person = people.get(p.id);
      pkg = {
        id: randomUUID(),
        playerId: p.id,
        kind: "cassette",
        refId: id,
        name: cassette.name,
        fromStationId: person ? person.stationId : POST_OFFICE_ID,
        toStationId: POST_OFFICE_ID,
        status: "pocketed",
        createdAt: now,
        deliveredAt: null,
        pocketedAt: now,
        equippedAt: null,
        pickedUpAt: null,
        trashedAt: null,
        trashLocationId: null,
      };
      packages.push(pkg);
      savePackage(pkg);
    }
    savePocketItem(p.id, slot, "cassette", pkg.id);
    emitCassettesUpdate(p.id);
    emitPocketUpdate(p.id);
    socket.emit("cassette:pocketed", { cassetteId: id, name: cassette.name, slot });
  });

  socket.on("catalog:collect", ({ issueDate }: { issueDate?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.aboard || person.stationId !== POST_OFFICE_ID) {
      return socket.emit("error:msg", "You must be at the Post Office to pick up mail from your PO Box");
    }
    const date = String(issueDate || "");
    const row = getPlayerCatalogStmt.get(p.id, date) as PlayerCatalogRow | null;
    if (!row || row.pocketed_at != null) {
      return socket.emit("error:msg", "That Chippy's Mailorder Catalog issue is not in your PO Box");
    }
    const slot = firstFreePocketSlot(p.id);
    if (slot < 0) {
      return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    }
    const now = gameNow();
    pocketPlayerCatalogStmt.run(now, p.id, date);
    savePocketItem(p.id, slot, "catalog", date);
    socket.emit("catalog:collected", { issueDate: date, slot });
    socket.emit("catalogs:update", catalogsForPlayer(p.id));
    emitPocketUpdate(p.id);
    notifyPoBox(p.id);
  });

  socket.on("catalog:read", ({ issueDate, slot: rawSlot }: { issueDate?: string; slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const date = String(issueDate || "");
    const row = getPlayerCatalogStmt.get(p.id, date) as PlayerCatalogRow | null;
    const copyRow = catalogActionRow(p.id, date, rawSlot);
    if (!row || !copyRow) {
      return socket.emit("error:msg", "Pick up that Chippy's Mailorder Catalog issue from your PO Box first");
    }
    const copyRef = catalogCopyRefForRow(copyRow, date);
    if (copyRef === date && (row.trashed_at != null || row.recycled_at != null)) {
      return socket.emit("error:msg", "Pick up that Chippy's Mailorder Catalog issue from your PO Box first");
    }
    openPlayerCatalogStmt.run(gameNow(), p.id, date);
    socket.emit("catalog:state", {
      issueDate: date,
      slot: copyRow.slot,
      copyRef,
      items: catalogItemsFor(p),
      bizAttached: !catalogCopyIsDetached(p.id, copyRef),
    });
  });

  socket.on("catalog:detach-biz", ({ issueDate, slot: rawSlot }: { issueDate?: string; slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const date = String(issueDate || "");
    const row = getPlayerCatalogStmt.get(p.id, date) as PlayerCatalogRow | null;
    const copyRow = catalogActionRow(p.id, date, rawSlot);
    if (!row || !copyRow) {
      return socket.emit("error:msg", "Pick up that Chippy's Mailorder Catalog issue from your PO Box first");
    }
    const copyRef = catalogCopyRefForRow(copyRow, date);
    if (copyRef === date && (row.trashed_at != null || row.recycled_at != null)) {
      return socket.emit("error:msg", "Pick up that Chippy's Mailorder Catalog issue from your PO Box first");
    }
    if (catalogCopyIsDetached(p.id, copyRef)) {
      return socket.emit("error:msg", "That Biz postcard is no longer attached to the catalog");
    }
    const blankSlot = firstFreePocketSlot(p.id);
    if (blankSlot < 0) {
      return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    }
    const now = gameNow();
    const detached = insertCatalogCopyDetachedStmt.run(p.id, copyRef, date, now, now);
    if (!detached || Number(detached.changes) < 1) {
      return socket.emit("error:msg", "That Biz postcard is no longer attached to the catalog");
    }
    if (copyRef === date) markLegacyCatalogRowDetachedStmt.run(now, now, p.id, date);
    savePocketStack(p.id, blankSlot, "blank_postcard", PAPER_STYLE_BIZ, 1);
    emitPocketUpdate(p.id);
    socket.emit("catalogs:update", catalogsForPlayer(p.id));
    socket.emit("catalog:state", {
      issueDate: date,
      slot: copyRow.slot,
      copyRef,
      items: catalogItemsFor(p),
      bizAttached: false,
    });
    socket.emit("catalog:biz-detached", {
      issueDate: date,
      slot: copyRow.slot,
      copyRef,
      bizPostcards: p.bizPostcards,
      blankSlot,
      paper: PAPER_STYLE_BIZ,
    });
  });

  socket.on("catalog:trash", ({ issueDate, slot: rawSlot }: { issueDate?: string; slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const date = String(issueDate || "");
    const row = catalogActionRow(p.id, date, rawSlot);
    if (!row) return socket.emit("error:msg", "That Chippy's Mailorder Catalog issue is not in your pocket");
    const isExtra = String(row.item_ref || "").startsWith("extra:");
    if (isExtra) {
      trashPocketStack(p, row, "catalog_extra", "Chippy's Mailorder Catalog", `Issue ${date}`, 1, String(row.item_ref || ""));
      socket.emit("catalog:trashed", { issueDate: date });
      return;
    }
    const person = people.get(p.id);
    const now = gameNow();
    trashPlayerCatalogStmt.run(now, person ? person.stationId : null, p.id, date);
    clearPocketSlot(p.id, row.slot);
    emitPocketUpdate(p.id);
    socket.emit("catalogs:update", catalogsForPlayer(p.id));
    socket.emit("catalog:trashed", { issueDate: date });
    notifyTrash();
  });

  socket.on("catalog:recycle", ({ issueDate, slot: rawSlot }: { issueDate?: string; slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const date = String(issueDate || "");
    const row = catalogActionRow(p.id, date, rawSlot);
    if (!row) return socket.emit("error:msg", "That Chippy's Mailorder Catalog issue is not in your pocket");
    const isExtra = String(row.item_ref || "").startsWith("extra:");
    if (!isExtra) recyclePlayerCatalogStmt.run(gameNow(), p.id, date);
    clearPocketSlot(p.id, row.slot);
    p.rp += CATALOG_RECYCLE_RP;
    savePlayer(p);
    socket.emit("player:update", p);
    emitPocketUpdate(p.id);
    socket.emit("catalogs:update", catalogsForPlayer(p.id));
    socket.emit("catalog:recycled", { issueDate: date, rp: p.rp });
  });

  socket.on("catalog:pick-extra", () => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person || person.aboard || person.stationId !== POST_OFFICE_ID) {
      return socket.emit("error:msg", "You must be at the Post Office to pick up an extra Chippy's Mailorder Catalog");
    }
    const today = new Date(gameNow()).toISOString().slice(0, 10);
    if (p.catalogPickupDay === today) {
      return socket.emit("error:msg", "One per customer per day.");
    }
    const slot = firstFreePocketSlot(p.id);
    if (slot < 0) return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    ensureCurrentCatalogForPlayer(p.id);
    const issueDate = latestTuesdayIssueDate(gameNow());
    savePocketItem(p.id, slot, "catalog", `extra:${issueDate}:${randomUUID()}`);
    p.catalogPickupDay = today;
    savePlayer(p);
    socket.emit("player:update", p);
    emitPocketUpdate(p.id);
    socket.emit("catalog:extra-picked", { issueDate, slot });
  });


  socket.on("package:collect", ({ packageId }: { packageId?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.aboard || person.stationId !== POST_OFFICE_ID) {
      return socket.emit("error:msg", "You must be at the Post Office to pick up mail from your PO Box");
    }
    const pkg = packages.find((entry) => entry.id === packageId && entry.playerId === p.id);
    if (!pkg || pkg.status !== "delivered") {
      return socket.emit("error:msg", "That package is not in your PO Box");
    }
    const now = gameNow();
    const slot = firstFreePocketSlot(p.id);
    if (slot < 0) {
      return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    }
    if (pkg.kind === "book") {
      const def = bookDefinitionFor(pkg.refId);
      if (!def) return socket.emit("error:msg", "That collector book is no longer available");
      pkg.status = "pocketed";
      pkg.pocketedAt = now;
      savePackage(pkg);
      savePocketItem(p.id, slot, "book", pkg.id);
      socket.emit("package:collected", { packageId: pkg.id, kind: pkg.kind, name: pkg.name, slot });
      emitPocketUpdate(p.id);
      notifyPoBox(p.id);
      return;
    }
    const cassette = cassettes.find((entry) => entry.id === pkg.refId);
    if (!cassette) return socket.emit("error:msg", "That cassette is no longer available");
    pkg.status = "pocketed";
    pkg.pocketedAt = now;
    savePackage(pkg);
    savePocketItem(p.id, slot, "cassette", pkg.id);
    socket.emit("package:collected", { packageId: pkg.id, kind: pkg.kind, name: pkg.name, slot });
    emitPocketUpdate(p.id);
    notifyPoBox(p.id);
  });

  socket.on("package:equip", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const slotIdx = Number(slot);
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a cassette from your pocket");
    }
    const row = pocketRowAt(p.id, slotIdx);
    if (!row || (row.kind || "postcard") !== "cassette") {
      return socket.emit("error:msg", "Choose a cassette from your pocket");
    }
    const pkg = packages.find(
      (entry) => entry.id === row.item_ref && entry.playerId === p.id && entry.status === "pocketed"
    );
    if (!pkg) return socket.emit("error:msg", "Cassette not found in your pocket");
    const cassette = cassettes.find((entry) => entry.id === pkg.refId);
    if (!cassette) return socket.emit("error:msg", "That cassette is no longer available");
    const now = gameNow();
    purchasePlayerCassetteStmt.run(p.id, cassette.id, now);
    pkg.status = "equipped";
    pkg.equippedAt = now;
    savePackage(pkg);
    clearPocketSlot(p.id, slotIdx);
    emitCassettesUpdate(p.id);
    emitPocketUpdate(p.id);
    socket.emit("package:equipped", {
      packageId: pkg.id,
      cassetteId: cassette.id,
      name: cassette.name,
    });
  });

  socket.on("package:trash", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const slotIdx = Number(slot);
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a cassette from your pocket");
    }
    const row = pocketRowAt(p.id, slotIdx);
    if (!row || (row.kind || "postcard") !== "cassette") {
      return socket.emit("error:msg", "Choose a cassette from your pocket");
    }
    const pkg = packages.find(
      (entry) => entry.id === row.item_ref && entry.playerId === p.id && entry.status === "pocketed"
    );
    if (!pkg) return socket.emit("error:msg", "Cassette not found in your pocket");
    const person = people.get(p.id);
    const now = gameNow();
    pkg.status = "trashed";
    pkg.trashedAt = now;
    pkg.trashLocationId = person ? person.stationId : null;
    savePackage(pkg);
    clearPocketSlot(p.id, slotIdx);
    emitPocketUpdate(p.id);
    socket.emit("package:trashed", { packageId: pkg.id, name: pkg.name });
    notifyTrash();
  });

  socket.on("collectorBook:equip", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const slotIdx = Number(slot);
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a collector book from your pocket");
    }
    const row = pocketRowAt(p.id, slotIdx);
    if (!row || (row.kind || "postcard") !== "book") {
      return socket.emit("error:msg", "Choose a collector book from your pocket");
    }
    const pkg = packages.find(
      (entry) =>
        entry.id === row.item_ref &&
        entry.playerId === p.id &&
        entry.kind === "book" &&
        entry.status === "pocketed"
    );
    if (!pkg) return socket.emit("error:msg", "That collector book is no longer available");
    const def = bookDefinitionFor(pkg.refId);
    if (!def) return socket.emit("error:msg", "That collector book is no longer available");
    const now = gameNow();
    let bookRow = getPlayerBookByPackageStmt.get(p.id, pkg.id) as PlayerBookRow | null;
    let bookId = bookRow?.id || "";
    if (!bookRow) {
      bookId = `book-${randomUUID()}`;
      const storedSeriesKey = uniqueBookSeriesKey(p.id, def.seriesKey);
      insertPlayerBookStmt.run(
        bookId,
        p.id,
        storedSeriesKey,
        def.kind,
        pkg.name || def.name,
        now,
        pkg.id,
        1
      );
    } else {
      setPlayerBookEquippedStmt.run(1, pkg.id, bookRow.id, p.id);
    }
    pkg.status = "equipped";
    pkg.equippedAt = now;
    savePackage(pkg);
    clearPocketSlot(p.id, slotIdx);
    emitPocketUpdate(p.id);
    emitCollectorBooksUpdate(p.id);
    socket.emit("collectorBook:equipped", {
      bookId,
      name: pkg.name || def.name,
      message: `${pkg.name || def.name} equipped in your Stamp Collector Books.`,
    });
  });

  socket.on("collectorBook:unequip", ({ bookId }: { bookId?: string } = {}) => {
    const p = socketPlayer(socket);
    const bookRow = typeof bookId === "string"
      ? (getPlayerBookStmt.get(bookId, p.id) as PlayerBookRow | null)
      : null;
    if (!bookRow || Number(bookRow.equipped ?? 1) !== 1) {
      return socket.emit("error:msg", "Collector book not found");
    }
    const slot = firstFreePocketSlot(p.id);
    if (slot < 0) return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    const now = gameNow();
    const baseSeriesKey = String(bookRow.series_key || "").split("#")[0];
    let pkg = bookRow.package_id
      ? packages.find(
          (entry) =>
            entry.id === bookRow.package_id &&
            entry.playerId === p.id &&
            entry.kind === "book"
        )
      : undefined;
    if (!pkg) {
      pkg = {
        id: randomUUID(),
        playerId: p.id,
        kind: "book",
        refId: baseSeriesKey,
        name: bookRow.name,
        fromStationId: POST_OFFICE_ID,
        toStationId: POST_OFFICE_ID,
        status: "pocketed",
        createdAt: now,
        deliveredAt: null,
        pocketedAt: now,
        equippedAt: null,
        pickedUpAt: null,
        trashedAt: null,
        trashLocationId: null,
      };
      packages.push(pkg);
    } else {
      pkg.status = "pocketed";
      pkg.pocketedAt = now;
      pkg.equippedAt = null;
      pkg.trashedAt = null;
      pkg.trashLocationId = null;
    }
    savePackage(pkg);
    setPlayerBookEquippedStmt.run(0, pkg.id, bookRow.id, p.id);
    savePocketItem(p.id, slot, "book", pkg.id);
    emitPocketUpdate(p.id);
    emitCollectorBooksUpdate(p.id);
    socket.emit("collectorBook:unequipped", {
      bookId: bookRow.id,
      name: bookRow.name,
      slot,
      message: `${bookRow.name} unequipped and moved to your pocket.`,
    });
  });

  socket.on("collectorBook:trash", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const slotIdx = Number(slot);
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a collector book from your pocket");
    }
    const row = pocketRowAt(p.id, slotIdx);
    if (!row || (row.kind || "postcard") !== "book") {
      return socket.emit("error:msg", "Choose a collector book from your pocket");
    }
    const pkg = packages.find(
      (entry) =>
        entry.id === row.item_ref &&
        entry.playerId === p.id &&
        entry.kind === "book" &&
        entry.status === "pocketed"
    );
    if (!pkg) return socket.emit("error:msg", "That collector book is no longer available");
    const person = people.get(p.id);
    const now = gameNow();
    pkg.status = "trashed";
    pkg.trashedAt = now;
    pkg.trashLocationId = person ? person.stationId : null;
    savePackage(pkg);
    clearPocketSlot(p.id, slotIdx);
    emitPocketUpdate(p.id);
    notifyTrash();
    socket.emit("package:trashed", { packageId: pkg.id, name: pkg.name });
  });

  socket.on("collectorBook:recycle", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const slotIdx = Number(slot);
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= POCKET_SLOTS) {
      return socket.emit("error:msg", "Choose a collector book from your pocket");
    }
    const row = pocketRowAt(p.id, slotIdx);
    if (!row || (row.kind || "postcard") !== "book") {
      return socket.emit("error:msg", "Choose a collector book from your pocket");
    }
    const pkg = packages.find(
      (entry) =>
        entry.id === row.item_ref &&
        entry.playerId === p.id &&
        entry.kind === "book" &&
        entry.status === "pocketed"
    );
    if (!pkg) return socket.emit("error:msg", "That collector book is no longer available");
    pkg.status = "recycled";
    pkg.trashedAt = null;
    pkg.trashLocationId = null;
    savePackage(pkg);
    clearPocketSlot(p.id, slotIdx);
    p.rp += BOOK_RECYCLE_RP;
    savePlayer(p);
    socket.emit("player:update", p);
    emitPocketUpdate(p.id);
    socket.emit("collectorBook:recycled", {
      packageId: pkg.id,
      name: pkg.name,
      rp: p.rp,
      gained: BOOK_RECYCLE_RP,
      message: `Recycled ${pkg.name || "collector book"} for ${BOOK_RECYCLE_RP} RP.`,
    });
  });

  socket.on("collectorBook:place", ({ bookId, slotIndex, sourceKind, sourceId }: { bookId?: string; slotIndex?: number; sourceKind?: string; sourceId?: string } = {}) => {
    const p = socketPlayer(socket);
    const bookRow = typeof bookId === "string"
      ? (getPlayerBookStmt.get(bookId, p.id) as PlayerBookRow | null)
      : null;
    if (!bookRow) return socket.emit("error:msg", "Collector book not found");
    const def = bookDefinitionFor(bookRow.series_key);
    if (!def) return socket.emit("error:msg", "Collector book not found");
    const index = Number(slotIndex);
    if (!Number.isInteger(index) || index < 0 || index >= def.stampIds.length) {
      return socket.emit("error:msg", "Invalid collector book slot");
    }
    const expectedStampId = def.stampIds[index];
    if (getActiveBookSlotStmt.get(bookRow.id, index)) {
      return socket.emit("error:msg", "That collector book slot is already filled");
    }
    if (sourceKind === "stamp") {
      const stampId = String(sourceId || "");
      if (stampId !== expectedStampId) {
        return socket.emit("error:msg", "That stamp does not belong in this slot");
      }
      const have = p.stamps[stampId] || 0;
      if (have < 1) return socket.emit("error:msg", "You don't have that stamp in your inventory");
      p.stamps[stampId] = have - 1;
      setStampCount(p.id, stampId, have - 1);
      savePlayer(p);
      upsertBookSlotStmt.run(bookRow.id, index, p.id, "stamp", stampId, null, gameNow());
      socket.emit("player:update", p);
    } else if (sourceKind === "cancelled") {
      const collectible = p.cancelledStamps.find((entry) => entry.id === sourceId);
      if (!collectible) return socket.emit("error:msg", "That cancelled stamp is not available");
      if (collectible.stampId !== expectedStampId) {
        return socket.emit("error:msg", "That stamp does not belong in this slot");
      }
      updateCancelledStampBookStmt.run(bookRow.id, index, collectible.id, p.id);
      upsertBookSlotStmt.run(
        bookRow.id,
        index,
        p.id,
        "cancelled",
        collectible.stampId,
        collectible.id,
        gameNow()
      );
      p.cancelledStamps = cancelledStampsFor(p.id);
      savePlayer(p);
      socket.emit("player:update", p);
    } else {
      return socket.emit("error:msg", "Choose a stamp to put in the collector book");
    }
    emitCollectorBooksUpdate(p.id);
  });

  socket.on("collectorBook:remove", ({ bookId, slotIndex }: { bookId?: string; slotIndex?: number } = {}) => {
    const p = socketPlayer(socket);
    const bookRow = typeof bookId === "string"
      ? (getPlayerBookStmt.get(bookId, p.id) as PlayerBookRow | null)
      : null;
    if (!bookRow) return socket.emit("error:msg", "Collector book not found");
    const index = Number(slotIndex);
    if (!Number.isInteger(index) || index < 0) {
      return socket.emit("error:msg", "Invalid collector book slot");
    }
    const slotRow = getActiveBookSlotStmt.get(bookRow.id, index) as BookSlotRow | null;
    if (!slotRow) return socket.emit("error:msg", "That collector book slot is empty");
    if (slotRow.kind === "cancelled" && slotRow.cancelled_stamp_id) {
      updateCancelledStampBookStmt.run(null, null, slotRow.cancelled_stamp_id, p.id);
      p.cancelledStamps = cancelledStampsFor(p.id);
    } else {
      const stampId = slotRow.stamp_id;
      if (stampById.has(stampId)) {
        p.stamps[stampId] = (p.stamps[stampId] || 0) + 1;
        setStampCount(p.id, stampId, p.stamps[stampId]);
        if (Array.isArray(p.stampOrder) && !p.stampOrder.includes(stampId)) p.stampOrder.push(stampId);
      }
    }
    deactivateBookSlotStmt.run(bookRow.id, index, p.id);
    savePlayer(p);
    socket.emit("player:update", p);
    emitCollectorBooksUpdate(p.id);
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
    emitPocketUpdate(p.id);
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

  socket.on("idoffice:set-voice", ({ voiceId }: { voiceId?: number } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person || person.stationId !== ID_OFFICE_ID || person.aboard) {
      return socket.emit("error:msg", "You must be at the ID Office to change your voice");
    }
    const voice = Number(voiceId);
    if (!Number.isInteger(voice) || !ID_VOICE_ID_SET.has(voice)) {
      return socket.emit("error:msg", "Invalid voice");
    }
    p.voiceId = voice;
    person.voiceId = voice;
    persistPerson(person);
    socket.emit("player:update", p);
    io.emit("people:update", peopleList());
    socket.emit("idoffice:voice-set", { voiceId: voice });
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
    io.emit("station:update", publicStation(s));
    socket.emit("player:update", p);
    emitPaperCatalogUpdate();
  });

  socket.on("station:display-add-stamp", ({ stationId, stampId }: { stationId?: number; stampId?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    const s = stationById(Number(stationId));
    if (!s) return socket.emit("error:msg", "Station not found");
    if (!person || person.aboard || person.stationId !== s.id) {
      return socket.emit("error:msg", "You must be at this station to manage the display case");
    }
    if (!s.owner || s.owner === "GM" || s.owner !== p.id) {
      return socket.emit("error:msg", "Only the station owner can manage the display case");
    }
    if (s.status !== "active") return socket.emit("error:msg", "This station is not ready for a display case");
    if (!Array.isArray(s.display)) s.display = [];
    if (s.display.length >= STATION_DISPLAY_CAPACITY) {
      return socket.emit("error:msg", `The display case is full (${STATION_DISPLAY_CAPACITY} items)`);
    }
    if (typeof stampId !== "string" || !stampById.has(stampId)) {
      return socket.emit("error:msg", "Stamp not found");
    }
    const have = p.stamps[stampId] || 0;
    if (have < 1) return socket.emit("error:msg", "You don't have that stamp in your inventory");
    p.stamps[stampId] = have - 1;
    setStampCount(p.id, stampId, have - 1);
    savePlayer(p);
    s.display.push({ id: randomUUID(), kind: "stamp", stampId });
    saveStation(s);
    socket.emit("player:update", p);
    io.emit("station:update", publicStation(s));
  });

  socket.on("station:display-add-postcard", ({ stationId, slot }: { stationId?: number; slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    const s = stationById(Number(stationId));
    if (!s) return socket.emit("error:msg", "Station not found");
    if (!person || person.aboard || person.stationId !== s.id) {
      return socket.emit("error:msg", "You must be at this station to manage the display case");
    }
    if (!s.owner || s.owner === "GM" || s.owner !== p.id) {
      return socket.emit("error:msg", "Only the station owner can manage the display case");
    }
    if (s.status !== "active") return socket.emit("error:msg", "This station is not ready for a display case");
    if (!Array.isArray(s.display)) s.display = [];
    if (s.display.length >= STATION_DISPLAY_CAPACITY) {
      return socket.emit("error:msg", `The display case is full (${STATION_DISPLAY_CAPACITY} items)`);
    }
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
    letter.status = "displayed";
    saveLetter(letter);
    savePocketSlot(p.id, slotIdx, null, false);
    s.display.push({ id: randomUUID(), kind: "postcard", letterId: letter.id });
    saveStation(s);
    emitPocketUpdate(p.id);
    io.emit("station:update", publicStation(s));
  });

  socket.on("station:display-reorder", ({ stationId, ids }: { stationId?: number; ids?: unknown } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    const s = stationById(Number(stationId));
    if (!s) return socket.emit("error:msg", "Station not found");
    if (!person || person.aboard || person.stationId !== s.id) {
      return socket.emit("error:msg", "You must be at this station to manage the display case");
    }
    if (!s.owner || s.owner === "GM" || s.owner !== p.id) {
      return socket.emit("error:msg", "Only the station owner can manage the display case");
    }
    if (!Array.isArray(s.display)) s.display = [];
    const current = s.display.map((item) => item.id);
    if (
      !Array.isArray(ids) ||
      ids.length !== current.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || !current.includes(id))
    ) {
      return socket.emit("error:msg", "Invalid display case order");
    }
    const byId = new Map(s.display.map((item) => [item.id, item]));
    s.display = (ids as string[]).map((id) => byId.get(id)!).filter(Boolean);
    saveStation(s);
    io.emit("station:update", publicStation(s));
  });

  socket.on("station:display-remove", ({ stationId, itemId }: { stationId?: number; itemId?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    const s = stationById(Number(stationId));
    if (!s) return socket.emit("error:msg", "Station not found");
    if (!person || person.aboard || person.stationId !== s.id) {
      return socket.emit("error:msg", "You must be at this station to manage the display case");
    }
    if (!s.owner || s.owner === "GM" || s.owner !== p.id) {
      return socket.emit("error:msg", "Only the station owner can manage the display case");
    }
    if (!Array.isArray(s.display)) s.display = [];
    const idx = s.display.findIndex((item) => item.id === itemId);
    if (idx < 0) return socket.emit("error:msg", "Display case item not found");
    const item = s.display[idx];
    if (item.kind === "postcard" && item.letterId) {
      const letter = letters.find((l) => l.id === item.letterId);
      if (!letter || letter.status !== "displayed") {
        return socket.emit("error:msg", "Postcard not found in the display case");
      }
      const freeSlot = firstFreePocketSlot(p.id);
      if (freeSlot < 0) {
        return socket.emit("error:msg", "Your pocket is full, so this postcard cannot be returned yet");
      }
      letter.status = "pocketed";
      saveLetter(letter);
      savePocketSlot(p.id, freeSlot, letter.id, true);
      emitPocketUpdate(p.id);
    } else if (item.kind === "stamp" && item.stampId) {
      p.stamps[item.stampId] = (p.stamps[item.stampId] || 0) + 1;
      setStampCount(p.id, item.stampId, p.stamps[item.stampId]);
      if (Array.isArray(p.stampOrder) && !p.stampOrder.includes(item.stampId) && stampById.has(item.stampId)) {
        p.stampOrder.push(item.stampId);
      }
      savePlayer(p);
      socket.emit("player:update", p);
    }
    s.display.splice(idx, 1);
    saveStation(s);
    io.emit("station:update", publicStation(s));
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
    const now = gameNow();
    const dropPools = new Map<string, StampDef[]>();
    for (const r of POSTAGE.rarities) {
      const pool = (stampsByRarity.get(r.id) || []).filter((stamp) =>
        isStampDropEligible(stamp, now)
      );
      if (pool.length > 0) dropPools.set(r.id, pool);
    }
    const rarities = POSTAGE.rarities.filter((r) => (dropPools.get(r.id) || []).length > 0);
    if (rarities.length === 0) {
      return socket.emit("error:msg", "No postage designs are currently in circulation");
    }
    const rarityRank = new Map(rarities.map((r, i) => [r.id, i]));
    const totalWeight = rarities.reduce(
      (sum, r) => sum + Math.max(0, Number(r.weight) || 0),
      0
    );
    const rollOne = (): StampDef => {
      let chosenRarity = rarities[rarities.length - 1];
      if (totalWeight > 0) {
        let roll = Math.random() * totalWeight;
        for (const r of rarities) {
          roll -= Math.max(0, Number(r.weight) || 0);
          if (roll <= 0) {
            chosenRarity = r;
            break;
          }
        }
      } else {
        chosenRarity = rarities[Math.floor(Math.random() * rarities.length)];
      }
      const list = dropPools.get(chosenRarity.id) || [];
      return weightedStampPick(list) || list[0];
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
      const stamp: StampDef = {
        id,
        name: serialName,
        rarity: rarity.id,
        art: artData,
        playerMade: true,
      };
      const grade = Math.max(0, Math.floor(Number(resolved.letter.gradeRating) || 0));
      const payout = designSalePayout(grade);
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
      {
        let series = playerStampSeries.get(p.name);
        if (!series) {
          series = { baseName: p.name, stamps: [] };
          playerStampSeries.set(p.name, series);
        }
        series.stamps.push({ id: stamp.id, serialNumber });
      }
      p.soldDesigns = serialNumber;
      p.crystals += payout;
      resolved.letter.status = "sold";
      saveLetter(resolved.letter);
      savePocketSlot(p.id, resolved.slot, null, false);
      savePlayer(p);
      socket.emit("player:update", p);
      emitPocketUpdate(p.id);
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
    if (letter.paper === "biz") {
      return socket.emit("error:msg", "Biz postcards cannot be graded");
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
    emitPocketUpdate(p.id);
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

  socket.on("letter:send", ({ toStationId, imageData, postageImageData, toRandom, stampId, reusedLetterId, paper, paperStyleEdit, blankSlot, postageSlots, mailorderForm }: { toStationId?: number; imageData: string; postageImageData?: string; toRandom?: boolean; stampId?: string; reusedLetterId?: string; paper?: string; paperStyleEdit?: boolean; blankSlot?: number; postageSlots?: unknown; mailorderForm?: unknown }) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (person.aboard) return socket.emit("error:msg", "You're on the train - wait until you arrive to send postcards");
    if (!imageData || typeof imageData !== "string" || imageData.length < 50) {
      return socket.emit("error:msg", "Draw a postcard first");
    }
    let targetId = toStationId;
    if (toRandom || targetId === undefined || targetId === null) {
      const candidates = stations.filter((s) => s.status === "gm" || s.status === "active");
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      targetId = pick?.id ?? 0;
    }
    const resolvedTargetId = Number(targetId);
    let targetStation: Station | null = null;
    if (resolvedTargetId !== POST_OFFICE_ID && !isPublicMailBuilding(resolvedTargetId)) {
      const target = stationById(resolvedTargetId);
      if (!target || (target.status !== "gm" && target.status !== "active" && target.status !== "building")) {
        return socket.emit("error:msg", "Destination station not available");
      }
      targetStation = target;
    }
    const targetLocationId =
      resolvedTargetId === POST_OFFICE_ID || isPublicMailBuilding(resolvedTargetId)
        ? resolvedTargetId
        : targetStation!.id;
    // If this postcard was loaded from the pocket, resolve it before consuming
    // stamps, and enforce the 64-stamp / 64-cancellation limit for Alpha cards.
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
    const chosenPaper = reusedLetter ? reusedLetter.paper : normalizePostcardPaper(paper);
    const isBiz = chosenPaper === "biz";
    let blankRow: PocketRow | null = null;
    if (!reusedLetter) {
      blankRow = findBlankPostcardRow(p, chosenPaper, blankSlot);
      if (!blankRow) {
        return socket.emit("error:msg", isBiz ? "You are out of biz postcards!" : "You are out of postcards!");
      }
    }
    let nextMailorderForm = isBiz
      ? (mailorderForm === undefined && reusedLetter
          ? parseMailorderForm(reusedLetter.mailorderForm)
          : parseMailorderForm(mailorderForm))
      : [];
    if (isBiz && nextMailorderForm.length === 0) {
      nextMailorderForm = catalogItemsFor(p)
        .map((item) => String(item.id || ""))
        .filter(Boolean)
        .slice(0, CMC_MAX_ITEMS);
    }
    let normalStamp: StampDef | undefined;
    let oldStamps: string[] = [];
    let oldCancels: CancelLayer[] = [];
    let nextPostageSlots: (string | null)[] = [null, null, null, null, null];
    if (!isBiz) {
      normalStamp = typeof stampId === "string" ? stampById.get(stampId) : undefined;
      if (!normalStamp) return socket.emit("error:msg", "Affix a postage stamp before sending your postcard");
      const have = p.stamps[normalStamp.id] || 0;
      if (have < 1) return socket.emit("error:msg", "You don't have that stamp in your inventory");
      oldStamps = reusedLetter ? letterStampsOf(reusedLetter) : [];
      oldCancels = reusedLetter ? ensureLetterCancels(reusedLetter) : [];
      if (
        reusedLetter &&
        (oldStamps.length >= MAX_POSTCARD_STAMPS || oldCancels.length >= MAX_POSTCARD_CANCELS)
      ) {
        return socket.emit(
          "error:msg",
          "This postcard is damaged and unfit to send through the mail."
        );
      }
    } else {
      nextPostageSlots =
        postageSlots === undefined && reusedLetter
          ? parsePostageSlots(reusedLetter.postageSlots)
          : normalizePostageSlots(postageSlots);
    }
    if (!isBiz && normalStamp) {
      // Sending an Alpha postcard costs no crystals - the affixed stamp is consumed instead.
      const have = p.stamps[normalStamp.id] || 0;
      p.stamps[normalStamp.id] = have - 1;
      setStampCount(p.id, normalStamp.id, have - 1);
    } else if (isBiz) {
      if (targetLocationId === CLUBHOUSE_ID) {
        const needed = new Map<string, number>();
        for (const id of nextPostageSlots) {
          if (id) needed.set(id, (needed.get(id) || 0) + 1);
        }
        for (const [id, count] of needed) {
          if ((p.stamps[id] || 0) < count) {
            return socket.emit("error:msg", "You don't have those stamps in your inventory");
          }
        }
        for (const [id, count] of needed) {
          p.stamps[id] = (p.stamps[id] || 0) - count;
          setStampCount(p.id, id, p.stamps[id]);
        }
      } else {
        const firstStampId = nextPostageSlots.find((id): id is string => !!id) || null;
        if (!firstStampId) {
          return socket.emit("error:msg", "Affix a postage stamp before sending your postcard");
        }
        const have = p.stamps[firstStampId] || 0;
        if (have < 1) return socket.emit("error:msg", "You don't have that stamp in your inventory");
        p.stamps[firstStampId] = have - 1;
        setStampCount(p.id, firstStampId, have - 1);
      }
    }
    // Reused Alpha pocket postcards keep all previous stamps and cancellation marks;
    // the new stamp and a new random cancellation mark are added atop the stacks.
    const letter: Letter = {
      id: randomUUID(),
      from: p.id,
      fromName: p.name,
      fromStationId: person.stationId,
      toStationId: targetLocationId,
      imageData,
      paper: chosenPaper,
      stampId: !isBiz && normalStamp ? normalStamp.id : null,
      stamps: !isBiz && normalStamp ? [...oldStamps, normalStamp.id] : [],
      cancels:
        !isBiz && normalStamp
          ? [...oldCancels.map((c) => ({ ...c })), freshCancelLayer()]
          : [],
      postageSlots: isBiz ? nextPostageSlots : [null, null, null, null, null],
      mailorderForm: nextMailorderForm,
      mailorderError: null,
      affixedStampId: null,
      gradeRating: !isBiz ? reusedLetter?.gradeRating ?? null : null,
      gradedAt: !isBiz ? reusedLetter?.gradedAt ?? null : null,
      createdAt: gameNow(),
      deliveredAt: null,
      poBoxOwner: targetLocationId === POST_OFFICE_ID ? p.id : null,
      status: "waiting",
    };
    letters.push(letter);
    saveLetter(letter);
    let pocketDirty = false;
    if (blankRow) {
      consumeBlankPostcardRow(p.id, blankRow);
      emitPaperCatalogUpdate();
      pocketDirty = true;
    }
    if (reusedLetter && reusedSlot >= 0) {
      reusedLetter.status = "reused";
      saveLetter(reusedLetter);
      savePocketSlot(p.id, reusedSlot, null, false);
      pocketDirty = true;
    }
    if (pocketDirty) emitPocketUpdate(p.id);
    if (paperStyleEdit === true) {
      updateCustomPaperStyleFromLetter(p, chosenPaper, imageData, postageImageData);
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
    const freeSlot = firstFreePocketSlot(p.id);
    if (freeSlot < 0) {
      return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    }
    l.status = "pocketed";
    saveLetter(l);
    savePocketSlot(p.id, freeSlot, l.id, true);
    socket.emit("letter:pocketed", { letterId: l.id, slot: freeSlot });
    emitPocketUpdate(p.id);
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
      emitPocketUpdate(p.id);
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
      paper: letter.paper,
      toStationId: letter.toStationId,
      stampId: stamps.length > 0 ? stamps[stamps.length - 1] : null,
      stamps,
      cancels: cancels.map((c) => ({ ...c })),
      postageSlots: parsePostageSlots(letter.postageSlots),
      mailorderForm: parseMailorderForm(letter.mailorderForm),
      mailorderError: parseMailorderError(letter.mailorderError),
      affixedStampId: letter.affixedStampId ?? null,
      gradeRating: letter.gradeRating ?? null,
      gradedAt: letter.gradedAt ?? null,
    });
  });

  socket.on("postcard:pocket", ({ imageData, postageImageData, reusedLetterId, toStationId, affixedStampId, paper, paperStyleEdit, blankSlot, postageSlots, mailorderForm }: { imageData?: string; postageImageData?: string; reusedLetterId?: string; toStationId?: number; affixedStampId?: string | null; paper?: string; paperStyleEdit?: boolean; blankSlot?: number; postageSlots?: unknown; mailorderForm?: unknown }) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (!imageData || typeof imageData !== "string" || imageData.length < 50) {
      return socket.emit("error:msg", "Draw a postcard first");
    }
    const requestedPaper = normalizePostcardPaper(paper);
    if (
      paperStyleEdit === true &&
      !reusedLetterId &&
      requestedPaper.startsWith(CUSTOM_PAPER_PREFIX)
    ) {
      const styleRow = getPaperStyleStmt.get(requestedPaper) as PaperStyleRow | null;
      if (!styleRow || !styleRow.active || styleRow.owner_id !== p.id) {
        return socket.emit("error:msg", "That paper style is no longer available");
      }
      updateCustomPaperStyleFromLetter(p, requestedPaper, imageData, postageImageData);
      const rows = pocketActiveRows(p.id);
      const existingStyle = rows.find(
        (row) =>
          (row.kind || "postcard") === "paper_style" &&
          String(row.item_ref || "") === requestedPaper
      );
      let targetSlot = existingStyle ? existingStyle.slot : -1;
      if (targetSlot < 0) {
        const requestedSlot = Number(blankSlot);
        if (
          Number.isInteger(requestedSlot) &&
          requestedSlot >= 0 &&
          requestedSlot < POCKET_SLOTS &&
          !pocketRowAt(p.id, requestedSlot)
        ) {
          targetSlot = requestedSlot;
        }
      }
      if (targetSlot < 0) targetSlot = firstFreePocketSlot(p.id);
      if (targetSlot < 0) {
        return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
      }
      savePocketStack(p.id, targetSlot, "paper_style", requestedPaper, 1);
      emitPocketUpdate(p.id);
      emitPaperCatalogUpdate();
      socket.emit("postcard:pocketed", {
        letterId: null,
        slot: targetSlot,
        updated: !!existingStyle,
        paperStyle: true,
        styleId: requestedPaper,
        paper: requestedPaper,
        postcards: p.postcards,
        bizPostcards: p.bizPostcards,
        postageSlots: [null, null, null, null, null],
        mailorderForm: [],
        mailorderError: null,
      });
      return;
    }
    const requestedSlots = normalizePostageSlots(postageSlots);
    let requestedMailorderForm = parseMailorderForm(mailorderForm);
    if (requestedPaper === "biz" && requestedMailorderForm.length === 0) {
      requestedMailorderForm = catalogItemsFor(p)
        .map((item) => String(item.id || ""))
        .filter(Boolean)
        .slice(0, CMC_MAX_ITEMS);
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
      const blankRow = findBlankPostcardRow(p, requestedPaper, blankSlot);
      if (!blankRow) {
        return socket.emit(
          "error:msg",
          requestedPaper === "biz" ? "You are out of biz postcards!" : "You are out of postcards!"
        );
      }
      const blankCount = blankPostcardStackCount(blankRow);
      const freeSlot = firstFreePocketSlot(p.id);
      if (freeSlot < 0 && blankCount > 1) {
        return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
      }
      slotIdx = freeSlot >= 0 ? freeSlot : blankRow.slot;
      letter = {
        id: randomUUID(),
        from: p.id,
        fromName: p.name,
        fromStationId: person.stationId,
        toStationId: dest ? dest.id : fallbackDest ? fallbackDest.id : 0,
        imageData,
        paper: requestedPaper,
        stampId: null,
        stamps: [],
        cancels: [],
        postageSlots: requestedPaper === "biz" ? requestedSlots : [null, null, null, null, null],
        mailorderForm: requestedPaper === "biz" ? requestedMailorderForm : [],
        mailorderError: null,
        affixedStampId: requestedPaper === "biz" ? null : affixed,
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
      if (slotIdx !== blankRow.slot) consumeBlankPostcardRow(p.id, blankRow);
      savePocketSlot(p.id, slotIdx, letter.id, true);
      emitPaperCatalogUpdate();
    }
    if (reused && letter) {
      letter.imageData = imageData;
      if (dest) {
        letter.toStationId = dest.id;
        letter.poBoxOwner = dest.id === POST_OFFICE_ID ? p.id : null;
      }
      if (letter.paper === "biz") {
        letter.postageSlots = requestedSlots;
        letter.mailorderForm = requestedMailorderForm;
        letter.affixedStampId = null;
      } else {
        letter.affixedStampId = affixed;
      }
      saveLetter(letter);
    }
    if (letter && paperStyleEdit === true) {
      updateCustomPaperStyleFromLetter(p, letter.paper, imageData, postageImageData);
    }
    if (!reused) socket.emit("player:update", p);
    emitPocketUpdate(p.id);
    if (letter) {
      socket.emit("postcard:pocketed", {
        letterId: letter.id,
        slot: slotIdx,
        updated: reused,
        postcards: p.postcards,
        bizPostcards: p.bizPostcards,
        paper: letter.paper,
        postageSlots: parsePostageSlots(letter.postageSlots),
        mailorderForm: parseMailorderForm(letter.mailorderForm),
        mailorderError: parseMailorderError(letter.mailorderError),
      });
    }
  });

  socket.on("paper:create-sheet", () => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person || person.aboard || person.stationId !== PRINTING_SHOP_ID) {
      return socket.emit("error:msg", "You must be at the Printing Shop to create blank paper");
    }
    if (p.rp < PAPER_SHEET_RP_COST) {
      return socket.emit("error:msg", `Need ${PAPER_SHEET_RP_COST} RP to create a sheet of blank paper`);
    }
    const rows = pocketActiveRows(p.id);
    let slot = rows.find((row) => row.kind === "paper" && Number(row.stack_count) < PAPER_STACK_MAX)?.slot ?? -1;
    let count = slot >= 0 ? Number(pocketRowAt(p.id, slot)?.stack_count || 0) + 1 : 1;
    if (slot < 0) {
      slot = firstFreePocketSlot(p.id);
      if (slot < 0) return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    }
    p.rp -= PAPER_SHEET_RP_COST;
    savePlayer(p);
    savePocketStack(p.id, slot, "paper", null, count);
    socket.emit("player:update", p);
    emitPocketUpdate(p.id);
    socket.emit("paper:sheet-created", {
      slot,
      count,
      rp: p.rp,
      message: `Created 1 sheet of blank paper (${count} in slot ${slot + 1}).`,
    });
  });

  socket.on("paper:recycle", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const row = pocketStackRow(p, slot, "paper");
    if (!row) return socket.emit("error:msg", "Choose paper from your pocket");
    const count = Math.max(1, Number(row.stack_count) || 1);
    const gained = count * PAPER_RECYCLE_RP_PER_SHEET;
    clearPocketSlot(p.id, row.slot);
    p.rp += gained;
    savePlayer(p);
    socket.emit("player:update", p);
    emitPocketUpdate(p.id);
    socket.emit("paper:recycled", { kind: "paper", rp: p.rp, gained, message: `Recycled blank paper for ${gained} RP.` });
  });

  socket.on("paper:trash", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const row = pocketStackRow(p, slot, "paper");
    if (!row) return socket.emit("error:msg", "Choose blank paper from your pocket");
    const count = Math.max(1, Number(row.stack_count) || 1);
    trashPocketStack(p, row, "paper", "Blank paper", `${count} sheet${count === 1 ? "" : "s"}`, count);
    socket.emit("paper:trashed", { kind: "paper", message: "Trashed blank paper." });
  });

  socket.on("paper:make-postcard-paper", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const row = pocketStackRow(p, slot, "paper");
    if (!row) return socket.emit("error:msg", "Choose blank paper from your pocket");
    const count = Math.max(0, Number(row.stack_count) || 0);
    if (count < CARDSTOCK_SHEETS_PER_POSTCARD) {
      return socket.emit("error:msg", `Creating a paper style requires ${CARDSTOCK_SHEETS_PER_POSTCARD} sheets of blank paper`);
    }
    const left = count - CARDSTOCK_SHEETS_PER_POSTCARD;
    const targetSlot = left === 0 ? row.slot : firstFreePocketSlot(p.id);
    if (targetSlot < 0) return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    const now = gameNow();
    const existing = ownerPaperStylesStmt.all(p.id) as unknown as PaperStyleRow[];
    const totalStyles =
      (db.query("SELECT COUNT(*) AS count FROM paper_styles WHERE owner_id = ?").get(p.id) as
        | { count: number }
        | null)?.count || existing.length;
    const styleId = `${CUSTOM_PAPER_PREFIX}${randomUUID()}`;
    const name = serializedPaperStyleName(p.name, totalStyles + 1);
    insertPaperStyleStmt.run(
      styleId,
      p.id,
      name,
      CUSTOM_PAPER_BASE_ART,
      CUSTOM_PAPER_POSTAGE,
      CUSTOM_PAPER_PRICE_RP,
      now,
      now
    );
    if (left === 0) {
      savePocketStack(p.id, row.slot, "paper_style", styleId, 1);
    } else {
      savePocketStack(p.id, row.slot, "paper", null, left);
      savePocketStack(p.id, targetSlot, "paper_style", styleId, 1);
    }
    const created = getPaperStyleStmt.get(styleId) as PaperStyleRow | null;
    emitPocketUpdate(p.id);
    emitPaperCatalogUpdate();
    socket.emit("paper:custom-created", {
      style: created ? customPaperStyleView(created) : null,
      slot: targetSlot,
      cardstockSlot: row.slot,
      cardstockCount: left,
    });
  });

  socket.on("paperStyle:trash", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const row = pocketStackRow(p, slot, "paper_style");
    if (!row) return socket.emit("error:msg", "Choose a paper style from your pocket");
    const styleId = String(row.item_ref || "");
    const style = paperStyleViewById(styleId);
    trashPocketStack(
      p,
      row,
      "paper_style",
      style?.name || "Paper style",
      "Paper style",
      1,
      styleId
    );
    emitPaperCatalogUpdate();
    socket.emit("paper:trashed", { kind: "paper_style", message: "Trashed paper style." });
  });

  socket.on("blank:trash", ({ slot }: { slot?: number } = {}) => {
    const p = socketPlayer(socket);
    const row = pocketStackRow(p, slot, "blank_postcard");
    if (!row) return socket.emit("error:msg", "Choose a postcard from your pocket");
    const style = paperStyleViewById(String(row.item_ref || "alpha"));
    const count = blankPostcardStackCount(row);
    trashPocketStack(
      p,
      row,
      "blank_postcard",
      "Postcard",
      `${style?.name || "Alpha"} x${count}`,
      count,
      String(row.item_ref || "alpha")
    );
    emitPaperCatalogUpdate();
    socket.emit("paper:trashed", {
      kind: "blank_postcard",
      message: count > 1 ? `Trashed ${count} postcards.` : "Trashed postcard.",
    });
  });

  socket.on("paper:buy-blank", ({ styleId }: { styleId?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person || person.aboard) {
      return socket.emit("error:msg", "You must be at a shop to buy postcards");
    }
    const id = String(styleId || "");
    const offers = paperShopOffersForLocation(person.stationId);
    const offer = offers.find((entry) => String(entry.styleId || "") === id);
    if (!offer) return socket.emit("error:msg", "That paper style is not sold here");
    const ownerId = offer.ownerId ? String(offer.ownerId) : "";
    const isCustomOffer = !!offer.custom && !!ownerId;
    if (isCustomOffer && blankPostcardInventoryCount(ownerId, id) <= 0) {
      return socket.emit("error:msg", "That postcard style is sold out");
    }
    const price = Math.max(0, Number(offer.priceRp) || 0);
    if (p.rp < price) return socket.emit("error:msg", `Need ${price} RP to buy a postcard`);
    const slot = firstFreePocketSlot(p.id);
    if (slot < 0) return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
    if (isCustomOffer && !consumeOneBlankPostcardOfStyle(ownerId, id)) {
      return socket.emit("error:msg", "That postcard style is sold out");
    }
    p.rp -= price;
    savePlayer(p);
    savePocketStack(p.id, slot, "blank_postcard", id, 1);
    if (ownerId && ownerId !== p.id) {
      creditPlayerRp(ownerId, price);
    }
    if (isCustomOffer) emitPocketUpdate(ownerId);
    socket.emit("player:update", p);
    emitPocketUpdate(p.id);
    emitPaperCatalogUpdate();
    socket.emit("paper:purchased", {
      styleId: id,
      name: String(offer.name || "Postcard"),
      price,
      slot,
      message: `Bought ${offer.name || "postcard"} for ${price} RP.`,
    });
  });

  socket.on("paper:copy-design", ({ styleId }: { styleId?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person || person.aboard || person.stationId !== PRINTING_SHOP_ID) {
      return socket.emit("error:msg", "You must be at the Printing Shop to create postcards");
    }
    const id = String(styleId || "");
    if (!id.startsWith(CUSTOM_PAPER_PREFIX)) {
      return socket.emit("error:msg", "Choose one of your paper styles");
    }
    const row = getPaperStyleStmt.get(id) as PaperStyleRow | null;
    if (!row || !row.active || row.owner_id !== p.id) {
      return socket.emit("error:msg", "That paper style is not yours");
    }
    if (!playerPocketHasStyleDesign(p.id, id)) {
      return socket.emit("error:msg", "Pocket the paper style before copying it");
    }
    if (p.rp < PRINT_BATCH_RP_COST) {
      return socket.emit("error:msg", `Need ${PRINT_BATCH_RP_COST} RP to create postcards from a paper style`);
    }
    p.rp -= PRINT_BATCH_RP_COST;
    savePlayer(p);
    socket.emit("player:update", p);
    const nowReal = Date.now();
    const previousEnd = styleCopyNextAt.get(p.id) || 0;
    const completeAt = Math.max(nowReal, previousEnd) + XEROX_SFX_DURATION_MS;
    styleCopyNextAt.set(p.id, completeAt);
    const delayMs = completeAt - nowReal;
    socket.emit("paper:design-copy-queued", {
      styleId: id,
      name: row.name,
      count: PRINT_BATCH_POSTCARDS,
      cost: PRINT_BATCH_RP_COST,
      rp: p.rp,
      delayMs,
    });
    setTimeout(() => completeStyleCopyJob(p.id, id), delayMs);
  });

  socket.on("paper:kiosk-list", ({ styleId, priceRp }: { styleId?: string; priceRp?: number } = {}) => {
    const p = socketPlayer(socket);
    const station = ownedActiveStationForPlayer(p);
    if (!station) {
      return socket.emit("error:msg", "You must be at your own active station to manage its kiosk");
    }
    const id = String(styleId || "");
    const row = getPaperStyleStmt.get(id) as PaperStyleRow | null;
    if (!row || !row.active || row.owner_id !== p.id) {
      return socket.emit("error:msg", "Choose one of your paper styles");
    }
    if (row.finalized_at == null) {
      return socket.emit("error:msg", "Copy this design at the Printing Shop to finalize it first");
    }
    const price = Math.floor(Number(priceRp));
    if (!Number.isFinite(price) || price < 1 || price > KIOSK_PRICE_MAX_RP) {
      return socket.emit("error:msg", "Set a price in RP");
    }
    updatePaperStyleKioskStmt.run(price, 1, gameNow(), id, p.id);
    emitPaperCatalogUpdate();
    socket.emit("paper:kiosk-updated", {
      styleId: id,
      name: row.name,
      listed: true,
      priceRp: price,
      message: `Listed ${row.name} in the kiosk for ${price} RP.`,
    });
  });

  socket.on("paper:kiosk-unlist", ({ styleId }: { styleId?: string } = {}) => {
    const p = socketPlayer(socket);
    const station = ownedActiveStationForPlayer(p);
    if (!station) {
      return socket.emit("error:msg", "You must be at your own active station to manage its kiosk");
    }
    const id = String(styleId || "");
    const row = getPaperStyleStmt.get(id) as PaperStyleRow | null;
    if (!row || !row.active || row.owner_id !== p.id) {
      return socket.emit("error:msg", "Choose one of your paper styles");
    }
    updatePaperStyleKioskStmt.run(
      Math.max(1, Math.floor(Number(row.price_rp) || CUSTOM_PAPER_PRICE_RP)),
      0,
      gameNow(),
      id,
      p.id
    );
    emitPaperCatalogUpdate();
    socket.emit("paper:kiosk-updated", {
      styleId: id,
      name: row.name,
      listed: false,
      priceRp: Math.max(1, Math.floor(Number(row.price_rp) || CUSTOM_PAPER_PRICE_RP)),
      message: `Unlisted ${row.name} from the kiosk.`,
    });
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
    emitPocketUpdate(p.id);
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

  socket.on("pocket:trash", ({ slot }: { slot?: number } = {}) => {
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
    letter.status = "trashed";
    saveLetter(letter);
    savePocketSlot(p.id, slotIdx, null, false);
    emitPocketUpdate(p.id);
    notifyTrash(letter.id);
    socket.emit("pocket:trashed", {
      slot: slotIdx,
      letterId: letter.id,
      message: "Postcard trashed.",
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
    emitPocketUpdate(p.id);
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
    io.emit("station:update", publicStation(s));
    socket.emit("station:fire-out", { stationId: s.id });
  });

  socket.on("station:collect", ({ stationId }: { stationId: number }) => {
    const p = socketPlayer(socket);
    const sid = Number(stationId);
    const station = stationById(sid);
    if (!station && !isPublicMailBuilding(sid)) return socket.emit("error:msg", "Building not found");
    if (!canUseMailbox(sid, p.id)) return socket.emit("error:msg", "Not your mailbox");
    if (!playerAtLocation(p.id, sid)) {
      return socket.emit("error:msg", "You must be at that building to check its mailbox");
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
    ensureCurrentCatalogForPlayer(p.id);
    ensurePocketCatalogRows(p.id);
    socket.emit("pobox:inbox", {
      letters: inboxForPoBox(p.id),
      catalogs: unpocketedCatalogsForPlayer(p.id),
      packages: deliveredPackagesForPlayer(p.id),
    });
  });

  socket.on("trash:collect", () => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (!canUsePublicTrashBin(person)) {
      return socket.emit("error:msg", "You must be at a building to use the public trash bin");
    }
    expireMailboxes();
    socket.emit("trash:inbox", {
      letters: trashLetters(),
      items: trashedItemsForLocation(person.stationId),
    });
  });

  socket.on("trash:fetch", ({ kind, id }: { kind?: string; id?: string } = {}) => {
    const p = socketPlayer(socket);
    const person = people.get(p.id);
    if (!person) return socket.emit("error:msg", "Player not found");
    if (!canUsePublicTrashBin(person)) {
      return socket.emit("error:msg", "You must be at a building to use the public trash bin");
    }
    const itemKind = String(kind || "");
    const itemId = String(id || "");
    const now = gameNow();

    const requireFreeSlot = (): number | null => {
      const slot = firstFreePocketSlot(p.id);
      if (slot < 0) {
        socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
        return null;
      }
      return slot;
    };

    if (itemKind === "cassette" || itemKind === "book") {
      const oldPkg = packages.find(
        (entry) =>
          entry.id === itemId &&
          entry.kind === itemKind &&
          entry.status === "trashed" &&
          entry.trashLocationId === person.stationId
      );
      if (!oldPkg) {
        return socket.emit("error:msg", "That item is no longer in the trash");
      }
      if (itemKind === "book") {
        const def = bookDefinitionFor(oldPkg.refId);
        if (!def) return socket.emit("error:msg", "That collector book is no longer available");
        const slot = requireFreeSlot();
        if (slot == null) return;
        oldPkg.status = "pocketed";
        oldPkg.pocketedAt = now;
        oldPkg.pickedUpAt = null;
        oldPkg.trashedAt = null;
        oldPkg.trashLocationId = null;
        savePackage(oldPkg);
        savePocketItem(p.id, slot, "book", oldPkg.id);
        emitPocketUpdate(p.id);
        notifyTrash();
        socket.emit("trash:fetched", {
          kind: "book",
          name: oldPkg.name,
          slot,
          message: `Fetched ${oldPkg.name || "collector book"} from the trash.`,
        });
        return;
      }
      const slot = requireFreeSlot();
      if (slot == null) return;
      const newPkg: PlayerPackage = {
        id: randomUUID(),
        playerId: p.id,
        kind: "cassette",
        refId: oldPkg.refId,
        name: oldPkg.name,
        fromStationId: person.stationId,
        toStationId: POST_OFFICE_ID,
        status: "pocketed",
        createdAt: now,
        deliveredAt: null,
        pocketedAt: now,
        equippedAt: null,
        pickedUpAt: null,
        trashedAt: null,
        trashLocationId: null,
      };
      packages.push(newPkg);
      savePackage(newPkg);
      oldPkg.trashLocationId = null;
      savePackage(oldPkg);
      savePocketItem(p.id, slot, "cassette", newPkg.id);
      emitPocketUpdate(p.id);
      notifyTrash();
      socket.emit("trash:fetched", {
        kind: "cassette",
        name: newPkg.name,
        slot,
        message: `Fetched ${newPkg.name || "cassette"} from the trash.`,
      });
      return;
    }

    if (itemKind === "catalog") {
      const sep = itemId.indexOf(":");
      if (sep <= 0) return socket.emit("error:msg", "That catalog is no longer in the trash");
      const ownerId = itemId.slice(0, sep);
      const issueDate = itemId.slice(sep + 1);
      const catalog = getTrashedCatalogStmt.get(ownerId, issueDate, person.stationId) as PlayerCatalogRow | null;
      if (!catalog) return socket.emit("error:msg", "That catalog is no longer in the trash");
      const slot = requireFreeSlot();
      if (slot == null) return;
      clearCatalogTrashLocationStmt.run(ownerId, issueDate);
      insertPlayerCatalogStmt.run(p.id, issueDate, now);
      const newRef = `extra:${issueDate}:${randomUUID()}`;
      const priorDetached =
        p.id === ownerId
          ? (getCatalogCopyStmt.get(p.id, issueDate) as { order_form_detached_at: number } | null)
          : null;
      savePocketItem(p.id, slot, "catalog", newRef);
      if (priorDetached) {
        const detachedAt = Number(priorDetached.order_form_detached_at) || now;
        insertCatalogCopyDetachedStmt.run(p.id, newRef, issueDate, detachedAt, now);
      }
      emitPocketUpdate(p.id);
      notifyTrash();
      socket.emit("trash:fetched", {
        kind: "catalog",
        name: "Chippy's Mailorder Catalog",
        slot,
        message: "Fetched Chippy's Mailorder Catalog from the trash.",
      });
      return;
    }

    if (itemKind === "catalog_extra") {
      const row = getPocketTrashStmt.get(itemId) as
        | { id: string; kind: string; item_ref: string | null; detail: string | null; trash_location_id: number | null; restored_at: number | null }
        | null;
      if (
        !row ||
        row.kind !== "catalog_extra" ||
        row.trash_location_id !== person.stationId ||
        row.restored_at != null
      ) {
        return socket.emit("error:msg", "That catalog is no longer in the trash");
      }
      let extraRef = String(row.item_ref || "");
      let issueDate = extraRef.startsWith("extra:") ? extraRef.split(":")[1] || "" : "";
      if (!issueDate) {
        const match = String(row.detail || "").match(/\d{4}-\d{2}-\d{2}/);
        issueDate = match ? match[0] : "";
        if (issueDate) extraRef = `extra:${issueDate}:${randomUUID()}`;
      }
      if (!extraRef.startsWith("extra:") || !issueDate) {
        return socket.emit("error:msg", "That catalog is no longer in the trash");
      }
      const slot = requireFreeSlot();
      if (slot == null) return;
      insertPlayerCatalogStmt.run(p.id, issueDate, now);
      markPocketTrashRestoredStmt.run(now, row.id);
      savePocketItem(p.id, slot, "catalog", extraRef);
      emitPocketUpdate(p.id);
      notifyTrash();
      socket.emit("trash:fetched", {
        kind: "catalog",
        name: "Chippy's Mailorder Catalog",
        slot,
        message: "Fetched Chippy's Mailorder Catalog from the trash.",
      });
      return;
    }

    if (itemKind === "paper") {
      const row = getPocketTrashStmt.get(itemId) as
        | { id: string; kind: string; count: number; trash_location_id: number | null; restored_at: number | null }
        | null;
      if (
        !row ||
        row.kind !== "paper" ||
        row.trash_location_id !== person.stationId ||
        row.restored_at != null
      ) {
        return socket.emit("error:msg", "That blank paper is no longer in the trash");
      }
      const count = Math.max(1, Math.floor(Number(row.count) || 1));
      if (!addCardstockBatchToPocket(p.id, count)) {
        return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
      }
      markPocketTrashRestoredStmt.run(now, row.id);
      emitPocketUpdate(p.id);
      notifyTrash();
      socket.emit("trash:fetched", {
        kind: "paper",
        name: "Blank paper",
        count,
        message: `Fetched ${count} sheet${count === 1 ? "" : "s"} of blank paper from the trash.`,
      });
      return;
    }

    if (itemKind === "blank_postcard") {
      const row = getPocketTrashStmt.get(itemId) as
        | {
            id: string;
            kind: string;
            item_ref: string | null;
            detail: string | null;
            count: number;
            trash_location_id: number | null;
            restored_at: number | null;
          }
        | null;
      if (
        !row ||
        row.kind !== "blank_postcard" ||
        row.trash_location_id !== person.stationId ||
        row.restored_at != null
      ) {
        return socket.emit("error:msg", "Those postcards are no longer in the trash");
      }
      const count = Math.max(1, Math.floor(Number(row.count) || 1));
      const styleId = resolveTrashedBlankStyleId(row.item_ref, row.detail);
      if (!styleId) {
        return socket.emit("error:msg", "That postcard style is no longer available");
      }
      if (!addBlankPostcardBatch(p.id, styleId, count)) {
        return socket.emit("error:msg", `Your pocket is full (${POCKET_SLOTS} items)`);
      }
      markPocketTrashRestoredStmt.run(now, row.id);
      emitPocketUpdate(p.id);
      emitPaperCatalogUpdate();
      notifyTrash();
      const style = paperStyleViewById(styleId);
      socket.emit("trash:fetched", {
        kind: "blank_postcard",
        name: style?.name || "Blank Postcard",
        count,
        message: `Fetched ${count} blank postcard${count === 1 ? "" : "s"} from the trash.`,
      });
      return;
    }

    if (itemKind === "paper_style") {
      const row = getPocketTrashStmt.get(itemId) as
        | {
            id: string;
            kind: string;
            item_ref: string | null;
            trash_location_id: number | null;
            restored_at: number | null;
          }
        | null;
      if (
        !row ||
        row.kind !== "paper_style" ||
        row.trash_location_id !== person.stationId ||
        row.restored_at != null
      ) {
        return socket.emit("error:msg", "That paper style is no longer in the trash");
      }
      const styleId = String(row.item_ref || "");
      const style = styleId ? paperStyleViewById(styleId) : null;
      if (!styleId || !style) {
        return socket.emit("error:msg", "That paper style is no longer available");
      }
      const slot = requireFreeSlot();
      if (slot == null) return;
      markPocketTrashRestoredStmt.run(now, row.id);
      savePocketStack(p.id, slot, "paper_style", styleId, 1);
      emitPocketUpdate(p.id);
      emitPaperCatalogUpdate();
      notifyTrash();
      socket.emit("trash:fetched", {
        kind: "paper_style",
        name: style.name || "Paper style",
        slot,
        message: "Fetched paper style from the trash.",
      });
      return;
    }

    if (itemKind === "postcard") {
      const letter = letters.find((entry) => entry.id === itemId && entry.status === "trashed");
      if (!letter) return socket.emit("error:msg", "That postcard is no longer in the trash");
      const slot = requireFreeSlot();
      if (slot == null) return;
      letter.status = "pocketed";
      saveLetter(letter);
      savePocketSlot(p.id, slot, letter.id, true);
      emitPocketUpdate(p.id);
      notifyTrash(letter.id);
      socket.emit("trash:fetched", {
        kind: "postcard",
        name: `Postcard from ${letter.fromName || "Unknown"}`,
        slot,
        message: "Fetched postcard from the trash.",
      });
      return;
    }

    socket.emit("error:msg", "That item cannot be fetched from the trash");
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
  if (s) return s.owner === playerId || s.owner === "GM";
  return isPublicMailBuilding(stationId);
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
startPriceRefreshLoop();

// Finalize gallery postcards whose 7-day grading run has ended, and mail
// bulletin-board postcards whose 3-day display period has ended.
setInterval(() => {
  expireGalleryEntries();
  expireClubhousePosts();
  expireMailboxes();
}, 30_000);

// Broadcast train positions at ~15fps
setInterval(() => {
  io.emit("train:tick", { trains: trains.map(trainSnapshot) });
}, 66);

expireGalleryEntries();
expireClubhousePosts();
expireMailboxes();
updateStationFires();
setInterval(() => {
  void pollPendingBtcpayInvoices();
}, BTCPAY_POLL_MS);
setInterval(() => {
  void pollPendingPaypalOrders();
}, PAYPAL_POLL_MS);
httpServer.listen(PORT, () => {
  console.log(`Crystal Express: Postcard Pals running on http://localhost:${PORT}`);
  void pollPendingBtcpayInvoices();
  void pollPendingPaypalOrders();
  maybePurgeBunnyOnDeploy();
});
