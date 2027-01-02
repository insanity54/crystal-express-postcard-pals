/* global Phaser, io */
import { buildTrackPathFromLdtk } from "./track.js";

function loadOrCreateSessionId() {
  try {
    let sid = localStorage.getItem("crystal-express-session");
    if (!sid) {
      sid =
        globalThis.crypto && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem("crystal-express-session", sid);
    }
    return sid;
  } catch {
    return null;
  }
}
let sessionId = loadOrCreateSessionId();
const socket = sessionId ? io({ auth: { sessionId } }) : io();
let socketErrorTargetId = null;
function socketEmitWithErrorTarget(targetId, event, ...args) {
  socketErrorTargetId = targetId || null;
  socket.emit(event, ...args);
}

let me = null;
let authMode = "guest";
let passkeyCount = 0;
let passkeyBusy = false;
let pendingPasskeyNotice = "";

function syncSocketAuth() {
  socket.auth = sessionId ? { sessionId } : {};
}

async function authFetch(input, init = {}) {
  const headers = new Headers(init.headers || {});
  if (sessionId) headers.set("Authorization", `Bearer ${sessionId}`);
  return fetch(input, { ...init, headers, credentials: "same-origin" });
}

function switchToStoredSession() {
  syncSocketAuth();
  socket.disconnect();
  socket.connect();
}

function base64UrlToBuffer(value) {
  const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function bufferToBase64Url(value) {
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
const invoiceParams = new URLSearchParams(window.location.search);
let pendingInvoiceOrderId = invoiceParams.get("invoice");
let pendingPaypalOrderId = invoiceParams.get("paypal_order");
let pendingPaypalCancelled = invoiceParams.get("paypal_cancel");
if (pendingInvoiceOrderId || pendingPaypalOrderId || pendingPaypalCancelled) {
  if (pendingInvoiceOrderId) {
    pendingInvoiceOrderId = pendingInvoiceOrderId.slice(0, 128);
    invoiceParams.delete("invoice");
  }
  if (pendingPaypalOrderId) {
    pendingPaypalOrderId = pendingPaypalOrderId.slice(0, 128);
    invoiceParams.delete("paypal_order");
  }
  if (pendingPaypalCancelled) {
    pendingPaypalCancelled = pendingPaypalCancelled.slice(0, 128);
    invoiceParams.delete("paypal_cancel");
  }
  const remaining = invoiceParams.toString();
  window.history.replaceState(
    null,
    "",
    window.location.pathname + (remaining ? `?${remaining}` : "") + window.location.hash
  );
}
let trackedInvoiceOrderId = null;
const finishedInvoiceOrders = new Set();
let invoicePollTimer = null;
let invoicePollGeneration = 0;
let trackedPaypalOrderId = null;
const finishedPaypalOrders = new Set();
let paypalPollTimer = null;
let paypalPollGeneration = 0;
let stations = [];
let people = []; // connected players' villagers (server-assigned)
let stationMail = { waiting: {} }; // waiting postcards per origin station
let postOffice = null; // { id: -1, name, t, nx, ny }
let galleryLoc = null; // { id: -2, name, t, nx, ny }
let idOfficeLoc = null; // { id: -3, name, t, nx, ny }
let clubhouseLoc = null; // { id: -4, name, t, nx, ny }
let printingShopLoc = null; // { id: -5, name, t, nx, ny }
let printingShopConfig = {
  paperSheetRpCost: 5,
  paperStackMax: 64,
  postcardPaperSheetsRequired: 4,
  customPaperPriceRp: 25,
  printBatchPostcards: 8,
  printBatchRpCost: 25,
};
let paperShops = {};
let galleryConfig = { slots: 99, submitCostCrystals: 5, pedestalMs: 7 * 24 * 60 * 60 * 1000 };
let idOfficeConfig = { nameChangeCooldownMs: 7 * 24 * 60 * 60 * 1000, maxDesigns: 999 };
let clubhouseConfig = { postDurationMs: 3 * 24 * 60 * 60 * 1000, rpCost: 1000, ticketCost: 1 };
let galleryState = null;
let galleryLoaded = false;
let gallerySubmittingSlot = null;
let galleryDeliveryChoice = "po_box";
let selectedGalleryEntryId = null;
let clubhouseState = null;
let clubhouseLoaded = false;
let clubhousePostingSlot = null;
let selectedClubhousePostId = null;
let invoiceHistory = [];
let invoiceHistoryLoaded = false;
let invoiceHistoryLoading = false;
let invoiceHistoryError = "";
let gameClockOffsetMs = 0;
let devEnabled = false;
let cassettes = [];
let collectorBooks = [];
let activeCollectorBookId = null;
let collectorBookDrag = null;
let catalogState = { issueDate: "", items: [], bizAttached: false, slot: null, copyRef: "" };
let catalogModalOpen = false;
let catalogPendingOpen = false;
let playerCatalogs = [];
let pendingOrderFormIssueDate = "";
let pendingOrderFormSlot = null;
let pendingDetachCatalogBizIssueDate = "";
let pendingCmcOrderFormSend = false;
let resetToNonBizPaperAfterSend = false;
let avoidAutomaticBizPaper = false;
let pickedCatalogIssueDate = "";
let pickedCatalogSlot = null;
let postageReorderDrag = null;
let pocketSlots = Array.from({ length: 16 }, () => null);
let inboxStationId = null;
let inboxLetters = [];
let activeMailboxKind = null;
let postOfficeMailLoaded = { pobox: false, trash: false };
const mailboxLists = {
  station: { key: null, letters: [] },
  pobox: { letters: [] },
  trash: { letters: [] },
};
let postage = { rarities: [], stamps: [], packs: [] };
let pricesState = {
  source: "kraken",
  btcUsd: null,
  updatedAt: null,
  refreshIntervalMs: 12 * 60 * 60 * 1000,
  history: [],
};
let postcardRotation = 0;
let postcardEditorFullscreen = false;
let postcardFullscreenResizeObserver = null;
let affixedStampId = null;
let mailorderStampSlots = [null, null, null, null, null];
let mailorderFormItemIds = [];
let cmcCatalogItems = [];
let editorCanvasBaseline = null;
let editorBaselineDestination = "";
let pendingOpenOrderFormAfterPocket = false;
let pendingOpenOrderFormAfterRecycle = false;
let postcardStampStack = [];
let postcardCancels = [];
let stampModalBizSlot = null;
let reusedPocketCard = null;
let paperStyleEditorActive = false;
let activeRecycleAnimation = null;
let pendingLetterRecycleId = null;
let pendingPocketRecycle = null;
let stampModalBusy = false;
let pocketingPostcard = false;
let pocketFlippedLetters = new Set();
let letterViewerFlipped = false;
let galleryPostcardFlipped = false;
let clubhousePostcardFlipped = false;
let idAppearanceDraft = null;
let idVoiceDraft = null;
let packOpeningState = null;
let packBurstFrameImages = null;
const MAX_POSTCARD_STAMPS = 64;
const MAX_POSTCARD_CANCELS = 64;
const PAPER_SHEET_RP_COST_FALLBACK = 5;
const STAMP_LIFT_RP_COST = 1;
const POSTCARD_DAMAGED_MSG = "This postcard is damaged and unfit to send through the mail.";
const CUSTOM_STYLE_BLEED = 8;
const CUSTOM_STYLE_WIDTH = 296;
const CUSTOM_STYLE_HEIGHT = 206;
const CUSTOM_ART_CANVAS_WIDTH = CUSTOM_STYLE_WIDTH + CUSTOM_STYLE_BLEED * 2;
const CUSTOM_ART_CANVAS_HEIGHT = CUSTOM_STYLE_HEIGHT + CUSTOM_STYLE_BLEED * 2;
const BUILTIN_POSTCARD_PAPERS = {
  alpha: {
    label: "Alpha",
    art: "/assets/postcard-alpha-art-side.png",
    postage: "/assets/postcard-alpha-postage-side.png",
    custom: false,
  },
  dummy: {
    label: "Dummy",
    art: "/assets/postcard-dummy-art-side.png",
    postage: "/assets/postcard-dummy-postage-side.png",
    custom: false,
  },
  biz: {
    label: "Biz",
    art: "/assets/postcard-biz-art-side.png",
    postage: "/assets/postcard-biz-postage-side.png",
    custom: false,
  },
};
let paperStyleCatalog = new Map(Object.entries(BUILTIN_POSTCARD_PAPERS));
const postcardPaperImageCache = new Map();
let composerPaper = "alpha";
let composerBlankSlot = null;
let editorCanvasPaperId = "alpha";
let canvasBaseLoadToken = 0;
let paperStyleRevision = 0;
let cropMarksVisible = false;
let canvas = null;
let ctx = null;
let artCanvas = null;
let postageStyleCanvas = null;
let editorPostageBaseline = null;
function normalizePostcardPaper(value) {
  const id = String(value || "");
  if (paperStyleCatalog.has(id)) return id;
  if (id.startsWith("custom:")) return id;
  return "alpha";
}
function postcardPaperMeta(paper) {
  const id = normalizePostcardPaper(paper);
  return paperStyleCatalog.get(id) || paperStyleCatalog.get("alpha") || BUILTIN_POSTCARD_PAPERS.alpha;
}
function postcardPaperLabel(paper) {
  return postcardPaperMeta(paper).label || "Paper";
}
function isCustomPaper(paper) {
  return normalizePostcardPaper(paper).startsWith("custom:");
}
function setPaperStylesFromServer(list) {
  const next = new Map(Object.entries(BUILTIN_POSTCARD_PAPERS));
  for (const row of Array.isArray(list) ? list : []) {
    if (!row || typeof row !== "object" || !row.id) continue;
    const id = String(row.id);
    if (next.has(id) && !row.custom) continue;
    next.set(id, {
      label: String(row.name || row.label || id),
      art: String(row.art || "/assets/postcard-alpha-art-side.png"),
      postage: String(row.postage || "/assets/postcard-alpha-postage-side.png"),
      custom: !!row.custom,
      ownerId: row.ownerId || null,
      priceRp: Math.max(0, Number(row.priceRp) || 25),
      finalized: row.finalized !== undefined ? !!row.finalized : true,
      finalizedAt: row.finalizedAt ?? null,
      listed: !!row.listed,
      inventory: Math.max(0, Math.floor(Number(row.inventory) || 0)),
    });
  }
  paperStyleCatalog = next;
  paperStyleRevision += 1;
  postcardPaperImageCache.clear();
  if (!paperStyleCatalog.has(normalizePostcardPaper(composerPaper))) composerPaper = "alpha";
  refreshPostcardPaperUI();
  refreshPostcardGradeLock();
}
function getPostcardPaperFaceImage(paper, side = "art") {
  const meta = postcardPaperMeta(paper);
  const src = side === "postage" ? meta.postage : meta.art;
  const key = normalizePostcardPaper(paper) + "|" + side + "|" + src;
  let img = postcardPaperImageCache.get(key);
  if (!img) {
    img = new Image();
    img.src = src;
    postcardPaperImageCache.set(key, img);
  }
  return img;
}
function getPostcardPaperImage(paper) {
  return getPostcardPaperFaceImage(paper, "art");
}
function applyPostcardPaperFaceBackground(el, paper, side = "postage") {
  if (!el) return;
  const meta = postcardPaperMeta(paper);
  const src = side === "art" ? meta.art : meta.postage;
  el.style.backgroundImage = `url("${src}")`;
}
function applyPostcardPaperBackgrounds(element, paper, artSelector, postageSelector) {
  if (!element) return;
  element.dataset.paper = normalizePostcardPaper(paper);
  applyPostcardPaperFaceBackground(element.querySelector(artSelector), paper, "art");
  applyPostcardPaperFaceBackground(element.querySelector(postageSelector), paper, "postage");
}
function loadImageElement(img) {
  if (img.complete && img.naturalWidth) return Promise.resolve(img);
  return new Promise((resolve) => {
    const done = () => resolve(img);
    img.addEventListener("load", done, { once: true });
    img.addEventListener("error", done, { once: true });
    setTimeout(done, 1500);
  });
}
function loadPostcardPaperImage(paper) {
  return loadImageElement(getPostcardPaperFaceImage(paper, "art"));
}
function loadPostcardPaperPostageImage(paper) {
  return loadImageElement(getPostcardPaperFaceImage(paper, "postage"));
}
function fillCanvasDirect(target, color = "#fff1e8") {
  if (!target) return;
  const c = target.getContext("2d");
  if (!c) return;
  c.save();
  c.imageSmoothingEnabled = false;
  c.fillStyle = color;
  c.fillRect(0, 0, target.width, target.height);
  c.restore();
}
function syncTextOverlayHost(target) {
  if (!target || !target.parentElement) return;
  const host = target.parentElement;
  const draft = $("textBoxDraft");
  const input = $("textInput");
  if (draft && draft.parentElement !== host) host.appendChild(draft);
  if (input && input.parentElement !== host) host.appendChild(input);
}
function setActiveDrawingCanvas(target) {
  if (!target) return;
  canvas = target;
  ctx = target.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  syncTextOverlayHost(target);
}

function normalizePostageSlots(value) {
  const slots = [null, null, null, null, null];
  if (!Array.isArray(value)) return slots;
  for (let i = 0; i < 5; i++) {
    const id = value[i];
    if (typeof id === "string" && id) slots[i] = id;
  }
  return slots;
}

function makeBizPostageSlotElement(index, stampId, { interactive = false, emptyPlus = false, onSlotClick = null } = {}) {
  const el = document.createElement(interactive ? "button" : "div");
  if (interactive) el.type = "button";
  el.className = "biz-postage-slot";
  el.dataset.bizSlot = String(index);
  const meta = stampId ? stampMeta(stampId) : null;
  if (meta) {
    el.appendChild(makeStampElement(meta));
    el.title =
      index === 4
        ? `No postage necessary: ${meta.name}`
        : `Mailorder postage slot ${index + 1}: ${meta.name}`;
    el.setAttribute("aria-label", el.title);
  } else {
    if (emptyPlus) {
      const plus = document.createElement("span");
      plus.className = index === 4 ? "biz-slot-plus-tiny" : "stamp-slot-empty";
      plus.setAttribute("aria-hidden", "true");
      plus.textContent = "+";
      el.appendChild(plus);
    }
    el.title =
      index === 4
        ? "No postage necessary - optionally affix a stamp"
        : `Affix postage in mailorder slot ${index + 1}`;
    el.setAttribute("aria-label", el.title);
  }
  if (interactive && typeof onSlotClick === "function") {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onSlotClick(index);
    });
  }
  return el;
}

function makeBizPostageSlotsElement(stampIds) {
  const wrap = document.createElement("div");
  wrap.className = "biz-postage-slots";
  const slots = normalizePostageSlots(stampIds);
  for (let i = 0; i < 5; i++) {
    wrap.appendChild(makeBizPostageSlotElement(i, slots[i], { interactive: false }));
  }
  return wrap;
}

const MAILORDER_FORM_LAYOUT = {
  width: 264,
  height: 176,
  tableLeft: 4,
  tableRight: 260,
  headerTop: 16,
  tableTop: 30,
  rowArea: 142,
  colNameX: 3,
  colNameRight: 123,
  colDescX: 123,
  colDescRight: 224,
  colOrderX: 224,
  colOrderRight: 260,
};

function mailorderRowHeight(itemCount) {
  const n = Math.max(1, Math.floor(Number(itemCount) || 0));
  return Math.max(10, Math.min(28, Math.floor(MAILORDER_FORM_LAYOUT.rowArea / n)));
}

function drawHardEdgeCanvasText(context, text, x, baseline, maxWidth, size = 8, bold = true, rgb = [41, 24, 20]) {
  const value = String(text ?? "");
  const temp = document.createElement("canvas");
  const tctx = temp.getContext("2d");
  if (!tctx) return;
  let px = size;
  for (; px >= 5; px -= 0.5) {
    tctx.font = `${bold ? "bold " : ""}${px}px monospace`;
    if (tctx.measureText(value).width <= maxWidth) break;
  }
  tctx.font = `${bold ? "bold " : ""}${px}px monospace`;
  const width = Math.max(1, Math.ceil(tctx.measureText(value).width) + 2);
  const height = Math.ceil(px * 1.5) + 2;
  temp.width = width;
  temp.height = height;
  tctx.font = `${bold ? "bold " : ""}${px}px monospace`;
  tctx.textBaseline = "alphabetic";
  tctx.fillStyle = "#000000";
  const baselineIn = Math.ceil(px);
  tctx.fillText(value, 0, baselineIn);
  const image = tctx.getImageData(0, 0, width, height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] >= 128) {
      data[i] = rgb[0];
      data[i + 1] = rgb[1];
      data[i + 2] = rgb[2];
      data[i + 3] = 255;
    } else {
      data[i + 3] = 0;
    }
  }
  tctx.putImageData(image, 0, 0);
  context.imageSmoothingEnabled = false;
  context.drawImage(temp, Math.round(x), Math.round(baseline - baselineIn));
}

function drawMailorderFormTemplate(items, targetCtx = ctx, targetCanvas = canvas) {
  const c = targetCtx;
  if (!c) return;
  const width = targetCanvas?.width || canvas.width;
  const height = targetCanvas?.height || canvas.height;
  const list = Array.isArray(items) ? items : [];
  const rowH = mailorderRowHeight(list.length);
  const tableBottom = MAILORDER_FORM_LAYOUT.tableTop + rowH * list.length;
  c.save();
  c.imageSmoothingEnabled = false;
  c.textBaseline = "alphabetic";
  c.fillStyle = "#ffccaa";
  c.fillRect(0, 0, width, height);
  drawHardEdgeCanvasText(c, "CHIPPY'S MAILORDER CATALOG", 3, 12, 258, 12, true);

  c.fillStyle = "#291814";
  c.fillRect(
    MAILORDER_FORM_LAYOUT.tableLeft,
    MAILORDER_FORM_LAYOUT.headerTop,
    MAILORDER_FORM_LAYOUT.tableRight - MAILORDER_FORM_LAYOUT.tableLeft,
    1
  );
  for (let i = 0; i <= list.length; i++) {
    c.fillRect(
      MAILORDER_FORM_LAYOUT.tableLeft,
      MAILORDER_FORM_LAYOUT.tableTop + i * rowH,
      MAILORDER_FORM_LAYOUT.tableRight - MAILORDER_FORM_LAYOUT.tableLeft,
      1
    );
  }
  for (const x of [
    MAILORDER_FORM_LAYOUT.colNameX,
    MAILORDER_FORM_LAYOUT.colDescX,
    MAILORDER_FORM_LAYOUT.colOrderX,
    MAILORDER_FORM_LAYOUT.tableRight,
  ]) {
    c.fillRect(x, MAILORDER_FORM_LAYOUT.headerTop, 1, tableBottom - MAILORDER_FORM_LAYOUT.headerTop);
  }

  const headerBaseline = 27;
  drawHardEdgeCanvasText(c, "Name", 5, headerBaseline, 115, 9, true);
  drawHardEdgeCanvasText(c, "Desc", 125, headerBaseline, 96, 9, true);
  drawHardEdgeCanvasText(c, "Order", 226, headerBaseline, 32, 9, true);

  for (let i = 0; i < list.length; i++) {
    const item = list[i] || {};
    const rowY = MAILORDER_FORM_LAYOUT.tableTop + i * rowH;
    const baseline = rowY + Math.floor(rowH / 2) + 4;
    const name = String(item.formName || item.name || "Item");
    const desc = String(item.desc || "");
    drawHardEdgeCanvasText(c, name, 5, baseline, 114, 10, true);
    drawHardEdgeCanvasText(c, desc, 125, baseline, 96, 9, false);
  }
  c.restore();
}
function makeMailorderErrorImprintElement(error, className = "") {
  const wrap = document.createElement("div");
  wrap.className = "mailorder-error-imprint" + (className ? ` ${className}` : "");
  if (error?.kind === "return_to_sender") {
    wrap.classList.add("rts-error-imprint");
    const msg = document.createElement("div");
    msg.className = "mailorder-error-msg rts-error-msg";
    msg.textContent = "Return to Sender";
    const sub = document.createElement("div");
    sub.className = "mailorder-error-ratio rts-error-sub";
    sub.textContent = "POST OFFICE RTS";
    wrap.append(msg, sub);
    wrap.setAttribute("role", "img");
    wrap.setAttribute("aria-label", "Return to Sender post office RTS stamp");
    return wrap;
  }
  const sent = Math.max(0, Math.floor(Number(error?.sent) || 0));
  const required = Math.max(0, Math.floor(Number(error?.required) || 0));
  const msg = document.createElement("div");
  msg.className = "mailorder-error-msg";
  msg.textContent = "Underpaid for merchandice. Please affix additional postage.";
  const ratio = document.createElement("div");
  ratio.className = "mailorder-error-ratio";
  ratio.textContent = `${sent}/${required}`;
  wrap.append(msg, ratio);
  wrap.setAttribute("role", "img");
  wrap.setAttribute(
    "aria-label",
    `Underpaid for merchandice. Please affix additional postage. ${sent}/${required}`
  );
  return wrap;
}
const CANCELLED_LINES_SRC = "/assets/cancelled-lines-3.png";
const MAILBOX_ANIM_FRAMES = [1, 2, 3, 4, 5, 6].map(
  (n) => `/assets/mailbox-close-anim/mailbox-close-anim0${n}.png`
);
const mailboxAnimPreload = MAILBOX_ANIM_FRAMES.map((src) => {
  const img = new Image();
  img.src = src;
  return img;
});
let mailboxAnimTimer = null;
let mailboxAnimDelayTimer = null;
let mailboxCloseSfxTimer = null;
let mailboxCloseAudioCtx = null;
let mailboxCloseAudioBuffer = null;
let mailboxCloseAudioBytesPromise = null;
let mailboxCloseAudioDecoding = null;
const MAILBOX_CLOSE_SFX_SRC = "/assets/sfx/mailbox-closing.mp3";
const MAILBOX_CLOSE_SFX_GAIN = 2;
let postcardSentResetTimer = null;
let postcardSentRestoreTimer = null;
let postcardSentRestoring = false;
let config = {};
let selectedStationId = null;
let selectedLetterId = null;
let buildingPopupRaf = 0;
let pendingRegradeSlot = null;
let pendingGradeEditSlot = null;
let pendingIdName = null;
let pendingDesignOffer = null;
let pendingSaleResolver = null;
let designSaleOfferPending = false;
let designSaleResultAnimToken = 0;
let designSaleResultAnims = [];
let designSaleStampBurstRaf = 0;
const HANDSHAKE_HAND_SRCS = {
  fistLeft: "/assets/hands/back21.png",
  fistRight: "/assets/hands/palm12.png",
  thumbLeft: "/assets/hands/back23.png",
  thumbRight: "/assets/hands/palm23.png",
  gripLeft: "/assets/hands/back16.png",
  gripRight: "/assets/hands/palm16.png",
};
const handshakeImagePreload = Object.values(HANDSHAKE_HAND_SRCS).map((src) => {
  const img = new Image();
  img.src = src;
  return img;
});
let designCrop = null;
let designCropDrag = null;
let hereLocationKey = null;
let trainStates = [];

// ---------- UI helpers ----------
const $ = (id) => document.getElementById(id);
function gameNow() {
  return Date.now() + gameClockOffsetMs;
}
function setServerNow(serverNow) {
  const n = Number(serverNow);
  if (Number.isFinite(n) && n > 0) gameClockOffsetMs = n - Date.now();
}
function utcDayKey(ts = gameNow()) {
  return new Date(ts).toISOString().slice(0, 10);
}
const DAY_MS = 24 * 60 * 60 * 1000;
function stationCondition(s) {
  if (!s || !s.owner || s.owner === "GM") return "Healthy";
  if (s.burning) return "Critical";
  const explodeAfter = Math.max(1, Number(config.STATION_EXPLODE_AFTER_MS) || 7 * DAY_MS);
  const criticalAfter = Math.max(0, explodeAfter - DAY_MS);
  const visitedAt = Number(s.lastOwnerVisitAt) || 0;
  const age = visitedAt > 0 ? Math.max(0, gameNow() - visitedAt) : 0;
  if (age >= criticalAfter) return "Critical";
  if (age >= explodeAfter / 2) return "Neglected";
  return "Healthy";
}
function stationHealthPercent(s, now = gameNow()) {
  if (!s || !s.owner || s.owner === "GM" || s.status === "unclaimed") return 100;
  const explodeAfter = Math.max(1, Number(config.STATION_EXPLODE_AFTER_MS) || 7 * DAY_MS);
  const visitedAt = Number(s.lastOwnerVisitAt) || 0;
  if (visitedAt <= 0) return 100;
  const age = Math.max(0, now - visitedAt);
  return Math.max(0, Math.min(100, Math.round((1 - age / explodeAfter) * 100)));
}
function stationHealthTone(percent) {
  if (percent < 33) return "critical";
  if (percent < 66) return "neglected";
  return "healthy";
}
function stationHealthBarMarkup(s) {
  if (!s || !s.owner || s.owner === "GM" || s.status === "unclaimed") return "";
  const percent = stationHealthPercent(s);
  const tone = stationHealthTone(percent);
  return `<div class="station-health-line"><b>Health:</b> <span class="station-health-pct">${percent}%</span><span class="station-health-bar" role="progressbar" aria-label="Station health" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span class="station-health-fill ${tone}" style="width:${percent}%"></span></span></div>`;
}
function isAnyModalOpen() {
  return [...document.querySelectorAll(".modal-backdrop")].some(
    (el) => getComputedStyle(el).display !== "none"
  );
}
const CRYSTAL_TOKEN = "{crystal}";
const CRYSTAL_ICON_HTML = '<img src="/assets/square_blue_crystal.png" alt="crystals" class="crystal-icon" />';
const TICKET_ICON_HTML = '<img src="/assets/ticket.png" alt="" class="ticket-icon" />';

// ---------- Train whistle (one playback at a time) ----------
const TRAIN_WHISTLE_SOUNDS = {
  red: ["/assets/sfx/train-whistle1.mp3", "/assets/sfx/train-whistle2.mp3"],
  blue: ["/assets/sfx/train-whistle3.mp3", "/assets/sfx/train-whistle4.mp3"],
};
const trainWhistles = {
  red: { playing: false, current: null },
  blue: { playing: false, current: null },
};

function finishTrainWhistle(audio, trainColor) {
  const state = trainWhistles[trainColor];
  if (!state || state.current !== audio) return;
  state.playing = false;
  state.current = null;
}

function playTrainWhistle(trainColor = "red") {
  const color = TRAIN_WHISTLE_SOUNDS[trainColor] ? trainColor : "red";
  const state = trainWhistles[color];
  if (state.playing) return; // ignore repeat clicks until this locomotive's whistle finishes
  const sounds = TRAIN_WHISTLE_SOUNDS[color];
  const src = sounds[Math.floor(Math.random() * sounds.length)];
  const audio = new Audio(src);
  audio.volume = 0.85;
  state.playing = true;
  state.current = audio;
  const ended = () => finishTrainWhistle(audio, color);
  audio.addEventListener("ended", ended, { once: true });
  audio.addEventListener("error", ended, { once: true });
  const played = audio.play();
  if (played && typeof played.catch === "function") played.catch(ended);
}
function setTextWithIcons(el, text) {
  const str = String(text ?? "");
  if (!str.includes(CRYSTAL_TOKEN)) {
    el.textContent = str;
    return;
  }
  const parts = str.split(CRYSTAL_TOKEN);
  el.textContent = "";
  parts.forEach((part, i) => {
    if (i > 0) {
      const img = document.createElement("img");
      img.src = "/assets/square_blue_crystal.png";
      img.alt = "crystals";
      img.className = "crystal-icon";
      img.draggable = false;
      el.appendChild(img);
    }
    if (part) el.appendChild(document.createTextNode(part));
  });
}
function setMsg(el, text, type = "") {
  setTextWithIcons(el, text);
  el.className = "msg " + (type || "");
}
function fmtStation(s) {
  if (!s) return "?";
  const owner = s.owner === "GM" ? "GM" : s.owner ? (s.owner === me?.id ? "You" : "Player") : "Unclaimed";
  return `#${s.id} ${s.name} (${owner}, ${s.status})`;
}
function refreshPlayer() {
  if (!me) return;
  $("playerName").textContent = me.name;
  $("crystals").textContent = me.crystals;
  $("rp").textContent = me.rp;
  $("tickets").textContent = me.tickets;
  refreshTravelUI();
  refreshPostageUI();
  refreshStampSelect();
  refreshPostcardLabels();
  refreshGalleryUI();
  refreshPocketUI();
  refreshHereUI();
  refreshPostcardEditorAccess();
  refreshCassetteUI();
  if (catalogModalOpen) renderCourrierCatalogModal();
  updateSendState();
}

function updatePocketPostcardButton() {
  const btn = $("btnPocketPostcard");
  if (!btn) return;
  const paperStyle = isPaperStyleEditorMode();
  btn.textContent = paperStyle ? "Pocket paper" : "Pocket Postcard";
  btn.title = paperStyle ? "Pocket this paper style" : "Pocket this postcard";
  btn.disabled = pocketingPostcard || !me;
}

function isPostcardGradeLocked() {
  return reusedPocketCard?.gradeRating != null;
}

function activePostcardPaper() {
  return reusedPocketCard
    ? normalizePostcardPaper(reusedPocketCard.paper)
    : normalizePostcardPaper(composerPaper);
}

function isPaperStyleEditorMode() {
  return paperStyleEditorActive && isCustomPaper(activePostcardPaper());
}

function isPostcardBizPaper() {
  return activePostcardPaper() === "biz";
}

function currentMailorderFormIds() {
  if (reusedPocketCard) {
    return Array.isArray(reusedPocketCard.mailorderForm)
      ? reusedPocketCard.mailorderForm.slice()
      : [];
  }
  return Array.isArray(mailorderFormItemIds) ? mailorderFormItemIds.slice() : [];
}

function isMailorderFormEditor() {
  return activePostcardPaper() === "biz";
}

function currentCmcItems() {
  if (Array.isArray(cmcCatalogItems) && cmcCatalogItems.length > 0) return cmcCatalogItems.slice();
  if (Array.isArray(catalogState.items) && catalogState.items.length > 0) return catalogState.items.slice();
  return [];
}

function currentCmcItemIds() {
  return currentCmcItems()
    .map((item) => String(item?.id || ""))
    .filter(Boolean);
}

function isPostcardArtLocked() {
  return isPostcardGradeLocked();
}

function refreshPostcardGradeLock() {
  const locked = isPostcardArtLocked();
  const paper = activePostcardPaper();
  $("postcardEditor")?.classList.toggle("grade-locked", locked);
  $("postcardEditor")?.classList.toggle("paper-biz", paper === "biz");
  $("postcardEditor")?.classList.toggle("mailorder-form", isMailorderFormEditor());
  const card3d = $("postcard3d");
  if (card3d) {
    card3d.dataset.paper = paper;
    applyPostcardPaperFaceBackground(card3d.querySelector(".postcard-front"), paper, "art");
    applyPostcardPaperFaceBackground(card3d.querySelector(".postcard-back"), paper, "postage");
  }
  const customPaper = isCustomPaper(paper);
  const styleEditor = isPaperStyleEditorMode();
  $("postcardEditor")?.classList.toggle("custom-style-editor", styleEditor);
  const destSel = $("stationSelect");
  if (destSel) destSel.disabled = styleEditor;
  const cropBtn = $("btnCropMarks");
  if (cropBtn) cropBtn.style.display = styleEditor ? "" : "none";
  if (!styleEditor && cropMarksVisible) setCropMarksVisible(false);
  document.querySelectorAll(".tool[data-tool]").forEach((btn) => {
    btn.disabled = locked;
  });
  const undo = $("btnUndo");
  if (undo) {
    if (locked) {
      undo.disabled = true;
      undo.classList.remove("redo");
    } else {
      updateUndoButton();
    }
  }
  const size = $("brushSize");
  if (size) size.disabled = locked;
  document.querySelectorAll(".color-swatch").forEach((btn) => {
    btn.disabled = locked;
  });
  renderShapeContextOptions();
}

function blankPostcardSlotsForStyle(paper) {
  const id = normalizePostcardPaper(paper);
  const slots = [];
  const list = Array.isArray(pocketSlots) ? pocketSlots : [];
  for (let slot = 0; slot < list.length; slot++) {
    const item = list[slot];
    if (item && item.kind === "blank_postcard" && String(item.styleId || "") === id) slots.push(slot);
  }
  return slots;
}

function availableBlankPaperStyleIds() {
  const ids = [];
  const list = Array.isArray(pocketSlots) ? pocketSlots : [];
  for (const item of list) {
    if (!item || item.kind !== "blank_postcard") continue;
    const style = String(item.styleId || "");
    if (style && !ids.includes(style)) ids.push(style);
  }
  const order = (id) => (id === "alpha" ? 0 : id === "dummy" ? 1 : id === "biz" ? 2 : 3);
  ids.sort((a, b) => order(a) - order(b));
  return ids;
}

function blankPostcardCountForStyle(paper) {
  const id = normalizePostcardPaper(paper);
  const list = Array.isArray(pocketSlots) ? pocketSlots : [];
  let total = 0;
  for (const item of list) {
    if (!item || item.kind !== "blank_postcard" || String(item.styleId || "") !== id) continue;
    total += Math.max(1, Number(item.count) || 1);
  }
  return total;
}

function postcardPaperStock(paper) {
  return blankPostcardCountForStyle(paper);
}

function pocketPaperStyleItemFor(styleId) {
  const id = normalizePostcardPaper(styleId);
  const list = Array.isArray(pocketSlots) ? pocketSlots : [];
  return (
    list.find(
      (item) =>
        item &&
        item.kind === "paper_style" &&
        normalizePostcardPaper(item.styleId) === id
    ) || null
  );
}

function ensureComposerPaperStock() {
  if (reusedPocketCard) return false;
  const styleItem = pocketPaperStyleItemFor(composerPaper);
  if (
    styleItem &&
    (paperStyleEditorActive || Number(styleItem.slot) === Number(composerBlankSlot))
  ) {
    composerBlankSlot = Number(styleItem.slot);
    return false;
  }
  const allStyles = availableBlankPaperStyleIds();
  const styles = avoidAutomaticBizPaper ? allStyles.filter((id) => id !== "biz") : allStyles;
  const before = composerPaper;
  if (!styles.includes(composerPaper)) {
    composerPaper = styles[0] || "alpha";
  }
  const slots = blankPostcardSlotsForStyle(composerPaper);
  if (slots.length > 0 && !slots.includes(composerBlankSlot)) composerBlankSlot = slots[0];
  if (slots.length === 0) composerBlankSlot = null;
  return before !== composerPaper;
}

function refreshPostcardPaperUI() {
  ensureComposerPaperStock();
  const editingExisting = !!reusedPocketCard;
  const active = activePostcardPaper();
  const hint = $("postcardHint");
  if (hint && !editingExisting) {
    hint.textContent =
      active === "biz"
        ? "Fill in the order form, draw freely, or spin to the postage side to affix postage and send."
        : isCustomPaper(active)
          ? isPaperStyleEditorMode()
            ? "Draw your paperstyle on the art side and borders, then spin to draw the postage side."
            : "Draw on the art side, then spin to the postage side."
          : "Draw on the art side, then spin to the postage side to affix a stamp.";
  }
}

function resetCanvasBaseCache() {
  canvasBaseImage = null;
  canvasBaseImageKey = "";
  canvasBaseLoadToken++;
}

function paintCustomCardstockFace(target, paper, token) {
  const img = getPostcardPaperFaceImage(paper, "art");
  const draw = () => {
    if (token !== canvasBaseLoadToken || activePostcardPaper() !== paper || isPaperStyleEditorMode()) return;
    const c = target?.getContext("2d");
    if (!c) return;
    c.save();
    c.imageSmoothingEnabled = false;
    c.fillStyle = "#fff1e8";
    c.fillRect(0, 0, target.width, target.height);
    if (img.naturalWidth > 0) {
      c.drawImage(img, 16, 16, 264, 176, 0, 0, target.width, target.height);
    }
    c.restore();
    resetCanvasBaseCache();
    captureEditorBaseline();
  };
  if (img.complete && img.naturalWidth > 0) draw();
  else {
    img.addEventListener("load", draw, { once: true });
    img.addEventListener("error", draw, { once: true });
  }
}

function paintCustomPaperFace(target, paper, side, token) {
  const img = getPostcardPaperFaceImage(paper, side);
  const draw = () => {
    if (token !== canvasBaseLoadToken || activePostcardPaper() !== paper) return;
    const c = target.getContext("2d");
    if (!c) return;
    c.save();
    c.imageSmoothingEnabled = false;
    c.fillStyle = "#fff1e8";
    c.fillRect(0, 0, target.width, target.height);
    if (img.naturalWidth > 0) {
      if (
        target.width === CUSTOM_ART_CANVAS_WIDTH &&
        target.height === CUSTOM_ART_CANVAS_HEIGHT
      ) {
        c.drawImage(
          img,
          CUSTOM_STYLE_BLEED,
          CUSTOM_STYLE_BLEED,
          CUSTOM_STYLE_WIDTH,
          CUSTOM_STYLE_HEIGHT
        );
      } else {
        c.drawImage(img, 0, 0, target.width, target.height);
      }
    }
    c.restore();
    captureEditorBaseline();
  };
  if (img.complete && img.naturalWidth > 0) draw();
  else {
    img.addEventListener("load", draw, { once: true });
    img.addEventListener("error", draw, { once: true });
  }
}

function prepareEditorCanvasForPaper(paper) {
  const id = normalizePostcardPaper(paper);
  editorCanvasPaperId = id;
  if (!artCanvas) return;
  resetCanvasBaseCache();
  if (isCustomPaper(id)) {
    if (!isPaperStyleEditorMode()) {
      if (artCanvas.width !== 264 || artCanvas.height !== 176) {
        artCanvas.width = 264;
        artCanvas.height = 176;
      }
      setActiveDrawingCanvas(artCanvas);
      fillCanvasDirect(artCanvas, "#fff1e8");
      editorCanvasPaperId = id;
      resetCanvasBaseCache();
      const token = ++canvasBaseLoadToken;
      paintCustomCardstockFace(artCanvas, id, token);
      syncTextOverlayHost(artCanvas);
      return;
    }
    if (
      artCanvas.width !== CUSTOM_ART_CANVAS_WIDTH ||
      artCanvas.height !== CUSTOM_ART_CANVAS_HEIGHT
    ) {
      artCanvas.width = CUSTOM_ART_CANVAS_WIDTH;
      artCanvas.height = CUSTOM_ART_CANVAS_HEIGHT;
    }
    if (postageStyleCanvas) {
      if (
        postageStyleCanvas.width !== CUSTOM_ART_CANVAS_WIDTH ||
        postageStyleCanvas.height !== CUSTOM_ART_CANVAS_HEIGHT
      ) {
        postageStyleCanvas.width = CUSTOM_ART_CANVAS_WIDTH;
        postageStyleCanvas.height = CUSTOM_ART_CANVAS_HEIGHT;
      }
      fillCanvasDirect(postageStyleCanvas, "#fff1e8");
    }
    setActiveDrawingCanvas(artCanvas);
    fillCanvasDirect(artCanvas, "#fff1e8");
    editorCanvasPaperId = id;
    resetCanvasBaseCache();
    const token = ++canvasBaseLoadToken;
    paintCustomPaperFace(artCanvas, id, "art", token);
    if (postageStyleCanvas) paintCustomPaperFace(postageStyleCanvas, id, "postage", token);
    syncTextOverlayHost(artCanvas);
    return;
  }
  if (artCanvas.width !== 264 || artCanvas.height !== 176) {
    artCanvas.width = 264;
    artCanvas.height = 176;
  }
  setActiveDrawingCanvas(artCanvas);
  clearCanvas();
  if (id === "dummy") {
    ctx.save();
    ctx.fillStyle = "#f3ef7d";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  syncTextOverlayHost(artCanvas);
}

function selectComposerPaper(paperId, slot = null) {
  if (reusedPocketCard || isPostcardArtLocked()) return;
  avoidAutomaticBizPaper = false;
  const nextPaper = normalizePostcardPaper(paperId);
  if (postcardPaperStock(nextPaper) <= 0) return;
  const changed = nextPaper !== activePostcardPaper();
  composerPaper = nextPaper;
  composerBlankSlot = slot != null ? slot : (blankPostcardSlotsForStyle(nextPaper)[0] ?? null);
  if (!changed) {
    refreshPostcardEditorAccess();
    return;
  }
  affixedStampId = null;
  mailorderStampSlots = [null, null, null, null, null];
  mailorderFormItemIds = [];
  prepareEditorCanvasForPaper(nextPaper);
  setCropMarksVisible(isCustomPaper(nextPaper));
  if (nextPaper === "biz") {
    const items = currentCmcItems();
    mailorderFormItemIds = items.map((item) => String(item?.id || "")).filter(Boolean).slice(0, 5);
    drawMailorderFormTemplate(items);
    selectMailorderDestination();
  } else {
    const sel = $("stationSelect");
    const cmcValue = String(clubhouseLoc?.id ?? -4);
    if (sel && String(sel.value) === cmcValue) {
      const first = [...sel.options].find((opt) => opt.value !== cmcValue && opt.value !== "random");
      if (first) sel.value = first.value;
    }
  }
  resetUndoHistory();
  refreshStampSelect();
  refreshPostcardEditorAccess();
  captureEditorBaseline();
  updateSendState();
}

function renderPostcardMailorderError() {
  const back = document.querySelector("#postcard3d .postcard-back");
  if (!back) return;
  back.querySelectorAll(".mailorder-error-imprint").forEach((el) => el.remove());
  const error = reusedPocketCard?.mailorderError || null;
  if (error) back.appendChild(makeMailorderErrorImprintElement(error, "postcard-mailorder-error"));
}

function refreshPostcardEditorAccess() {
  ensureComposerPaperStock();
  const activePaper = activePostcardPaper();
  if (
    !reusedPocketCard &&
    editorCanvasPaperId &&
    editorCanvasPaperId !== activePaper &&
    !postcardEditorHasEdits()
  ) {
    prepareEditorCanvasForPaper(activePaper);
    if (activePaper === "biz") {
      const items = currentCmcItems();
      mailorderFormItemIds = items.map((item) => String(item?.id || "")).filter(Boolean).slice(0, 5);
      drawMailorderFormTemplate(items);
      selectMailorderDestination();
    }
    resetUndoHistory();
    captureEditorBaseline();
  }
  const editorTitle = $("postcardEditorTitle");
  if (editorTitle) {
    editorTitle.textContent = isPaperStyleEditorMode() ? "Paperstyle editor" : "Postcard editor";
  }
  const hasStock = postcardPaperStock(activePaper) > 0;
  const editingExisting = !!reusedPocketCard;
  const editingStyle = isPaperStyleEditorMode() && !!pocketPaperStyleItemFor(activePaper);
  const canEdit = hasStock || editingExisting || editingStyle;
  const body = $("postcardEditorBody");
  const out = $("postcardOutOfStock");
  if (body) body.style.display = canEdit ? "" : "none";
  if (out) out.style.display = canEdit ? "none" : "block";
  refreshPostcardPaperUI();
  refreshPostcardGradeLock();
  renderAffixedStamp();
  renderPostcardMailorderError();
  updatePocketPostcardButton();
  updateSendState();
}

function currentPerson() {
  return people.find((p) => p.id === me?.id) || null;
}

function galleryGradingDays() {
  const ms = Number(galleryConfig?.pedestalMs);
  return Math.max(1, Math.round((Number.isFinite(ms) && ms > 0 ? ms : 7 * 24 * 60 * 60 * 1000) / 86400000));
}

function stationName(id) {
  if (postOffice && id === postOffice.id) return postOffice.name || "Post Office";
  if (galleryLoc && id === galleryLoc.id) return galleryLoc.name || "Art Gallery";
  if (idOfficeLoc && id === idOfficeLoc.id) return idOfficeLoc.name || "ID Office";
  if (clubhouseLoc && id === clubhouseLoc.id) return clubhouseLoc.name || "Crystal Clubhouse";
  if (printingShopLoc && id === printingShopLoc.id) return printingShopLoc.name || "Printing Shop";
  const s = stations.find((x) => x.id === id);
  return s ? s.name : `Station #${id}`;
}

function mailDestinationName(id) {
  if (postOffice && id === postOffice.id) return "My PO Box";
  if (clubhouseLoc && id === clubhouseLoc.id) return "Chippy's Mailorder Catalog";
  if (id === -4) return "Chippy's Mailorder Catalog";
  return stationName(id);
}

function locationForId(id) {
  if (postOffice && id === postOffice.id) return postOffice;
  if (galleryLoc && id === galleryLoc.id) return galleryLoc;
  if (idOfficeLoc && id === idOfficeLoc.id) return idOfficeLoc;
  if (clubhouseLoc && id === clubhouseLoc.id) return clubhouseLoc;
  if (printingShopLoc && id === printingShopLoc.id) return printingShopLoc;
  return stations.find((s) => s.id === id);
}

function travelLocations() {
  const list = stations.map((s) => ({ id: s.id, name: s.name }));
  if (postOffice) list.push({ id: postOffice.id, name: postOffice.name || "Post Office" });
  if (galleryLoc) list.push({ id: galleryLoc.id, name: galleryLoc.name || "Art Gallery" });
  if (idOfficeLoc) list.push({ id: idOfficeLoc.id, name: idOfficeLoc.name || "ID Office" });
  if (clubhouseLoc) list.push({ id: clubhouseLoc.id, name: clubhouseLoc.name || "Crystal Clubhouse" });
  if (printingShopLoc) list.push({ id: printingShopLoc.id, name: printingShopLoc.name || "Printing Shop" });
  return list;
}

function isAtPostOffice() {
  const p = currentPerson();
  return !!(p && postOffice && p.stationId === postOffice.id && !p.aboard);
}

function mailboxErrorTargetId() {
  if (isAtPostOffice()) return "poBoxMsg";
  if (isAtPublicBuilding()) return "buildingMailboxMsg";
  return "mailboxMsg";
}

function currentErrorMessageTargetId() {
  if ($("galleryPostcardModal")?.style.display === "flex") return "galleryPostcardMsg";
  const activeTab = document.querySelector(".tab.active")?.dataset.tab || "here";
  if (activeTab === "letter") return "letterMsg";
  if (activeTab === "cassette") return "cassetteMsg";
  if (activeTab === "minigame") return "exchangeMsg";
  if (activeTab === "pocket") return "pocketMsg";
  if (activeTab === "postage") return "postageMsg";
  if (activeTab === "dev") return "devMsg";
  if (isAtPostOffice()) return "postOfficeSellMsg";
  if (isAtGallery()) return "galleryMsg";
  if (isAtIdOffice()) return "idOfficeMsg";
  if (isAtClubhouse()) return "clubhouseMsg";
  if (isAtPrintingShop()) return "printingShopMsg";
  if (isAtStation()) return "mailboxMsg";
  return "travelMsg";
}

function clearHerePanelMessages() {
  for (const id of [
    "mailboxMsg",
    "stationTrashMsg",
    "buildingMailboxMsg",
    "buildingTrashMsg",
    "stationDisplayMsg",
    "stationKioskMsg",
    "poBoxMsg",
    "trashMsg",
    "postOfficeSellMsg",
    "postageMsg",
    "galleryMsg",
    "idOfficeMsg",
    "clubhouseMsg",
    "printingShopMsg",
    "paperShopMsg",
    "extraCmcMsg",
    "shopMsg",
  ]) {
    if ($(id)) setMsg($(id), "", "");
  }
  const travelMsg = $("travelMsg");
  if (travelMsg && travelMsg.classList.contains("error")) setMsg(travelMsg, "", "");
}

function isAtStation() {
  const p = currentPerson();
  return !!(p && !p.aboard && stations.some((s) => s.id === p.stationId));
}

function isAtPublicBuilding() {
  return isAtGallery() || isAtIdOffice() || isAtClubhouse() || isAtPrintingShop();
}

function canUseTrashBin() {
  return isAtStation() || isAtPostOffice() || isAtPublicBuilding();
}

function trashMessageTargetId() {
  if (isAtPostOffice()) return "trashMsg";
  if (isAtPublicBuilding()) return "buildingTrashMsg";
  return "stationTrashMsg";
}

function trashMessageTargetForBox(box) {
  if (box?.id === "trashInbox") return "trashMsg";
  if (box?.id === "buildingTrashInbox") return "buildingTrashMsg";
  return "stationTrashMsg";
}

function setTrashBinMessage(text, type = "") {
  if ($("trashMsg")) setMsg($("trashMsg"), text, type);
  if ($("stationTrashMsg")) setMsg($("stationTrashMsg"), text, type);
  if ($("buildingTrashMsg")) setMsg($("buildingTrashMsg"), text, type);
}

function isAtGallery() {
  const p = currentPerson();
  return !!(p && galleryLoc && p.stationId === galleryLoc.id && !p.aboard);
}

function isAtIdOffice() {
  const p = currentPerson();
  return !!(p && idOfficeLoc && p.stationId === idOfficeLoc.id && !p.aboard);
}

function isAtClubhouse() {
  const p = currentPerson();
  return !!(p && clubhouseLoc && p.stationId === clubhouseLoc.id && !p.aboard);
}

function isAtPrintingShop() {
  const p = currentPerson();
  return !!(p && printingShopLoc && p.stationId === printingShopLoc.id && !p.aboard);
}

function refreshTravelUI() {
  const info = $("travelInfo");
  const sel = $("travelSelect");
  const btn = $("btnTravel");
  if (!info || !sel || !btn) return;
  if (!me || !stations.length) {
    info.textContent = "Loading travel info...";
    btn.disabled = true;
    return;
  }
  const person = currentPerson();
  if (!person) {
    info.textContent = "Locating your villager...";
    btn.disabled = true;
    return;
  }

  let status;
  if (person.aboard) {
    status = `On the train to ${stationName(person.ridingTo)} - enjoy the ride!`;
  } else if (person.ridingTo != null) {
    status = `Waiting at ${stationName(person.stationId)} for the train to ${stationName(person.ridingTo)}.`;
  } else {
    status = `You are at ${stationName(person.stationId)}.`;
  }
  info.innerHTML = `<b>${status}</b><br><span class="muted">Tickets: <b>${me.tickets}</b> ${TICKET_ICON_HTML} · Travel to another station or public building costs 1 ticket (50 RP = 1 ticket).</span>`;

  const destinations = travelLocations();
  const sig = destinations.map((s) => `${s.id}:${s.name}`).join("|");
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = "";
    for (const s of destinations) {
      const opt = document.createElement("option");
      opt.value = String(s.id);
      opt.textContent = s.name;
      sel.appendChild(opt);
    }
    sel.dataset.sig = sig;
  }

  let destVal = Number(sel.value);
  const atStation = !person.aboard && person.ridingTo == null;
  if (
    !Number.isInteger(destVal) ||
    !destinations.some((s) => s.id === destVal) ||
    (atStation && destVal === person.stationId)
  ) {
    const other = destinations.find((s) => s.id !== person.stationId) || destinations[0];
    if (other) sel.value = String(other.id);
    destVal = other ? other.id : NaN;
  }

  const canTravel =
    atStation &&
    Number.isInteger(destVal) &&
    destVal !== person.stationId &&
    (me.tickets || 0) >= 1;
  btn.disabled = !canTravel;
  btn.title = !atStation
    ? person.aboard
      ? "You are already aboard the train"
      : "Already waiting for a train"
    : (me.tickets || 0) < 1
      ? "You need a ticket to travel (50 RP = 1 ticket)"
      : destVal === person.stationId
        ? "Pick a different destination station"
        : "";
}

function refreshStationSelect() {
  const sel = $("stationSelect");
  const prev = sel.value;
  sel.innerHTML = "";
  const active = stations.filter((s) => s.status === "gm" || s.status === "active" || s.status === "building");
  for (const s of active) {
    const opt = document.createElement("option");
    opt.value = String(s.id);
    opt.textContent = `${s.id} - ${s.name}${s.status === "building" ? " (building)" : ""}`;
    sel.appendChild(opt);
  }
  for (const loc of [galleryLoc, idOfficeLoc, printingShopLoc]) {
    if (!loc) continue;
    const opt = document.createElement("option");
    opt.value = String(loc.id);
    opt.textContent = loc.name || stationName(loc.id);
    sel.appendChild(opt);
  }
  if (postOffice) {
    const poOpt = document.createElement("option");
    poOpt.value = String(postOffice.id);
    poOpt.textContent = "My PO Box (Post Office)";
    sel.appendChild(poOpt);
  }
  if (clubhouseLoc) {
    const mailorderOpt = document.createElement("option");
    mailorderOpt.value = String(clubhouseLoc.id);
    mailorderOpt.textContent = "Chippy's Mailorder Catalog";
    sel.appendChild(mailorderOpt);
  }
  const randomOpt = document.createElement("option");
  randomOpt.value = "random";
  randomOpt.textContent = "Random station";
  sel.appendChild(randomOpt);
  if (prev) sel.value = prev;
}

function setInboxPrompt(text) {
  const inbox = $("inbox");
  if (inbox) inbox.innerHTML = `<div class="muted">${escapeHtml(text)}</div>`;
  inboxStationId = null;
}

function eventTargetIsInside(selector, pointer) {
  const ev = pointer?.event;
  const x = ev && typeof ev.clientX === "number" ? ev.clientX : pointer?.x;
  const y = ev && typeof ev.clientY === "number" ? ev.clientY : pointer?.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const el = document.elementFromPoint(x, y);
  return !!(el && el.closest && el.closest(selector));
}

function selectMapLocation(locationId) {
  selectedStationId = locationId;
  highlightStation(locationId);
  const tab = document.querySelector('.tab[data-tab="here"]');
  if (tab) tab.click();
  openBuildingPopup(locationId);
}

function appendBuildingInfoLine(parent, label, value) {
  const line = document.createElement("div");
  line.className = "building-info-line";
  if (label) {
    const b = document.createElement("b");
    b.textContent = `${label}: `;
    line.appendChild(b);
  }
  line.appendChild(document.createTextNode(String(value)));
  parent.appendChild(line);
  return line;
}

function appendBuildingInfoText(parent, text, className = "") {
  const line = document.createElement("div");
  if (className) line.className = className;
  line.textContent = text;
  parent.appendChild(line);
  return line;
}

function renderBuildingInfo() {
  const title = $("buildingInfoTitle");
  const meta = $("buildingInfoMeta");
  const body = $("buildingInfoBody");
  if (!title || !meta || !body) return;
  title.textContent = "";
  meta.textContent = "";
  body.innerHTML = "";
  const loc = locationForId(selectedStationId);
  if (!loc) return;
  const person = currentPerson();
  const here = !!person && !person.aboard && person.stationId === selectedStationId;
  const station = stations.find((s) => s.id === selectedStationId);
  if (station) {
    title.textContent = station.name;
    meta.textContent = `Station #${station.id}`;
    let statusText = "Active station";
    if (station.burning) statusText = "Burning";
    else if (station.status === "gm") statusText = "Game Master station";
    else if (station.status === "unclaimed") statusText = "Unclaimed plot";
    else if (station.status === "building") statusText = "Under construction";
    else if (station.owner === me?.id) statusText = "Your active station";
    appendBuildingInfoLine(body, "Status", statusText);
    const healthMarkup = stationHealthBarMarkup(station);
    if (healthMarkup) {
      const healthLine = document.createElement("div");
      healthLine.className = "building-info-line";
      healthLine.innerHTML = healthMarkup;
      body.appendChild(healthLine);
    }
    const ownerLabel =
      station.owner === "GM"
        ? "Game Master"
        : station.owner === me?.id
          ? "You"
          : station.owner
            ? "Another player"
            : "Nobody (unclaimed)";
    appendBuildingInfoLine(body, "Owner", ownerLabel);
    if (station.status === "building" && station.buildEndsAt) {
      const secs = Math.max(0, Math.ceil((station.buildEndsAt - gameNow()) / 1000));
      appendBuildingInfoLine(body, "Build time left", `${secs}s`);
    }
  } else if (postOffice && selectedStationId === postOffice.id) {
    title.textContent = postOffice.name || "Post Office";
    meta.textContent = "Post Office";
    appendBuildingInfoText(body, "Buy postage packs and stamps here.", "building-info-desc");
  } else if (galleryLoc && selectedStationId === galleryLoc.id) {
    title.textContent = galleryLoc.name || "Art Gallery";
    meta.textContent = "Art Gallery";
    appendBuildingInfoText(
      body,
      "Submit pocketed postcards and vote on displayed artwork.",
      "building-info-desc"
    );
    if (galleryState && Number.isFinite(Number(galleryState.activeCount))) {
      appendBuildingInfoLine(
        body,
        "Pedestals",
        `${galleryState.activeCount} / ${gallerySlotCount()} occupied`
      );
    }
  } else if (idOfficeLoc && selectedStationId === idOfficeLoc.id) {
    title.textContent = idOfficeLoc.name || "ID Office";
    meta.textContent = "ID Office";
    appendBuildingInfoText(body, "Set your appearance and change your name.", "building-info-desc");
  } else if (clubhouseLoc && selectedStationId === clubhouseLoc.id) {
    title.textContent = clubhouseLoc.name || "Crystal Clubhouse";
    meta.textContent = "Crystal Clubhouse";
    appendBuildingInfoText(
      body,
      "Welcome to the Blue Crystal Clubhouse! To enter, you must prove you own at least 1 crystal.",
      "building-info-desc"
    );
    appendBuildingInfoText(
      body,
      "Buy crystal packs and read the club bulletin board here.",
      "building-info-desc"
    );
  } else if (printingShopLoc && selectedStationId === printingShopLoc.id) {
    title.textContent = printingShopLoc.name || "Printing Shop";
    meta.textContent = "Printing Shop";
    appendBuildingInfoText(body, "Make paper here.", "building-info-desc");
  }
  if (here) appendBuildingInfoText(body, "You are here.", "building-info-here");
}

function renderBuildingMenu() {
  const btn = $("btnRideTrainHere");
  const msg = $("buildingMenuMsg");
  if (!btn) return;
  const person = currentPerson();
  let disabled = false;
  let reason = "";
  if (!person) {
    disabled = true;
    reason = "Locating you...";
  } else if (person.aboard) {
    disabled = true;
    reason = "You're already aboard the train.";
  } else if (person.ridingTo != null) {
    disabled = true;
    reason = "You're already waiting for a train.";
  } else if (person.stationId === selectedStationId) {
    disabled = true;
    reason = "You are already here.";
  } else if ((me?.tickets || 0) < 1) {
    disabled = true;
    reason = "You need 1 ticket to travel (50 RP = 1 ticket).";
  }
  btn.disabled = disabled;
  btn.title = disabled ? reason : "Use 1 ticket to ride the train here";
  if (msg) {
    msg.textContent = disabled ? reason : "Uses 1 ticket.";
    msg.className = "building-menu-msg" + (disabled ? " unavailable" : "");
  }
}

function refreshBuildingPopup() {
  const info = $("buildingInfoBox");
  const menu = $("buildingContextMenu");
  if (!info || !menu) return;
  if (selectedStationId == null || info.style.display === "none") return;
  renderBuildingInfo();
  renderBuildingMenu();
  positionBuildingPopup();
}

function positionBuildingPopup() {
  const info = $("buildingInfoBox");
  const menu = $("buildingContextMenu");
  if (!info || !menu || selectedStationId == null) return;
  if (info.style.display === "none" || menu.style.display === "none") return;
  if (!phaserScene || typeof phaserScene.buildingScreenRect !== "function") return;
  const rect = phaserScene.buildingScreenRect(selectedStationId);
  if (!rect) return;
  const margin = 8;
  const gap = 10;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gp = document.querySelector(".game-panel")?.getBoundingClientRect();
  let areaL = margin;
  let areaT = margin;
  let areaR = vw - margin;
  let areaB = vh - margin;
  if (gp && gp.width > 0 && gp.height > 0) {
    areaL = Math.max(margin, gp.left);
    areaT = Math.max(margin, gp.top);
    areaR = Math.min(vw - margin, gp.right);
    areaB = Math.min(vh - margin, gp.bottom);
  }
  if (areaR <= areaL || areaB <= areaT) return;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const infoW = Math.min(info.offsetWidth, Math.max(120, areaR - areaL));
  const infoH = info.offsetHeight;
  const menuW = Math.min(menu.offsetWidth, Math.max(120, areaR - areaL));
  const menuH = menu.offsetHeight;

  // Context menu sits beside the building (right if possible, otherwise left).
  let menuLeft = rect.x + rect.halfW + gap;
  if (menuLeft + menuW > areaR) menuLeft = rect.x - rect.halfW - gap - menuW;
  menuLeft = clamp(menuLeft, areaL, Math.max(areaL, areaR - menuW));
  const menuTop = clamp(rect.y - menuH / 2, areaT, Math.max(areaT, areaB - menuH));

  // Info box goes below the building, flipping above if there isn't room.
  let infoLeft = clamp(rect.x - infoW / 2, areaL, Math.max(areaL, areaR - infoW));
  let infoTop = rect.y + rect.halfH + gap;
  if (infoTop + infoH > areaB) infoTop = rect.y - rect.halfH - gap - infoH;
  infoTop = clamp(infoTop, areaT, Math.max(areaT, areaB - infoH));

  const overlaps = (ax, ay, aw, ah, bx, by, bw, bh) =>
    ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
  if (overlaps(infoLeft, infoTop, infoW, infoH, menuLeft, menuTop, menuW, menuH)) {
    const candidates = [
      { l: infoLeft, t: menuTop + menuH + 6 },
      { l: infoLeft, t: menuTop - 6 - infoH },
      {
        l: menuLeft + menuW + 6,
        t: clamp(rect.y - infoH / 2, areaT, Math.max(areaT, areaB - infoH)),
      },
      {
        l: menuLeft - 6 - infoW,
        t: clamp(rect.y - infoH / 2, areaT, Math.max(areaT, areaB - infoH)),
      },
    ];
    for (const c of candidates) {
      const l = clamp(c.l, areaL, Math.max(areaL, areaR - infoW));
      const top = clamp(c.t, areaT, Math.max(areaT, areaB - infoH));
      if (!overlaps(l, top, infoW, infoH, menuLeft, menuTop, menuW, menuH)) {
        infoLeft = l;
        infoTop = top;
        break;
      }
    }
  }
  info.style.left = `${Math.round(infoLeft)}px`;
  info.style.top = `${Math.round(infoTop)}px`;
  menu.style.left = `${Math.round(menuLeft)}px`;
  menu.style.top = `${Math.round(menuTop)}px`;
}

function scheduleBuildingPopupPosition() {
  if (buildingPopupRaf) cancelAnimationFrame(buildingPopupRaf);
  buildingPopupRaf = requestAnimationFrame(() => {
    buildingPopupRaf = 0;
    positionBuildingPopup();
  });
}

function openBuildingPopup(locationId) {
  if (!locationForId(locationId)) {
    closeBuildingPopup();
    return;
  }
  selectedStationId = locationId;
  const info = $("buildingInfoBox");
  const menu = $("buildingContextMenu");
  if (!info || !menu) return;
  info.style.display = "block";
  menu.style.display = "block";
  refreshBuildingPopup();
  scheduleBuildingPopupPosition();
}

function closeBuildingPopup({ clearSelection = true } = {}) {
  const info = $("buildingInfoBox");
  const menu = $("buildingContextMenu");
  if (info) info.style.display = "none";
  if (menu) menu.style.display = "none";
  if (buildingPopupRaf) {
    cancelAnimationFrame(buildingPopupRaf);
    buildingPopupRaf = 0;
  }
  if (clearSelection) {
    selectedStationId = null;
    highlightStation(null);
  }
}

function stationDisplayCapacity() {
  const n = Number(config.STATION_DISPLAY_CAPACITY);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 16;
}

let stationDisplayPickerState = null;

function stationDisplayPickerStation() {
  const person = currentPerson();
  if (!person || person.aboard || !me) return null;
  const station = stations.find((s) => s.id === person.stationId);
  if (!station || station.owner !== me.id) return null;
  return station;
}

function renderStationDisplayPicker() {
  const state = stationDisplayPickerState;
  const title = $("stationDisplayPickerTitle");
  const hint = $("stationDisplayPickerHint");
  const grid = $("stationDisplayPickerGrid");
  if (!state || !title || !hint || !grid) return;
  grid.innerHTML = "";
  if (state.mode === "stamp") {
    title.textContent = "Choose a stamp";
    hint.textContent = "Pick a stamp to add to the display case.";
    const owned = ownedStampsSorted();
    if (owned.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted small";
      empty.textContent = "No stamps available.";
      grid.appendChild(empty);
      return;
    }
    for (const stamp of owned) {
      const count = me?.stamps?.[stamp.id] || 0;
      if (count <= 0) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stamp-card stamp-pick-btn station-display-pick-btn";
      btn.dataset.stampId = stamp.id;
      btn.title = `Display ${stamp.name}`;
      btn.appendChild(makeStampElement(stamp, { count, showName: true, showStars: true }));
      const stars = rarityStars(stamp.rarity);
      btn.setAttribute("aria-label", `${stamp.name}, ${stars.length} star rarity, ${count} owned`);
      btn.addEventListener("click", () => {
        const current = stationDisplayPickerState;
        if (!current) return;
        setMsg($("stationDisplayMsg"), "", "");
        closeStationDisplayPicker();
        socketEmitWithErrorTarget("stationDisplayMsg", "station:display-add-stamp", {
          stationId: current.stationId,
          stampId: stamp.id,
        });
      });
      grid.appendChild(btn);
    }
    return;
  }
  title.textContent = "Choose a postcard";
  hint.textContent = "Pick a postcard to add to the display case.";
  const pocket = Array.isArray(pocketSlots) ? pocketSlots : [];
  let count = 0;
  for (let slot = 0; slot < pocket.length; slot++) {
    const card = pocket[slot];
    if (!card || pocketItemKind(card) !== "postcard") continue;
    count++;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "station-display-pick-postcard";
    btn.title = `Display postcard from slot ${slot + 1}`;
    btn.setAttribute("aria-label", `Postcard by ${card.fromName || "Unknown"}, slot ${slot + 1}`);
    const img = document.createElement("img");
    img.className = "station-display-pick-postcard-img";
    img.src = card.imageData;
    img.alt = `Postcard by ${card.fromName || "Unknown"}`;
    img.draggable = false;
    const caption = document.createElement("span");
    caption.className = "station-display-pick-caption";
    caption.textContent = `Slot ${slot + 1} - ${card.fromName || "Unknown"}`;
    btn.append(img, caption);
    btn.addEventListener("click", () => {
      const current = stationDisplayPickerState;
      if (!current) return;
      setMsg($("stationDisplayMsg"), "", "");
      closeStationDisplayPicker();
      socketEmitWithErrorTarget("stationDisplayMsg", "station:display-add-postcard", {
        stationId: current.stationId,
        slot,
      });
    });
    grid.appendChild(btn);
  }
  if (count === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.textContent = "No pocketed postcards available.";
    grid.appendChild(empty);
  }
}

function openStationDisplayPicker(mode) {
  const station = stationDisplayPickerStation();
  if (!station || (mode !== "stamp" && mode !== "postcard")) return;
  if ((Array.isArray(station.display) ? station.display.length : 0) >= stationDisplayCapacity()) {
    setMsg($("stationDisplayMsg"), `The display case is full (${stationDisplayCapacity()} items)`, "error");
    return;
  }
  stationDisplayPickerState = { mode, stationId: station.id };
  renderStationDisplayPicker();
  const modal = $("stationDisplayPickerModal");
  if (!modal) return;
  modal.style.display = "flex";
  const first = modal.querySelector(".station-display-pick-btn, .station-display-pick-postcard");
  (first || $("btnCloseStationDisplayPicker"))?.focus();
}

function closeStationDisplayPicker() {
  stationDisplayPickerState = null;
  const modal = $("stationDisplayPickerModal");
  if (modal) modal.style.display = "none";
  const grid = $("stationDisplayPickerGrid");
  if (grid) grid.innerHTML = "";
}

function renderStationDisplayCase(s) {
  const section = $("stationDisplaySection");
  const infoEl = $("stationDisplayInfo");
  const grid = $("stationDisplayGrid");
  const ownerControls = $("stationDisplayOwnerControls");
  if (!section || !infoEl || !grid || !ownerControls) return;
  const playerRun = !!(s && s.owner && s.owner !== "GM");
  if (!playerRun) {
    section.style.display = "none";
    return;
  }
  section.style.display = "block";
  const items = Array.isArray(s.display) ? s.display : [];
  const isOwner = !!(me && s.owner === me.id);
  infoEl.textContent = `${items.length} / ${stationDisplayCapacity()}`;
  grid.innerHTML = "";
  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "station-display-empty";
    empty.textContent = "The display case is empty.";
    grid.appendChild(empty);
  } else {
    items.forEach((item, index) => {
      const wrapper = document.createElement("div");
      wrapper.className = "station-display-item";
      if (item.kind === "stamp") {
        const meta = stampMeta(item.stampId);
        if (meta) {
          const stampCard = document.createElement("div");
          stampCard.className = "stamp-card";
          stampCard.appendChild(makeStampElement(meta, { showName: true, showStars: true }));
          wrapper.appendChild(stampCard);
        }
      } else if (item.kind === "postcard") {
        const card = makePostcardFlipElement(item, {
          altPrefix: "Displayed postcard",
          wrapperClass: "station-display-postcard",
        });
        wrapper.appendChild(card);
        const artist = document.createElement("div");
        artist.className = "station-display-artist";
        artist.textContent = `By ${item.fromName || "Unknown"}`;
        wrapper.appendChild(artist);
      }
      if (isOwner) {
        const actions = document.createElement("div");
        actions.className = "station-display-actions";
        const move = (delta) => {
          const ids = items.map((it) => it.id);
          const j = index + delta;
          if (j < 0 || j >= ids.length) return;
          [ids[index], ids[j]] = [ids[j], ids[index]];
          setMsg($("stationDisplayMsg"), "", "");
          socketEmitWithErrorTarget("stationDisplayMsg", "station:display-reorder", {
            stationId: s.id,
            ids,
          });
        };
        const prevBtn = document.createElement("button");
        prevBtn.type = "button";
        prevBtn.className = "btn small";
        prevBtn.textContent = "←";
        prevBtn.title = "Move earlier";
        prevBtn.disabled = index === 0;
        prevBtn.addEventListener("click", () => move(-1));
        const nextBtn = document.createElement("button");
        nextBtn.type = "button";
        nextBtn.className = "btn small";
        nextBtn.textContent = "→";
        nextBtn.title = "Move later";
        nextBtn.disabled = index === items.length - 1;
        nextBtn.addEventListener("click", () => move(1));
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "btn small";
        removeBtn.textContent = "Remove";
        removeBtn.title =
          item.kind === "postcard"
            ? "Return this postcard to your pocket"
            : "Return this stamp to your inventory";
        removeBtn.addEventListener("click", () => {
          setMsg($("stationDisplayMsg"), "", "");
          socketEmitWithErrorTarget("stationDisplayMsg", "station:display-remove", {
            stationId: s.id,
            itemId: item.id,
          });
        });
        actions.append(prevBtn, nextBtn, removeBtn);
        wrapper.appendChild(actions);
      }
      grid.appendChild(wrapper);
    });
  }
  ownerControls.style.display = isOwner ? "block" : "none";
  if (isOwner) {
    const owned = ownedStampsSorted();
    const pocket = Array.isArray(pocketSlots) ? pocketSlots : [];
    const pocketCount = pocket.filter((item) => pocketItemKind(item) === "postcard").length;
    const addStampBtn = $("btnStationDisplayAddStamp");
    const addPostBtn = $("btnStationDisplayAddPostcard");
    if (addStampBtn) {
      addStampBtn.disabled = owned.length === 0;
      addStampBtn.title = owned.length ? "Choose a stamp to display" : "No stamps in your inventory";
    }
    if (addPostBtn) {
      addPostBtn.disabled = pocketCount === 0;
      addPostBtn.title = pocketCount ? "Choose a postcard to display" : "No pocketed postcards";
    }
  }
}

function renderHereStationInfo(s) {
  const info = $("stationInfo");
  const claimBtn = $("btnClaim");
  const collectBtn = $("btnCollect");
  const putOutBtn = $("btnPutOutFire");
  if (!info || !claimBtn || !collectBtn) return;
  const ownerLabel = s.owner === "GM" ? "Game Master (any player at this station can check this mailbox)" : s.owner === me?.id ? "You" : (s.owner ? "Another player" : "Nobody (unclaimed)");
  const buildNote = s.status === "building" ? `<br><b>Building:</b> ${Math.max(0, Math.ceil((s.buildEndsAt - gameNow())/1000))}s left` : "";
  const condition = stationCondition(s);
  const healthMarkup = stationHealthBarMarkup(s);
  const ownerReminder =
    s.owner && s.owner !== "GM" && s.owner === me?.id
      ? '<br><span class="station-owner-reminder">Visit your station at least once every 7 days to keep it maintained</span>'
      : "";
  info.innerHTML = `
    <b>${escapeHtml(s.name)}</b> <span class="muted">(Station #${s.id})</span><br>
    <b>Status:</b> ${s.burning ? "burning" : s.status}<br>
    ${healthMarkup ? `${healthMarkup}<br>` : ""}
    <b>Condition:</b> ${condition}<br>
    <b>Owner:</b> ${ownerLabel}${buildNote}<br>
    <span class="muted">You are at this station.</span>${ownerReminder}
  `;
  claimBtn.disabled = !(s.status === "unclaimed" && me && me.crystals >= (config.CRYSTAL_COST_STATION || 500));
  const mailboxAllowed = !!(me && (s.owner === me.id || s.owner === "GM"));
  collectBtn.disabled = !mailboxAllowed;
  collectBtn.title = mailboxAllowed ? "" : "This station's mailbox is for its owner only";
  if (putOutBtn) {
    const showPutOut = !!(s.burning && me && s.owner === me.id);
    putOutBtn.style.display = showPutOut ? "" : "none";
    putOutBtn.disabled = !showPutOut;
  }
  if (inboxStationId !== s.id) {
    setInboxPrompt(`Click "Check mailbox" to view delivered postcards at ${s.name}.`);
  }
  renderStationDisplayCase(s);
}

function todayUtcDateString() {
  return new Date(gameNow()).toISOString().slice(0, 10);
}

function refreshExtraCmcButton() {
  const btn = $("btnExtraCmc");
  if (!btn) return;
  btn.disabled = !me || String(me.catalogPickupDay || "") === todayUtcDateString();
}

function customOwnedStyleDesignsInPocket() {
  if (!me) return [];
  const designs = new Map();
  const list = Array.isArray(pocketSlots) ? pocketSlots : [];
  for (const item of list) {
    if (!item || item.kind !== "paper_style") continue;
    const styleId = normalizePostcardPaper(item.styleId);
    if (!isCustomPaper(styleId)) continue;
    const meta = postcardPaperMeta(styleId);
    if (!meta.custom || String(meta.ownerId || "") !== String(me.id || "")) continue;
    if (designs.has(styleId)) continue;
    designs.set(styleId, {
      styleId,
      meta,
      art: meta.art,
      sourceSlot: item.slot,
    });
  }
  return Array.from(designs.values());
}

function renderPrintingShopDesigns() {
  const list = $("printingShopDesigns");
  if (!list) return;
  const designs = customOwnedStyleDesignsInPocket();
  list.innerHTML = "";
  if (designs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.textContent = "No paper styles in your pocket.";
    list.appendChild(empty);
    return;
  }
  const batch = Math.max(1, Math.floor(Number(printingShopConfig.printBatchPostcards) || 8));
  const cost = Math.max(0, Math.floor(Number(printingShopConfig.printBatchRpCost) || 25));
  for (const design of designs) {
    const card = document.createElement("div");
    card.className = "print-design-bundle";
    card.dataset.styleId = design.styleId;
    const preview = document.createElement("div");
    preview.className = "print-design-preview";
    for (const layer of ["bundle-back2", "bundle-back1", "bundle-front"]) {
      const img = document.createElement("img");
      img.className = `print-design-layer ${layer}`;
      img.src = design.art;
      img.alt = layer === "bundle-front" ? `${design.meta.label} paper style` : "";
      img.draggable = false;
      preview.appendChild(img);
    }
    const info = document.createElement("div");
    info.className = "print-design-info";
    const name = document.createElement("div");
    name.className = "print-design-name";
    name.textContent = design.meta.label;
    const status = document.createElement("div");
    status.className = "print-design-status";
    const inventory = Math.max(0, Math.floor(Number(design.meta.inventory) || 0));
    status.textContent = design.meta.finalized
      ? design.meta.listed
        ? `Finalized - Postcard kiosk ${design.meta.priceRp} RP - Inventory: ${inventory}`
        : `Finalized - Inventory: ${inventory}`
      : `Draft - Inventory: ${inventory}`;
    info.append(name, status);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small primary print-design-copy-btn";
    btn.textContent = `Create ${batch} Postcards (${cost} RP)`;
    btn.addEventListener("pointerdown", unlockXeroxSfx);
    btn.addEventListener("click", () => {
      unlockXeroxSfx();
      setMsg($("printingShopMsg"), "", "");
      socketEmitWithErrorTarget("printingShopMsg", "paper:copy-design", {
        styleId: design.styleId,
      });
    });
    card.append(preview, info, btn);
    list.appendChild(card);
  }
}

function refreshPrintingShopPanel() {
  const btn = $("btnCreatePaper");
  const cost = Math.max(0, Number(printingShopConfig.paperSheetRpCost) || PAPER_SHEET_RP_COST_FALLBACK);
  if (btn) {
    btn.textContent = `Create blank paper (${cost} RP)`;
    btn.disabled = !me;
  }
  renderPrintingShopDesigns();
}

function renderStationKiosk(station) {
  const section = $("stationKioskSection");
  const list = $("stationKioskList");
  if (!section || !list) return;
  const ownsStation =
    !!me &&
    !!station &&
    station.status === "active" &&
    station.owner &&
    station.owner !== "GM" &&
    station.owner === me.id;
  if (!ownsStation) {
    section.style.display = "none";
    list.innerHTML = "";
    return;
  }
  section.style.display = "block";
  list.innerHTML = "";
  const styles = Array.from(paperStyleCatalog.entries())
    .filter(([, meta]) => meta && meta.custom && String(meta.ownerId || "") === String(me.id || ""))
    .map(([id, meta]) => ({ id, meta }));
  if (styles.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.textContent = "No paper styles yet.";
    list.appendChild(empty);
    return;
  }
  for (const { id, meta } of styles) {
    const card = document.createElement("div");
    card.className = "kiosk-style-card";
    card.dataset.styleId = id;
    const preview = document.createElement("div");
    preview.className = "kiosk-style-preview";
    for (const layer of ["bundle-back1", "bundle-front"]) {
      const img = document.createElement("img");
      img.className = `kiosk-style-layer ${layer}`;
      img.src = meta.art;
      img.alt = layer === "bundle-front" ? `${meta.label} paper style` : "";
      img.draggable = false;
      preview.appendChild(img);
    }
    const info = document.createElement("div");
    info.className = "kiosk-style-info";
    const name = document.createElement("div");
    name.className = "kiosk-style-name";
    name.textContent = meta.label;
    const status = document.createElement("div");
    status.className = "kiosk-style-status";
    const inventory = Math.max(0, Math.floor(Number(meta.inventory) || 0));
    status.textContent = meta.finalized
      ? meta.listed
        ? `Listed - ${meta.priceRp} RP - Inventory: ${inventory}`
        : `Finalized - Inventory: ${inventory}`
      : "Draft";
    info.append(name, status);
    const controls = document.createElement("div");
    controls.className = "kiosk-style-controls";
    const priceLabel = document.createElement("label");
    priceLabel.className = "kiosk-price-label";
    const priceInput = document.createElement("input");
    priceInput.type = "number";
    priceInput.min = "1";
    priceInput.max = "1000000";
    priceInput.step = "1";
    priceInput.value = String(Math.max(1, Math.floor(Number(meta.priceRp) || 25)));
    priceInput.className = "kiosk-price-input";
    priceInput.disabled = !meta.finalized;
    priceInput.setAttribute("aria-label", `${meta.label} kiosk price in RP`);
    priceLabel.append(priceInput, document.createTextNode(" RP"));
    const listBtn = document.createElement("button");
    listBtn.type = "button";
    listBtn.className = "btn small primary";
    listBtn.textContent = meta.listed ? "Update Price" : "List";
    listBtn.disabled = !meta.finalized;
    listBtn.addEventListener("click", () => {
      setMsg($("stationKioskMsg"), "", "");
      socketEmitWithErrorTarget("stationKioskMsg", "paper:kiosk-list", {
        styleId: id,
        priceRp: Number(priceInput.value),
      });
    });
    controls.append(priceLabel, listBtn);
    if (meta.listed) {
      const unlistBtn = document.createElement("button");
      unlistBtn.type = "button";
      unlistBtn.className = "btn small";
      unlistBtn.textContent = "Unlist";
      unlistBtn.addEventListener("click", () => {
        setMsg($("stationKioskMsg"), "", "");
        socketEmitWithErrorTarget("stationKioskMsg", "paper:kiosk-unlist", { styleId: id });
      });
      controls.appendChild(unlistBtn);
    }
    card.append(preview, info, controls);
    list.appendChild(card);
  }
}

function refreshPaperShopUI() {
  const panel = $("herePaperShopPanel");
  const list = $("paperShopList");
  if (!panel || !list) return;
  const person = currentPerson();
  if (!person || person.aboard) {
    panel.style.display = "none";
    list.innerHTML = "";
    return;
  }
  const station = stations.find((entry) => entry.id === person.stationId);
  const title = $("paperShopTitle");
  if (title) {
    const kioskStation = !!(
      station &&
      station.status === "active" &&
      station.owner &&
      station.owner !== "GM"
    );
    title.textContent = kioskStation ? "Postcard kiosk" : "Postcards";
  }
  const offers = Array.isArray(paperShops[String(person.stationId)])
    ? paperShops[String(person.stationId)]
    : [];
  if (offers.length === 0) {
    panel.style.display = "none";
    list.innerHTML = "";
    return;
  }
  panel.style.display = "block";
  list.innerHTML = "";
  for (const offer of offers) {
    if (!offer || !offer.styleId) continue;
    const card = document.createElement("div");
    card.className = "paper-shop-card";
    const img = document.createElement("img");
    img.className = "paper-shop-art";
    img.src = offer.art || "/assets/postcard-alpha-art-side.png";
    img.alt = "";
    img.draggable = false;
    const name = document.createElement("div");
    name.className = "paper-shop-name";
    name.textContent = offer.name || "Postcard";
    const price = document.createElement("div");
    price.className = "paper-shop-price";
    price.textContent = `${Math.max(0, Number(offer.priceRp) || 0)} RP`;
    const inventory = Math.max(0, Math.floor(Number(offer.inventory) || 0));
    const soldOut = !!offer.custom && inventory <= 0;
    const stock = document.createElement("div");
    stock.className = "paper-shop-stock muted small";
    if (offer.custom) {
      stock.textContent = soldOut ? "Sold out" : `${inventory} in stock`;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small primary";
    btn.textContent = soldOut ? "Sold out" : "Buy";
    btn.disabled = soldOut;
    btn.addEventListener("click", () => {
      setMsg($("paperShopMsg"), "", "");
      socketEmitWithErrorTarget("paperShopMsg", "paper:buy-blank", { styleId: offer.styleId });
    });
    card.append(img, name, price);
    if (offer.custom) card.appendChild(stock);
    card.appendChild(btn);
    list.appendChild(card);
  }
}

function refreshHereUI() {
  const trainPanel = $("hereTrainPanel");
  const stationPanel = $("hereStationPanel");
  const postOfficePanel = $("herePostOfficePanel");
  const galleryPanel = $("hereGalleryPanel");
  const idOfficePanel = $("hereIdOfficePanel");
  const clubhousePanel = $("hereClubhousePanel");
  const printingShopPanel = $("herePrintingShopPanel");
  const servicesPanel = $("herePublicBuildingServicesPanel");
  const hidePanels = () => {
    if (trainPanel) trainPanel.style.display = "none";
    if (stationPanel) stationPanel.style.display = "none";
    if (postOfficePanel) postOfficePanel.style.display = "none";
    if (galleryPanel) galleryPanel.style.display = "none";
    if (idOfficePanel) idOfficePanel.style.display = "none";
    if (clubhousePanel) clubhousePanel.style.display = "none";
    if (printingShopPanel) printingShopPanel.style.display = "none";
    if (servicesPanel) servicesPanel.style.display = "none";
  };
  const person = currentPerson();
  if (!person) {
    hidePanels();
    return;
  }
  const aboard = !!person.aboard;
  const station = !aboard ? stations.find((s) => s.id === person.stationId) : null;
  const atPO = !aboard && !!(postOffice && person.stationId === postOffice.id);
  const atGallery = !aboard && !!(galleryLoc && person.stationId === galleryLoc.id);
  const atIdOffice = !aboard && !!(idOfficeLoc && person.stationId === idOfficeLoc.id);
  const atClubhouse = !aboard && !!(clubhouseLoc && person.stationId === clubhouseLoc.id);
  const atPrintingShop = !aboard && !!(printingShopLoc && person.stationId === printingShopLoc.id);
  const atStation = !aboard && !!station;
  const locKey = aboard ? `aboard:${person.ridingTo}` : `at:${person.stationId}`;
  if (locKey !== hereLocationKey) {
    hereLocationKey = locKey;
    if (!atPrintingShop) stopXeroxSfx();
    inboxStationId = null;
    closeStationDisplayPicker();
    clearHerePanelMessages();
    resetPostOfficeMailUI();
    const hereBody = $("tab-here");
    if (hereBody) hereBody.scrollTop = 0;
    if (selectedLetterId) closeLetterViewer();
  }
  hidePanels();
  if (aboard && trainPanel) trainPanel.style.display = "block";
  if (atStation && stationPanel) {
    stationPanel.style.display = "block";
    renderHereStationInfo(station);
    renderStationKiosk(station);
  } else {
    renderStationKiosk(null);
  }
  if (atPO && postOfficePanel) {
    postOfficePanel.style.display = "block";
    renderPostOfficeSellPanel();
  }
  if (atGallery && galleryPanel) {
    galleryPanel.style.display = "block";
    refreshGalleryUI();
    maybeBrowseGallery();
  }
  if (atIdOffice && idOfficePanel) {
    idOfficePanel.style.display = "block";
    refreshIdOfficeUI();
  }
  if (atClubhouse && clubhousePanel) {
    clubhousePanel.style.display = "block";
    refreshClubhouseUI();
    maybeBrowseClubhouse();
  } else {
    clubhouseLoaded = false;
    invoiceHistoryLoaded = false;
    if (clubhousePostingSlot != null) clubhousePostingSlot = null;
  }
  if (atPrintingShop && printingShopPanel) {
    printingShopPanel.style.display = "block";
    refreshPrintingShopPanel();
  }
  const activePublicPanel = atGallery
    ? galleryPanel
    : atIdOffice
      ? idOfficePanel
      : atClubhouse
        ? clubhousePanel
        : atPrintingShop
          ? printingShopPanel
          : null;
  if (servicesPanel && activePublicPanel) {
    const slot = activePublicPanel.querySelector(".public-building-services-slot");
    if (slot) slot.appendChild(servicesPanel);
    servicesPanel.style.display = "block";
    if (inboxStationId !== person.stationId && $("buildingMailboxInbox")) {
      $("buildingMailboxInbox").innerHTML = `<div class="muted">Click "Check mailbox" to view delivered postcards at ${escapeHtml(stationName(person.stationId))}.</div>`;
    }
  }
  refreshExtraCmcButton();
  refreshPaperShopUI();
  if (!atGallery && selectedGalleryEntryId) closeGalleryPostcardModal();
  if (!atClubhouse && selectedClubhousePostId) closeClubhousePostcardModal();
  if (selectedStationId != null) refreshBuildingPopup();
}

// ---------- Tabs ----------
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.tab !== "letter") {
      dismissPostcardSentState();
      exitPostcardEditorFullscreen();
    }
    if (btn.dataset.tab !== "here") {
      if (selectedGalleryEntryId) closeGalleryPostcardModal();
      if (selectedClubhousePostId) closeClubhousePostcardModal();
    }
    if (btn.dataset.tab !== "postage" && activeCollectorBookId) closeCollectorBook();
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-body").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById("tab-" + btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab === "here") {
      refreshHereUI();
      refreshPocketUI();
    } else if (btn.dataset.tab === "pocket") {
      refreshPocketUI();
    } else if (btn.dataset.tab === "minigame" && !mgAutoStarted) {
      mgAutoStarted = true;
      startMinigame();
    } else if (btn.dataset.tab === "cassette") {
      refreshCassetteUI();
    } else if (btn.dataset.tab === "dev") {
      updateDevTimeDisplay();
      renderDevPriceGuide();
    }
  });
});

// ---------- Socket wiring ----------
socket.on("connect", () => {
  const el = $("connStatus");
  if (!el) return;
  el.className = "conn-dot ok";
  el.setAttribute("aria-label", "Connected");
  el.title = "Connected";
});
socket.on("disconnect", () => {
  const el = $("connStatus");
  if (!el) return;
  el.className = "conn-dot bad";
  el.setAttribute("aria-label", "Disconnected");
  el.title = "Disconnected";
});

socket.on("init", (data) => {
  authMode = data.auth && data.auth.mode === "passkey" ? "passkey" : "guest";
  passkeyCount = Math.max(0, Number(data.auth?.passkeyCount) || 0);
  if (authMode === "passkey") {
    sessionId = null;
    try {
      localStorage.removeItem("crystal-express-session");
    } catch {}
    socket.auth = {};
  } else if (data.sessionId) {
    if (data.sessionId !== sessionId) {
      sessionId = data.sessionId;
      try {
        localStorage.setItem("crystal-express-session", sessionId);
      } catch {}
    }
    syncSocketAuth();
  }
  me = data.player;
  stations = data.stations;
  postOffice = data.postOffice || null;
  galleryLoc = data.gallery || null;
  galleryConfig = data.galleryConfig || galleryConfig;
  idOfficeLoc = data.idOffice || null;
  idOfficeConfig = data.idOfficeConfig || idOfficeConfig;
  clubhouseLoc = data.clubhouse || null;
  clubhouseConfig = data.clubhouseConfig || clubhouseConfig;
  printingShopLoc = data.printingShop || null;
  printingShopConfig = data.printingShopConfig || printingShopConfig;
  paperShops = data.paperShops && typeof data.paperShops === "object" ? data.paperShops : {};
  if (Number.isFinite(Number(data.serverNow))) setServerNow(data.serverNow);
  pricesState = normalizePricesState(data.prices);
  devEnabled = !!data.dev?.enabled;
  configureDevTab();
  galleryState = null;
  galleryLoaded = false;
  gallerySubmittingSlot = null;
  clubhouseState = null;
  clubhouseLoaded = false;
  clubhousePostingSlot = null;
  postage = data.postage || postage;
  if (devEnabled) renderDevPriceGuide();
  config = data.config || {};
  pocketSlots = Array.isArray(data.pocket)
    ? data.pocket
    : Array.from({ length: Number(config.POCKET_SLOTS) || 16 }, () => null);
  inboxStationId = null;
  activeMailboxKind = null;
  resetPostOfficeMailUI();
  trainStates = Array.isArray(data.trains) ? data.trains : data.train ? [data.train] : [];
  people = data.people || [];
  stationMail = data.mail || { waiting: {} };
  collectorBooks = Array.isArray(data.collectorBooks) ? data.collectorBooks : [];
  cmcCatalogItems = Array.isArray(data.cmcItems) ? data.cmcItems : [];
  playerCatalogs = Array.isArray(data.catalogs) ? data.catalogs : [];
  setPaperStylesFromServer(data.paperStyles || []);
  if (activeCollectorBookId && !collectorBooks.some((book) => book.id === activeCollectorBookId)) {
    closeCollectorBook();
  }
  refreshPlayer();
  refreshStationSelect();
  captureEditorBaseline();
  renderPostagePacks();
  updateTrainFromServer(trainStates);
  syncSceneStations();
  syncScenePeople();
  syncSceneMail();
  maybeBrowseGallery();
  maybeBrowseClubhouse();
  setCassettes(data.cassettes);
  maybeAutoPlayCassette();
  refreshPasskeyUI();
  if (pendingPasskeyNotice) {
    const notice = pendingPasskeyNotice;
    pendingPasskeyNotice = "";
    if ($("passkeyMsg")) setMsg($("passkeyMsg"), notice, "ok");
  }
  if (pendingInvoiceOrderId) {
    const orderId = pendingInvoiceOrderId;
    pendingInvoiceOrderId = null;
    startInvoiceTracking(orderId);
  }
  if (pendingPaypalOrderId) {
    const orderId = pendingPaypalOrderId;
    pendingPaypalOrderId = null;
    startPaypalTracking(orderId);
  }
  if (pendingPaypalCancelled) {
    pendingPaypalCancelled = null;
    setMsg($("shopMsg"), "PayPal checkout cancelled. No crystals were added.", "error");
  }
});

socket.on("time:update", ({ serverNow, skippedDays } = {}) => {
  if (Number.isFinite(Number(serverNow))) setServerNow(serverNow);
  if (skippedDays) {
    const days = Number(skippedDays);
    if ($("devMsg")) {
      setMsg(
        $("devMsg"),
        `Skipped forward ${days} day${days === 1 ? "" : "s"}. Game time is now ${new Date(gameNow()).toLocaleString()}.`,
        "ok"
      );
    }
  }
  if (me) refreshPlayer();
  updateDevTimeDisplay();
});

socket.on("cassettes:update", (list) => {
  setCassettes(list);
  if (me?.cassetteAutoplay) maybeAutoPlayCassette();
});

socket.on("collectorBooks:update", (books) => {
  collectorBooks = Array.isArray(books) ? books : [];
  if (activeCollectorBookId && !collectorBooks.some((book) => book.id === activeCollectorBookId)) {
    closeCollectorBook();
  } else {
    renderCollectorBooks();
    if (activeCollectorBookId) renderCollectorBookPanel();
  }
});

socket.on("collectorBook:equipped", ({ bookId, message } = {}) => {
  if (message && $("pocketMsg")) setMsg($("pocketMsg"), message, "ok");
  if (!bookId) return;
  document.querySelector('.tab[data-tab="postage"]')?.click();
  openCollectorBook(bookId);
});

socket.on("collectorBook:unequipped", ({ message } = {}) => {
  if (message && $("collectorBookMsg")) setMsg($("collectorBookMsg"), message, "ok");
  if (message && $("pocketMsg")) setMsg($("pocketMsg"), message, "ok");
});

socket.on("collectorBook:recycled", ({ message } = {}) => {
  if (activeRecycleAnimation?.kind === "pocket") {
    const slotEl = activeRecycleAnimation.slotEl;
    slotEl?.classList.remove("recycling-slot");
    activeRecycleAnimation = null;
    refreshPocketUI();
  }
  if (message && $("pocketMsg")) setMsg($("pocketMsg"), message, "ok");
});

socket.on("catalogs:update", (catalogs) => {
  playerCatalogs = Array.isArray(catalogs) ? catalogs : [];
});

socket.on("paperStyles:update", (styles) => {
  setPaperStylesFromServer(styles);
  refreshPostcardPaperUI();
  refreshPocketUI();
  refreshPaperShopUI();
  if (isAtPrintingShop()) refreshPrintingShopPanel();
  if (isAtStation()) {
    const person = currentPerson();
    const station = person ? stations.find((s) => s.id === person.stationId) : null;
    if (station) renderStationKiosk(station);
  }
});

socket.on("paperShops:update", (shops) => {
  paperShops = shops && typeof shops === "object" ? shops : {};
  refreshPaperShopUI();
});

socket.on("paper:sheet-created", ({ message } = {}) => {
  queueHydraulicPressSfx(0.9);
  if (message && $("printingShopMsg")) setMsg($("printingShopMsg"), message, "ok");
  if (message && $("pocketMsg")) setMsg($("pocketMsg"), message, "ok");
});

socket.on("paper:recycled", ({ message, rp } = {}) => {
  if ($("pocketMsg")) setMsg($("pocketMsg"), message || (rp != null ? `Recycled for RP. RP: ${rp}` : "Recycled."), "ok");
});

socket.on("paper:trashed", ({ message } = {}) => {
  playTrashSfx();
  if (message && $("pocketMsg")) setMsg($("pocketMsg"), message, "ok");
});

socket.on("paper:purchased", ({ message } = {}) => {
  playUiSfx(BUY_ITEM_SFX, 0.9);
  if (message && $("paperShopMsg")) setMsg($("paperShopMsg"), message, "ok");
  if (message && $("pocketMsg")) setMsg($("pocketMsg"), message, "ok");
});

socket.on("paper:custom-created", ({ style, slot } = {}) => {
  if (!style || !style.id) return;
  if (!paperStyleCatalog.has(style.id)) {
    const list = [
      ...Array.from(paperStyleCatalog.entries()).map(([id, meta]) => ({
        id,
        name: meta.label,
        art: meta.art,
        postage: meta.postage,
        custom: meta.custom,
        ownerId: meta.ownerId,
        priceRp: meta.priceRp,
        finalized: meta.finalized,
        finalizedAt: meta.finalizedAt,
        listed: meta.listed,
        inventory: meta.inventory,
      })),
      style,
    ];
    setPaperStylesFromServer(list);
  }
  const targetSlot = Number(slot);
  if (Number.isInteger(targetSlot) && targetSlot >= 0) {
    beginBlankPostcardEdit(targetSlot, String(style.id), { paperStyleEditor: true });
  }
});

socket.on("paper:design-copy-queued", () => {
  if (isAtPrintingShop()) queueXeroxSfx(0.9);
});

socket.on("paper:design-copied", ({ message } = {}) => {
  if (message && $("printingShopMsg")) setMsg($("printingShopMsg"), message, "ok");
  if (message && $("pocketMsg")) setMsg($("pocketMsg"), message, "ok");
});

socket.on("paper:kiosk-updated", ({ message } = {}) => {
  if (message && $("stationKioskMsg")) setMsg($("stationKioskMsg"), message, "ok");
});

socket.on("catalog:extra-picked", ({ issueDate } = {}) => {
  if ($("extraCmcMsg")) {
    setMsg($("extraCmcMsg"), `Picked up an extra Chippy's Mailorder Catalog${issueDate ? ` (Issue ${issueDate})` : ""}.`, "ok");
  }
  refreshExtraCmcButton();
});

socket.on("catalog:collected", ({ issueDate, slot } = {}) => {
  if (!issueDate) return;
  playCatalogPickupAnimation(issueDate, slot);
  if ($("poBoxMsg")) {
    setMsg($("poBoxMsg"), `Chippy's Mailorder Catalog issue ${issueDate} added to your pocket.`, "ok");
  }
});

socket.on("catalog:trashed", () => {
  playTrashSfx();
  if ($("pocketMsg")) setMsg($("pocketMsg"), "Chippy's Mailorder Catalog trashed.", "ok");
});

socket.on("catalog:recycled", ({ rp } = {}) => {
  const text = `Chippy's Mailorder Catalog recycled. RP: ${rp}`;
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
  if (activeRecycleAnimation?.kind === "pocket" && activeRecycleAnimation.recycleKind === "catalog") {
    const slotEl = activeRecycleAnimation.slotEl;
    slotEl?.classList.remove("recycling-slot");
    activeRecycleAnimation = null;
    refreshPocketUI();
  }
});

socket.on("package:collected", ({ kind, name } = {}) => {
  if (kind !== "book") playUiSfx(PICKUP_SFX, 0.9);
  if (!name) return;
  const text = `${name} added to your pocket.`;
  if ($("poBoxMsg")) setMsg($("poBoxMsg"), text, "ok");
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
});

socket.on("package:equipped", ({ name } = {}) => {
  playUiSfx("/assets/sfx/cassette-handling.mp3", 0.9);
  if ($("pocketMsg") && name) setMsg($("pocketMsg"), `Equipped ${name}.`, "ok");
});

socket.on("cassette:pocketed", ({ name } = {}) => {
  if ($("cassetteMsg")) {
    setMsg($("cassetteMsg"), name ? `Pocketed ${name}.` : "Cassette pocketed.", "ok");
  }
});

socket.on("package:trashed", ({ name } = {}) => {
  playTrashSfx();
  if ($("pocketMsg")) setMsg($("pocketMsg"), name ? `Trashed ${name}.` : "Cassette trashed.", "ok");
});

socket.on("catalog:state", (state) => {
  if (!state || typeof state !== "object") return;
  const slot = Number(state.slot);
  catalogState = {
    issueDate: String(state.issueDate || ""),
    items: Array.isArray(state.items) ? state.items : [],
    bizAttached: !!state.bizAttached,
    slot: state.slot != null && Number.isInteger(slot) && slot >= 0 ? slot : null,
    copyRef: String(state.copyRef || ""),
  };
  if (Array.isArray(state.items) && state.items.length > 0) {
    cmcCatalogItems = state.items.slice(0, 5);
  }
  if (catalogPendingOpen) {
    catalogPendingOpen = false;
    openCourrierCatalogModal();
  }
  if (catalogModalOpen) renderCourrierCatalogModal();
});

socket.on("catalog:biz-detached", ({ issueDate, slot, blankSlot } = {}) => {
  const date = String(issueDate || "");
  const detachedSlot = Number(slot);
  const hasSlot = slot != null && Number.isInteger(detachedSlot) && detachedSlot >= 0;
  if (
    date &&
    catalogState.issueDate === date &&
    (!hasSlot || catalogState.slot == null || catalogState.slot === detachedSlot)
  ) {
    catalogState = { ...catalogState, bizAttached: false };
  }
  if (date && pendingDetachCatalogBizIssueDate === date) {
    pendingDetachCatalogBizIssueDate = "";
    playUiSfx("/assets/sfx/paper-tear-2.mp3", 0.9);
    if (pendingOrderFormIssueDate === date) {
      pendingOrderFormIssueDate = "";
      pendingOrderFormSlot = null;
      pendingOpenOrderFormAfterPocket = false;
      pendingOpenOrderFormAfterRecycle = false;
      beginMailorderOrderForm(blankSlot ?? null);
    }
  }
});

socket.on("mailorder:processed", ({ items } = {}) => {
  playUiSfx(BUY_ITEM_SFX, 0.9);
  const names = (Array.isArray(items) ? items : [])
    .map((item) => item && item.name)
    .filter(Boolean)
    .join(", ");
  const text = names
    ? `Chippy's Mailorder Catalog received your order: ${names}. Your items are being mailed to your PO Box.`
    : "Chippy's Mailorder Catalog received your order. Your items are being mailed to your PO Box.";
  if ($("letterMsg")) setMsg($("letterMsg"), text, "ok");
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
});

socket.on("mailorder:underpaid", ({ sent, required } = {}) => {
  const text = `Mailorder postcard returned: Underpaid for merchandice. Please affix additional postage. ${Number(sent) || 0}/${Number(required) || 0}`;
  if ($("letterMsg")) setMsg($("letterMsg"), text, "error");
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "error");
});

socket.on("postcard:returned-to-sender", ({ message } = {}) => {
  const text =
    message ||
    "Return to Sender: regular postcards cannot be delivered to Chippy's Mailorder Catalog. Check your PO Box.";
  if ($("letterMsg")) setMsg($("letterMsg"), text, "error");
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "error");
});

socket.on("clubhouse:state", (state) => {
  clubhouseState = state;
  if (isAtClubhouse()) {
    clubhouseLoaded = true;
    refreshClubhouseUI();
  }
  if (selectedStationId === clubhouseLoc?.id) refreshBuildingPopup();
});

socket.on("clubhouse:posted", ({ slot } = {}) => {
  clubhousePostingSlot = null;
  setMsg(
    $("clubhouseMsg"),
    `Postcard posted to the bulletin board in pocket slot ${Number(slot) + 1}! It will stay up for 3 days, then be sent to a random mailbox.`,
    "ok"
  );
  refreshClubhouseUI();
  refreshPocketUI();
});

socket.on("people:update", (list) => {
  people = Array.isArray(list) ? list : [];
  syncScenePeople();
  refreshTravelUI();
  refreshPostageUI();
  refreshPostcardLabels();
  refreshGalleryUI();
  refreshPocketUI();
  refreshHereUI();
  maybeBrowseGallery();
});

socket.on("mail:update", (mail) => {
  stationMail = mail || { waiting: {} };
  syncSceneMail();
});

socket.on("travel:update", ({ message }) => {
  if (message) setMsg($("travelMsg"), message, "ok");
});

socket.on("player:update", (p) => {
  me = p;
  refreshPlayer();
});

socket.on("btcpay:credited", (payload) => {
  const orderId = typeof payload?.orderId === "string" ? payload.orderId : "";
  const crystals = Number(payload?.crystals);
  if (orderId) {
    finishedInvoiceOrders.add(orderId);
    if (trackedInvoiceOrderId === orderId) stopInvoicePolling();
  }
  if (Number.isFinite(crystals) && crystals > 0) {
    setMsg($("shopMsg"), `Payment settled! +${crystals} crystals added.`, "ok");
  }
  markInvoiceHistoryStale();
});

socket.on("paypal:credited", (payload) => {
  const orderId = typeof payload?.orderId === "string" ? payload.orderId : "";
  const crystals = Number(payload?.crystals);
  if (orderId) {
    finishedPaypalOrders.add(orderId);
    if (trackedPaypalOrderId === orderId) stopPaypalPolling();
  }
  if (Number.isFinite(crystals) && crystals > 0) {
    setMsg($("shopMsg"), `Payment settled! +${crystals} crystals added.`, "ok");
  }
  markInvoiceHistoryStale();
});

socket.on("station:update", (s) => {
  const idx = stations.findIndex((x) => x.id === s.id);
  if (idx >= 0) stations[idx] = s;
  else stations.push(s);
  refreshStationSelect();
  refreshTravelUI();
  refreshHereUI();
  syncSceneStations();
});

socket.on("station:exploded", ({ stationId, destroyedLetterIds } = {}) => {
  const destroyed = new Set(Array.isArray(destroyedLetterIds) ? destroyedLetterIds : []);
  if (selectedLetterId && destroyed.has(selectedLetterId)) closeLetterViewer();
  if (inboxStationId === stationId) {
    inboxStationId = null;
    inboxLetters = inboxLetters.filter((l) => !destroyed.has(l.id));
  }
  if (phaserScene) phaserScene.playStationExplosion(stationId);
});

socket.on("station:fire-out", () => {
  setMsg($("mailboxMsg"), "Fire put out.", "ok");
});

socket.on("train:tick", (payload) => {
  const list = Array.isArray(payload?.trains)
    ? payload.trains
    : Array.isArray(payload)
      ? payload
      : payload && typeof payload.t === "number"
        ? [payload]
        : [];
  trainStates = list;
  updateTrainFromServer(list);
});

function stopName(id) {
  if (postOffice && id === postOffice.id) return postOffice.name || "Post Office";
  if (galleryLoc && id === galleryLoc.id) return galleryLoc.name || "Art Gallery";
  if (idOfficeLoc && id === idOfficeLoc.id) return idOfficeLoc.name || "ID Office";
  if (clubhouseLoc && id === clubhouseLoc.id) return clubhouseLoc.name || "Crystal Clubhouse";
  if (printingShopLoc && id === printingShopLoc.id) return printingShopLoc.name || "Printing Shop";
  return `station #${id}`;
}

socket.on("postage:result", ({ packId, stamps, crystals }) => {
  playUiSfx(BUY_ITEM_SFX, 0.9);
  const pack = postage.packs.find((p) => p.id === packId);
  const names = (stamps || []).map((id) => {
    const meta = postage.stamps.find((s) => s.id === id);
    return meta ? meta.name : id;
  });
  const label = pack ? pack.name : "Postage pack";
  const shown = names.length > 12 ? names.slice(0, 12).concat([`+${names.length - 12} more (see inventory above)`]) : names;
  setMsg($("postageMsg"), `${label} opened (${crystals} {crystal} left): ${shown.join(", ")}`, "ok");
  openPackOpeningModal(pack, stamps);
});

socket.on("postage:catalog", (catalog) => {
  if (!catalog) return;
  postage = catalog;
  refreshPostageUI();
  renderPostagePacks();
  refreshStampSelect();
  renderPostOfficeSellPanel();
  if (devEnabled) renderDevPriceGuide();
});

socket.on("prices:update", (state) => {
  pricesState = normalizePricesState(state);
  if (devEnabled) renderDevPriceGuide();
});

socket.on("postoffice:design-offer", (offer) => {
  designSaleOfferPending = false;
  openDesignCropModal(offer);
});

socket.on("postoffice:design-sold", (payload) => {
  resolvePendingDesignSale(payload);
});

socket.on("idoffice:appearance-set", () => {
  setMsg($("idOfficeMsg"), "Appearance updated.", "ok");
});

socket.on("idoffice:voice-set", ({ voiceId } = {}) => {
  if (me) me.voiceId = normalizeIdVoiceId(voiceId);
  idVoiceDraft = null;
  refreshIdOfficeUI();
  setMsg($("idOfficeMsg"), "Voice updated.", "ok");
});

socket.on("idoffice:renamed", ({ name }) => {
  const input = $("idNameInput");
  if (input) input.value = "";
  setMsg($("idOfficeMsg"), `Name changed to ${name}.`, "ok");
});

socket.on("gallery:state", (state) => {
  galleryState = state;
  if (isAtGallery()) {
    galleryLoaded = true;
    refreshGalleryUI();
  }
  if (selectedStationId === galleryLoc?.id) refreshBuildingPopup();
});

socket.on("gallery:contributed", ({ entryId, amount, rating, slot }) => {
  const spent = Math.abs(Number(amount) || 0);
  const verb = amount < 0 ? "Downvoted" : "Contributed";
  const rank = Number.isInteger(slot) ? `, now in slot ${slot}` : "";
  const text = `${verb} ${spent} {crystal} - postcard rating is now ${rating} {crystal}${rank}.`;
  setMsg($("galleryMsg"), text, "ok");
  if (selectedGalleryEntryId === entryId && $("galleryPostcardMsg")) {
    setMsg($("galleryPostcardMsg"), text, "ok");
  }
});

socket.on("gallery:submitted", ({ slot, rating, deliveryChoice }) => {
  gallerySubmittingSlot = null;
  const destination = deliveryChoice === "po_box" ? "your PO Box" : "a random station";
  const text = `Postcard submitted to the Art Gallery! On display in slot ${slot} with rating ${rating} {crystal}; on completion it will be sent to ${destination}.`;
  setMsg($("galleryMsg"), text, "ok");
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
  refreshGalleryUI();
  refreshPocketUI();
});

socket.on("pocket:update", (slots) => {
  pocketSlots = Array.isArray(slots)
    ? slots
    : Array.from({ length: Number(config.POCKET_SLOTS) || 16 }, () => null);
  refreshPocketUI();
  refreshPostcardEditorAccess();
  if (isAtClubhouse()) refreshClubhouseUI();
  if (isAtGallery()) renderGallerySubmitPanel();
  if (isAtStation()) {
    const person = currentPerson();
    const station = person ? stations.find((s) => s.id === person.stationId) : null;
    if (station) {
      renderStationDisplayCase(station);
      renderStationKiosk(station);
    }
  }
  if (isAtPrintingShop()) refreshPrintingShopPanel();
});

socket.on("postcard:pocketed", ({ letterId, slot, updated, paperStyle } = {}) => {
  const openOrderForm = pendingOpenOrderFormAfterPocket;
  pendingOpenOrderFormAfterPocket = false;
  pocketingPostcard = false;
  playUiSfx(PICKUP_SFX, 0.9);
  resetPostcard();
  const text = paperStyle
    ? `Paper style ${updated ? "saved" : "pocketed"} in slot ${Number(slot) + 1}.`
    : `Postcard ${updated ? "saved" : "pocketed"} in slot ${Number(slot) + 1}. Edits kept.`;
  if ($("postcardShopMsg")) setMsg($("postcardShopMsg"), text, "ok");
  if ($("letterMsg")) setMsg($("letterMsg"), text, "ok");
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
  updatePocketPostcardButton();
  if (openOrderForm) {
    if (pendingOrderFormIssueDate) requestCatalogBizDetach(pendingOrderFormIssueDate, pendingOrderFormSlot);
    else beginMailorderOrderForm();
  } else {
    document.querySelector('.tab[data-tab="pocket"]')?.click();
  }
});

socket.on("pocket:trashed", ({ message } = {}) => {
  playTrashSfx();
  const text = message || "Postcard trashed.";
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
});

socket.on("pocket:recycled", ({ slot, rp }) => {
  const openOrderForm = pendingOpenOrderFormAfterRecycle;
  pendingOpenOrderFormAfterRecycle = false;
  const text = `Postcard recycled. RP: ${rp}`;
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
  if ($("mailboxMsg")) setMsg($("mailboxMsg"), text, "ok");
  if (activeRecycleAnimation?.kind === "pocket") {
    const slotEl = activeRecycleAnimation.slotEl;
    slotEl?.classList.remove("recycling-slot");
    activeRecycleAnimation = null;
    refreshPocketUI();
  }
  if (openOrderForm) {
    if (pendingOrderFormIssueDate) {
      requestCatalogBizDetach(pendingOrderFormIssueDate, pendingOrderFormSlot);
    } else {
      resetPostcard();
      beginMailorderOrderForm();
    }
  }
});

socket.on("pocket:stamp-lifted", ({ stampName, letterId, stamps, cancels }) => {
  stampModalBusy = false;
  const text = `Lifted cancelled stamp${stampName ? `: ${stampName}` : ""} for ${STAMP_LIFT_RP_COST} RP! Added to your cancelled stamp collection in the Postage tab.`;
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
  if ($("letterMsg")) setMsg($("letterMsg"), text, "ok");
  if ($("postageMsg")) setMsg($("postageMsg"), text, "ok");
  if (reusedPocketCard && letterId && reusedPocketCard.letterId === letterId) {
    postcardStampStack = Array.isArray(stamps) ? stamps.slice() : [];
    postcardCancels = normalizeCancelLayers(cancels);
    renderAffixedStamp();
    updateSendState();
    if (stampModalOpen) renderStampModal();
  }
  if (stampLiftAnim && stampLiftAnim.letterId === letterId) {
    const state = stampLiftAnim;
    clearTimeout(state.timer);
    state.phase = "revealed";
    state.timer = setTimeout(() => {
      if (stampLiftAnim !== state) return;
      closeStampLiftAnimation();
    }, STAMP_LIFT_HOLD_MS);
  }
});

async function loadPocketPostcardIntoEditor(card) {
  if (!card) return;
  avoidAutomaticBizPaper = false;
  cancelActiveTextEdit();
  // If the Postcard tab is still showing a previous send's mailbox animation,
  // dismiss it immediately so the pocketed postcard is not hidden or reset.
  dismissPostcardSentState({ resetEditor: false });
  // Reset editor state without clearing the canvas yet.
  affixedStampId =
    card.affixedStampId && (me?.stamps?.[card.affixedStampId] || 0) > 0
      ? card.affixedStampId
      : null;
  postcardStampStack = Array.isArray(card.stamps)
    ? card.stamps.slice()
    : card.stampId
      ? [card.stampId]
      : [];
  postcardCancels = normalizeCancelLayers(card.cancels || card.cancel);
  mailorderStampSlots = normalizePostageSlots(card.postageSlots);
  mailorderFormItemIds =
    Array.isArray(card.mailorderForm) && card.mailorderForm.length > 0
      ? card.mailorderForm.slice(0, 5)
      : normalizePostcardPaper(card.paper) === "biz"
        ? currentCmcItemIds()
        : [];
  reusedPocketCard = card;
  paperStyleEditorActive = false;
  renderPostcardGradeImprint();
  const destSel = $("stationSelect");
  if (activePostcardPaper() === "biz") {
    selectMailorderDestination();
  } else if (destSel && card.toStationId != null) {
    const destVal = String(card.toStationId);
    if ([...destSel.options].some((o) => o.value === destVal)) destSel.value = destVal;
  }
  pocketingPostcard = false;
  const paper = activePostcardPaper();
  prepareEditorCanvasForPaper(paper);
  refreshPostcardEditorAccess();
  const hint = $("postcardHint");
  setCropMarksVisible(isPaperStyleEditorMode());
  if (hint) {
    hint.textContent =
      paper === "biz"
        ? "Loaded pocketed postcard. Spin to the postage side and send it again."
        : "Draw over the existing postcard, then spin to the postage side, affix a new stamp, and send it again.";
  }
  setPostcardRotation(0, false);
  refreshStampSelect();
  updateSendState();

  if (isCustomPaper(paper)) {
    await Promise.all([loadPostcardPaperImage(paper), loadPostcardPaperPostageImage(paper)]);
  }
  setActiveDrawingCanvas(artCanvas);
  fillCanvasDirect(artCanvas, "#fff1e8");
  const artCtx = artCanvas.getContext("2d");
  const img = new Image();
  await new Promise((resolve) => {
    img.onload = resolve;
    img.onerror = resolve;
    img.src = card.imageData;
  });
  if (artCtx && img.naturalWidth > 0) {
    artCtx.imageSmoothingEnabled = false;
    if (img.naturalWidth === 296 && img.naturalHeight === 206) {
      artCtx.drawImage(img, 16, 16, 264, 176, 0, 0, 264, 176);
    } else {
      const scale = Math.min(artCanvas.width / img.naturalWidth, artCanvas.height / img.naturalHeight);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      artCtx.drawImage(img, (artCanvas.width - w) / 2, (artCanvas.height - h) / 2, w, h);
    }
  }
  editorCanvasPaperId = paper;
  resetUndoHistory();
  captureEditorBaseline();
  const postcardTab = document.querySelector('.tab[data-tab="letter"]');
  if (postcardTab) postcardTab.click();
  if (isPostcardMaxed()) {
    setMsg($("letterMsg"), `Loaded pocketed postcard. ${POSTCARD_DAMAGED_MSG}`, "error");
  } else {
    setMsg($("letterMsg"), "Loaded pocketed postcard. Draw over it, spin to the postage side, affix a new stamp, and send.", "ok");
  }
}

socket.on("pocket:editing", (card) => {
  if ($("pocketMsg")) setMsg($("pocketMsg"), "", "");
  loadPocketPostcardIntoEditor(card);
});

socket.on("letter:sent", ({ letterId, fromStationId, toStationId }) => {
  if (pendingCmcOrderFormSend) {
    resetToNonBizPaperAfterSend = true;
    avoidAutomaticBizPaper = true;
  }
  pendingCmcOrderFormSend = false;
  const fromName = stationName(fromStationId ?? currentPerson()?.stationId);
  const message = `Postcard sent! Waiting in front of ${fromName} for pickup → ${mailDestinationName(toStationId)}.`;
  setMsg($("letterMsg"), message, "ok");
  showPostcardSentAnimation(message);
});

socket.on("letter:incoming", ({ fromName, toStationId }) => {
  setMsg($("letterMsg"), `New postcard incoming for ${mailDestinationName(toStationId)} from ${fromName}!`, "ok");
});

function setLetterRecycleBusy(busy) {
  for (const id of ["btnPocket", "btnRecycle"]) {
    const btn = $(id);
    if (btn) btn.disabled = busy;
  }
  const closeBtn = $("btnCloseLetter");
  if (closeBtn) closeBtn.disabled = false;
}

const RECYCLE_SFX = "/assets/sfx/crumple.mp3";

function playRecycleAnimation(targetEl, duration = 250) {
  return new Promise((resolve) => {
    if (!targetEl) return resolve();
    playUiSfx(RECYCLE_SFX, 0.9);
    const rect = targetEl.getBoundingClientRect();
    const fx = document.createElement("div");
    fx.className = "recycle-particles";
    fx.style.left = `${Math.round(rect.left + rect.width / 2 - 128)}px`;
    fx.style.top = `${Math.round(rect.top + rect.height / 2 - 128)}px`;
    document.body.appendChild(fx);
    targetEl.classList.remove("mail-next-enter", "pocket-grabbing");
    targetEl.classList.add("recycling-postcard");
    let ended = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      fx.remove();
      resolve();
    };
    const onEnd = () => {
      ended++;
      if (ended >= 2) finish();
    };
    fx.addEventListener("animationend", onEnd, { once: true });
    targetEl.addEventListener("animationend", onEnd, { once: true });
    setTimeout(finish, duration + 180);
  });
}

const PICKUP_SFX = "/assets/sfx/pickup.mp3";

function playPocketGrabAnimation(targetEl, duration = 760) {
  return new Promise((resolve) => {
    if (!targetEl) return resolve();
    playUiSfx(PICKUP_SFX, 0.9);
    const rect = targetEl.getBoundingClientRect();
    const hand = document.createElement("div");
    hand.className = "pocket-grab-hand";
    hand.style.left = `${Math.round(rect.left + rect.width / 2 - 48)}px`;
    hand.style.top = `${Math.round(rect.top + rect.height / 2 - 48)}px`;
    document.body.appendChild(hand);
    targetEl.classList.remove("mail-next-enter", "recycling-postcard");
    targetEl.classList.add("pocket-grabbing");
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      hand.remove();
      resolve();
    };
    hand.addEventListener("animationend", finish, { once: true });
    targetEl.addEventListener("animationend", finish, { once: true });
    setTimeout(finish, duration + 180);
  });
}

function restoreRecycleAnimation() {
  if (!activeRecycleAnimation) return;
  const { kind, slotEl } = activeRecycleAnimation;
  document
    .querySelectorAll(".recycling-postcard, .pocket-grabbing")
    .forEach((el) => el.classList.remove("recycling-postcard", "pocket-grabbing"));
  slotEl?.classList.remove("recycling-slot");
  activeRecycleAnimation = null;
  setLetterRecycleBusy(false);
  if (kind === "pocket") refreshPocketUI();
}

function setLetterViewerFlipped(flipped, animate = true) {
  letterViewerFlipped = !!flipped;
  const card = $("letterCard");
  if (!card) return;
  const flipper = $("letterCardFlipper");
  if (!animate && flipper) {
    flipper.classList.add("no-flip-transition");
    void flipper.offsetWidth;
  }
  card.classList.toggle("flipped", letterViewerFlipped);
  card.setAttribute("aria-pressed", letterViewerFlipped ? "true" : "false");
  if (!animate && flipper) {
    requestAnimationFrame(() => flipper.classList.remove("no-flip-transition"));
  }
}

function renderLetterPostageFace(letter) {
  const face = $("letterPostageFace");
  if (!face) return;
  const paper = normalizePostcardPaper(letter.paper);
  face.dataset.paper = paper;
  applyPostcardPaperFaceBackground(face, paper, "postage");
  const card = $("letterCard");
  if (card) card.dataset.paper = paper;
  face.innerHTML = "";
  const stampSlot = document.createElement("div");
  stampSlot.className = "pocket-card-stamp-slot";
  const stamps = Array.isArray(letter.stamps)
    ? letter.stamps
    : letter.stampId
      ? [letter.stampId]
      : [];
  const cancels = normalizeCancelLayers(letter.cancels || letter.cancel);
  const affixedMeta = letter.affixedStampId ? stampMeta(letter.affixedStampId) : null;
  if (stamps.length > 0 || cancels.length > 0 || affixedMeta) {
    stampSlot.appendChild(buildStampStackElement(stamps, cancels, affixedMeta));
  }
  const toText = document.createElement("div");
  toText.className = "pocket-card-to mail-card-to";
  toText.textContent = letter.toStationId != null ? mailDestinationName(letter.toStationId) : "";
  const fromText = document.createElement("div");
  fromText.className = "pocket-card-from mail-card-from";
  fromText.textContent = letter.fromName || "";
  face.append(stampSlot, toText, fromText);
  if (paper === "biz") {
    face.appendChild(makeBizPostageSlotsElement(letter.postageSlots));
  }
  if (letter.mailorderError) {
    face.appendChild(makeMailorderErrorImprintElement(letter.mailorderError));
  }
  if (letter.gradeRating != null) {
    face.appendChild(makeGradeImprintElement(letter.gradeRating, "pocket-grade-imprint mail-grade-imprint"));
  }
}

function closeLetterViewer() {
  cancelLetterRecycleOverlay();
  const modal = $("letterViewer");
  if (modal) modal.style.display = "none";
  selectedLetterId = null;
  activeMailboxKind = null;
  const closeBtn = $("btnCloseLetter");
  if (closeBtn) closeBtn.textContent = "Close";
  setLetterViewerFlipped(false, false);
  const img = $("letterImage");
  if (img) img.classList.remove("recycling-postcard", "pocket-grabbing", "mail-next-enter");
  const meta = $("letterViewerMeta");
  if (meta) meta.classList.remove("mail-next-enter");
  if (
    activeRecycleAnimation?.kind === "letter" ||
    activeRecycleAnimation?.kind === "letter-pocket"
  ) {
    activeRecycleAnimation = null;
  }
  setLetterRecycleBusy(false);
}

function advanceMailboxViewer(removedLetterId) {
  const kind = activeMailboxKind;
  const source =
    kind && mailboxLists[kind] ? mailboxLists[kind].letters : inboxLetters;
  const list = Array.isArray(source) ? source : [];
  const prevIndex = list.findIndex((l) => l.id === removedLetterId);
  const remaining = list.filter((l) => l.id !== removedLetterId);
  list.splice(0, list.length, ...remaining);
  inboxLetters = list;
  if (remaining.length === 0) {
    closeLetterViewer();
    return;
  }
  // Keep the modal open and load the next postcard in the mailbox; if the
  // removed card was last, show the new last remaining card.
  const nextIndex = prevIndex >= 0 ? Math.min(prevIndex, remaining.length - 1) : 0;
  const next = remaining[nextIndex];
  setLetterRecycleBusy(true);
  socketEmitWithErrorTarget(mailboxErrorTargetId(), "letter:open", { letterId: next.id });
}

socket.on("letter:content", (letter) => {
  cancelLetterRecycleOverlay();
  const viewer = $("letterViewer");
  const wasOpen = viewer.style.display === "flex";
  selectedLetterId = letter.id;
  setLetterViewerFlipped(false, false);
  renderLetterPostageFace(letter);
  const meta = $("letterViewerMeta");
  meta.textContent = `Postcard from ${letter.fromName} → ${mailDestinationName(letter.toStationId)} (${letter.status})`;
  const img = $("letterImage");
  img.classList.remove("recycling-postcard", "pocket-grabbing", "mail-next-enter");
  img.src = letter.imageData;
  if (wasOpen) {
    void img.offsetWidth;
    img.classList.add("mail-next-enter");
    meta.classList.remove("mail-next-enter");
    void meta.offsetWidth;
    meta.classList.add("mail-next-enter");
    img.addEventListener("animationend", () => img.classList.remove("mail-next-enter"), { once: true });
    meta.addEventListener("animationend", () => meta.classList.remove("mail-next-enter"), { once: true });
  }
  const recycleBtn = $("btnRecycle");
  if (recycleBtn) {
    recycleBtn.disabled =
      letter.status === "recycled" || letter.status === "pocketed" || letter.status === "submitted";
  }
  const pocketBtn = $("btnPocket");
  if (pocketBtn) {
    const occupied = (pocketSlots || []).filter(Boolean).length;
    const capacity = pocketCapacity();
    const pocketable =
      letter.status === "delivered" ||
      letter.status === "opened" ||
      letter.status === "trashed";
    const full = occupied >= capacity;
    pocketBtn.disabled = !pocketable || full;
    pocketBtn.title = !pocketable
      ? "Only delivered postcards can be pocketed"
      : full
        ? `Your pocket is full (${occupied}/${capacity})`
        : "Put this postcard in your pocket";
  }
  const closeBtn = $("btnCloseLetter");
  if (closeBtn) {
    closeBtn.disabled = false;
    closeBtn.textContent = "Close";
  }
  viewer.style.display = "flex";
  closeBtn?.focus();
});

socket.on("letter:recycled", ({ letterId, rp }) => {
  setMsg($("letterMsg"), `Postcard recycled. RP: ${rp}`, "ok");
  if ($("mailboxMsg")) setMsg($("mailboxMsg"), `Postcard recycled. RP: ${rp}`, "ok");
  if ($("buildingMailboxMsg") && isAtPublicBuilding()) setMsg($("buildingMailboxMsg"), `Postcard recycled. RP: ${rp}`, "ok");
  if ($("poBoxMsg") && isAtPostOffice()) setMsg($("poBoxMsg"), `Postcard recycled. RP: ${rp}`, "ok");
  if (canUseTrashBin()) setTrashBinMessage(`Postcard recycled. RP: ${rp}`, "ok");
  if (
    activeRecycleAnimation?.kind === "letter" &&
    activeRecycleAnimation.letterId === letterId
  ) {
    activeRecycleAnimation = null;
  }
  if (selectedLetterId === letterId) {
    advanceMailboxViewer(letterId);
  }
  refreshMailboxesAtLocation();
});

socket.on("station:inbox", ({ stationId, letters }) => {
  if (inboxStationId !== stationId) return;
  renderInbox(stationId, letters);
});

socket.on("pobox:inbox", ({ letters, catalogs, packages } = {}) => {
  if (!isAtPostOffice() || !postOfficeMailLoaded.pobox) return;
  renderPoBoxInbox(letters, catalogs, packages);
});

socket.on("trash:fetched", ({ kind, name, message } = {}) => {
  playUiSfx(PICKUP_SFX, 0.9);
  const target = trashMessageTargetId();
  const text =
    message ||
    (kind === "cassette"
      ? `Fetched ${name || "cassette"} from the trash.`
      : kind === "postcard"
        ? "Fetched postcard from the trash."
        : kind === "paper"
          ? "Fetched blank paper from the trash."
          : kind === "paper_style"
            ? "Fetched paper style from the trash."
            : kind === "blank_postcard"
              ? "Fetched postcards from the trash."
              : "Fetched item from the trash.");
  if ($(target)) setMsg($(target), text, "ok");
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
});

socket.on("trash:inbox", ({ letters, items } = {}) => {
  if (!canUseTrashBin() || !postOfficeMailLoaded.trash) return;
  renderTrashInbox(letters, items);
});

socket.on("mail:expired", ({ letterIds } = {}) => {
  const ids = new Set(Array.isArray(letterIds) ? letterIds : []);
  if (selectedLetterId && ids.has(selectedLetterId) && !isAtPostOffice()) {
    closeLetterViewer();
  }
  refreshMailboxesAtLocation();
});

socket.on("letter:pocketed", ({ letterId, slot }) => {
  if (
    activeRecycleAnimation?.kind === "letter-pocket" &&
    activeRecycleAnimation.letterId === letterId
  ) {
    activeRecycleAnimation = null;
  }
  const text = `Postcard pocketed in slot ${Number(slot) + 1}.`;
  setMsg($("letterMsg"), text, "ok");
  if ($("mailboxMsg")) setMsg($("mailboxMsg"), text, "ok");
  if ($("poBoxMsg") && isAtPostOffice()) setMsg($("poBoxMsg"), text, "ok");
  if (canUseTrashBin()) setTrashBinMessage(text, "ok");
  if ($("pocketMsg")) setMsg($("pocketMsg"), text, "ok");
  if (selectedLetterId === letterId) advanceMailboxViewer(letterId);
  refreshMailboxesAtLocation();
});

socket.on("error:msg", (m) => {
  stampModalBusy = false;
  if (stampLiftAnim) closeStampLiftAnimation();
  pocketingPostcard = false;
  pendingOpenOrderFormAfterPocket = false;
  pendingOpenOrderFormAfterRecycle = false;
  pendingOrderFormIssueDate = "";
  pendingOrderFormSlot = null;
  pendingDetachCatalogBizIssueDate = "";
  pendingCmcOrderFormSend = false;
  if (catalogModalOpen) renderCourrierCatalogModal();
  if (gallerySubmittingSlot != null) {
    gallerySubmittingSlot = null;
    renderGallerySubmitPanel();
  }
  if (clubhousePostingSlot != null) {
    clubhousePostingSlot = null;
    renderClubhousePostComposer();
  }
  if (pendingSaleResolver) resolvePendingDesignSale({ error: m });
  if (designSaleOfferPending) {
    designSaleOfferPending = false;
    openDesignSaleResultModal({ accepted: false, message: m });
  }
  if (idAppearanceDraft) {
    idAppearanceDraft = null;
    if (isAtIdOffice()) refreshIdOfficeUI();
  }
  updatePocketPostcardButton();
  refreshExtraCmcButton();
  restoreRecycleAnimation();
  if (stampModalOpen) renderStampModal();
  const targetId = socketErrorTargetId || currentErrorMessageTargetId();
  socketErrorTargetId = null;
  const target = targetId ? $(targetId) : null;
  if (target) setMsg(target, m, "error");
  updateSendState();
});

// ---------- Actions ----------

$("btnClaim").addEventListener("click", () => {
  const person = currentPerson();
  if (!person || person.aboard) return;
  socketEmitWithErrorTarget("mailboxMsg", "station:claim", { stationId: person.stationId });
});

$("btnStationDisplayAddStamp")?.addEventListener("click", () => {
  openStationDisplayPicker("stamp");
});

$("btnStationDisplayAddPostcard")?.addEventListener("click", () => {
  openStationDisplayPicker("postcard");
});

$("btnCloseStationDisplayPicker")?.addEventListener("click", closeStationDisplayPicker);
$("stationDisplayPickerModal")?.addEventListener("click", (e) => {
  if (e.target === $("stationDisplayPickerModal")) closeStationDisplayPicker();
});

$("travelSelect").addEventListener("change", () => refreshTravelUI());

$("btnTravel").addEventListener("click", () => {
  const toStationId = Number($("travelSelect").value);
  if (!Number.isInteger(toStationId)) return;
  socketEmitWithErrorTarget("travelMsg", "player:travel", { toStationId });
  setMsg($("travelMsg"), "Using ticket...", "");
});

$("btnRideTrainHere")?.addEventListener("click", () => {
  const id = selectedStationId;
  if (id == null) return;
  const person = currentPerson();
  if (!person || person.aboard || person.ridingTo != null) {
    refreshBuildingPopup();
    return;
  }
  if (person.stationId === id) {
    refreshBuildingPopup();
    return;
  }
  if ((me?.tickets || 0) < 1) {
    refreshBuildingPopup();
    return;
  }
  const sel = $("travelSelect");
  if (sel && [...sel.options].some((o) => Number(o.value) === id)) {
    sel.value = String(id);
  }
  setMsg($("travelMsg"), "Using ticket...", "");
  socketEmitWithErrorTarget("travelMsg", "player:travel", { toStationId: id });
  closeBuildingPopup({ clearSelection: false });
});

$("btnCloseBuildingInfo")?.addEventListener("click", () => closeBuildingPopup());

for (const popupId of ["buildingInfoBox", "buildingContextMenu"]) {
  const popup = $(popupId);
  if (!popup) continue;
  for (const evName of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"]) {
    popup.addEventListener(evName, (e) => e.stopPropagation());
  }
}

$("btnCloseGalleryPostcard")?.addEventListener("click", closeGalleryPostcardModal);
$("galleryPostcardModal")?.addEventListener("click", (e) => {
  if (e.target === $("galleryPostcardModal")) closeGalleryPostcardModal();
});
$("galleryPostcardCard")?.addEventListener("click", () => {
  setGalleryPostcardFlipped(!galleryPostcardFlipped, true);
});
$("galleryPostcardCard")?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  setGalleryPostcardFlipped(!galleryPostcardFlipped, true);
});

$("btnCloseClubhousePostcard")?.addEventListener("click", closeClubhousePostcardModal);
$("clubhousePostcardModal")?.addEventListener("click", (e) => {
  if (e.target === $("clubhousePostcardModal")) closeClubhousePostcardModal();
});
$("clubhousePostcardCard")?.addEventListener("click", () => {
  setClubhousePostcardFlipped(!clubhousePostcardFlipped, true);
});
$("clubhousePostcardCard")?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  setClubhousePostcardFlipped(!clubhousePostcardFlipped, true);
});

$("btnConfirmRegrade")?.addEventListener("click", confirmRegrade);
$("btnCancelRegrade")?.addEventListener("click", closeRegradeConfirm);
$("regradeConfirmModal")?.addEventListener("click", (e) => {
  if (e.target === $("regradeConfirmModal")) closeRegradeConfirm();
});

$("btnIdChangeName")?.addEventListener("click", async () => {
  if (!isAtIdOffice()) {
    setMsg($("idOfficeMsg"), "You must be at the ID Office to change your name", "error");
    return;
  }
  const input = $("idNameInput");
  const name = String(input?.value || "").trim().replace(/\s+/g, " ").slice(0, 24).trim();
  if (!name) {
    setMsg($("idOfficeMsg"), "Enter a name", "error");
    return;
  }
  if (me && name.toLowerCase() === String(me.name || "").trim().toLowerCase()) {
    setMsg($("idOfficeMsg"), "That is already your name.", "error");
    return;
  }
  const check = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: true }), 1500);
    socketEmitWithErrorTarget("idOfficeMsg", "idoffice:check-name", { name }, (result) => {
      clearTimeout(timer);
      resolve(result && typeof result === "object" ? result : { ok: true });
    });
  });
  if (!check.ok) {
    if (check.error) setMsg($("idOfficeMsg"), check.error, "error");
    return;
  }
  openIdRenameWarning(name);
});
$("idNameInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("btnIdChangeName")?.click();
  }
});
$("btnConfirmIdRename")?.addEventListener("click", confirmIdRename);
$("btnCancelIdRename")?.addEventListener("click", closeIdRenameWarning);
$("idRenameWarnModal")?.addEventListener("click", (e) => {
  if (e.target === $("idRenameWarnModal")) closeIdRenameWarning();
});

$("designCropBox")?.addEventListener("pointerdown", (e) => {
  if (e.target === $("designCropHandle")) return;
  startDesignCropDrag(e, "move");
});
$("designCropHandle")?.addEventListener("pointerdown", (e) => {
  startDesignCropDrag(e, "resize");
});
$("btnConfirmCrop")?.addEventListener("click", confirmDesignCrop);
$("btnCancelCrop")?.addEventListener("click", closeDesignCropModal);
$("designCropModal")?.addEventListener("click", (e) => {
  if (e.target === $("designCropModal")) closeDesignCropModal();
});
$("btnCloseCut")?.addEventListener("click", closeDesignCutOverlay);

$("btnCollect").addEventListener("click", () => {
  const person = currentPerson();
  if (!person || person.aboard) return;
  inboxStationId = person.stationId;
  setMsg($("mailboxMsg"), "", "");
  socketEmitWithErrorTarget("mailboxMsg", "station:collect", { stationId: person.stationId });
});

$("btnCheckBuildingMailbox")?.addEventListener("click", () => {
  const person = currentPerson();
  if (!person || person.aboard || !isAtPublicBuilding()) return;
  inboxStationId = person.stationId;
  setMsg($("buildingMailboxMsg"), "", "");
  socketEmitWithErrorTarget("buildingMailboxMsg", "station:collect", { stationId: person.stationId });
});

$("btnCheckPoBox")?.addEventListener("click", () => {
  if (!isAtPostOffice()) return;
  postOfficeMailLoaded.pobox = true;
  setMsg($("poBoxMsg"), "", "");
  socketEmitWithErrorTarget("poBoxMsg", "pobox:collect");
});

function requestTrashBin() {
  if (!canUseTrashBin()) return;
  postOfficeMailLoaded.trash = true;
  setTrashBinMessage("", "");
  socketEmitWithErrorTarget(trashMessageTargetId(), "trash:collect");
}

$("btnCheckTrash")?.addEventListener("click", requestTrashBin);
$("btnStationTrash")?.addEventListener("click", requestTrashBin);
$("btnBuildingTrash")?.addEventListener("click", requestTrashBin);

$("btnPutOutFire")?.addEventListener("click", () => {
  const person = currentPerson();
  if (!person || person.aboard) return;
  const s = stations.find((st) => st.id === person.stationId);
  if (!s || !s.burning || !me || s.owner !== me.id) return;
  socketEmitWithErrorTarget("mailboxMsg", "station:put-out-fire", { stationId: s.id });
});

$("btnHerePostage")?.addEventListener("click", () => {
  document.querySelector('.tab[data-tab="postage"]')?.click();
});

$("btnCreatePaper")?.addEventListener("click", () => {
  setMsg($("printingShopMsg"), "", "");
  socketEmitWithErrorTarget("printingShopMsg", "paper:create-sheet");
});

$("btnExtraCmc")?.addEventListener("click", () => {
  if (!isAtPostOffice()) return;
  const btn = $("btnExtraCmc");
  if (btn) btn.disabled = true;
  setMsg($("extraCmcMsg"), "", "");
  socketEmitWithErrorTarget("extraCmcMsg", "catalog:pick-extra");
});

function cancelLetterRecycleOverlay() {
  pendingLetterRecycleId = null;
  const overlay = $("letterRecycleOverlay");
  if (overlay) overlay.style.display = "none";
  const btn = $("btnRecycle");
  if (btn) {
    btn.textContent = "Recycle (+10 RP)";
    btn.title = "Recycle this postcard for 10 RP";
  }
}

function showLetterRecycleOverlay() {
  if (!selectedLetterId) return;
  pendingLetterRecycleId = selectedLetterId;
  const overlay = $("letterRecycleOverlay");
  if (overlay) overlay.style.display = "flex";
  const btn = $("btnRecycle");
  if (btn) {
    btn.textContent = "Cancel";
    btn.title = "Cancel recycling";
  }
}

function pocketRecycleGain(kind, item) {
  if (kind === "catalog") return 5;
  if (kind === "postcard") return 10;
  if (kind === "book") return 10;
  if (kind === "paper") return Math.max(1, Number(item?.count) || 1);
  return 0;
}

function pocketRecycleItemId(kind, item) {
  if (kind === "catalog") return item?.issueDate;
  if (kind === "postcard") return item?.letterId;
  if (kind === "book") return item?.packageId || item?.id || "";
  return String(item?.count ?? "");
}

function pocketRecycleButtonLabel(kind, item = null) {
  if (kind === "catalog") return "Recycle (+5 RP)";
  if (kind === "postcard") return "Recycle (+10 RP)";
  if (kind === "book") return "Recycle (+10 RP)";
  return `Recycle (+${pocketRecycleGain(kind, item)} RP)`;
}

function pocketRecycleButtonTitle(kind, item = null) {
  if (kind === "catalog") return "Recycle this mailorder catalog for 5 RP";
  if (kind === "postcard") return "Recycle this postcard for 10 RP";
  if (kind === "book") return "Recycle this collector book for 10 RP";
  if (kind === "paper") return `Recycle this blank paper for ${pocketRecycleGain(kind, item)} RP`;
  return "Recycle this item";
}

function cancelPendingPocketRecycle() {
  if (!pendingPocketRecycle) return;
  const { overlay, button, kind, item } = pendingPocketRecycle;
  if (overlay) overlay.style.display = "none";
  if (button) {
    button.textContent = pocketRecycleButtonLabel(kind, item);
    button.title = pocketRecycleButtonTitle(kind, item);
  }
  pendingPocketRecycle = null;
}

function showPocketRecycleOverlay(slot, item, slotEl, overlay, button, kind = "postcard") {
  cancelPendingPocketRecycle();
  if (overlay) overlay.style.display = "flex";
  if (button) {
    button.textContent = "Cancel";
    button.title = "Cancel recycling";
  }
  pendingPocketRecycle = {
    slot,
    kind,
    item,
    itemId: pocketRecycleItemId(kind, item),
    slotEl,
    overlay,
    button,
  };
}

async function beginLetterRecycle(letterId) {
  if (!letterId || activeRecycleAnimation) return;
  setLetterViewerFlipped(false, false);
  const target = $("letterImage");
  activeRecycleAnimation = { kind: "letter", letterId, target };
  setLetterRecycleBusy(true);
  await playRecycleAnimation(target);
  if (
    !activeRecycleAnimation ||
    activeRecycleAnimation.kind !== "letter" ||
    activeRecycleAnimation.letterId !== letterId
  ) {
    return;
  }
  socketEmitWithErrorTarget(mailboxErrorTargetId(), "letter:recycle", { letterId });
}

async function beginPocketRecycle(slot, slotEl, item, kind = "postcard") {
  if (activeRecycleAnimation || !slotEl || !slotEl.isConnected) return;
  const imgWrap = slotEl.querySelector(kind === "postcard" ? ".pocket-image-wrap" : ".pocket-item-art-wrap");
  if (imgWrap && kind === "postcard") {
    imgWrap.classList.remove("flipped");
    if (item?.letterId) pocketFlippedLetters.delete(item.letterId);
  }
  const target = imgWrap || slotEl;
  activeRecycleAnimation = {
    kind: "pocket",
    slot,
    target,
    slotEl,
    recycleKind: kind,
    itemId: pocketRecycleItemId(kind, item),
  };
  slotEl.classList.add("recycling-slot");
  await playRecycleAnimation(target);
  if (
    !activeRecycleAnimation ||
    activeRecycleAnimation.kind !== "pocket" ||
    activeRecycleAnimation.slot !== slot
  ) {
    return;
  }
  if (kind === "catalog") {
    socketEmitWithErrorTarget("pocketMsg", "catalog:recycle", { issueDate: item.issueDate, slot });
  } else if (kind === "book") {
    socketEmitWithErrorTarget("pocketMsg", "collectorBook:recycle", { slot });
  } else if (kind === "paper") {
    socketEmitWithErrorTarget("pocketMsg", "paper:recycle", { slot });
  } else {
    socketEmitWithErrorTarget("pocketMsg", "pocket:recycle", { slot });
  }
}

$("btnRecycle").addEventListener("click", () => {
  if (!selectedLetterId || activeRecycleAnimation) return;
  if (pendingLetterRecycleId === selectedLetterId) {
    cancelLetterRecycleOverlay();
    return;
  }
  showLetterRecycleOverlay();
});

$("btnConfirmLetterRecycle")?.addEventListener("click", () => {
  const letterId = pendingLetterRecycleId || selectedLetterId;
  if (!letterId || activeRecycleAnimation) return;
  cancelLetterRecycleOverlay();
  beginLetterRecycle(letterId);
});

$("btnPocket").addEventListener("click", async () => {
  if (!selectedLetterId || activeRecycleAnimation) return;
  cancelLetterRecycleOverlay();
  const letterId = selectedLetterId;
  setLetterViewerFlipped(false, false);
  const target = $("letterImage");
  activeRecycleAnimation = { kind: "letter-pocket", letterId, target };
  setLetterRecycleBusy(true);
  await playPocketGrabAnimation(target);
  if (
    !activeRecycleAnimation ||
    activeRecycleAnimation.kind !== "letter-pocket" ||
    activeRecycleAnimation.letterId !== letterId
  ) {
    return;
  }
  socketEmitWithErrorTarget(mailboxErrorTargetId(), "letter:pocket", { letterId });
});

$("btnCloseLetter").addEventListener("click", closeLetterViewer);

function isLetterCardAnimating() {
  return (
    activeRecycleAnimation?.kind === "letter" ||
    activeRecycleAnimation?.kind === "letter-pocket"
  );
}

$("letterViewer").addEventListener("click", (e) => {
  if (e.target === $("letterViewer") && !isLetterCardAnimating()) closeLetterViewer();
});

$("letterCard")?.addEventListener("click", () => {
  if (isLetterCardAnimating() || pendingLetterRecycleId != null) return;
  setLetterViewerFlipped(!letterViewerFlipped);
});
$("letterCard")?.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  if (isLetterCardAnimating() || pendingLetterRecycleId != null) return;
  setLetterViewerFlipped(!letterViewerFlipped);
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if ($("editorConflictModal")?.style.display === "flex") {
    cancelEditorConflictModal();
    return;
  }
  if ($("catalogPickupModal")?.style.display === "flex") {
    closeCatalogPickupModal();
    return;
  }
  if ($("courrierCatalogModal")?.style.display === "flex") {
    closeCourrierCatalogModal();
    return;
  }
  if ($("stationDisplayPickerModal")?.style.display === "flex") {
    closeStationDisplayPicker();
    return;
  }
  if ($("packOpeningModal")?.style.display === "flex") {
    closePackOpeningModal();
    return;
  }
  if ($("designSaleResultModal")?.style.display === "flex") {
    closeDesignSaleResultModal();
    return;
  }
  if (pendingPocketRecycle) {
    cancelPendingPocketRecycle();
    return;
  }
  if ($("letterViewer")?.style.display === "flex" && pendingLetterRecycleId != null) {
    cancelLetterRecycleOverlay();
    return;
  }
  if ($("eraseGradeModal")?.style.display === "flex") {
    closeEraseGradeModal();
    return;
  }
  if ($("regradeConfirmModal")?.style.display === "flex") {
    closeRegradeConfirm();
    return;
  }
  if ($("idRenameWarnModal")?.style.display === "flex") {
    closeIdRenameWarning();
    return;
  }
  if ($("designCropModal")?.style.display === "flex") {
    closeDesignCropModal();
    return;
  }
  if (
    $("letterViewer")?.style.display === "flex" &&
    !isLetterCardAnimating()
  ) {
    closeLetterViewer();
    return;
  }
  if ($("clubhousePostcardModal")?.style.display === "flex") {
    closeClubhousePostcardModal();
    return;
  }
  if ($("galleryPostcardModal")?.style.display === "flex") {
    closeGalleryPostcardModal();
    return;
  }
  if (!isAnyModalOpen() && activeCollectorBookId) {
    closeCollectorBook();
    return;
  }
  if (!isAnyModalOpen() && $("buildingInfoBox")?.style.display !== "none") {
    closeBuildingPopup();
  }
});

$("btnExchange").addEventListener("click", () => {
  setMsg($("exchangeMsg"), "Exchanging...", "");
  socketEmitWithErrorTarget("exchangeMsg", "rp:exchange");
});

socket.on("rp:exchanged", ({ rp, tickets }) => {
  playUiSfx("/assets/sfx/ticket-dispenser.mp3", 0.85);
  setMsg($("exchangeMsg"), `Exchanged 50 RP for 1 ticket! RP: ${rp} · Tickets: ${tickets}`, "ok");
});

socket.on("minigame:crystal-rewarded", ({ crystals } = {}) => {
  if ($("exchangeMsg")) {
    setMsg($("exchangeMsg"), `Blue crystal match! +1 crystal (${crystals} total).`, "ok");
  }
});

$("btnSend").addEventListener("click", async () => {
  unlockMailboxCloseSfx();
  const biz = activePostcardPaper() === "biz";
  const destValue = $("stationSelect").value;
  const toRandom = destValue === "random";
  const toStationId = toRandom ? undefined : Number(destValue);
  const cmcValue = String(clubhouseLoc?.id ?? -4);
  const toCmc = biz && !toRandom && destValue === cmcValue;
  if (!biz && isPostcardMaxed()) {
    setMsg($("letterMsg"), POSTCARD_DAMAGED_MSG, "error");
    return;
  }
  if (!biz && !affixedStampId) {
    setMsg($("letterMsg"), "Affix a postage stamp before sending.", "error");
    return;
  }
  if (biz && !toCmc && !mailorderStampSlots.some(Boolean)) {
    setMsg($("letterMsg"), "Affix a postage stamp before sending.", "error");
    return;
  }
  const reusedLetterId = reusedPocketCard?.letterId || undefined;
  pendingCmcOrderFormSend = biz && toCmc;
  setMsg($("letterMsg"), "Sending postcard...", "");
  const imageData = await composePostcardImage();
  const postageImageData = await composePostcardPostageImage();
  socketEmitWithErrorTarget("letterMsg", "letter:send", {
    toStationId,
    imageData,
    postageImageData,
    toRandom,
    stampId: biz ? undefined : affixedStampId,
    reusedLetterId,
    paper: activePostcardPaper(),
    paperStyleEdit: isPaperStyleEditorMode(),
    blankSlot: reusedLetterId ? undefined : composerBlankSlot,
    postageSlots: biz ? mailorderStampSlots.slice() : undefined,
    mailorderForm: biz ? currentMailorderFormIds() : [],
  });
});

$("stationSelect")?.addEventListener("change", () => {
  updateSendState();
});

$("btnSendAnother")?.addEventListener("click", restorePostcardEditor);





$("btnPocketPostcard").addEventListener("click", async () => {
  if (!me || pocketingPostcard) return;
  pocketingPostcard = true;
  updatePocketPostcardButton();
  const reusedLetterId = reusedPocketCard?.letterId || undefined;
  const destValue = $("stationSelect").value;
  const toStationId = destValue === "random" ? undefined : Number(destValue);
  const affixed = affixedStampId || null;
  setMsg($("letterMsg"), "Pocketing postcard...", "");
  const imageData = await composePostcardImage();
  const postageImageData = await composePostcardPostageImage();
  socketEmitWithErrorTarget("letterMsg", "postcard:pocket", {
    imageData,
    postageImageData,
    reusedLetterId,
    toStationId,
    affixedStampId: activePostcardPaper() === "biz" ? null : affixed,
    paper: activePostcardPaper(),
    paperStyleEdit: isPaperStyleEditorMode(),
    blankSlot: reusedLetterId ? undefined : composerBlankSlot,
    postageSlots: activePostcardPaper() === "biz" ? mailorderStampSlots.slice() : undefined,
    mailorderForm: activePostcardPaper() === "biz" ? currentMailorderFormIds() : [],
  });
});

// Shop
function stopInvoicePolling() {
  invoicePollGeneration += 1;
  if (invoicePollTimer) {
    clearTimeout(invoicePollTimer);
    invoicePollTimer = null;
  }
  trackedInvoiceOrderId = null;
}

function startInvoiceTracking(orderId) {
  if (
    !orderId ||
    !me ||
    finishedInvoiceOrders.has(orderId) ||
    trackedInvoiceOrderId === orderId
  ) {
    return;
  }
  if (trackedInvoiceOrderId) stopInvoicePolling();
  trackedInvoiceOrderId = orderId;
  const token = ++invoicePollGeneration;
  let attempts = 0;
  let lastStatus = "";

  const schedule = (delay) => {
    if (token !== invoicePollGeneration) return;
    invoicePollTimer = setTimeout(check, delay);
  };

  const check = async () => {
    if (token !== invoicePollGeneration) return;
    if (!me) {
      schedule(1000);
      return;
    }
    try {
      const res = await authFetch(`/api/btcpay/order/${encodeURIComponent(orderId)}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (token !== invoicePollGeneration) return;
      if (!res.ok || !data.ok) {
        setMsg($("shopMsg"), data.error || "Could not check BTCPay payment status", "error");
        finishedInvoiceOrders.add(orderId);
        stopInvoicePolling();
        return;
      }
      if (data.status && data.status !== lastStatus) {
        lastStatus = String(data.status);
        markInvoiceHistoryStale();
      }
      if (data.credited || data.status === "Settled") {
        setMsg($("shopMsg"), `Payment settled! +${data.crystals} crystals added.`, "ok");
        finishedInvoiceOrders.add(orderId);
        stopInvoicePolling();
        return;
      }
      if (data.status === "Expired") {
        setMsg($("shopMsg"), "BTCPay invoice expired. No crystals were added.", "error");
        finishedInvoiceOrders.add(orderId);
        stopInvoicePolling();
        return;
      }
      if (data.status === "Invalid") {
        setMsg($("shopMsg"), "BTCPay invoice was invalid. No crystals were added.", "error");
        finishedInvoiceOrders.add(orderId);
        stopInvoicePolling();
        return;
      }
      attempts += 1;
      if (attempts >= 180) {
        setMsg(
          $("shopMsg"),
          "Still waiting for Bitcoin confirmation. Crystals will be added automatically when the invoice settles.",
          ""
        );
        stopInvoicePolling();
        return;
      }
      setMsg($("shopMsg"), "Waiting for Bitcoin payment confirmation...", "");
      schedule(attempts < 12 ? 4000 : 10000);
    } catch {
      if (token !== invoicePollGeneration) return;
      attempts += 1;
      if (attempts >= 180) {
        stopInvoicePolling();
        return;
      }
      setMsg($("shopMsg"), "Waiting for Bitcoin payment confirmation...", "");
      schedule(10000);
    }
  };

  void check();
}

function stopPaypalPolling() {
  paypalPollGeneration += 1;
  if (paypalPollTimer) {
    clearTimeout(paypalPollTimer);
    paypalPollTimer = null;
  }
  trackedPaypalOrderId = null;
}

function startPaypalTracking(orderId) {
  if (
    !orderId ||
    !me ||
    finishedPaypalOrders.has(orderId) ||
    trackedPaypalOrderId === orderId
  ) {
    return;
  }
  if (trackedPaypalOrderId) stopPaypalPolling();
  trackedPaypalOrderId = orderId;
  const token = ++paypalPollGeneration;
  let attempts = 0;
  let lastStatus = "";

  const schedule = (delay) => {
    if (token !== paypalPollGeneration) return;
    paypalPollTimer = setTimeout(check, delay);
  };

  const check = async () => {
    if (token !== paypalPollGeneration) return;
    if (!me) {
      schedule(1000);
      return;
    }
    try {
      const res = await authFetch(`/api/paypal/order/${encodeURIComponent(orderId)}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (token !== paypalPollGeneration) return;
      if (!res.ok || !data.ok) {
        setMsg($("shopMsg"), data.error || "Could not check PayPal payment status", "error");
        finishedPaypalOrders.add(orderId);
        stopPaypalPolling();
        return;
      }
      if (data.status && data.status !== lastStatus) {
        lastStatus = String(data.status);
        markInvoiceHistoryStale();
      }
      if (data.credited || data.status === "COMPLETED") {
        setMsg($("shopMsg"), `Payment settled! +${data.crystals} crystals added.`, "ok");
        finishedPaypalOrders.add(orderId);
        stopPaypalPolling();
        return;
      }
      if (data.status === "VOIDED" || data.status === "EXPIRED") {
        setMsg($("shopMsg"), "PayPal order expired or was cancelled. No crystals were added.", "error");
        finishedPaypalOrders.add(orderId);
        stopPaypalPolling();
        return;
      }
      attempts += 1;
      if (attempts >= 180) {
        setMsg(
          $("shopMsg"),
          "Still waiting for PayPal payment confirmation. Crystals will be added automatically when the payment completes.",
          ""
        );
        stopPaypalPolling();
        return;
      }
      setMsg(
        $("shopMsg"),
        data.status === "APPROVED"
          ? "PayPal payment approved - capturing payment..."
          : "Waiting for PayPal payment confirmation...",
        ""
      );
      schedule(attempts < 12 ? 4000 : 10000);
    } catch {
      if (token !== paypalPollGeneration) return;
      attempts += 1;
      if (attempts >= 180) {
        stopPaypalPolling();
        return;
      }
      setMsg($("shopMsg"), "Waiting for PayPal payment confirmation...", "");
      schedule(10000);
    }
  };

  void check();
}

let crystalInvoiceCreating = false;
let paypalOrderCreating = false;
function setCheckoutButtonsDisabled(disabled) {
  document.querySelectorAll("[data-pack], [data-paypal-pack]").forEach((b) => {
    b.disabled = disabled;
  });
}

function openCheckoutTab() {
  let tab = null;
  try {
    tab = window.open("about:blank", "_blank");
  } catch {
    tab = null;
  }
  if (tab) {
    try {
      tab.opener = null;
    } catch {}
  }
  return tab;
}

function closeCheckoutTab(tab) {
  if (!tab) return;
  try {
    tab.close();
  } catch {}
}

function openCheckoutUrl(tab, url) {
  if (tab) {
    try {
      tab.location.href = url;
      return true;
    } catch {}
  }
  try {
    return !!window.open(url, "_blank", "noopener");
  } catch {
    return false;
  }
}

document.querySelectorAll("[data-pack]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!me || crystalInvoiceCreating || paypalOrderCreating) return;
    const packId = btn.dataset.pack;
    const checkoutTab = openCheckoutTab();
    crystalInvoiceCreating = true;
    setCheckoutButtonsDisabled(true);
    setMsg($("shopMsg"), "Creating BTCPay invoice...", "");
    try {
      const res = await authFetch("/api/btcpay/create-invoice", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ packId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.checkoutLink) {
        closeCheckoutTab(checkoutTab);
        setMsg($("shopMsg"), data.error || "Purchase failed", "error");
        return;
      }
      setMsg(
        $("shopMsg"),
        `Opening BTCPay checkout ($${data.amount} ${data.currency}${data.discountPercent ? `, ${data.discountPercent}% Bitcoin discount` : ""} for ${data.crystals} crystals)...`,
        "ok"
      );
      if (!openCheckoutUrl(checkoutTab, data.checkoutLink)) {
        setMsg($("shopMsg"), "Checkout popup was blocked. Allow popups to open checkout.", "error");
      }
    } catch {
      closeCheckoutTab(checkoutTab);
      setMsg($("shopMsg"), "Network error", "error");
    } finally {
      crystalInvoiceCreating = false;
      setCheckoutButtonsDisabled(false);
    }
  });
});

document.querySelectorAll("[data-paypal-pack]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    if (!me || crystalInvoiceCreating || paypalOrderCreating) return;
    const packId = btn.dataset.paypalPack;
    const checkoutTab = openCheckoutTab();
    paypalOrderCreating = true;
    setCheckoutButtonsDisabled(true);
    setMsg($("shopMsg"), "Creating PayPal order...", "");
    try {
      const res = await authFetch("/api/paypal/create-order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ packId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.checkoutLink) {
        closeCheckoutTab(checkoutTab);
        setMsg($("shopMsg"), data.error || "Purchase failed", "error");
        return;
      }
      setMsg(
        $("shopMsg"),
        `Opening PayPal checkout ($${data.amount} ${data.currency} for ${data.crystals} crystals)...`,
        "ok"
      );
      if (!openCheckoutUrl(checkoutTab, data.checkoutLink)) {
        setMsg($("shopMsg"), "Checkout popup was blocked. Allow popups to open checkout.", "error");
      }
    } catch {
      closeCheckoutTab(checkoutTab);
      setMsg($("shopMsg"), "Network error", "error");
    } finally {
      paypalOrderCreating = false;
      setCheckoutButtonsDisabled(false);
    }
  });
});

// ---------- DEV tools (development only) ----------
function normalizePricesState(state) {
  const history = (Array.isArray(state?.history) ? state.history : [])
    .map((point) => ({
      t: Number(point?.t ?? point?.fetched_at),
      btcUsd: Number(point?.btcUsd ?? point?.btc_usd),
    }))
    .filter((point) => Number.isFinite(point.t) && Number.isFinite(point.btcUsd) && point.btcUsd > 0)
    .sort((a, b) => a.t - b.t);
  const btcUsdRaw = Number(state?.btcUsd);
  const btcUsd = Number.isFinite(btcUsdRaw) && btcUsdRaw > 0 ? btcUsdRaw : null;
  const updatedRaw = Number(state?.updatedAt);
  const updatedAt = Number.isFinite(updatedRaw) && updatedRaw > 0 ? updatedRaw : null;
  const refreshRaw = Number(state?.refreshIntervalMs);
  return {
    source: String(state?.source || "kraken"),
    btcUsd,
    updatedAt,
    refreshIntervalMs: Number.isFinite(refreshRaw) && refreshRaw >= 1000 ? refreshRaw : 12 * 60 * 60 * 1000,
    history,
  };
}

function formatPriceUsd(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "?";
  return `$${n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function formatPriceSats(value, digits = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "?";
  return `${n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })} sats`;
}

function formatChartDate(timestamp) {
  const date = new Date(Number(timestamp));
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function renderDevPriceChart(container, state) {
  if (!container) return;
  const history = Array.isArray(state?.history) ? state.history : [];
  if (history.length === 0) {
    container.innerHTML = `<div class="muted small">No BTC/USD price history yet. The server records a Kraken snapshot every 12 hours.</div>`;
    container.setAttribute("aria-label", "BTC/USD exchange rate history chart with no data yet");
    return;
  }
  const width = 560;
  const height = 220;
  const padL = 62;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const values = history.map((point) => point.btcUsd);
  let minVal = Math.min(...values);
  let maxVal = Math.max(...values);
  if (minVal === maxVal) {
    const spread = Math.max(1, minVal * 0.005);
    minVal -= spread;
    maxVal += spread;
  }
  const xAt = (index) =>
    history.length === 1 ? padL + plotW / 2 : padL + (index / (history.length - 1)) * plotW;
  const yAt = (value) => padT + ((maxVal - value) / (maxVal - minVal)) * plotH;
  const points = history
    .map((point, index) => `${xAt(index).toFixed(1)},${yAt(point.btcUsd).toFixed(1)}`)
    .join(" ");
  const parts = [
    `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="BTC/USD exchange rate over time from Kraken">`,
    `<title>BTC/USD exchange rate over time from Kraken</title>`,
  ];
  for (let i = 0; i <= 4; i++) {
    const value = maxVal - ((maxVal - minVal) * i) / 4;
    const y = padT + (plotH * i) / 4;
    parts.push(
      `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="#a28879" stroke-width="1" stroke-dasharray="${i === 4 ? "0" : "4 4"}"/>`
    );
    parts.push(
      `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="#291814">${formatPriceUsd(value, value >= 1000 ? 0 : 2)}</text>`
    );
  }
  parts.push(
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#291814" stroke-width="1"/>`
  );
  parts.push(
    `<line x1="${padL}" y1="${padT + plotH}" x2="${width - padR}" y2="${padT + plotH}" stroke="#291814" stroke-width="1"/>`
  );
  if (history.length > 1) {
    parts.push(
      `<polyline points="${points}" fill="none" stroke="#29adff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
    );
  }
  const lastIndex = history.length - 1;
  const lastPoint = history[lastIndex];
  parts.push(
    `<circle cx="${xAt(lastIndex).toFixed(1)}" cy="${yAt(lastPoint.btcUsd).toFixed(1)}" r="4" fill="#ff004d" stroke="#291814" stroke-width="1"/>`
  );
  parts.push(
    `<text x="${padL}" y="${height - 8}" font-size="10" fill="#291814">${escapeHtml(formatChartDate(history[0].t))}</text>`
  );
  if (history.length > 1) {
    parts.push(
      `<text x="${width - padR}" y="${height - 8}" text-anchor="end" font-size="10" fill="#291814">${escapeHtml(formatChartDate(lastPoint.t))}</text>`
    );
  }
  parts.push(`</svg>`);
  container.innerHTML = parts.join("");
  container.setAttribute(
    "aria-label",
    `BTC/USD exchange rate history chart, latest ${formatPriceUsd(lastPoint.btcUsd)}`
  );
}

function renderDevPriceGuide() {
  const guide = $("devPriceGuide");
  if (!guide) {
    renderDevPriceChart($("devPriceChart"), pricesState);
    return;
  }
  const state = pricesState;
  const btcUsd = Number(state?.btcUsd);
  const valid = Number.isFinite(btcUsd) && btcUsd > 0;
  const rows = [];
  const addRow = (label, value) => {
    rows.push(
      `<div class="dev-price-row"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`
    );
  };
  if (valid) {
    const satsPerUsd = 100_000_000 / btcUsd;
    const crystalUsd = 1 / 300;
    const postageUsd = 0.01;
    const crystalSats = satsPerUsd * crystalUsd;
    const postageSats = satsPerUsd * postageUsd;
    const updated = state.updatedAt ? new Date(state.updatedAt).toLocaleString() : "unknown";
    addRow("BTC/USD (Kraken)", formatPriceUsd(btcUsd));
    addRow("$1 USD", formatPriceSats(satsPerUsd, 2));
    addRow("1 Crystal (1/300 USD)", `${formatPriceUsd(crystalUsd, 4)} = ${formatPriceSats(crystalSats, 2)}`);
    addRow("300 Crystals", `$1.00 = ${formatPriceSats(satsPerUsd, 2)}`);
    addRow("1 Postage", `3 Crystals = $0.01 = ${formatPriceSats(postageSats, 2)}`);
    addRow("1 Ticket", "50 RP");
    addRow("CMC item", `1 Postage = $0.01 = ${formatPriceSats(postageSats, 2)}`);
    const packs = Array.isArray(postage.packs) ? postage.packs : [];
    for (const pack of packs) {
      const costCrystals = Math.max(0, Number(pack?.costCrystals) || 0);
      const stamps = Math.max(0, Number(pack?.stamps) || 0);
      const usd = costCrystals * crystalUsd;
      const sats = satsPerUsd * usd;
      addRow(
        `${pack?.name || "Pack"} (${stamps} postage)`,
        `${costCrystals} Crystals = ${formatPriceUsd(usd)} = ${formatPriceSats(sats, 2)}`
      );
    }
    addRow("Updated", updated);
  } else {
    addRow("BTC/USD (Kraken)", "Waiting for first snapshot");
    addRow("1 Crystal (1/300 USD)", formatPriceUsd(1 / 300, 4));
    addRow("1 Postage", "3 Crystals = $0.01");
    addRow("1 Ticket", "50 RP");
  }
  guide.innerHTML = rows.join("");
  renderDevPriceChart($("devPriceChart"), state);
}

function configureDevTab() {
  const btn = $("tabBtnDev");
  if (btn) btn.style.display = devEnabled ? "" : "none";
  const body = $("tab-dev");
  if (!devEnabled && body) body.classList.remove("active");
  updateDevTimeDisplay();
  renderDevPriceGuide();
}

function updateDevTimeDisplay() {
  const el = $("devTimeNow");
  if (!el) return;
  el.textContent = `Game time: ${new Date(gameNow()).toLocaleString()}`;
}

$("btnDevGiveRp")?.addEventListener("click", () => {
  if (!devEnabled) return;
  setMsg($("devMsg"), "Adding 100 RP...", "");
  socketEmitWithErrorTarget("devMsg", "dev:give-rp");
});

socket.on("dev:rp-given", ({ rp } = {}) => {
  if ($("devMsg")) {
    setMsg($("devMsg"), `Added 100 RP. You now have ${Number(rp) || 0} RP.`, "ok");
  }
});

document.querySelectorAll("[data-time-skip]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!devEnabled) return;
    const days = Number(btn.dataset.timeSkip);
    if (![1, 3, 5, 7].includes(days)) return;
    setMsg($("devMsg"), `Skipping forward ${days} day${days === 1 ? "" : "s"}...`, "");
    socketEmitWithErrorTarget("devMsg", "dev:time-skip", { days });
  });
});

async function buildDesignAnimationTestAssets(imageData = null) {
  const W = 296;
  const H = 206;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext("2d");
  if (!c) return null;
  let drewPostcard = false;
  if (imageData) {
    const img = await new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = imageData;
    });
    if (img && img.naturalWidth && img.naturalHeight) {
      c.imageSmoothingEnabled = false;
      c.drawImage(img, 0, 0, W, H);
      drewPostcard = true;
    }
  }
  if (!drewPostcard) {
    const px = (color, x, y, w = 1, h = 1) => {
      c.fillStyle = color;
      c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    };
    px("#29adff", 0, 0, W, H);
    for (const [x, y, w] of [[28, 30, 48], [40, 22, 30], [210, 34, 54], [224, 26, 28]]) {
      px("#fff1e8", x, y, w, 8);
    }
    const sunX = 158;
    const sunY = 82;
    const sunR = 26;
    for (let y = -sunR; y <= sunR; y++) {
      const span = Math.floor(Math.sqrt(sunR * sunR - y * y));
      px("#ffec27", sunX - span, sunY + y, span * 2 + 1, 1);
    }
    px("#008751", 0, 140, W, 16);
    px("#00b543", 0, 156, W, 50);
    px("#291814", 118, 108, 60, 48);
    px("#fff1e8", 120, 110, 56, 44);
    for (let i = 0; i < 20; i++) px("#291814", 108 + i, 108 - i, 80 - 2 * i, 1);
    for (let i = 0; i < 18; i++) px("#ff004d", 110 + i, 106 - i, 76 - 2 * i, 1);
    px("#291814", 140, 130, 18, 26);
    px("#29adff", 142, 132, 14, 22);
    px("#ffec27", 151, 142, 2, 2);
    px("#291814", 125, 120, 12, 12);
    px("#29adff", 127, 122, 8, 8);
    const treeX = 82;
    const treeY = 138;
    const treeR = 18;
    for (let y = -treeR; y <= treeR; y++) {
      const span = Math.floor(Math.sqrt(treeR * treeR - y * y));
      px("#008751", treeX - span, treeY + y, span * 2 + 1, 1);
    }
    px("#291814", treeX - 2, treeY + treeR, 4, 18);
    for (const [x, y] of [[60, 180], [100, 190], [220, 178], [235, 186], [52, 120], [242, 120]]) {
      px("#ffec27", x, y, 3, 3);
    }
  }
  const size = 150;
  const crop = { x: Math.round((W - size) / 2), y: Math.round((H - size) / 2), size };
  const off = document.createElement("canvas");
  off.width = 64;
  off.height = 64;
  const octx = off.getContext("2d");
  if (!octx) return null;
  octx.imageSmoothingEnabled = false;
  octx.drawImage(canvas, crop.x, crop.y, crop.size, crop.size, 0, 0, 64, 64);
  return { imageData: canvas.toDataURL("image/png"), crop, artData: off.toDataURL("image/png") };
}

$("btnDevTestDesignAccepted")?.addEventListener("click", () => {
  if (!devEnabled) return;
  socketEmitWithErrorTarget("devMsg", "dev:random-postcard");
});

socket.on("dev:random-postcard-result", async ({ imageData } = {}) => {
  if (!devEnabled) return;
  const assets = await buildDesignAnimationTestAssets(imageData);
  if (!assets) return;
  const rarity = postage.rarities.find((r) => r.id === "rare") || postage.rarities[0];
  const testStamp = {
    id: "dev-test-stamp",
    name: "Dev Test Stamp 001",
    rarity: rarity?.id || "rare",
    art: assets.artData,
    playerMade: true,
  };
  playDesignCutSequence(
    { imageData: assets.imageData },
    assets.crop,
    assets.artData,
    {
      stamp: testStamp,
      serial: testStamp.name,
      rarityName: rarity?.name || "Rare",
      grade: 100,
      payout: 12,
      crystals: (me?.crystals || 0) + 12,
      slot: -1,
    }
  );
});

// ---------- Cassette player ----------
const CASSETTE_PLAY_SFX = "/assets/sfx/casette-play.mp3";
const CASSETTE_STOP_SFX = "/assets/sfx/casette-stop.mp3";
const CASSETTE_SFX_VOLUME = 0.9;
const CASSETTE_MUSIC_VOLUME = 0.65;
let cassetteCurrentId = "";
let cassetteTrackIndex = 0;
let cassetteStatus = "stopped"; // stopped | playing | paused
let cassetteAudio = null;
let cassetteAudioSrc = null;
let cassetteAutoplayAttempted = false;
let cassetteUserPaused = false;
let cassetteGestureBound = false;

function humanizeCassetteTitle(value) {
  return String(value || "")
    .replace(/\.(mp3|ogg|wav|m4a|flac)$/i, "")
    .replace(/[\u2013\u2014]/g, " ")
    .replace(/[_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(^|\s)([a-z])/g, (_, lead, ch) => lead + ch.toUpperCase());
}

function cassetteTrackDisplayTitle(track) {
  if (!track) return "No track";
  return humanizeCassetteTitle(track.title || track.src || "Untitled");
}

function setCassettes(list) {
  cassettes = Array.isArray(list) ? list.slice() : [];
  if (!cassettes.some((c) => c.id === cassetteCurrentId)) {
    pauseCassetteAudioSilently();
    cassetteCurrentId = cassettes[0]?.id || "";
    cassetteTrackIndex = 0;
    cassetteStatus = "stopped";
    cassetteAudioSrc = null;
    resetCassetteAudioPosition();
  }
  const current = currentCassette();
  if (!current || cassetteTrackIndex >= Math.max(1, current.tracks?.length || 0)) {
    cassetteTrackIndex = 0;
  }
  refreshCassetteUI();
}

function currentCassette() {
  return cassettes.find((c) => c.id === cassetteCurrentId) || cassettes[0] || null;
}

function currentCassetteTrack() {
  const c = currentCassette();
  if (!c || !Array.isArray(c.tracks) || c.tracks.length === 0) return null;
  return c.tracks[cassetteTrackIndex] || c.tracks[0] || null;
}

function playCassetteSfx(kind) {
  const src = kind === "play" ? CASSETTE_PLAY_SFX : CASSETTE_STOP_SFX;
  try {
    const sfx = new Audio(src);
    sfx.volume = CASSETTE_SFX_VOLUME;
    const played = sfx.play();
    if (played && typeof played.catch === "function") played.catch(() => {});
  } catch {}
}

function syncCassetteAudioSource({ forceReload = false } = {}) {
  const track = currentCassetteTrack();
  if (!track || !track.src) return null;
  if (!cassetteAudio) {
    cassetteAudio = new Audio();
    cassetteAudio.preload = "auto";
    cassetteAudio.volume = CASSETTE_MUSIC_VOLUME;
    cassetteAudio.addEventListener("ended", onCassetteTrackEnded);
    cassetteAudio.addEventListener("timeupdate", updateCassetteProgress);
    cassetteAudio.addEventListener("loadedmetadata", updateCassetteProgress);
    cassetteAudio.addEventListener("error", () => {
      if (cassetteStatus === "playing") {
        cassetteStatus = "stopped";
        refreshCassetteUI();
      }
    });
  }
  if (forceReload || cassetteAudioSrc !== track.src) {
    cassetteAudioSrc = track.src;
    cassetteAudio.src = track.src;
    cassetteAudio.load();
  }
  return cassetteAudio;
}

function pauseCassetteAudioSilently() {
  if (!cassetteAudio) return;
  try {
    cassetteAudio.pause();
  } catch {}
}

function resetCassetteAudioPosition() {
  if (!cassetteAudio) return;
  try {
    cassetteAudio.currentTime = 0;
  } catch {}
}

function playCassette() {
  if (cassetteStatus === "playing") return Promise.resolve(true);
  const audio = syncCassetteAudioSource();
  if (!audio) return Promise.resolve(false);
  const freshStart = cassetteStatus === "stopped";
  if (freshStart) resetCassetteAudioPosition();
  cassetteStatus = "playing";
  cassetteUserPaused = false;
  refreshCassetteUI();
  let playResult;
  try {
    playResult = audio.play();
  } catch {
    cassetteStatus = freshStart ? "stopped" : "paused";
    refreshCassetteUI();
    return Promise.resolve(false);
  }
  if (playResult && typeof playResult.then === "function") {
    return playResult
      .then(() => {
        if (cassetteStatus === "playing") {
          playCassetteSfx("play");
          updateCassetteProgress();
        }
        return cassetteStatus === "playing";
      })
      .catch(() => {
        if (cassetteStatus === "playing") {
          cassetteStatus = freshStart ? "stopped" : "paused";
          refreshCassetteUI();
        }
        return false;
      });
  }
  playCassetteSfx("play");
  return Promise.resolve(true);
}

function pauseCassette() {
  if (cassetteStatus !== "playing") return;
  pauseCassetteAudioSilently();
  cassetteStatus = "paused";
  cassetteUserPaused = true;
  playCassetteSfx("stop");
  refreshCassetteUI();
}

function stopCassette() {
  if (cassetteStatus === "stopped") return;
  pauseCassetteAudioSilently();
  resetCassetteAudioPosition();
  cassetteStatus = "stopped";
  cassetteUserPaused = true;
  playCassetteSfx("stop");
  refreshCassetteUI();
}

function onCassetteTrackEnded() {
  if (cassetteStatus !== "playing") return;
  const c = currentCassette();
  const count = c?.tracks?.length || 0;
  if (!c || count === 0) return;
  cassetteTrackIndex = (cassetteTrackIndex + 1) % count;
  const audio = syncCassetteAudioSource({ forceReload: true });
  refreshCassetteUI();
  if (!audio) return;
  try {
    const played = audio.play();
    if (played && typeof played.catch === "function") {
      played.catch(() => {
        if (cassetteStatus === "playing") {
          cassetteStatus = "stopped";
          refreshCassetteUI();
        }
      });
    }
  } catch {
    cassetteStatus = "stopped";
    refreshCassetteUI();
  }
}

function onCassetteTrackClick(index) {
  const c = currentCassette();
  if (!c || !Array.isArray(c.tracks) || index < 0 || index >= c.tracks.length) return;
  if (index === cassetteTrackIndex) {
    if (cassetteStatus === "playing") pauseCassette();
    else playCassette();
    return;
  }
  const wasPlaying = cassetteStatus === "playing";
  if (wasPlaying) pauseCassetteAudioSilently();
  cassetteTrackIndex = index;
  syncCassetteAudioSource({ forceReload: true });
  resetCassetteAudioPosition();
  if (wasPlaying) {
    cassetteStatus = "stopped";
    playCassette();
  } else {
    cassetteStatus = "stopped";
    playCassette();
  }
}

function selectCassette(id) {
  if (id === cassetteCurrentId) return;
  if (!cassettes.some((c) => c.id === id)) return;
  const wasActive = cassetteStatus !== "stopped";
  if (wasActive) {
    pauseCassetteAudioSilently();
    playCassetteSfx("stop");
  }
  cassetteCurrentId = id;
  cassetteTrackIndex = 0;
  cassetteStatus = "stopped";
  syncCassetteAudioSource({ forceReload: true });
  resetCassetteAudioPosition();
  refreshCassetteUI();
}

function formatCassetteTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function updateCassetteProgress() {
  const el = $("cassetteNowPlaying");
  if (!el) return;
  const c = currentCassette();
  const track = currentCassetteTrack();
  if (!c || !track) {
    el.textContent = "";
    return;
  }
  const audio = cassetteAudio;
  const cur = audio && Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
  const dur = audio && Number.isFinite(audio.duration) ? audio.duration : 0;
  const pos = `${formatCassetteTime(cur)}${dur > 0 ? ` / ${formatCassetteTime(dur)}` : ""}`;
  el.textContent = `${c.name} · Track ${cassetteTrackIndex + 1}/${c.tracks.length}: ${cassetteTrackDisplayTitle(track)} · ${pos}`;
}

function refreshCassetteUI() {
  const toggle = $("cassetteAutoplayToggle");
  if (toggle && me) toggle.checked = !!me.cassetteAutoplay;

  const c = currentCassette();
  const list = $("cassetteList");
  if (list) {
    list.innerHTML = "";
    if (cassettes.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted small";
      empty.textContent = "No cassettes yet.";
      list.appendChild(empty);
    }
    for (const cassette of cassettes) {
      const card = document.createElement("div");
      card.className = "cassette-card" + (cassette.id === c?.id ? " active" : "");
      card.dataset.cassetteId = cassette.id;
      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "cassette-card-select";
      selectBtn.setAttribute("aria-pressed", cassette.id === c?.id ? "true" : "false");
      const art = document.createElement("img");
      art.className = "cassette-card-art";
      art.src = cassette.art || "/assets/casette.png";
      art.alt = "";
      art.draggable = false;
      const info = document.createElement("span");
      info.className = "cassette-card-info";
      const name = document.createElement("span");
      name.className = "cassette-card-name";
      name.textContent = cassette.name;
      const count = document.createElement("span");
      count.className = "cassette-card-count muted small";
      const trackCount = Array.isArray(cassette.tracks) ? cassette.tracks.length : 0;
      count.textContent = `${trackCount} track${trackCount === 1 ? "" : "s"}${cassette.id === c?.id ? " · Selected" : ""}`;
      info.append(name, count);
      selectBtn.append(art, info);
      selectBtn.addEventListener("click", () => selectCassette(cassette.id));
      const pocketBtn = document.createElement("button");
      pocketBtn.type = "button";
      pocketBtn.className = "btn small cassette-card-pocket-btn";
      pocketBtn.textContent = "Pocket";
      const canPocket = cassetteStatus === "stopped";
      pocketBtn.disabled = !canPocket;
      pocketBtn.title = canPocket ? "Pocket this cassette" : "Stop the music to pocket this cassette";
      pocketBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (cassetteStatus !== "stopped") return;
        setMsg($("cassetteMsg"), "", "");
        socketEmitWithErrorTarget("cassetteMsg", "cassette:pocket", { cassetteId: cassette.id });
      });
      card.append(selectBtn, pocketBtn);
      list.appendChild(card);
    }
  }

  const trackList = $("cassetteTrackList");
  if (trackList) {
    trackList.innerHTML = "";
    if (!c || !Array.isArray(c.tracks) || c.tracks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted small";
      empty.textContent = "No tracks.";
      trackList.appendChild(empty);
    } else {
      c.tracks.forEach((track, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cassette-track-row" + (idx === cassetteTrackIndex ? " active" : "");
        btn.dataset.trackIndex = String(idx);
        btn.dataset.trackSrc = track.src;
        const main = document.createElement("span");
        main.className = "cassette-track-main";
        const name = document.createElement("span");
        name.className = "cassette-track-name";
        name.textContent = `${idx + 1}. ${cassetteTrackDisplayTitle(track)}`;
        const credits = document.createElement("span");
        credits.className = "cassette-track-credits";
        credits.textContent = track.credits || "Credits unavailable";
        main.append(name, credits);
        const state = document.createElement("span");
        state.className = "cassette-track-state";
        state.textContent =
          idx === cassetteTrackIndex
            ? cassetteStatus === "playing"
              ? "Playing"
              : cassetteStatus === "paused"
                ? "Paused"
                : "Selected"
            : "Play";
        btn.append(main, state);
        btn.addEventListener("click", () => onCassetteTrackClick(idx));
        trackList.appendChild(btn);
      });
    }
  }

  const track = currentCassetteTrack();
  const statusEl = $("cassetteStatus");
  if (statusEl) {
    const title = cassetteTrackDisplayTitle(track);
    statusEl.textContent =
      cassetteStatus === "playing"
        ? `Playing - ${title}`
        : cassetteStatus === "paused"
          ? `Paused - ${title}`
          : "Stopped";
    statusEl.dataset.status = cassetteStatus;
  }
  const playBtn = $("btnCassettePlay");
  if (playBtn) playBtn.disabled = cassetteStatus === "playing" || !track;
  const pauseBtn = $("btnCassettePause");
  if (pauseBtn) pauseBtn.disabled = cassetteStatus !== "playing";
  const stopBtn = $("btnCassetteStop");
  if (stopBtn) stopBtn.disabled = cassetteStatus === "stopped";
  updateCassetteProgress();
}

function bindCassetteAutoplayGesture() {
  if (cassetteGestureBound) return;
  cassetteGestureBound = true;
  const retry = () => {
    window.removeEventListener("pointerdown", retry, true);
    window.removeEventListener("keydown", retry, true);
    cassetteGestureBound = false;
    if (!me?.cassetteAutoplay || cassetteUserPaused || cassetteStatus === "playing") return;
    maybeAutoPlayCassette();
  };
  window.addEventListener("pointerdown", retry, true);
  window.addEventListener("keydown", retry, true);
}

function maybeAutoPlayCassette() {
  if (!me?.cassetteAutoplay) return;
  if (cassetteAutoplayAttempted || cassetteUserPaused) return;
  if (cassetteStatus === "playing") return;
  cassetteAutoplayAttempted = true;
  playCassette().then((ok) => {
    if (!ok) {
      cassetteAutoplayAttempted = false;
      bindCassetteAutoplayGesture();
    }
  });
}

$("btnCassettePlay")?.addEventListener("click", () => {
  playCassette();
});
$("btnCassettePause")?.addEventListener("click", () => {
  pauseCassette();
});
$("btnCassetteStop")?.addEventListener("click", () => {
  stopCassette();
});
$("cassetteAutoplayToggle")?.addEventListener("change", (e) => {
  const enabled = !!e.target.checked;
  if (me) me.cassetteAutoplay = enabled;
  socketEmitWithErrorTarget(null, "cassette:set-autoplay", { enabled });
  const msg = $("cassetteAutoplayMsg");
  if (enabled) {
    cassetteAutoplayAttempted = true;
    cassetteUserPaused = false;
    if (msg) msg.textContent = "Autoplay enabled and saved to your player.";
    if (cassetteStatus !== "playing") playCassette();
  } else {
    cassetteUserPaused = true;
    if (cassetteStatus === "playing" || cassetteStatus === "paused") stopCassette();
    if (msg) msg.textContent = "Autoplay disabled and saved to your player.";
  }
  refreshCassetteUI();
});

function setMailboxList(kind, letters) {
  const arr = Array.isArray(letters) ? letters.slice() : [];
  if (kind === "station") mailboxLists.station.key = inboxStationId;
  if (mailboxLists[kind]) mailboxLists[kind].letters = arr;
  if (activeMailboxKind === kind) inboxLetters = arr;
  return arr;
}

function openMailboxLetter(kind, letterId) {
  activeMailboxKind = kind;
  if (mailboxLists[kind]) inboxLetters = mailboxLists[kind].letters;
  socketEmitWithErrorTarget(mailboxErrorTargetId(), "letter:open", { letterId });
}

function renderMailListInto(box, kind, letters, emptyHtml, { preserve = false, showFetch = false } = {}) {
  if (!box) return;
  if (!letters || letters.length === 0) {
    if (!preserve) box.innerHTML = emptyHtml;
    return;
  }
  if (!preserve) box.innerHTML = "";
  for (const l of letters) {
    const row = document.createElement("div");
    row.className = "inbox-item";
    row.innerHTML = `
      <div>
        <div><b>From:</b> ${escapeHtml(l.fromName || "Unknown")}</div>
        <div class="meta">${new Date(l.createdAt).toLocaleString()} · ${l.status}</div>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn small" data-open="${l.id}">Open</button>
        ${showFetch ? `<button class="btn small primary" data-fetch="${l.id}">Fetch</button>` : ""}
      </div>
    `;
    row.querySelector("[data-open]").addEventListener("click", () => {
      openMailboxLetter(kind, l.id);
    });
    const fetchBtn = row.querySelector("[data-fetch]");
    if (fetchBtn) {
      fetchBtn.addEventListener("click", () => {
        const target = trashMessageTargetForBox(box);
        setMsg($(target), "", "");
        socketEmitWithErrorTarget(target, "trash:fetch", { kind: "postcard", id: l.id });
      });
    }
    box.appendChild(row);
  }
}

function renderInbox(stationId, letters) {
  const box = stations.some((s) => s.id === stationId) ? $("inbox") : $("buildingMailboxInbox");
  inboxStationId = stationId;
  const list = setMailboxList("station", letters);
  renderMailListInto(
    box,
    "station",
    list,
    `<div class="muted">No delivered postcards at ${escapeHtml(stationName(stationId))}.</div>`
  );
}

function renderPoBoxInbox(letters, catalogs = [], packages = []) {
  postOfficeMailLoaded.pobox = true;
  const list = setMailboxList("pobox", letters);
  const box = $("poBoxInbox");
  if (!box) return;
  box.innerHTML = "";
  const catalogList = Array.isArray(catalogs) ? catalogs : [];
  const packageList = Array.isArray(packages) ? packages : [];
  for (const catalog of catalogList) {
    const row = document.createElement("div");
    row.className = "inbox-item po-box-catalog-item";
    const info = document.createElement("div");
    const title = document.createElement("div");
    title.innerHTML = `<b>Chippy's Mailorder Catalog</b>`;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `Issue ${catalog.issueDate}`;
    info.append(title, meta);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small primary";
    btn.textContent = "Pick up";
    btn.addEventListener("click", () => {
      setMsg($("poBoxMsg"), "", "");
      socketEmitWithErrorTarget("poBoxMsg", "catalog:collect", { issueDate: catalog.issueDate });
    });
    row.append(info, btn);
    box.appendChild(row);
  }
  for (const pkg of packageList) {
    const row = document.createElement("div");
    row.className = "inbox-item po-box-package-item";
    const info = document.createElement("div");
    const title = document.createElement("div");
    title.innerHTML = `<b>${escapeHtml(pkg.name || "Package")}</b>`;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = pkg.kind === "book" ? "Collector book" : "Cassette";
    info.append(title, meta);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small primary";
    btn.textContent = "Pick up";
    btn.addEventListener("click", () => {
      setMsg($("poBoxMsg"), "", "");
      if (pkg.kind === "book") playUiSfx(PICKUP_SFX, 0.9);
      socketEmitWithErrorTarget("poBoxMsg", "package:collect", { packageId: pkg.id });
    });
    row.append(info, btn);
    box.appendChild(row);
  }
  if (list.length > 0) {
    renderMailListInto(box, "pobox", list, "", { preserve: true });
  }
  if (catalogList.length === 0 && packageList.length === 0 && list.length === 0) {
    box.innerHTML = `<div class="muted">No postcards in your PO Box.</div>`;
  }
}
function renderTrashBox(box, letters, items) {
  if (!box) return;
  box.innerHTML = "";
  if (items.length === 0 && letters.length === 0) {
    box.innerHTML = `<div class="muted">The public trash bin is empty.</div>`;
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "inbox-item trash-item-row";
    const info = document.createElement("div");
    const title = document.createElement("div");
    title.innerHTML = `<b>${escapeHtml(item.name || (item.kind === "catalog" ? "Chippy's Mailorder Catalog" : "Trashed item"))}</b>`;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent =
      item.kind === "catalog"
        ? `Mailorder issue ${item.issueDate}`
        : item.kind === "cassette"
          ? "Cassette"
          : item.detail || item.kind || "";
    info.append(title, meta);
    row.appendChild(info);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small primary";
    btn.textContent = "Fetch";
    btn.title = "Fetch this item from the trash";
    btn.addEventListener("click", () => {
      const target = trashMessageTargetForBox(box);
      setMsg($(target), "", "");
      socketEmitWithErrorTarget(target, "trash:fetch", { kind: item.kind, id: item.id });
    });
    row.appendChild(btn);
    box.appendChild(row);
  }
  if (letters.length > 0) {
    renderMailListInto(box, "trash", letters, "", { preserve: true, showFetch: true });
  }
}

function renderTrashInbox(letters, items = []) {
  postOfficeMailLoaded.trash = true;
  const list = setMailboxList("trash", letters);
  const itemList = Array.isArray(items) ? items : [];
  renderTrashBox($("trashInbox"), list, itemList);
  renderTrashBox($("stationTrashInbox"), list, itemList);
  renderTrashBox($("buildingTrashInbox"), list, itemList);
}
function resetPostOfficeMailUI() {
  postOfficeMailLoaded = { pobox: false, trash: false };
  mailboxLists.pobox.letters = [];
  mailboxLists.trash.letters = [];
  const poBox = $("poBoxInbox");
  if (poBox) poBox.innerHTML = `<div class="muted">PO Box not checked.</div>`;
  const trash = $("trashInbox");
  if (trash) trash.innerHTML = `<div class="muted">Trash bin not checked.</div>`;
  const stationTrash = $("stationTrashInbox");
  if (stationTrash) stationTrash.innerHTML = `<div class="muted">Trash bin not checked.</div>`;
  const buildingMail = $("buildingMailboxInbox");
  if (buildingMail) buildingMail.innerHTML = `<div class="muted">Click "Check mailbox" to view delivered postcards.</div>`;
  const buildingTrash = $("buildingTrashInbox");
  if (buildingTrash) buildingTrash.innerHTML = `<div class="muted">Trash bin not checked.</div>`;
  if ($("poBoxMsg")) setMsg($("poBoxMsg"), "", "");
  if ($("buildingMailboxMsg")) setMsg($("buildingMailboxMsg"), "", "");
  setTrashBinMessage("", "");
}

function refreshMailboxesAtLocation() {
  const person = currentPerson();
  if (!person || person.aboard) return;
  if (postOfficeMailLoaded.trash && canUseTrashBin()) {
    socketEmitWithErrorTarget(trashMessageTargetId(), "trash:collect");
  }
  if (isAtPostOffice()) {
    if (postOfficeMailLoaded.pobox) socketEmitWithErrorTarget("poBoxMsg", "pobox:collect");
  } else if (stations.some((s) => s.id === person.stationId)) {
    if (inboxStationId === person.stationId) {
      socketEmitWithErrorTarget("mailboxMsg", "station:collect", { stationId: person.stationId });
    }
  } else if (isAtPublicBuilding()) {
    if (inboxStationId === person.stationId) {
      socketEmitWithErrorTarget("buildingMailboxMsg", "station:collect", { stationId: person.stationId });
    }
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
}

// ---------- Crystal Clubhouse ----------
function clubhousePostDurationDays() {
  const ms = Number(clubhouseConfig?.postDurationMs);
  return Math.max(1, Math.round((Number.isFinite(ms) && ms > 0 ? ms : 3 * 24 * 60 * 60 * 1000) / 86400000));
}

function clubhouseTimeLeft(expiresAt) {
  const ms = Math.max(0, Number(expiresAt) - gameNow());
  const day = 86_400_000;
  const hour = 3_600_000;
  const min = 60_000;
  if (ms >= day) {
    const d = Math.floor(ms / day);
    const h = Math.floor((ms % day) / hour);
    return `Sent to a random mailbox in ${d}d ${h}h`;
  }
  if (ms >= hour) {
    const h = Math.floor(ms / hour);
    const m = Math.floor((ms % hour) / min);
    return `Sent to a random mailbox in ${h}h ${m}m`;
  }
  if (ms <= 0) return "Sending to a random mailbox...";
  return `Sent to a random mailbox in ${Math.max(1, Math.ceil(ms / min))}m`;
}

function maybeBrowseClubhouse() {
  if (!isAtClubhouse()) {
    clubhouseLoaded = false;
    return;
  }
  if (!me || (Number(me.crystals) || 0) <= 0) {
    clubhouseLoaded = false;
    return;
  }
  if (clubhouseLoaded) return;
  clubhouseLoaded = true;
  socketEmitWithErrorTarget("clubhouseMsg", "clubhouse:browse");
}

function postToClubhouse(slot, payment) {
  if (!isAtClubhouse()) {
    setMsg($("clubhouseMsg"), "You must be at the Crystal Clubhouse to post on the bulletin board", "error");
    return;
  }
  if (!me || (Number(me.crystals) || 0) <= 0) {
    setMsg($("clubhouseMsg"), "You need at least 1 crystal to enter the Crystal Clubhouse", "error");
    return;
  }
  if (clubhousePostingSlot != null) return;
  const card = pocketSlots?.[slot];
  if (!card || pocketItemKind(card) !== "postcard") {
    setMsg($("clubhouseMsg"), "That pocket slot is empty", "error");
    renderClubhousePostComposer();
    return;
  }
  const rpCost = Math.max(0, Number(clubhouseConfig?.rpCost) || 1000);
  const ticketCost = Math.max(1, Number(clubhouseConfig?.ticketCost) || 1);
  if (payment === "rp" && (me.rp || 0) < rpCost) {
    setMsg($("clubhouseMsg"), `Not enough RP (need ${rpCost})`, "error");
    return;
  }
  if (payment === "ticket" && (me.tickets || 0) < ticketCost) {
    setMsg($("clubhouseMsg"), "You need 1 ticket to post on the bulletin board", "error");
    return;
  }
  clubhousePostingSlot = slot;
  setMsg($("clubhouseMsg"), "Posting postcard to the bulletin board...", "");
  renderClubhousePostComposer();
  socketEmitWithErrorTarget("clubhouseMsg", "clubhouse:post", { slot, payment });
}

function renderClubhousePostComposer() {
  const grid = $("clubhousePostGrid");
  if (!grid) return;
  grid.innerHTML = "";
  if (!isAtClubhouse() || !me || (Number(me.crystals) || 0) <= 0) return;
  const rpCost = Math.max(0, Number(clubhouseConfig?.rpCost) || 1000);
  const ticketCost = Math.max(1, Number(clubhouseConfig?.ticketCost) || 1);
  const pocket = Array.isArray(pocketSlots) ? pocketSlots : [];
  const pending = clubhousePostingSlot != null;
  let shown = 0;
  for (let slot = 0; slot < pocket.length; slot++) {
    const card = pocket[slot];
    if (!card || pocketItemKind(card) !== "postcard") continue;
    shown++;
    const item = document.createElement("div");
    item.className = "clubhouse-post-slot";

    const head = document.createElement("div");
    head.className = "pedestal-head";
    const num = document.createElement("span");
    num.className = "pedestal-num";
    num.textContent = `Pocket slot ${slot + 1}`;
    head.appendChild(num);

    const img = document.createElement("img");
    img.className = "clubhouse-post-slot-img";
    img.src = card.imageData;
    img.alt = `Postcard by ${card.fromName || "Unknown"}`;
    img.draggable = false;

    const artist = document.createElement("div");
    artist.className = "clubhouse-post-slot-artist";
    artist.textContent = `By ${card.fromName || "Unknown"}`;

    const actions = document.createElement("div");
    actions.className = "clubhouse-post-actions";

    const rpBtn = document.createElement("button");
    rpBtn.type = "button";
    rpBtn.className = "btn small primary clubhouse-post-btn clubhouse-post-rp-btn";
    rpBtn.textContent = `Post (${rpCost} RP)`;
    const canRp = (me.rp || 0) >= rpCost;
    rpBtn.disabled = pending || !canRp;
    rpBtn.title = pending
      ? "Posting postcard..."
      : !canRp
        ? `Not enough RP (need ${rpCost})`
        : `Post this postcard on the bulletin board for ${rpCost} RP`;
    rpBtn.addEventListener("click", () => postToClubhouse(slot, "rp"));

    const ticketBtn = document.createElement("button");
    ticketBtn.type = "button";
    ticketBtn.className = "btn small clubhouse-post-btn clubhouse-post-ticket-btn";
    ticketBtn.textContent = `Post (${ticketCost} ticket${ticketCost === 1 ? "" : "s"})`;
    const canTicket = (me.tickets || 0) >= ticketCost;
    ticketBtn.disabled = pending || !canTicket;
    ticketBtn.title = pending
      ? "Posting postcard..."
      : !canTicket
        ? "You need 1 ticket to post on the bulletin board"
        : `Post this postcard on the bulletin board for ${ticketCost} ticket${ticketCost === 1 ? "" : "s"}`;
    ticketBtn.addEventListener("click", () => postToClubhouse(slot, "ticket"));

    actions.append(rpBtn, ticketBtn);
    item.append(head, img, artist, actions);
    grid.appendChild(item);
  }
  if (shown === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small clubhouse-post-empty";
    empty.textContent =
      "Your pocket is empty. Draw a postcard in the Editor tab and press Pocket Postcard, or pocket a delivered postcard from a station mailbox.";
    grid.appendChild(empty);
  }
}

function renderClubhouseBulletin() {
  const list = $("clubhouseBulletinList");
  if (!list) return;
  list.innerHTML = "";
  if (!isAtClubhouse() || !me || (Number(me.crystals) || 0) <= 0) return;
  if (!clubhouseLoaded || !clubhouseState) {
    const loading = document.createElement("div");
    loading.className = "muted small";
    loading.textContent = "Loading bulletin board...";
    list.appendChild(loading);
    return;
  }
  const posts = Array.isArray(clubhouseState.posts) ? clubhouseState.posts : [];
  if (posts.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small clubhouse-board-empty";
    empty.textContent = "No postcards are on the bulletin board right now.";
    list.appendChild(empty);
    return;
  }
  for (const post of posts) {
    const card = document.createElement("div");
    card.className = "clubhouse-post-card";
    card.dataset.postId = post.id || "";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute(
      "aria-label",
      `Postcard posted by ${post.playerName || "Unknown"} - click to view full-size postcard`
    );
    card.title = "Click to view full-size postcard";
    card.addEventListener("click", () => openClubhousePostcardModal(post.id));
    card.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      openClubhousePostcardModal(post.id);
    });

    const img = document.createElement("img");
    img.className = "clubhouse-post-img";
    img.src = post.imageData;
    img.alt = `Postcard posted by ${post.playerName || "Unknown"}`;
    img.draggable = false;

    const artist = document.createElement("div");
    artist.className = "clubhouse-post-artist";
    artist.textContent = `Posted by ${post.playerName || "Unknown"}`;

    const expiry = document.createElement("div");
    expiry.className = "clubhouse-post-expiry muted small";
    expiry.textContent = clubhouseTimeLeft(post.expiresAt);
    expiry.dataset.expiresAt = String(post.expiresAt ?? "");

    card.append(img, artist, expiry);
    list.appendChild(card);
  }
}

function clubhousePostById(postId) {
  const posts = Array.isArray(clubhouseState?.posts) ? clubhouseState.posts : [];
  return posts.find((post) => post.id === postId) || null;
}

function closeClubhousePostcardModal() {
  selectedClubhousePostId = null;
  setClubhousePostcardFlipped(false, false);
  const modal = $("clubhousePostcardModal");
  if (modal) modal.style.display = "none";
}

function setClubhousePostcardFlipped(flipped, animate = true) {
  clubhousePostcardFlipped = !!flipped;
  const card = $("clubhousePostcardCard");
  if (!card) return;
  const flipper = $("clubhousePostcardFlipper");
  if (!animate && flipper) {
    flipper.classList.add("no-flip-transition");
    void flipper.offsetWidth;
  }
  card.classList.toggle("flipped", clubhousePostcardFlipped);
  card.setAttribute("aria-pressed", clubhousePostcardFlipped ? "true" : "false");
  if (!animate && flipper) {
    requestAnimationFrame(() => flipper.classList.remove("no-flip-transition"));
  }
}

function renderClubhousePostcardModal() {
  const modal = $("clubhousePostcardModal");
  if (!modal) return;
  if (!selectedClubhousePostId || !isAtClubhouse()) {
    closeClubhousePostcardModal();
    return;
  }
  const post = clubhousePostById(selectedClubhousePostId);
  if (!post) {
    closeClubhousePostcardModal();
    return;
  }
  const title = $("clubhousePostcardTitle");
  if (title) title.textContent = "Crystal Clubhouse · Bulletin Board";
  const img = $("clubhousePostcardImage");
  if (img) {
    if (img.getAttribute("src") !== post.imageData) img.src = post.imageData;
    img.alt = `Postcard by ${post.fromName || post.playerName || "Unknown"}`;
  }
  renderPostcardPostageFace($("clubhousePostcardPostage"), post);
  const artist = $("clubhousePostcardArtist");
  if (artist) artist.textContent = `Posted by ${post.playerName || "Unknown"}`;
  const expiry = $("clubhousePostcardExpiry");
  if (expiry) expiry.textContent = clubhouseTimeLeft(post.expiresAt);
  const card = $("clubhousePostcardCard");
  if (card) {
    card.classList.toggle("flipped", clubhousePostcardFlipped);
    card.setAttribute("aria-pressed", clubhousePostcardFlipped ? "true" : "false");
  }
  modal.style.display = "flex";
}

function openClubhousePostcardModal(postId) {
  if (!isAtClubhouse()) return;
  if (!clubhousePostById(postId)) return;
  selectedClubhousePostId = postId;
  setClubhousePostcardFlipped(false, false);
  renderClubhousePostcardModal();
  $("btnCloseClubhousePostcard")?.focus();
}

function invoiceStatusDisplay(inv) {
  if (inv.credited) {
    return { text: `Credited +${inv.crystals} crystals`, cls: "ok" };
  }
  const status = String(inv.status || "");
  if (inv.provider === "paypal") {
    if (status === "COMPLETED") return { text: "Paid - crediting crystals", cls: "ok" };
    if (status === "APPROVED") return { text: "Payment approved - capturing", cls: "pending" };
    if (status === "CREATED" || status === "SAVED" || status === "PAYER_ACTION_REQUIRED") {
      return { text: "Awaiting payment", cls: "pending" };
    }
    if (status === "CANCELLED") {
      return { text: "Cancelled - no payment credited", cls: "error" };
    }
    if (status === "VOIDED" || status === "EXPIRED") {
      return { text: "Expired - no payment credited", cls: "error" };
    }
    return { text: status || "Unknown", cls: "" };
  }
  if (status === "Settled") return { text: "Paid - crediting crystals", cls: "ok" };
  if (status === "Processing") {
    return { text: "Payment detected - waiting for confirmation", cls: "pending" };
  }
  if (status === "New") return { text: "Awaiting payment", cls: "pending" };
  if (status === "Expired") return { text: "Expired - no payment credited", cls: "error" };
  if (status === "Invalid") return { text: "Invalid", cls: "error" };
  return { text: status || "Unknown", cls: "" };
}

function markInvoiceHistoryStale() {
  invoiceHistoryLoaded = false;
  if (isAtClubhouse()) void loadClubhouseHistory(true);
}

function renderClubhouseHistory() {
  const container = $("clubhouseHistory");
  if (!container) return;
  container.innerHTML = "";
  if (invoiceHistoryError) {
    const msg = document.createElement("div");
    msg.className = "msg error";
    msg.textContent = invoiceHistoryError;
    container.appendChild(msg);
    return;
  }
  if (invoiceHistoryLoading && invoiceHistory.length === 0) {
    const loading = document.createElement("div");
    loading.className = "muted small";
    loading.textContent = "Loading transactions...";
    container.appendChild(loading);
    return;
  }
  if (invoiceHistory.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.textContent = "No crystal purchases yet.";
    container.appendChild(empty);
    return;
  }
  for (const inv of invoiceHistory) {
    const row = document.createElement("div");
    row.className = "history-row";
    const head = document.createElement("div");
    head.className = "history-row-head";
    const pack = document.createElement("span");
    pack.className = "history-pack";
    pack.textContent = `${inv.packName || inv.packId} · +${inv.crystals} crystals`;
    const amount = document.createElement("span");
    amount.className = "history-amount";
    amount.textContent = `$${inv.amount} ${inv.currency}`;
    head.append(pack, amount);
    const meta = document.createElement("div");
    meta.className = "history-meta";
    const date = document.createElement("span");
    date.textContent = inv.createdAt ? new Date(inv.createdAt).toLocaleString() : "";
    const status = document.createElement("span");
    const statusInfo = invoiceStatusDisplay(inv);
    status.className = `history-status ${statusInfo.cls}`;
    status.textContent = statusInfo.text;
    meta.append(date, status);
    const order = document.createElement("div");
    order.className = "history-order muted small";
    const providerLabel = inv.provider === "paypal" ? "PayPal" : "Bitcoin";
    order.textContent = `Order ${String(inv.orderId || "").slice(0, 8)} · ${providerLabel}`;
    row.append(head, meta, order);
    const openable =
      inv.status === "New" ||
      inv.status === "Processing" ||
      inv.status === "CREATED" ||
      inv.status === "SAVED" ||
      inv.status === "APPROVED" ||
      inv.status === "PAYER_ACTION_REQUIRED";
    const canCancel =
      !inv.credited &&
      !!inv.orderId &&
      (inv.provider === "paypal"
        ? inv.status === "CREATED" ||
          inv.status === "SAVED" ||
          inv.status === "PAYER_ACTION_REQUIRED"
        : inv.status === "New");
    const actions = document.createElement("div");
    actions.className = "history-actions";
    if (!inv.credited && openable && inv.checkoutLink) {
      const link = document.createElement("a");
      link.className = "history-link";
      link.href = inv.checkoutLink;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent =
        inv.status === "New" ||
        inv.status === "CREATED" ||
        inv.status === "SAVED" ||
        inv.status === "PAYER_ACTION_REQUIRED"
          ? "Open checkout"
          : "View payment";
      actions.appendChild(link);
    }
    if (canCancel) {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn small history-cancel-btn";
      cancelBtn.textContent = "Cancel Order";
      cancelBtn.title = "Cancel this unpaid order";
      cancelBtn.addEventListener("click", async () => {
        if (cancelBtn.disabled) return;
        cancelBtn.disabled = true;
        cancelBtn.textContent = "Cancelling...";
        setMsg($("shopMsg"), "Cancelling order...", "");
        const provider = inv.provider === "paypal" ? "paypal" : "btcpay";
        const endpoint =
          provider === "paypal"
            ? `/api/paypal/order/${encodeURIComponent(inv.orderId)}/cancel`
            : `/api/btcpay/order/${encodeURIComponent(inv.orderId)}/cancel`;
        try {
          const res = await authFetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) {
            setMsg($("shopMsg"), data.error || "Could not cancel order", "error");
            cancelBtn.disabled = false;
            cancelBtn.textContent = "Cancel Order";
            return;
          }
          if (provider === "paypal") {
            finishedPaypalOrders.add(inv.orderId);
            if (trackedPaypalOrderId === inv.orderId) stopPaypalPolling();
          } else {
            finishedInvoiceOrders.add(inv.orderId);
            if (trackedInvoiceOrderId === inv.orderId) stopInvoicePolling();
          }
          setMsg(
            $("shopMsg"),
            data.message || "Order cancelled. No crystals were added.",
            "ok"
          );
          markInvoiceHistoryStale();
        } catch {
          setMsg($("shopMsg"), "Network error", "error");
          cancelBtn.disabled = false;
          cancelBtn.textContent = "Cancel Order";
        }
      });
      actions.appendChild(cancelBtn);
    }
    if (actions.children.length > 0) row.appendChild(actions);
    container.appendChild(row);
  }
}

async function loadClubhouseHistory(force = false) {
  if (!me) return;
  if (invoiceHistoryLoading) return;
  if (invoiceHistoryLoaded && !force) return;
  invoiceHistoryLoading = true;
  invoiceHistoryError = "";
  if (isAtClubhouse()) renderClubhouseHistory();
  try {
    const [btcRes, paypalRes] = await Promise.all([
      authFetch("/api/btcpay/invoices", { cache: "no-store" }),
      authFetch("/api/paypal/orders", { cache: "no-store" }),
    ]);
    const btcData = await btcRes.json().catch(() => ({}));
    const paypalData = await paypalRes.json().catch(() => ({}));
    const btcOk = btcRes.ok && btcData.ok;
    const paypalOk = paypalRes.ok && paypalData.ok;
    if (btcOk || paypalOk) {
      const btcInvoices = (
        btcOk && Array.isArray(btcData.invoices) ? btcData.invoices : []
      ).map((invoice) => ({ ...invoice, provider: "bitcoin" }));
      const paypalOrders =
        paypalOk && Array.isArray(paypalData.orders) ? paypalData.orders : [];
      invoiceHistory = [...btcInvoices, ...paypalOrders].sort(
        (a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)
      );
      invoiceHistoryLoaded = true;
    } else {
      invoiceHistoryError =
        btcData.error || paypalData.error || "Could not load transaction history";
    }
  } catch {
    invoiceHistoryError = "Network error loading transaction history";
  } finally {
    invoiceHistoryLoading = false;
    if (isAtClubhouse()) renderClubhouseHistory();
  }
}

function refreshClubhouseUI() {
  const board = $("clubhouseBulletinBoard");
  if (!isAtClubhouse()) {
    closeClubhousePostcardModal();
    clubhouseLoaded = false;
    invoiceHistoryLoaded = false;
    if (board) board.style.display = "none";
    return;
  }
  const crystals = Number(me?.crystals) || 0;
  if (board) board.style.display = crystals > 0 ? "" : "none";
  if (!invoiceHistoryLoaded && !invoiceHistoryLoading) void loadClubhouseHistory();
  renderClubhouseHistory();
  if (crystals <= 0) {
    closeClubhousePostcardModal();
    clubhouseState = null;
    const grid = $("clubhousePostGrid");
    if (grid) grid.innerHTML = "";
    const list = $("clubhouseBulletinList");
    if (list) list.innerHTML = "";
    return;
  }
  renderClubhousePostComposer();
  renderClubhouseBulletin();
  if (selectedClubhousePostId) renderClubhousePostcardModal();
}

// ---------- Art Gallery ----------
function gallerySlotCount() {
  return Math.max(1, Number(galleryConfig?.slots) || 99);
}

function galleryTimeLeft(expiresAt) {
  const ms = Math.max(0, Number(expiresAt) - gameNow());
  const day = 86_400_000;
  const hour = 3_600_000;
  const min = 60_000;
  if (ms >= day) {
    const d = Math.floor(ms / day);
    const h = Math.floor((ms % day) / hour);
    return `Grading ends in ${d}d ${h}h`;
  }
  if (ms >= hour) {
    const h = Math.floor(ms / hour);
    const m = Math.floor((ms % hour) / min);
    return `Grading ends in ${h}h ${m}m`;
  }
  return `Grading ends in ${Math.max(1, Math.ceil(ms / min))}m`;
}

function maybeBrowseGallery() {
  if (!isAtGallery()) {
    galleryLoaded = false;
    return;
  }
  if (galleryLoaded) return;
  galleryLoaded = true;
  socketEmitWithErrorTarget("galleryMsg", "gallery:browse");
}

function gallerySubmitCost() {
  const cost = galleryState?.submitCostCrystals ?? galleryConfig?.submitCostCrystals;
  const n = Number(cost);
  return Number.isFinite(n) && n >= 0 ? n : 5;
}

function submitPocketCardToGallery(slot) {
  if (!isAtGallery()) {
    setMsg($("galleryMsg"), "You must be at the Art Gallery to submit a postcard.", "error");
    return;
  }
  if (gallerySubmittingSlot != null) return;
  const card = pocketSlots?.[slot];
  if (!card || pocketItemKind(card) !== "postcard") {
    setMsg($("galleryMsg"), "That pocket slot is empty.", "error");
    renderGallerySubmitPanel();
    return;
  }
  if (normalizePostcardPaper(card.paper) === "biz") {
    setMsg($("galleryMsg"), "Biz postcards cannot be graded", "error");
    return;
  }
  const cost = gallerySubmitCost();
  if (!me || (me.crystals || 0) < cost) {
    setMsg($("galleryMsg"), `Not enough crystals (need ${cost})`, "error");
    return;
  }
  const active = Number(galleryState?.activeCount);
  if (Number.isFinite(active) && active >= gallerySlotCount()) {
    setMsg($("galleryMsg"), "The Art Gallery is full (99 pedestals) - try again after a postcard expires.", "error");
    return;
  }
  if (card.gradeRating != null) {
    pendingRegradeSlot = slot;
    const modal = $("regradeConfirmModal");
    if (modal) {
      modal.style.display = "flex";
      $("btnConfirmRegrade")?.focus();
      return;
    }
  }
  gallerySubmittingSlot = slot;
  setMsg($("galleryMsg"), `Submitting postcard for ${cost} {crystal}...`, "");
  renderGallerySubmitPanel();
  socketEmitWithErrorTarget("galleryMsg", "gallery:submit", { slot, deliveryChoice: galleryDeliveryChoice });
}

function closeRegradeConfirm() {
  pendingRegradeSlot = null;
  const modal = $("regradeConfirmModal");
  if (modal) modal.style.display = "none";
}

function confirmRegrade() {
  const slot = pendingRegradeSlot;
  pendingRegradeSlot = null;
  const modal = $("regradeConfirmModal");
  if (modal) modal.style.display = "none";
  if (slot == null || gallerySubmittingSlot != null) return;
  const card = pocketSlots?.[slot];
  if (!card || pocketItemKind(card) !== "postcard" || normalizePostcardPaper(card.paper) === "biz") return;
  const cost = gallerySubmitCost();
  gallerySubmittingSlot = slot;
  setMsg($("galleryMsg"), `Submitting postcard for ${cost} {crystal}...`, "");
  renderGallerySubmitPanel();
  socketEmitWithErrorTarget("galleryMsg", "gallery:submit", { slot, deliveryChoice: galleryDeliveryChoice });
}

function updateGalleryDeliveryChoiceUI() {
  document.querySelectorAll(".gallery-delivery-btn").forEach((btn) => {
    const selected = btn.dataset.galleryDelivery === galleryDeliveryChoice;
    btn.classList.toggle("primary", selected);
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-checked", selected ? "true" : "false");
  });
}

document.querySelectorAll(".gallery-delivery-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const choice = btn.dataset.galleryDelivery;
    if (choice !== "po_box" && choice !== "random_station") return;
    galleryDeliveryChoice = choice;
    updateGalleryDeliveryChoiceUI();
  });
});

function renderGallerySubmitPanel() {
  const panel = $("gallerySubmitPanel");
  const info = $("gallerySubmitInfo");
  const grid = $("gallerySubmitGrid");
  if (!panel || !info || !grid) return;
  if (!isAtGallery()) {
    info.textContent = "";
    grid.innerHTML = "";
    return;
  }
  const cost = gallerySubmitCost();
  const totalSlots = gallerySlotCount();
  const activeRaw = Number(galleryState?.activeCount);
  const active = Number.isFinite(activeRaw) ? activeRaw : null;
  const full = active != null && active >= totalSlots;
  const crystals = me?.crystals || 0;
  info.textContent = "";
  if (full) {
    setTextWithIcons(
      info,
      `The gallery is full (${active} / ${totalSlots} pedestals) - try again after a postcard expires.`
    );
  } else {
    setTextWithIcons(
      info,
      `Submit a pocketed postcard for ${cost} {crystal} - the crystals seed its rating and it stays on display for ${galleryGradingDays()} days of grading. You have ${crystals} {crystal}.`
    );
  }
  updateGalleryDeliveryChoiceUI();
  grid.innerHTML = "";
  const pocket = Array.isArray(pocketSlots) ? pocketSlots : [];
  let shown = 0;
  for (let slot = 0; slot < pocket.length; slot++) {
    const card = pocket[slot];
    if (!card || pocketItemKind(card) !== "postcard") continue;
    if (normalizePostcardPaper(card.paper) === "biz") continue;
    shown++;
    const item = document.createElement("div");
    item.className = "gallery-submit-slot";
    const head = document.createElement("div");
    head.className = "pedestal-head";
    const num = document.createElement("span");
    num.className = "pedestal-num";
    num.textContent = `Pocket slot ${slot + 1}`;
    head.appendChild(num);

    const imgWrap = makePostcardFlipElement(card, {
      altPrefix: "Postcard",
      wrapperClass: "gallery-submit-flip",
    });

    const artist = document.createElement("div");
    artist.className = "gallery-submit-artist";
    artist.textContent = `By ${card.fromName || "Unknown"}`;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small primary gallery-submit-btn";
    setTextWithIcons(btn, `Submit (${cost} {crystal})`);
    const pending = gallerySubmittingSlot != null;
    const canAfford = crystals >= cost;
    btn.disabled = pending || full || !canAfford;
    btn.title = pending
      ? "Submitting postcard..."
      : full
        ? "The Art Gallery is full"
        : !canAfford
          ? `Not enough crystals (need ${cost})`
          : `Submit this postcard to the Art Gallery for ${cost} crystals`;
    btn.addEventListener("click", () => submitPocketCardToGallery(slot));

    item.append(head, imgWrap, artist, btn);
    grid.appendChild(item);
  }
  if (shown === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small gallery-submit-empty";
    empty.textContent =
      "Your pocket is empty. Draw a postcard in the Editor tab and press Pocket Postcard, or pocket a delivered postcard from a station mailbox.";
    grid.appendChild(empty);
  }
}

function contributeToGallery(entryId, amount) {
  const setVoteMsg = (text, type = "") => {
    setMsg($("galleryMsg"), text, type);
    if (selectedGalleryEntryId === entryId && $("galleryPostcardMsg")) {
      setMsg($("galleryPostcardMsg"), text, type);
    }
  };
  if (!isAtGallery()) {
    setVoteMsg("You must be at the Art Gallery to contribute crystals.", "error");
    return;
  }
  const cost = Math.abs(Number(amount) || 0);
  if (!me || (me.crystals || 0) < cost) {
    setVoteMsg(`Not enough crystals (need ${cost})`, "error");
    return;
  }
  const verb = amount < 0 ? "Downvoting" : "Upvoting";
  setVoteMsg(`${verb} ${cost} {crystal}...`, "");
  socketEmitWithErrorTarget(selectedGalleryEntryId === entryId && $("galleryPostcardModal")?.style.display === "flex" ? "galleryPostcardMsg" : "galleryMsg", "gallery:contribute", { entryId, amount });
}

function galleryEntrySlot(entryId) {
  const slots = Array.isArray(galleryState?.slots) ? galleryState.slots : [];
  const slotIndex = slots.findIndex((entry) => entry && entry.id === entryId);
  if (slotIndex < 0) return null;
  return { entry: slots[slotIndex], slotIndex };
}

function closeGalleryPostcardModal() {
  selectedGalleryEntryId = null;
  setGalleryPostcardFlipped(false, false);
  const modal = $("galleryPostcardModal");
  if (modal) modal.style.display = "none";
  const msg = $("galleryPostcardMsg");
  if (msg) setMsg(msg, "", "");
  const actions = $("galleryPostcardVoteActions");
  if (actions) actions.innerHTML = "";
}

function setGalleryPostcardFlipped(flipped, animate = true) {
  galleryPostcardFlipped = !!flipped;
  const card = $("galleryPostcardCard");
  if (!card) return;
  const flipper = $("galleryPostcardFlipper");
  if (!animate && flipper) {
    flipper.classList.add("no-flip-transition");
    void flipper.offsetWidth;
  }
  card.classList.toggle("flipped", galleryPostcardFlipped);
  card.setAttribute("aria-pressed", galleryPostcardFlipped ? "true" : "false");
  if (!animate && flipper) {
    requestAnimationFrame(() => flipper.classList.remove("no-flip-transition"));
  }
}

function renderPostcardPostageFace(face, entry) {
  if (!face) return;
  const paper = normalizePostcardPaper(entry?.paper);
  face.dataset.paper = paper;
  applyPostcardPaperFaceBackground(face, paper, "postage");
  const flippable = face.closest(".gallery-postcard-clickable");
  if (flippable) flippable.dataset.paper = paper;
  face.innerHTML = "";
  const stampSlot = document.createElement("div");
  stampSlot.className = "pocket-card-stamp-slot";
  const stamps = Array.isArray(entry.stamps) ? entry.stamps : [];
  const cancels = normalizeCancelLayers(entry.cancels || entry.cancel);
  if (stamps.length > 0 || cancels.length > 0) {
    stampSlot.appendChild(buildStampStackElement(stamps, cancels, null));
  }
  const toText = document.createElement("div");
  toText.className = "pocket-card-to mail-card-to";
  toText.textContent = entry.toStationId != null ? mailDestinationName(entry.toStationId) : "";
  const fromText = document.createElement("div");
  fromText.className = "pocket-card-from mail-card-from";
  fromText.textContent = entry.fromName || "";
  face.append(stampSlot, toText, fromText);
  if (paper === "biz") {
    face.appendChild(makeBizPostageSlotsElement(entry.postageSlots));
  }
  if (entry?.mailorderError) {
    face.appendChild(makeMailorderErrorImprintElement(entry.mailorderError));
  }
}

function renderGalleryPostcardPostage(entry) {
  renderPostcardPostageFace($("galleryPostcardPostage"), entry);
}

function renderGalleryPostcardModal() {
  const modal = $("galleryPostcardModal");
  if (!modal) return;
  if (!selectedGalleryEntryId || !isAtGallery()) {
    closeGalleryPostcardModal();
    return;
  }
  const found = galleryEntrySlot(selectedGalleryEntryId);
  if (!found) {
    closeGalleryPostcardModal();
    return;
  }
  const { entry, slotIndex } = found;
  const title = $("galleryPostcardTitle");
  if (title) title.textContent = `Art Gallery · Slot ${slotIndex}`;
  const img = $("galleryPostcardImage");
  if (img) {
    if (img.getAttribute("src") !== entry.imageData) img.src = entry.imageData;
    img.alt = `Postcard by ${entry.fromName}`;
  }
  renderGalleryPostcardPostage(entry);
  const artist = $("galleryPostcardArtist");
  if (artist) artist.textContent = `By ${entry.fromName}`;
  const rating = $("galleryPostcardRating");
  if (rating) {
    const completion = entry.deliveryChoice === "po_box" ? "My PO Box" : "Random station";
    setTextWithIcons(
      rating,
      `Slot ${slotIndex} · Rating ${entry.rating} {crystal} · ${galleryTimeLeft(entry.expiresAt)} · On completion: ${completion}`
    );
  }
  const card = $("galleryPostcardCard");
  if (card) {
    card.classList.toggle("flipped", galleryPostcardFlipped);
    card.setAttribute("aria-pressed", galleryPostcardFlipped ? "true" : "false");
  }
  const actions = $("galleryPostcardVoteActions");
  if (actions) {
    actions.innerHTML = "";
    const crystals = me?.crystals || 0;
    const upvotes = document.createElement("div");
    upvotes.className = "gallery-boost-row gallery-upvote-row";
    for (const amount of [1, 5, 10]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn small gallery-boost-btn gallery-upvote-btn";
      setTextWithIcons(btn, `+${amount} {crystal}`);
      btn.title = `Upvote: spend ${amount} crystals to increase this postcard's rating`;
      btn.disabled = crystals < amount;
      btn.addEventListener("click", () => contributeToGallery(entry.id, amount));
      upvotes.appendChild(btn);
    }
    const downvotes = document.createElement("div");
    downvotes.className = "gallery-boost-row gallery-downvote-row";
    for (const amount of [1, 5, 10]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn small gallery-boost-btn gallery-downvote-btn";
      setTextWithIcons(btn, `-${amount} {crystal}`);
      btn.title = `Downvote: spend ${amount} crystals to lower this postcard's rating`;
      btn.disabled = crystals < amount;
      btn.addEventListener("click", () => contributeToGallery(entry.id, -amount));
      downvotes.appendChild(btn);
    }
    actions.append(upvotes, downvotes);
  }
  modal.style.display = "flex";
}

function openGalleryPostcardModal(entryId) {
  if (!isAtGallery()) return;
  if (!galleryEntrySlot(entryId)) return;
  selectedGalleryEntryId = entryId;
  const msg = $("galleryPostcardMsg");
  if (msg) setMsg(msg, "", "");
  setGalleryPostcardFlipped(false, false);
  renderGalleryPostcardModal();
  $("btnCloseGalleryPostcard")?.focus();
}

function renderGallerySlots() {
  const grid = $("gallerySlots");
  if (!grid) return;
  const totalSlots = gallerySlotCount();
  const slots = Array.isArray(galleryState?.slots) ? galleryState.slots : [];
  grid.innerHTML = "";
  for (let i = 0; i < totalSlots; i++) {
    const entry = slots[i] || null;
    const card = document.createElement("div");
    if (!entry) {
      card.className = "gallery-pedestal empty";
      const num = document.createElement("div");
      num.className = "pedestal-num";
      num.textContent = `Slot ${i}`;
      const empty = document.createElement("div");
      empty.className = "pedestal-empty";
      empty.textContent = "Empty pedestal";
      card.append(num, empty);
    } else {
      card.className = "gallery-pedestal occupied";
      card.dataset.entryId = entry.id;
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute(
        "aria-label",
        `Postcard by ${entry.fromName}, rating ${entry.rating} crystals. Open full-size postcard to flip and vote.`
      );
      card.title = "Click to view full-size postcard and vote";
      card.addEventListener("click", () => openGalleryPostcardModal(entry.id));
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openGalleryPostcardModal(entry.id);
        }
      });
      const head = document.createElement("div");
      head.className = "pedestal-head";
      const num = document.createElement("span");
      num.className = "pedestal-num";
      num.textContent = `Slot ${i}`;
      const rating = document.createElement("span");
      rating.className = "gallery-rating";
      setTextWithIcons(rating, `Rating ${entry.rating} {crystal}`);
      head.append(num, rating);

      const img = document.createElement("img");
      img.className = "gallery-postcard-img";
      img.src = entry.imageData;
      img.alt = `Postcard by ${entry.fromName}`;
      img.draggable = false;

      const artist = document.createElement("div");
      artist.className = "gallery-artist";
      artist.textContent = `By ${entry.fromName}`;

      const expiry = document.createElement("div");
      expiry.className = "gallery-expiry";
      expiry.textContent = galleryTimeLeft(entry.expiresAt);

      const voteHint = document.createElement("div");
      voteHint.className = "gallery-card-vote-hint";
      voteHint.textContent = "Click to view & vote";

      card.append(head, img, artist, expiry, voteHint);
    }
    grid.appendChild(card);
  }
}

function refreshGalleryUI() {
  const loc = $("galleryLocation");
  if (!loc) return;
  const info = $("galleryInfo");
  const grid = $("gallerySlots");
  const person = currentPerson();
  if (!galleryLoc) {
    loc.textContent = "Art Gallery location unavailable.";
    if (info) info.textContent = "";
    if (grid) grid.innerHTML = "";
    closeGalleryPostcardModal();
    return;
  }
  if (!isAtGallery()) {
    closeGalleryPostcardModal();
    galleryLoaded = false;
    galleryState = null;
    gallerySubmittingSlot = null;
    const where = person?.aboard
      ? `riding the train to ${escapeHtml(stationName(person.ridingTo))}`
      : `at ${escapeHtml(stationName(person?.stationId))}`;
    loc.innerHTML = `<b>You are ${where}.</b><br><span class="muted">Travel to the <b>${escapeHtml(galleryLoc.name || "Art Gallery")}</b> (YOU ARE HERE tab → destination) to browse the 99 display pedestals, submit postcards for grading, and vote with crystals to influence their rank.</span>`;
    if (info) info.textContent = "";
    if (grid) grid.innerHTML = "";
    renderGallerySubmitPanel();
    return;
  }
  const totalSlots = gallerySlotCount();
  const gradingDays = galleryGradingDays();
  loc.innerHTML = `<b>You are at the ${escapeHtml(galleryLoc.name || "Art Gallery")}.</b><br><span class="muted">The ${totalSlots} display pedestals are ranked by rating: the highest rated postcard is in slot 0, the next in slot 1, and so on. Submit a pocketed postcard for a ${gradingDays}-day grading, upvote artwork with +1/+5/+10 crystals, or downvote it with -1/-5/-10 crystals (same crystal cost) to influence the rankings. When grading ends the final count is imprinted on the postcard and it is sent to your PO Box or a random station, as chosen on submission.</span>`;
  if (!galleryState) {
    if (info) info.textContent = "Loading display pedestals...";
    renderGallerySubmitPanel();
    if (grid) grid.innerHTML = "";
    closeGalleryPostcardModal();
    return;
  }
  if (info) {
    const occupied = (galleryState.slots || []).filter(Boolean).length;
    const gradingDays = galleryGradingDays();
    info.textContent = `${occupied} / ${totalSlots} pedestals occupied · Each postcard is graded for ${gradingDays} days, then finalized and sent to your PO Box or a random station.`;
  }
  renderGallerySubmitPanel();
  renderGallerySlots();
  if (selectedGalleryEntryId) renderGalleryPostcardModal();
}

// ---------- ID Office ----------
// Row 0 in villagers.png is the unclothed base sprite, so only rows 1..10
// (the clothed colors) are selectable.
const ID_VOICE_IDS = [1, 2, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16];

function normalizeIdVoiceId(value) {
  const n = Number(value);
  return ID_VOICE_IDS.includes(n) ? n : ID_VOICE_IDS[0];
}

function villagerLaughSrc(voiceId) {
  return `/assets/sfx/laugh${normalizeIdVoiceId(voiceId)}.mp3`;
}

let villagerLaughPreviewAudio = null;

function stopVillagerLaughPreview() {
  if (!villagerLaughPreviewAudio) return;
  try {
    villagerLaughPreviewAudio.pause();
    villagerLaughPreviewAudio.currentTime = 0;
  } catch {}
  villagerLaughPreviewAudio = null;
}

function playVillagerLaugh(voiceId) {
  playUiSfx(villagerLaughSrc(voiceId), 0.9);
}

function previewVillagerLaugh(voiceId) {
  stopVillagerLaughPreview();
  const audio = new Audio(villagerLaughSrc(voiceId));
  audio.volume = 0.9;
  villagerLaughPreviewAudio = audio;
  const clear = () => {
    if (villagerLaughPreviewAudio === audio) villagerLaughPreviewAudio = null;
  };
  audio.addEventListener("ended", clear, { once: true });
  audio.addEventListener("error", clear, { once: true });
  const played = audio.play();
  if (played && typeof played.catch === "function") played.catch(clear);
}

function selectIdVoice(voiceId) {
  if (!isAtIdOffice() || !me) return;
  const id = normalizeIdVoiceId(voiceId);
  idVoiceDraft = id;
  previewVillagerLaugh(id);
  refreshIdOfficeUI();
  setMsg($("idOfficeMsg"), "Updating voice...", "");
  socketEmitWithErrorTarget("idOfficeMsg", "idoffice:set-voice", { voiceId: id });
}

const ID_VILLAGER_COLORS = [
  { name: "White", cssVar: "--p-white" },
  { name: "Light gray", cssVar: "--p-lt-gray" },
  { name: "Dark gray", cssVar: "--p-dk-gray" },
  { name: "Brown", cssVar: "--p-brown" },
  { name: "Lavender", cssVar: "--p-lavender" },
  { name: "Blue", cssVar: "--p-blue" },
  { name: "Green", cssVar: "--p-green" },
  { name: "Yellow", cssVar: "--p-yellow" },
  { name: "Orange", cssVar: "--p-orange" },
  { name: "Red", cssVar: "--p-red" },
];

function idAppearanceValues() {
  if (idAppearanceDraft) return idAppearanceDraft;
  return {
    col: Math.max(0, Math.min(7, Number(me?.col) || 0)),
    row: Math.max(1, Math.min(10, Number(me?.row) || 1)),
  };
}

function selectIdAppearance(col, row) {
  if (!isAtIdOffice() || !me) return;
  const c = Math.max(0, Math.min(7, Number(col) || 0));
  const r = Math.max(1, Math.min(10, Number(row) || 1));
  idAppearanceDraft = { col: c, row: r };
  refreshIdOfficeUI();
  setMsg($("idOfficeMsg"), "Updating appearance...", "");
  socketEmitWithErrorTarget("idOfficeMsg", "idoffice:set-appearance", { col: c, row: r });
}

function cycleIdCharacterType(delta) {
  if (!isAtIdOffice() || !me) return;
  const { col, row } = idAppearanceValues();
  const nextCol = (col + delta + 8) % 8;
  selectIdAppearance(nextCol, row);
}

function refreshPasskeyUI() {
  const status = $("passkeyStatus");
  const setup = $("btnPasskeySetup");
  const login = $("btnPasskeyLogin");
  if (status) {
    const active = authMode === "passkey";
    status.className = "passkey-status" + (active ? " ok" : "");
    status.textContent = active
      ? passkeyCount > 1
        ? `Passkey active (${passkeyCount} passkeys)`
        : "Passkey active"
      : "Passkey not set up";
  }
  if (setup) {
    setup.textContent = authMode === "passkey" ? "Add another passkey" : "Set up passkey";
    setup.className = authMode === "passkey" ? "btn" : "btn primary";
    setup.disabled = passkeyBusy;
  }
  if (login) {
    login.style.display = authMode === "passkey" ? "none" : "";
    login.disabled = passkeyBusy;
  }
}

function refreshIdOfficeUI() {
  const preview = $("idAppearancePreview");
  const current = $("idAppearanceCurrent");
  const picker = $("idColorPicker");
  const voicePicker = $("idVoicePicker");
  refreshPasskeyUI();
  if (!me) return;
  if (idVoiceDraft != null && normalizeIdVoiceId(me.voiceId) === idVoiceDraft) {
    idVoiceDraft = null;
  }
  const voice = idVoiceDraft != null ? idVoiceDraft : normalizeIdVoiceId(me.voiceId);
  if (voicePicker) {
    voicePicker.innerHTML = "";
    for (const voiceNumber of ID_VOICE_IDS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn small id-voice-btn" + (voiceNumber === voice ? " primary active" : "");
      btn.dataset.voiceId = String(voiceNumber);
      btn.textContent = String(voiceNumber);
      btn.title = `Play laugh${voiceNumber}.mp3 and set as your villager voice`;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", voiceNumber === voice ? "true" : "false");
      btn.setAttribute("aria-label", `Voice ${voiceNumber}: laugh${voiceNumber}.mp3`);
      btn.addEventListener("click", () => selectIdVoice(voiceNumber));
      voicePicker.appendChild(btn);
    }
  }
  if (!preview || !picker) return;
  if (
    idAppearanceDraft &&
    me.col === idAppearanceDraft.col &&
    me.row === idAppearanceDraft.row
  ) {
    idAppearanceDraft = null;
  }
  const { col, row } = idAppearanceValues();
  preview.style.backgroundPosition = `-${col * 64}px -${row * 64}px`;
  if (current) current.textContent = `Type ${col + 1} · Color ${row}`;
  picker.innerHTML = "";
  for (let r = 1; r <= ID_VILLAGER_COLORS.length; r++) {
    const color = ID_VILLAGER_COLORS[r - 1];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "id-color-swatch" + (r === row ? " active" : "");
    btn.dataset.colorIndex = String(r);
    btn.style.backgroundColor = `var(${color.cssVar})`;
    btn.title = color.name;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", r === row ? "true" : "false");
    btn.setAttribute("aria-label", `Color ${r}: ${color.name}`);
    btn.addEventListener("click", () => selectIdAppearance(col, r));
    picker.appendChild(btn);
  }
}

$("btnIdTypePrev")?.addEventListener("click", () => cycleIdCharacterType(-1));
$("btnIdTypeNext")?.addEventListener("click", () => cycleIdCharacterType(1));

function buildPublicKeyCreationOptions(options) {
  const publicKey = {
    ...options,
    challenge: base64UrlToBuffer(options.challenge),
    user: { ...options.user, id: base64UrlToBuffer(options.user.id) },
  };
  if (Array.isArray(options.excludeCredentials)) {
    publicKey.excludeCredentials = options.excludeCredentials.map((credential) => ({
      ...credential,
      id: base64UrlToBuffer(credential.id),
    }));
  }
  return publicKey;
}

function buildPublicKeyRequestOptions(options) {
  const publicKey = {
    ...options,
    challenge: base64UrlToBuffer(options.challenge),
  };
  if (Array.isArray(options.allowCredentials)) {
    publicKey.allowCredentials = options.allowCredentials.map((credential) => ({
      ...credential,
      id: base64UrlToBuffer(credential.id),
    }));
  }
  return publicKey;
}

function serializeRegistrationCredential(credential) {
  const response = {
    clientDataJSON: bufferToBase64Url(credential.response.clientDataJSON),
    attestationObject: bufferToBase64Url(credential.response.attestationObject),
  };
  if (typeof credential.response.getTransports === "function") {
    response.transports = credential.response.getTransports();
  }
  const out = {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    type: credential.type,
    response,
    clientExtensionResults:
      typeof credential.getClientExtensionResults === "function"
        ? credential.getClientExtensionResults()
        : {},
  };
  if (credential.authenticatorAttachment) {
    out.authenticatorAttachment = credential.authenticatorAttachment;
  }
  return out;
}

function serializeAuthenticationCredential(credential) {
  const response = {
    clientDataJSON: bufferToBase64Url(credential.response.clientDataJSON),
    authenticatorData: bufferToBase64Url(credential.response.authenticatorData),
    signature: bufferToBase64Url(credential.response.signature),
  };
  if (credential.response.userHandle) {
    response.userHandle = bufferToBase64Url(credential.response.userHandle);
  }
  const out = {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    type: credential.type,
    response,
    clientExtensionResults:
      typeof credential.getClientExtensionResults === "function"
        ? credential.getClientExtensionResults()
        : {},
  };
  if (credential.authenticatorAttachment) {
    out.authenticatorAttachment = credential.authenticatorAttachment;
  }
  return out;
}

async function setupPasskeyAtIdOffice() {
  if (!isAtIdOffice() || !me) {
    setMsg($("idOfficeMsg"), "You must be at the ID Office to set up a passkey", "error");
    return;
  }
  if (passkeyBusy) return;
  if (!window.PublicKeyCredential || !navigator.credentials) {
    setMsg($("passkeyMsg"), "Passkeys are not supported on this browser", "error");
    return;
  }
  passkeyBusy = true;
  refreshPasskeyUI();
  setMsg($("passkeyMsg"), "Creating passkey...", "");
  try {
    const optionsRes = await authFetch("/api/passkey/register/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const optionsData = await optionsRes.json().catch(() => ({}));
    if (!optionsRes.ok || !optionsData.ok) {
      throw new Error(optionsData.error || "Could not start passkey setup");
    }
    const credential = await navigator.credentials.create({
      publicKey: buildPublicKeyCreationOptions(optionsData.options),
    });
    if (!credential) throw new Error("Passkey setup cancelled");
    const verifyRes = await authFetch("/api/passkey/register/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        flowId: optionsData.flowId,
        response: serializeRegistrationCredential(credential),
      }),
    });
    const verifyData = await verifyRes.json().catch(() => ({}));
    if (!verifyRes.ok || !verifyData.ok) {
      throw new Error(verifyData.error || "Passkey setup failed");
    }
    const wasPasskey = authMode === "passkey";
    authMode = "passkey";
    passkeyCount = Math.max(1, Number(verifyData.passkeyCount) || (wasPasskey ? passkeyCount : 1));
    pendingPasskeyNotice = wasPasskey ? "Passkey added." : "Passkey set up. You are now signed in with a passkey.";
    setMsg($("passkeyMsg"), pendingPasskeyNotice, "ok");
    refreshPasskeyUI();
    sessionId = null;
    try {
      localStorage.removeItem("crystal-express-session");
    } catch {}
    switchToStoredSession();
  } catch (err) {
    const message =
      err && err.name === "NotAllowedError"
        ? "Passkey setup cancelled."
        : (err && err.message) || "Passkey setup failed";
    setMsg($("passkeyMsg"), message, "error");
  } finally {
    passkeyBusy = false;
    refreshPasskeyUI();
  }
}

async function signInWithPasskey() {
  if (!isAtIdOffice() || !me) {
    setMsg($("idOfficeMsg"), "You must be at the ID Office to sign in with a passkey", "error");
    return;
  }
  if (passkeyBusy) return;
  if (!window.PublicKeyCredential || !navigator.credentials) {
    setMsg($("passkeyMsg"), "Passkeys are not supported on this browser", "error");
    return;
  }
  passkeyBusy = true;
  refreshPasskeyUI();
  setMsg($("passkeyMsg"), "Waiting for passkey...", "");
  try {
    const optionsRes = await authFetch("/api/passkey/login/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const optionsData = await optionsRes.json().catch(() => ({}));
    if (!optionsRes.ok || !optionsData.ok) {
      throw new Error(optionsData.error || "Could not start passkey sign-in");
    }
    const credential = await navigator.credentials.get({
      publicKey: buildPublicKeyRequestOptions(optionsData.options),
    });
    if (!credential) throw new Error("Passkey sign-in cancelled");
    const verifyRes = await authFetch("/api/passkey/login/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        flowId: optionsData.flowId,
        response: serializeAuthenticationCredential(credential),
      }),
    });
    const verifyData = await verifyRes.json().catch(() => ({}));
    if (!verifyRes.ok || !verifyData.ok) {
      throw new Error(verifyData.error || "Passkey sign-in failed");
    }
    pendingPasskeyNotice = "Signed in with passkey.";
    sessionId = null;
    try {
      localStorage.removeItem("crystal-express-session");
    } catch {}
    switchToStoredSession();
  } catch (err) {
    const message =
      err && err.name === "NotAllowedError"
        ? "Passkey sign-in cancelled."
        : (err && err.message) || "Passkey sign-in failed";
    setMsg($("passkeyMsg"), message, "error");
  } finally {
    passkeyBusy = false;
    refreshPasskeyUI();
  }
}

$("btnPasskeySetup")?.addEventListener("click", setupPasskeyAtIdOffice);
$("btnPasskeyLogin")?.addEventListener("click", signInWithPasskey);

function openEraseGradeModal() {
  const slot = currentGradeEditSlot();
  if (slot == null) return;
  pendingGradeEditSlot = slot;
  const modal = $("eraseGradeModal");
  if (modal) {
    modal.style.display = "flex";
    $("btnConfirmEraseGrade")?.focus();
  }
}

function currentGradeEditSlot() {
  const slot = Number(reusedPocketCard?.slot);
  if (Number.isInteger(slot) && slot >= 0 && slot < pocketCapacity()) return slot;
  return null;
}

function closeEraseGradeModal() {
  pendingGradeEditSlot = null;
  const modal = $("eraseGradeModal");
  if (modal) modal.style.display = "none";
}

function confirmEraseGradeEdit() {
  const slot = pendingGradeEditSlot;
  closeEraseGradeModal();
  if (slot == null) return;
  socketEmitWithErrorTarget("pocketMsg", "pocket:edit", { slot, eraseGrade: true });
}

$("btnConfirmEraseGrade")?.addEventListener("click", confirmEraseGradeEdit);
$("btnCancelEraseGrade")?.addEventListener("click", closeEraseGradeModal);
$("eraseGradeModal")?.addEventListener("click", (e) => {
  if (e.target === $("eraseGradeModal")) closeEraseGradeModal();
});

function openIdRenameWarning(name) {
  pendingIdName = name;
  const modal = $("idRenameWarnModal");
  if (modal) {
    modal.style.display = "flex";
    $("btnConfirmIdRename")?.focus();
  }
}

function closeIdRenameWarning() {
  pendingIdName = null;
  const modal = $("idRenameWarnModal");
  if (modal) modal.style.display = "none";
}

function confirmIdRename() {
  const name = pendingIdName;
  closeIdRenameWarning();
  if (!name) return;
  if (!isAtIdOffice()) {
    setMsg($("idOfficeMsg"), "You must be at the ID Office to change your name", "error");
    return;
  }
  setMsg($("idOfficeMsg"), "Changing name...", "");
  socketEmitWithErrorTarget("idOfficeMsg", "idoffice:rename", { name });
}

// ---------- Post Office: sell postage designs ----------
function renderPostOfficeSellPanel() {
  const grid = $("postOfficeSellGrid");
  if (!grid) return;
  grid.innerHTML = "";
  if (!isAtPostOffice()) return;
  const pocket = Array.isArray(pocketSlots) ? pocketSlots : [];
  let shown = 0;
  for (let slot = 0; slot < pocket.length; slot++) {
    const card = pocket[slot];
    if (!card || pocketItemKind(card) !== "postcard") continue;
    shown++;
    const item = document.createElement("div");
    item.className = "po-sell-slot";
    const imgWrap = makePostcardFlipElement(card, {
      altPrefix: "Postcard",
      wrapperClass: "po-sell-card-wrap",
    });
    const artist = document.createElement("div");
    artist.className = "po-sell-artist";
    artist.textContent = `By ${card.fromName || "Unknown"}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small primary po-sell-btn";
    btn.textContent = "Sell Design";
    btn.title = "Offer this postcard design to the Post Office";
    btn.addEventListener("click", () => {
      if (!isAtPostOffice()) return;
      if (pocketItemKind(pocketSlots?.[slot]) !== "postcard") return;
      designSaleOfferPending = true;
      setMsg($("postOfficeSellMsg"), "Offering design to the Post Office...", "");
      socketEmitWithErrorTarget("postOfficeSellMsg", "postoffice:offer-design", { slot });
    });
    item.append(imgWrap, artist, btn);
    grid.appendChild(item);
  }
  if (shown === 0) {
    const empty = document.createElement("div");
    empty.className = "po-sell-empty muted small";
    empty.textContent = "Your pocket is empty.";
    grid.appendChild(empty);
  }
}

const DESIGN_SRC_W = 296;
const DESIGN_SRC_H = 206;
const DESIGN_CROP_MIN = 40;
const DESIGN_SALE_PHASES = Object.freeze({
  CUT: "cut",
  PASTE: "paste",
  HANDSHAKE: "handshake",
});

function designCropClamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function renderDesignCropBox() {
  const box = $("designCropBox");
  if (!box || !designCrop) return;
  box.style.left = `${(designCrop.x / DESIGN_SRC_W) * 100}%`;
  box.style.top = `${(designCrop.y / DESIGN_SRC_H) * 100}%`;
  box.style.width = `${(designCrop.size / DESIGN_SRC_W) * 100}%`;
  box.style.height = `${(designCrop.size / DESIGN_SRC_H) * 100}%`;
}

function drawDesignCropPreview() {
  const src = $("designCropSource");
  const canvas = $("designCropPreview");
  if (!src || !canvas || !designCrop) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!src.naturalWidth || !src.naturalHeight) return;
  const sx = (designCrop.x / DESIGN_SRC_W) * src.naturalWidth;
  const sy = (designCrop.y / DESIGN_SRC_H) * src.naturalHeight;
  const sw = (designCrop.size / DESIGN_SRC_W) * src.naturalWidth;
  const sh = (designCrop.size / DESIGN_SRC_H) * src.naturalHeight;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
}

function buildDesignCropArt() {
  const src = $("designCropSource");
  if (!src || !designCrop || !src.naturalWidth || !src.naturalHeight) return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const sx = (designCrop.x / DESIGN_SRC_W) * src.naturalWidth;
  const sy = (designCrop.y / DESIGN_SRC_H) * src.naturalHeight;
  const sw = (designCrop.size / DESIGN_SRC_W) * src.naturalWidth;
  const sh = (designCrop.size / DESIGN_SRC_H) * src.naturalHeight;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, 64, 64);
  return canvas.toDataURL("image/png");
}

function openDesignCropModal(offer) {
  if (!offer) return;
  pendingDesignOffer = offer;
  const modal = $("designCropModal");
  const src = $("designCropSource");
  if (!modal || !src) return;
  const size = 150;
  designCrop = {
    x: Math.round((DESIGN_SRC_W - size) / 2),
    y: Math.round((DESIGN_SRC_H - size) / 2),
    size,
  };
  src.onload = () => {
    renderDesignCropBox();
    drawDesignCropPreview();
  };
  src.src = offer.imageData;
  renderDesignCropBox();
  if (src.complete && src.naturalWidth) drawDesignCropPreview();
  modal.style.display = "flex";
}

function closeDesignCropModal() {
  const modal = $("designCropModal");
  if (modal) modal.style.display = "none";
  pendingDesignOffer = null;
  designCrop = null;
  designCropDrag = null;
  if ($("postOfficeSellMsg")) setMsg($("postOfficeSellMsg"), "", "");
  window.removeEventListener("pointermove", onDesignCropPointerMove);
  window.removeEventListener("pointerup", endDesignCropDrag);
}

function onDesignCropPointerMove(e) {
  if (!designCrop || !designCropDrag) return;
  const dx = (e.clientX - designCropDrag.startClientX) * designCropDrag.scale;
  const dy = (e.clientY - designCropDrag.startClientY) * designCropDrag.scale;
  if (designCropDrag.mode === "resize") {
    const maxSize = Math.min(
      DESIGN_SRC_W - designCropDrag.startX,
      DESIGN_SRC_H - designCropDrag.startY
    );
    const delta = (dx + dy) / 2;
    designCrop.size = designCropClamp(
      Math.round(designCropDrag.startSize + delta),
      DESIGN_CROP_MIN,
      Math.max(DESIGN_CROP_MIN, maxSize)
    );
  } else {
    const maxX = DESIGN_SRC_W - designCrop.size;
    const maxY = DESIGN_SRC_H - designCrop.size;
    designCrop.x = designCropClamp(Math.round(designCropDrag.startX + dx), 0, maxX);
    designCrop.y = designCropClamp(Math.round(designCropDrag.startY + dy), 0, maxY);
  }
  renderDesignCropBox();
  drawDesignCropPreview();
}

function endDesignCropDrag() {
  designCropDrag = null;
  window.removeEventListener("pointermove", onDesignCropPointerMove);
  window.removeEventListener("pointerup", endDesignCropDrag);
}

function startDesignCropDrag(e, mode) {
  if (!designCrop) return;
  e.preventDefault();
  e.stopPropagation();
  const stage = $("designCropStage");
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  const scale = rect.width > 0 ? DESIGN_SRC_W / rect.width : 1;
  designCropDrag = {
    mode,
    startClientX: e.clientX,
    startClientY: e.clientY,
    startX: designCrop.x,
    startY: designCrop.y,
    startSize: designCrop.size,
    scale,
  };
  window.addEventListener("pointermove", onDesignCropPointerMove);
  window.addEventListener("pointerup", endDesignCropDrag);
}

function confirmDesignCrop() {
  const offer = pendingDesignOffer;
  const artData = buildDesignCropArt();
  if (!offer || !artData || !designCrop) return;
  const crop = { ...designCrop };
  closeDesignCropModal();
  playDesignCutSequence(offer, crop, artData);
}

function resolvePendingDesignSale(result) {
  if (!pendingSaleResolver) return;
  const resolve = pendingSaleResolver;
  pendingSaleResolver = null;
  resolve(result);
}

function requestSellDesign(offer, artData) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (pendingSaleResolver === finish) pendingSaleResolver = null;
      resolve(result);
    };
    pendingSaleResolver = finish;
    socketEmitWithErrorTarget("postOfficeSellMsg", "postoffice:sell-design", {
      slot: offer.slot,
      letterId: offer.letterId,
      artData,
    });
    setTimeout(() => finish({ error: "The Post Office did not respond." }), 8000);
  });
}

async function playDesignCutSequence(offer, crop, artData, overrideResult = null) {
  const overlay = $("designCutOverlay");
  const keep = $("cutKeep");
  const scissors = $("cutScissors");
  const wrap = document.querySelector(".cut-stamp-wrap");
  const artSlot = $("cutStampArtSlot");
  const msg = $("designCutMsg");
  const doneBtn = $("btnCloseCut");
  if (!overlay || !keep || !scissors || !wrap || !artSlot || !msg || !doneBtn) return;
  const trims = {
    top: $("cutTrimTop"),
    right: $("cutTrimRight"),
    bottom: $("cutTrimBottom"),
    left: $("cutTrimLeft"),
  };
  const pieces = [keep, trims.top, trims.right, trims.bottom, trims.left].filter(Boolean);
  const cardStage = $("cutCardStage");
  const stampDestination = document.querySelector(".cut-stamp-destination");
  overlay.dataset.phase = DESIGN_SALE_PHASES.CUT;
  if (cardStage) cardStage.style.display = "block";
  if (stampDestination) stampDestination.style.display = "none";
  resetDesignCutKeep();
  for (const el of pieces) {
    el.src = offer.imageData;
    el.style.display = "none";
    el.style.clipPath = "";
    el.style.transform = "";
    el.style.opacity = "1";
  }
  // Keep the whole postcard visible while the scissors trace the crop.
  keep.style.display = "block";
  wrap.classList.remove("visible");
  msg.textContent = "Cutting postage design...";
  msg.className = "design-cut-msg";
  doneBtn.style.display = "none";
  overlay.style.display = "flex";

  const leftPct = (crop.x / DESIGN_SRC_W) * 100;
  const rightPct = ((DESIGN_SRC_W - crop.x - crop.size) / DESIGN_SRC_W) * 100;
  const topPct = (crop.y / DESIGN_SRC_H) * 100;
  const bottomPct = ((DESIGN_SRC_H - crop.y - crop.size) / DESIGN_SRC_H) * 100;
  const x2Pct = 100 - rightPct;
  const y2Pct = 100 - bottomPct;
  const keepClip = `inset(${topPct}% ${rightPct}% ${bottomPct}% ${leftPct}%)`;
  if (trims.top) trims.top.style.clipPath = `inset(0 0 ${100 - topPct}% 0)`;
  if (trims.bottom) trims.bottom.style.clipPath = `inset(${y2Pct}% 0 0 0)`;
  if (trims.left) trims.left.style.clipPath = `inset(${topPct}% ${100 - leftPct}% ${bottomPct}% 0)`;
  if (trims.right) trims.right.style.clipPath = `inset(${topPct}% 0 ${bottomPct}% ${x2Pct}%)`;

  const scissorCorners = [
    { x: leftPct, y: topPct, rot: 0 },
    { x: x2Pct, y: topPct, rot: 90 },
    { x: x2Pct, y: y2Pct, rot: 180 },
    { x: leftPct, y: y2Pct, rot: 270 },
  ];
  scissors.style.left = `${leftPct}%`;
  scissors.style.top = `${topPct}%`;
  scissors.style.transform = "rotate(0deg)";
  scissors.style.backgroundPosition = "0% 0%";
  scissors.style.display = "block";
  playUiSfx("/assets/sfx/scissors-5.mp3", 0.9);
  await new Promise((resolve) => {
    const duration = 1452;
    const started = performance.now();
    let lastFrame = -1;
    const tick = () => {
      const now = performance.now();
      const t = Math.max(0, Math.min(1, (now - started) / duration));
      const phase = Math.max(0, Math.min(3, Math.floor(t * 4)));
      const local = t * 4 - phase;
      const from = scissorCorners[phase];
      const to = scissorCorners[(phase + 1) % 4];
      scissors.style.left = `${from.x + (to.x - from.x) * local}%`;
      scissors.style.top = `${from.y + (to.y - from.y) * local}%`;
      // Keep the blades facing the travel direction; snap 90deg at corners.
      scissors.style.transform = `rotate(${from.rot}deg)`;
      const frame = Math.floor((now - started) / 110) % 2;
      if (frame !== lastFrame) {
        lastFrame = frame;
        scissors.style.backgroundPosition = frame === 0 ? "0% 0%" : "100% 0%";
      }
      if (t < 1) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });

  // The cut is complete: the masked crop stays as one element while the four
  // surrounding trimmings split off and fall away.
  keep.style.clipPath = keepClip;
  for (const el of Object.values(trims)) if (el) el.style.display = "block";

  const trimSpecs = [
    [trims.top, { transform: "translateY(72px) rotate(-7deg)", opacity: 0 }],
    [trims.right, { transform: "translate(54px, 50px) rotate(8deg)", opacity: 0 }],
    [trims.bottom, { transform: "translateY(78px) rotate(6deg)", opacity: 0 }],
    [trims.left, { transform: "translate(-54px, 50px) rotate(-8deg)", opacity: 0 }],
  ];
  const trimsFall = Promise.all(
    trimSpecs.map(([el, end]) => {
      if (!el) return Promise.resolve();
      return el
        .animate(
          [
            { transform: "translate(0, 0) rotate(0deg)", opacity: 1 },
            end,
          ],
          { duration: 580, easing: "ease-in", fill: "forwards" }
        )
        .finished.catch(() => {});
    })
  ).then(() => {
    for (const el of Object.values(trims)) if (el) el.style.display = "none";
    scissors.style.display = "none";
  });

  const cardRect = $("cutCardStage").getBoundingClientRect();
  const cropLeft = cardRect.left + (crop.x / DESIGN_SRC_W) * cardRect.width;
  const cropTop = cardRect.top + (crop.y / DESIGN_SRC_H) * cardRect.height;
  const cropW = (crop.size / DESIGN_SRC_W) * cardRect.width;
  const cropH = (crop.size / DESIGN_SRC_H) * cardRect.height;

  // Phase 2 (paste) begins while the trimmings are still falling. The same
  // masked cutout stays visible and eases directly onto the centered backing.
  overlay.dataset.phase = DESIGN_SALE_PHASES.PASTE;
  if (stampDestination) stampDestination.style.display = "flex";
  wrap.classList.add("visible");
  const target = artSlot.getBoundingClientRect();
  const dx = target.left - cropLeft;
  const dy = target.top - cropTop;
  const sx = target.width / cropW;
  const sy = target.height / cropH;
  keep.style.transformOrigin = `${leftPct}% ${topPct}%`;
  const flightAnim = keep.animate(
    [
      { transform: "translate(0px, 0px) scale(1, 1)" },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
    ],
    { duration: 769, easing: "cubic-bezier(0.6, 0.04, 0.98, 0.335)", fill: "forwards" }
  );
  const splat = flightAnim.finished
    .then(() => playUiSfx("/assets/sfx/cartoon-splat.mp3", 0.9))
    .catch(() => {});
  await Promise.all([trimsFall, flightAnim.finished.catch(() => {}), splat]);

  // Re-home the same cutout into the art slot atop the stamp backing, without
  // swapping or redrawing the artwork.
  keep.classList.add("cut-keep-affixed");
  keep.style.transform = "none";
  keep.style.transformOrigin = "";
  keep.style.left = `${-(crop.x / crop.size) * 100}%`;
  keep.style.top = `${-(crop.y / crop.size) * 100}%`;
  keep.style.width = `${(DESIGN_SRC_W / crop.size) * 100}%`;
  keep.style.height = `${(DESIGN_SRC_H / crop.size) * 100}%`;
  keep.style.clipPath = keepClip;
  keep.style.opacity = "1";
  artSlot.appendChild(keep);
  flightAnim.cancel();
  if (cardStage) cardStage.style.display = "none";

  // Hold the finished paste frame for one second before the handshake.
  await delay(1000);

  msg.textContent = "Sending design to the Post Office...";
  const result = overrideResult || (await requestSellDesign(offer, artData));
  closeDesignCutOverlay();
  // Phase 3 (handshake): the Design Accepted modal plays the handshake,
  // stamp starburst, and RP paper burst.
  if (result?.error) {
    openDesignSaleResultModal({ accepted: false, message: result.error });
  } else if (result?.stamp) {
    const payout = Number(result.payout) > 0 ? ` · +${result.payout} crystals` : "";
    const text = `${result.stamp.name} (${result.rarityName}) is now in circulation${payout}.`;
    if ($("postOfficeSellMsg")) {
      setMsg($("postOfficeSellMsg"), `${result.stamp.name} entered circulation!`, "ok");
    }
    if ($("postageMsg")) {
      setMsg($("postageMsg"), `${result.stamp.name} entered circulation!`, "ok");
    }
    openDesignSaleResultModal({ accepted: true, message: text, stamp: result.stamp });
  } else {
    openDesignSaleResultModal({ accepted: false, message: "Design sent to the Post Office." });
  }
}

function resetDesignCutKeep() {
  const keep = $("cutKeep");
  const cardStage = $("cutCardStage");
  if (!keep) return;
  keep.classList.remove("cut-keep-affixed");
  keep.removeAttribute("style");
  if (cardStage && keep.parentElement !== cardStage) {
    cardStage.insertBefore(keep, cardStage.firstChild);
  }
}

function closeDesignCutOverlay() {
  const overlay = $("designCutOverlay");
  if (overlay) {
    overlay.style.display = "none";
    delete overlay.dataset.phase;
  }
  resetDesignCutKeep();
  const scissors = $("cutScissors");
  if (scissors) scissors.style.display = "none";
}

const HYDRAULIC_PRESS_SFX = "/assets/sfx/hydraulic-press.mp3";
let hydraulicPressSfxQueue = 0;
let hydraulicPressSfxPlaying = false;

function playNextHydraulicPressSfx(volume = 0.9) {
  if (hydraulicPressSfxPlaying || hydraulicPressSfxQueue <= 0) return;
  hydraulicPressSfxPlaying = true;
  hydraulicPressSfxQueue -= 1;
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    hydraulicPressSfxPlaying = false;
    playNextHydraulicPressSfx(volume);
  };
  try {
    const audio = new Audio(HYDRAULIC_PRESS_SFX);
    audio.volume = volume;
    audio.addEventListener("ended", done, { once: true });
    audio.addEventListener("error", done, { once: true });
    const played = audio.play();
    if (played && typeof played.catch === "function") played.catch(done);
  } catch {
    done();
  }
}

function queueHydraulicPressSfx(volume = 0.9) {
  hydraulicPressSfxQueue += 1;
  playNextHydraulicPressSfx(volume);
}

const XEROX_SFX = "/assets/sfx/xerox.mp3";
let xeroxSfxBytesPromise = null;
let xeroxAudioCtx = null;
let xeroxAudioBuffer = null;
let xeroxAudioDecoding = null;
let xeroxAudioFailed = false;
let xeroxNextStartTime = 0;
let xeroxPendingPlays = 0;
let xeroxPendingVolume = 0.9;
let xeroxFallbackQueue = 0;
let xeroxFallbackPlaying = false;
let xeroxFallbackAudio = null;
const xeroxActiveSources = new Set();

function preloadXeroxSfx() {
  if (!xeroxSfxBytesPromise) {
    xeroxSfxBytesPromise = fetch(XEROX_SFX)
      .then((resp) => (resp.ok ? resp.arrayBuffer() : null))
      .catch(() => null);
  }
  return xeroxSfxBytesPromise;
}

function playXeroxFallbackNext(volume = 0.9) {
  if (xeroxFallbackPlaying || xeroxFallbackQueue <= 0) return;
  xeroxFallbackPlaying = true;
  xeroxFallbackQueue -= 1;
  let finished = false;
  let audio = null;
  const done = () => {
    if (finished || xeroxFallbackAudio !== audio) return;
    finished = true;
    xeroxFallbackAudio = null;
    xeroxFallbackPlaying = false;
    playXeroxFallbackNext(volume);
  };
  try {
    audio = new Audio(XEROX_SFX);
    xeroxFallbackAudio = audio;
    audio.volume = volume;
    audio.addEventListener("ended", done, { once: true });
    audio.addEventListener("error", done, { once: true });
    const played = audio.play();
    if (played && typeof played.catch === "function") played.catch(done);
  } catch {
    done();
  }
}

function useXeroxFallback() {
  if (xeroxAudioFailed) return;
  xeroxAudioFailed = true;
  const pending = xeroxPendingPlays;
  xeroxPendingPlays = 0;
  for (let i = 0; i < pending; i++) {
    xeroxFallbackQueue += 1;
    playXeroxFallbackNext(xeroxPendingVolume);
  }
}

function unlockXeroxSfx() {
  if (xeroxAudioFailed) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    useXeroxFallback();
    return;
  }
  try {
    if (!xeroxAudioCtx) xeroxAudioCtx = new AudioCtx();
  } catch {
    useXeroxFallback();
    return;
  }
  if (xeroxAudioCtx.state === "suspended") {
    xeroxAudioCtx.resume().catch(() => {});
  }
  if (xeroxAudioBuffer || xeroxAudioDecoding) return;
  xeroxAudioDecoding = preloadXeroxSfx()
    .then((bytes) => {
      if (!bytes || !xeroxAudioCtx) return null;
      return new Promise((resolve, reject) => {
        xeroxAudioCtx.decodeAudioData(bytes.slice(0), resolve, reject);
      });
    })
    .then((buffer) => {
      xeroxAudioBuffer = buffer || null;
      xeroxAudioDecoding = null;
      if (!xeroxAudioBuffer) {
        useXeroxFallback();
        return;
      }
      flushXeroxPendingPlays();
    })
    .catch(() => {
      xeroxAudioDecoding = null;
      useXeroxFallback();
    });
}

function scheduleXeroxBufferPlay(startTime, volume) {
  if (!xeroxAudioCtx || !xeroxAudioBuffer) return;
  const source = xeroxAudioCtx.createBufferSource();
  source.buffer = xeroxAudioBuffer;
  const gain = xeroxAudioCtx.createGain();
  gain.gain.value = volume;
  source.connect(gain);
  gain.connect(xeroxAudioCtx.destination);
  xeroxActiveSources.add(source);
  source.onended = () => {
    xeroxActiveSources.delete(source);
    try {
      source.disconnect();
      gain.disconnect();
    } catch {}
  };
  source.start(startTime);
}

function flushXeroxPendingPlays() {
  if (!xeroxAudioCtx || !xeroxAudioBuffer || xeroxPendingPlays <= 0) return;
  const ctx = xeroxAudioCtx;
  const play = () => {
    if (!xeroxAudioCtx || !xeroxAudioBuffer || xeroxPendingPlays <= 0) return;
    const count = xeroxPendingPlays;
    const volume = xeroxPendingVolume;
    xeroxPendingPlays = 0;
    let start = Math.max(xeroxNextStartTime, xeroxAudioCtx.currentTime);
    for (let i = 0; i < count; i++) {
      scheduleXeroxBufferPlay(start, volume);
      start += xeroxAudioBuffer.duration;
    }
    xeroxNextStartTime = start;
  };
  if (ctx.state === "suspended") {
    ctx.resume().then(play).catch(() => useXeroxFallback());
  } else {
    play();
  }
}

function stopXeroxSfx() {
  xeroxPendingPlays = 0;
  xeroxNextStartTime = 0;
  for (const source of Array.from(xeroxActiveSources)) {
    xeroxActiveSources.delete(source);
    try {
      source.stop();
    } catch {}
    try {
      source.disconnect();
    } catch {}
  }
  xeroxFallbackQueue = 0;
  xeroxFallbackPlaying = false;
  if (xeroxFallbackAudio) {
    const audio = xeroxFallbackAudio;
    xeroxFallbackAudio = null;
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {}
  }
}

function queueXeroxSfx(volume = 0.9) {
  if (xeroxAudioFailed) {
    xeroxFallbackQueue += 1;
    playXeroxFallbackNext(volume);
    return;
  }
  xeroxPendingVolume = volume;
  xeroxPendingPlays += 1;
  unlockXeroxSfx();
  if (xeroxAudioBuffer) flushXeroxPendingPlays();
}

preloadXeroxSfx();

function playUiSfx(src, volume = 0.8) {
  try {
    const audio = new Audio(src);
    audio.volume = volume;
    const played = audio.play();
    if (played && typeof played.catch === "function") played.catch(() => {});
  } catch {}
}

const BUY_ITEM_SFX = "/assets/sfx/buy-or-sell-item-2.mp3";
const TRASH_SFX_SOURCES = ["/assets/sfx/trash1.mp3", "/assets/sfx/trash2.mp3"];
function playTrashSfx() {
  const src = TRASH_SFX_SOURCES[Math.random() < 0.5 ? 0 : 1];
  playUiSfx(src, 0.9);
}

function preloadMailboxCloseSfx() {
  if (!mailboxCloseAudioBytesPromise) {
    mailboxCloseAudioBytesPromise = fetch(MAILBOX_CLOSE_SFX_SRC)
      .then((resp) => (resp.ok ? resp.arrayBuffer() : null))
      .catch(() => null);
  }
  return mailboxCloseAudioBytesPromise;
}

function unlockMailboxCloseSfx() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!mailboxCloseAudioCtx) mailboxCloseAudioCtx = new AudioCtx();
    if (mailboxCloseAudioCtx.state === "suspended") {
      mailboxCloseAudioCtx.resume().catch(() => {});
    }
    if (mailboxCloseAudioBuffer || mailboxCloseAudioDecoding) return;
    mailboxCloseAudioDecoding = preloadMailboxCloseSfx()
      .then((bytes) => {
        if (!bytes || !mailboxCloseAudioCtx) return null;
        return new Promise((resolve, reject) => {
          mailboxCloseAudioCtx.decodeAudioData(bytes.slice(0), resolve, reject);
        });
      })
      .then((buffer) => {
        mailboxCloseAudioBuffer = buffer || null;
      })
      .catch(() => {})
      .finally(() => {
        mailboxCloseAudioDecoding = null;
      });
  } catch {}
}

function playMailboxCloseSfx() {
  const playBuffer = () => {
    try {
      if (!mailboxCloseAudioCtx || !mailboxCloseAudioBuffer) return false;
      const source = mailboxCloseAudioCtx.createBufferSource();
      source.buffer = mailboxCloseAudioBuffer;
      const gain = mailboxCloseAudioCtx.createGain();
      gain.gain.value = MAILBOX_CLOSE_SFX_GAIN;
      source.connect(gain);
      gain.connect(mailboxCloseAudioCtx.destination);
      source.start(0);
      return true;
    } catch {
      return false;
    }
  };
  if (mailboxCloseAudioCtx && mailboxCloseAudioBuffer) {
    if (mailboxCloseAudioCtx.state === "suspended") {
      mailboxCloseAudioCtx.resume().then(playBuffer).catch(() => {});
      return;
    }
    if (playBuffer()) return;
  }
  playUiSfx(MAILBOX_CLOSE_SFX_SRC, 1);
}

preloadMailboxCloseSfx();

function stopDesignSaleStampBurst() {
  if (designSaleStampBurstRaf) {
    cancelAnimationFrame(designSaleStampBurstRaf);
    designSaleStampBurstRaf = 0;
  }
}

function playDesignSaleStampBurst(token) {
  const burst = $("designSaleStampBurst");
  if (!burst) return;
  preloadPackBurstFrames();
  burst.style.display = "block";
  const started = performance.now();
  const animate = () => {
    if (
      token !== designSaleResultAnimToken ||
      $("designSaleResultModal")?.style.display !== "flex"
    ) {
      burst.style.display = "none";
      designSaleStampBurstRaf = 0;
      return;
    }
    const cycle = (performance.now() - started) % PACK_BURST_DURATION_MS;
    const frame = Math.min(
      PACK_BURST_FRAME_COUNT - 1,
      Math.floor((cycle / PACK_BURST_DURATION_MS) * PACK_BURST_FRAME_COUNT)
    );
    burst.src = packBurstFrameSrc(frame);
    designSaleStampBurstRaf = requestAnimationFrame(animate);
  };
  animate();
}

function cancelDesignSaleAnimations() {
  designSaleResultAnimToken += 1;
  stopDesignSaleStampBurst();
  for (const anim of designSaleResultAnims) {
    try { anim.cancel(); } catch {}
  }
  designSaleResultAnims = [];
}

function closeDesignSaleResultModal() {
  cancelDesignSaleAnimations();
  const modal = $("designSaleResultModal");
  if (modal) {
    modal.style.display = "none";
    delete modal.dataset.phase;
  }
  const handshake = $("designSaleHandshake");
  if (handshake) handshake.style.display = "none";
  const declineWave = $("designSaleDeclineWave");
  if (declineWave) declineWave.style.display = "none";
  const waveHand = $("declineWaveHand");
  if (waveHand) waveHand.style.transform = "";
  const papers = $("handshakePapers");
  if (papers) papers.innerHTML = "";
  const hands = $("handshakeHands");
  if (hands) hands.style.transform = "";
  for (const id of ["handshakeBack", "handshakeFront"]) {
    const img = $(id);
    if (img) {
      img.removeAttribute("src");
      img.style.transform = "";
      img.style.opacity = "";
    }
  }
  const text = $("designSaleResultText");
  if (text) text.textContent = "";
  const stampWrap = $("designSaleStampWrap");
  if (stampWrap) stampWrap.style.display = "none";
  const stampSlot = $("designSaleStamp");
  if (stampSlot) stampSlot.innerHTML = "";
  const stampBurst = $("designSaleStampBurst");
  if (stampBurst) {
    stampBurst.style.display = "none";
    stampBurst.removeAttribute("src");
  }
}

function spawnDesignSalePapers(token) {
  const papers = $("handshakePapers");
  if (!papers) return;
  papers.innerHTML = "";
  const containerRect = papers.getBoundingClientRect();
  const stamp = $("designSaleStamp");
  const stampRect = stamp?.getBoundingClientRect();
  let originX = containerRect.width / 2;
  let originY = containerRect.height * 0.38;
  if (containerRect.width > 0 && containerRect.height > 0 && stampRect && stampRect.width > 0) {
    originX = stampRect.left + stampRect.width / 2 - containerRect.left;
    originY = stampRect.top + stampRect.height / 2 - containerRect.top;
  }
  for (let i = 0; i < 8; i++) {
    const paper = document.createElement("img");
    paper.className = "handshake-paper";
    paper.src = "/assets/paper.png";
    paper.alt = "";
    paper.draggable = false;
    paper.style.left = `${originX}px`;
    paper.style.top = `${originY}px`;
    papers.appendChild(paper);
    const startX = Math.round((Math.random() - 0.5) * 26);
    const startY = Math.round((Math.random() - 0.5) * 16);
    const burstX = Math.round((Math.random() - 0.5) * 168);
    const burstY = 52 + Math.round(Math.random() * 42);
    const flutterX = burstX + Math.round((Math.random() - 0.5) * 44);
    const fallY = burstY * -0.2 + 70 + Math.round(Math.random() * 36);
    const spin1 = Math.round((Math.random() - 0.5) * 260);
    const spin2 = spin1 + Math.round((Math.random() - 0.5) * 240);
    const spin3 = spin2 + Math.round((Math.random() - 0.5) * 220);
    const anim = paper.animate(
      [
        {
          transform: `translate(${startX}px, ${startY}px) rotate(0deg) scale(0.3)`,
          opacity: 0,
        },
        {
          transform: `translate(${Math.round(burstX * 0.55)}px, ${-burstY}px) rotate(${spin1}deg) scale(1)`,
          opacity: 1,
          offset: 0.28,
        },
        {
          transform: `translate(${Math.round(burstX * 0.85)}px, ${Math.round(-burstY * 0.55)}px) rotate(${spin2}deg) scale(1)`,
          opacity: 1,
          offset: 0.52,
        },
        {
          transform: `translate(${flutterX}px, ${fallY}px) rotate(${spin3}deg) scale(0.85)`,
          opacity: 0,
        },
      ],
      {
        duration: 980 + Math.round(Math.random() * 300),
        delay: i * 35,
        easing: "cubic-bezier(0.2, 0.7, 0.3, 1)",
        fill: "forwards",
      }
    );
    designSaleResultAnims.push(anim);
  }
}

function playDesignHandshake(token) {
  const handshake = $("designSaleHandshake");
  const hands = $("handshakeHands");
  const left = $("handshakeBack");
  const right = $("handshakeFront");
  const papers = $("handshakePapers");
  if (!handshake || !hands || !left || !right || !papers) return;
  const alive = () =>
    token === designSaleResultAnimToken &&
    $("designSaleResultModal")?.style.display === "flex";
  const track = (el, keyframes, options) => {
    const anim = el.animate(keyframes, options);
    designSaleResultAnims.push(anim);
    return anim;
  };
  const leftXf = (x) => `translateX(${x}px) rotate(10deg)`;
  const rightXf = (x) => `translateX(${x}px) rotate(-10deg)`;
  left.src = HANDSHAKE_HAND_SRCS.fistLeft;
  right.src = HANDSHAKE_HAND_SRCS.fistRight;
  left.style.transform = leftXf(-46);
  right.style.transform = rightXf(46);
  left.style.opacity = "0";
  right.style.opacity = "0";
  (async () => {
    const enterL = track(
      left,
      [
        { transform: leftXf(-118), opacity: 0 },
        { transform: leftXf(-46), opacity: 1 },
      ],
      { duration: 260, easing: "ease-out", fill: "forwards" }
    );
    const enterR = track(
      right,
      [
        { transform: rightXf(118), opacity: 0 },
        { transform: rightXf(46), opacity: 1 },
      ],
      { duration: 260, easing: "ease-out", fill: "forwards" }
    );
    await Promise.all([enterL.finished.catch(() => {}), enterR.finished.catch(() => {})]);
    enterL.cancel();
    enterR.cancel();
    if (!alive()) return;
    left.src = HANDSHAKE_HAND_SRCS.thumbLeft;
    right.src = HANDSHAKE_HAND_SRCS.thumbRight;
    left.style.transform = leftXf(-46);
    right.style.transform = rightXf(46);
    left.style.opacity = "1";
    right.style.opacity = "1";
    const reachL = track(
      left,
      [{ transform: leftXf(-46) }, { transform: leftXf(0) }],
      { duration: 220, easing: "ease-in-out", fill: "forwards" }
    );
    const reachR = track(
      right,
      [{ transform: rightXf(46) }, { transform: rightXf(0) }],
      { duration: 220, easing: "ease-in-out", fill: "forwards" }
    );
    await Promise.all([reachL.finished.catch(() => {}), reachR.finished.catch(() => {})]);
    reachL.cancel();
    reachR.cancel();
    if (!alive()) return;
    left.src = HANDSHAKE_HAND_SRCS.gripLeft;
    right.src = HANDSHAKE_HAND_SRCS.gripRight;
    left.style.transform = leftXf(0);
    right.style.transform = rightXf(0);
    playUiSfx("/assets/sfx/clap.mp3", 0.9);
    const shakeKeyframes = [
      { transform: "translateY(0px)" },
      { transform: "translateY(-7px)" },
      { transform: "translateY(0px)" },
      { transform: "translateY(-7px)" },
      { transform: "translateY(0px)" },
      { transform: "translateY(-7px)" },
      { transform: "translateY(0px)" },
    ];
    const shake = track(hands, shakeKeyframes, {
      duration: 480,
      easing: "ease-in-out",
      fill: "forwards",
    });
    await shake.finished.catch(() => {});
    shake.cancel();
    if (!alive()) return;
    track(hands, shakeKeyframes, {
      duration: 480,
      iterations: Infinity,
      easing: "ease-in-out",
    });
    playUiSfx("/assets/sfx/cha_ching.mp3", 0.9);
    spawnDesignSalePapers(token);
  })();
}

function playDesignDeclineWave(token) {
  const hand = $("declineWaveHand");
  if (!hand) return;
  const wave = hand.animate(
    [
      { transform: "rotate(-13deg)" },
      { transform: "rotate(14deg)" },
      { transform: "rotate(-13deg)" },
      { transform: "rotate(14deg)" },
      { transform: "rotate(-13deg)" },
      { transform: "rotate(14deg)" },
      { transform: "rotate(0deg)" },
    ],
    { duration: 1050, easing: "ease-in-out", fill: "forwards" }
  );
  designSaleResultAnims.push(wave);
  wave.finished
    .then(() => {
      if (token === designSaleResultAnimToken) hand.style.transform = "";
    })
    .catch(() => {});
}

function openDesignSaleResultModal({ accepted, message = "", stamp = null }) {
  cancelDesignSaleAnimations();
  const modal = $("designSaleResultModal");
  if (!modal) return;
  if (accepted) modal.dataset.phase = DESIGN_SALE_PHASES.HANDSHAKE;
  else delete modal.dataset.phase;
  const title = $("designSaleResultTitle");
  if (title) title.textContent = accepted ? "Design Accepted" : "Design Declined";
  const text = $("designSaleResultText");
  if (text) text.textContent = message;
  const handshake = $("designSaleHandshake");
  if (handshake) handshake.style.display = accepted ? "flex" : "none";
  const declineWave = $("designSaleDeclineWave");
  if (declineWave) declineWave.style.display = accepted ? "none" : "flex";
  const waveHand = $("declineWaveHand");
  if (waveHand) waveHand.style.transform = "";
  const papers = $("handshakePapers");
  if (papers) papers.innerHTML = "";
  const stampWrap = $("designSaleStampWrap");
  const stampSlot = $("designSaleStamp");
  if (stampSlot) stampSlot.innerHTML = "";
  if (accepted && stamp) {
    if (stampSlot) stampSlot.appendChild(makeStampElement(stamp, { showName: true, showStars: true }));
    if (stampWrap) stampWrap.style.display = "block";
  } else if (stampWrap) {
    stampWrap.style.display = "none";
  }
  const stampBurst = $("designSaleStampBurst");
  if (stampBurst) {
    stampBurst.style.display = "none";
    stampBurst.removeAttribute("src");
  }
  modal.style.display = "flex";
  if (accepted) {
    playDesignHandshake(designSaleResultAnimToken);
    if (stamp) playDesignSaleStampBurst(designSaleResultAnimToken);
  } else {
    playUiSfx("/assets/sfx/failure-jingle.mp3", 0.9);
    playDesignDeclineWave(designSaleResultAnimToken);
  }
}

$("btnCloseDesignSaleResult")?.addEventListener("click", closeDesignSaleResultModal);
$("designSaleResultModal")?.addEventListener("click", (e) => {
  if (e.target === $("designSaleResultModal")) closeDesignSaleResultModal();
});

// ---------- Pocket ----------
function pocketCapacity() {
  if (Array.isArray(pocketSlots) && pocketSlots.length > 0) return pocketSlots.length;
  return Math.max(1, Number(config.POCKET_SLOTS) || 16);
}

function cancelTransformCss(cancel) {
  const x = Number.isFinite(Number(cancel?.x)) ? Number(cancel.x) : 0;
  const y = Number.isFinite(Number(cancel?.y)) ? Number(cancel.y) : 0;
  const rot = Number.isFinite(Number(cancel?.rot)) ? Number(cancel.rot) : 0;
  return `translate(${x}%, ${y}%) rotate(${rot}deg)`;
}

function normalizeCancelLayers(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const obj of arr) {
    if (!obj || typeof obj !== "object") continue;
    const x = Number(obj.x);
    const y = Number(obj.y);
    const rot = Number(obj.rot);
    if (![x, y, rot].every(Number.isFinite)) continue;
    out.push({ x, y, rot, masked: !!obj.masked });
  }
  return out;
}

function isPostcardMaxed() {
  return (
    postcardStampStack.length >= MAX_POSTCARD_STAMPS ||
    postcardCancels.length >= MAX_POSTCARD_CANCELS
  );
}

function makeCancelMark(cancel = null, { masked = false, keep = false } = {}) {
  const mark = document.createElement("div");
  mark.className = "stamp-cancel-mark";
  mark.setAttribute("aria-label", "Cancelled stamp");
  const img = document.createElement("img");
  img.src = CANCELLED_LINES_SRC;
  img.alt = "";
  img.draggable = false;
  if (cancel) img.style.transform = cancelTransformCss(cancel);
  // A lifted stamp keeps two copies of its cancellation ink: the postcard
  // keeps only the extremities outside stamp.png (masked), while the stamp
  // carries only the intersection atop stamp.png (keep).
  if (keep) {
    const mask = document.createElement("div");
    mask.className = "stamp-cancel-keep";
    mask.appendChild(img);
    mark.appendChild(mask);
  } else if (masked) {
    const clip = document.createElement("div");
    clip.className = "stamp-cancel-clip";
    clip.appendChild(img);
    mark.appendChild(clip);
  } else {
    mark.appendChild(img);
  }
  return mark;
}

function buildStampStackElement(stamps, cancels, affixedMeta = null, { showPlus = false } = {}) {
  const stack = document.createElement("div");
  stack.className = "stamp-stack";
  const stampList = Array.isArray(stamps) ? stamps : [];
  for (const id of stampList) {
    const meta = stampMeta(id);
    if (!meta) continue;
    const el = makeStampElement(meta);
    el.classList.add("stamp-stack-history");
    stack.appendChild(el);
  }
  const cancelList = normalizeCancelLayers(cancels);
  for (const cancel of cancelList) {
    const mark = makeCancelMark(cancel, { masked: !!cancel.masked });
    mark.classList.add("stamp-stack-cancel");
    stack.appendChild(mark);
  }
  if (affixedMeta) {
    const el = makeStampElement(affixedMeta);
    el.classList.add("stamp-stack-affixed");
    stack.appendChild(el);
  }
  if (showPlus && !affixedMeta && stampList.length === 0) {
    const plus = document.createElement("div");
    plus.className = "stamp-slot-empty stamp-stack-plus";
    plus.setAttribute("aria-hidden", "true");
    plus.textContent = "+";
    stack.appendChild(plus);
  }
  return stack;
}

function makeCancelledStampCard(collectible) {
  const meta = stampMeta(collectible.stampId);
  const card = document.createElement("div");
  card.className = "stamp-card cancelled-stamp-card";
  if (!meta) return card;
  const stampEl = makeStampElement(meta, { showName: true, showStars: true });
  card.appendChild(stampEl);
  card.title = `${meta.name} - cancelled stamp collectible (cannot be used to mail postcards)`;
  card.setAttribute("aria-label", `${meta.name}, cancelled stamp collectible`);
  stampEl.appendChild(makeCancelMark(collectible.cancel, { keep: true }));
  return card;
}

function makePostcardFlipElement(card, { altPrefix = "Postcard", wrapperClass = "" } = {}) {
  const isFlipped = pocketFlippedLetters.has(card.letterId);
  const paper = normalizePostcardPaper(card.paper);
  const imgWrap = document.createElement("div");
  imgWrap.className = "pocket-image-wrap" + (wrapperClass ? ` ${wrapperClass}` : "") + (isFlipped ? " flipped" : "");
  imgWrap.dataset.paper = paper;
  imgWrap.setAttribute("role", "button");
  imgWrap.tabIndex = 0;
  imgWrap.setAttribute("aria-pressed", isFlipped ? "true" : "false");
  imgWrap.setAttribute("aria-label", `Postcard by ${card.fromName || "Unknown"} - click to flip between art and postage sides`);
  imgWrap.title = "Click to flip between art and postage sides";
  const flipper = document.createElement("div");
  flipper.className = "pocket-card-flipper";

  const artFace = document.createElement("div");
  artFace.className = "pocket-card-face pocket-card-art";
  const img = document.createElement("img");
  img.className = "pocket-postcard-img";
  img.src = card.imageData;
  img.alt = `${altPrefix} by ${card.fromName || "Unknown"}`;
  img.draggable = false;
  artFace.appendChild(img);

  const postageFace = document.createElement("div");
  postageFace.className = "pocket-card-face pocket-card-postage";
  postageFace.dataset.paper = paper;
  applyPostcardPaperFaceBackground(postageFace, paper, "postage");
  const stampSlot = document.createElement("div");
  stampSlot.className = "pocket-card-stamp-slot";
  const stamps = Array.isArray(card.stamps)
    ? card.stamps
    : card.stampId
      ? [card.stampId]
      : [];
  const cancels = normalizeCancelLayers(card.cancels || card.cancel);
  const affixedMeta = card.affixedStampId ? stampMeta(card.affixedStampId) : null;
  if (stamps.length > 0 || cancels.length > 0 || affixedMeta) {
    stampSlot.appendChild(buildStampStackElement(stamps, cancels, affixedMeta));
  }
  const toText = document.createElement("div");
  toText.className = "pocket-card-to";
  toText.textContent = card.toStationId != null ? mailDestinationName(card.toStationId) : "";
  const fromText = document.createElement("div");
  fromText.className = "pocket-card-from";
  fromText.textContent = card.fromName || "";
  postageFace.append(stampSlot, toText, fromText);
  if (paper === "biz") {
    postageFace.appendChild(makeBizPostageSlotsElement(card.postageSlots));
  }
  if (card.mailorderError) {
    postageFace.appendChild(makeMailorderErrorImprintElement(card.mailorderError));
  }
  if (card.gradeRating != null) {
    postageFace.appendChild(makeGradeImprintElement(card.gradeRating, "pocket-grade-imprint"));
  }
  flipper.append(artFace, postageFace);
  imgWrap.appendChild(flipper);
  const toggleFlip = () => {
    const nowFlipped = imgWrap.classList.toggle("flipped");
    if (nowFlipped) pocketFlippedLetters.add(card.letterId);
    else pocketFlippedLetters.delete(card.letterId);
    imgWrap.setAttribute("aria-pressed", nowFlipped ? "true" : "false");
  };
  imgWrap.addEventListener("click", toggleFlip);
  imgWrap.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleFlip();
    }
  });
  return imgWrap;
}

function pocketItemKind(item) {
  if (!item) return null;
  if (
    item.kind === "cassette" ||
    item.kind === "catalog" ||
    item.kind === "paper" ||
    item.kind === "paper_style" ||
    item.kind === "blank_postcard" ||
    item.kind === "book"
  ) {
    return item.kind;
  }
  return "postcard";
}

const POCKET_SLOT_FILLER_TEXT = "x x x";

function makePocketSlotFiller() {
  const filler = document.createElement("div");
  filler.className = "pocket-slot-filler";
  filler.setAttribute("aria-hidden", "true");
  filler.textContent = POCKET_SLOT_FILLER_TEXT;
  return filler;
}

function cardstockPileImageSrc(count) {
  const value = Math.max(1, Math.min(64, Math.floor(Number(count) || 1)));
  if (value >= 49) return "/assets/cardstock-pile-1.png";
  if (value >= 33) return "/assets/cardstock-pile-2.png";
  if (value >= 17) return "/assets/cardstock-pile-3.png";
  return "/assets/cardstock-pile-4.png";
}

function makePocketSlotElement(slot, item) {
  const el = document.createElement("div");
  const kind = pocketItemKind(item);
  if (!item) {
    el.className = "pocket-slot empty";
    const num = document.createElement("div");
    num.className = "pedestal-num";
    num.textContent = `Slot ${slot + 1}`;
    const empty = document.createElement("div");
    empty.className = "pedestal-empty";
    empty.textContent = "Empty";
    el.append(num, empty);
    return el;
  }
  if (kind === "paper") {
    const count = Math.max(1, Number(item.count) || 1);
    el.className = "pocket-slot occupied pocket-paper-slot";
    const head = document.createElement("div");
    head.className = "pedestal-head";
    const num = document.createElement("span");
    num.className = "pedestal-num";
    num.textContent = `Slot ${slot + 1}`;
    head.appendChild(num);
    const artWrap = document.createElement("div");
    artWrap.className = "pocket-item-art-wrap";
    const art = document.createElement("img");
    art.className = "pocket-paper-art";
    art.src = cardstockPileImageSrc(count);
    art.alt = "Blank paper";
    art.draggable = false;
    artWrap.appendChild(art);
    const recycleOverlay = document.createElement("div");
    recycleOverlay.className = "pocket-recycle-overlay";
    recycleOverlay.style.display = "none";
    const confirmPocketRecycleBtn = document.createElement("button");
    confirmPocketRecycleBtn.type = "button";
    confirmPocketRecycleBtn.className = "btn small primary pocket-recycle-confirm-btn";
    const confirmRecycleIcon = document.createElement("img");
    confirmRecycleIcon.src = "/assets/recycle.png";
    confirmRecycleIcon.alt = "";
    confirmRecycleIcon.className = "recycle-btn-icon";
    confirmRecycleIcon.draggable = false;
    confirmPocketRecycleBtn.append(confirmRecycleIcon, document.createTextNode("Recycle"));
    confirmPocketRecycleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (activeRecycleAnimation) return;
      cancelPendingPocketRecycle();
      beginPocketRecycle(slot, el, item, kind);
    });
    recycleOverlay.addEventListener("click", (e) => e.stopPropagation());
    recycleOverlay.appendChild(confirmPocketRecycleBtn);
    artWrap.appendChild(recycleOverlay);
    const name = document.createElement("div");
    name.className = "pocket-item-name";
    name.textContent = "Blank paper";
    const meta = document.createElement("div");
    meta.className = "pocket-item-meta";
    meta.textContent = `${count} / 64 sheets`;
    const actions = document.createElement("div");
    actions.className = "pocket-actions";
    const createBtn = document.createElement("button");
    createBtn.type = "button";
    createBtn.className = "btn small primary";
    createBtn.textContent = "Create Paper Style";
    createBtn.disabled = count < 4;
    createBtn.title =
      count < 4 ? "Requires 4 sheets" : "Create a paper style from 4 sheets of blank paper";
    createBtn.addEventListener("click", () => {
      if (count < 4) return;
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "paper:make-postcard-paper", { slot });
    });
    const recycleBtn = document.createElement("button");
    recycleBtn.type = "button";
    recycleBtn.className = "btn small pocket-recycle-btn";
    recycleBtn.textContent = pocketRecycleButtonLabel(kind, item);
    recycleBtn.title = pocketRecycleButtonTitle(kind, item);
    recycleBtn.addEventListener("click", () => {
      if (activeRecycleAnimation) return;
      if (
        pendingPocketRecycle?.slot === slot &&
        pendingPocketRecycle?.kind === kind &&
        pendingPocketRecycle?.itemId === pocketRecycleItemId(kind, item)
      ) {
        cancelPendingPocketRecycle();
        return;
      }
      showPocketRecycleOverlay(slot, item, el, recycleOverlay, recycleBtn, kind);
    });
    const trashBtn = document.createElement("button");
    trashBtn.type = "button";
    trashBtn.className = "btn small";
    trashBtn.textContent = "Trash";
    trashBtn.title = "Trash this blank paper";
    trashBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "paper:trash", { slot });
    });
    actions.append(createBtn, recycleBtn, trashBtn);
    el.append(head, artWrap, name, meta, actions);
    return el;
  }
  if (kind === "paper_style") {
    const styleId = normalizePostcardPaper(item.styleId || "alpha");
    const styleMeta = postcardPaperMeta(styleId);
    el.className = "pocket-slot occupied pocket-paper-style-slot pocket-style-slot";
    const head = document.createElement("div");
    head.className = "pedestal-head";
    const num = document.createElement("span");
    num.className = "pedestal-num";
    num.textContent = `Slot ${slot + 1}`;
    head.appendChild(num);
    const artWrap = document.createElement("div");
    artWrap.className = "pocket-item-art-wrap";
    const stack = document.createElement("div");
    stack.className = "pocket-bundle-stack pocket-style-stack";
    for (const layer of ["bundle-back1", "bundle-front"]) {
      const layerImg = document.createElement("img");
      layerImg.className = `pocket-blank-postcard-img ${layer}`;
      layerImg.src = styleMeta.art;
      layerImg.alt = layer === "bundle-front" ? `${postcardPaperLabel(styleId)} paper style` : "";
      layerImg.draggable = false;
      stack.appendChild(layerImg);
    }
    const styleTag = document.createElement("span");
    styleTag.className = "pocket-style-tag";
    styleTag.textContent = "STYLE";
    artWrap.append(stack, styleTag);
    const name = document.createElement("div");
    name.className = "pocket-item-name";
    name.textContent = postcardPaperLabel(styleId);
    const meta = document.createElement("div");
    meta.className = "pocket-item-meta";
    meta.textContent = "Paper style";
    const actions = document.createElement("div");
    actions.className = "pocket-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn small primary";
    editBtn.textContent = "Edit";
    editBtn.title = "Edit this paper style";
    editBtn.addEventListener("click", () => {
      beginBlankPostcardEdit(slot, styleId, { paperStyleEditor: true });
    });
    const trashBtn = document.createElement("button");
    trashBtn.type = "button";
    trashBtn.className = "btn small";
    trashBtn.textContent = "Trash";
    trashBtn.title = "Trash this paper style";
    trashBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "paperStyle:trash", { slot });
    });
    actions.append(editBtn, trashBtn);
    el.append(head, artWrap, name, meta, actions);
    el.appendChild(makePocketSlotFiller());
    return el;
  }
  if (kind === "blank_postcard") {
    const styleId = normalizePostcardPaper(item.styleId || "alpha");
    const count = Math.max(1, Math.floor(Number(item.count) || 1));
    const isBundle = count > 1;
    const isCustomStyle = isCustomPaper(styleId);
    el.className =
      "pocket-slot occupied pocket-blank-postcard-slot" +
      (isCustomStyle ? " pocket-style-slot" : "") +
      (isBundle ? " pocket-bundle-slot" : "");
    const head = document.createElement("div");
    head.className = "pedestal-head";
    const num = document.createElement("span");
    num.className = "pedestal-num";
    num.textContent = `Slot ${slot + 1}`;
    head.appendChild(num);
    const artWrap = document.createElement("div");
    artWrap.className = "pocket-item-art-wrap";
    const styleMeta = postcardPaperMeta(styleId);
    const bundle = document.createElement("div");
    bundle.className = "pocket-bundle-stack" + (isCustomStyle ? " pocket-style-stack" : "");
    const layers = isBundle
      ? ["bundle-back2", "bundle-back1", "bundle-front"]
      : isCustomStyle
        ? ["bundle-back1", "bundle-front"]
        : ["bundle-front"];
    for (const layer of layers) {
      const layerImg = document.createElement("img");
      layerImg.className = `pocket-blank-postcard-img ${layer}`;
      layerImg.src = styleMeta.art;
      layerImg.alt = layer === "bundle-front" ? `${postcardPaperLabel(styleId)} postcard style` : "";
      layerImg.draggable = false;
      bundle.appendChild(layerImg);
    }
    if (isBundle) {
      const countBadge = document.createElement("span");
      countBadge.className = "pocket-bundle-count";
      countBadge.textContent = `x${count}`;
      bundle.appendChild(countBadge);
    }
    artWrap.append(bundle);
    if (isBundle) {
      const bundleBadge = document.createElement("span");
      bundleBadge.className = "pocket-bundle-badge";
      bundleBadge.textContent = "Bundle";
      artWrap.appendChild(bundleBadge);
    }
    const name = document.createElement("div");
    name.className = "pocket-item-name";
    name.textContent = `${postcardPaperLabel(styleId)} Postcard${count > 1 ? "s" : ""}`;
    const meta = document.createElement("div");
    meta.className = "pocket-item-meta";
    meta.textContent = count > 1 ? `Bundle of ${count}` : "Blank";
    const actions = document.createElement("div");
    actions.className = "pocket-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn small primary";
    editBtn.textContent = isBundle ? "Edit 1" : "Edit";
    editBtn.title = isBundle ? "Edit a single postcard from this bundle" : "Edit this postcard";
    editBtn.addEventListener("click", () => {
      beginBlankPostcardEdit(slot, styleId);
    });
    const trashBtn = document.createElement("button");
    trashBtn.type = "button";
    trashBtn.className = "btn small";
    trashBtn.textContent = "Trash";
    trashBtn.title = count > 1 ? "Trash this bundle of postcards" : "Trash this postcard";
    trashBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "blank:trash", { slot });
    });
    actions.append(editBtn, trashBtn);
    el.append(head, artWrap, name, meta, actions);
    el.appendChild(makePocketSlotFiller());
    return el;
  }
  if (kind === "cassette") {
    el.className = "pocket-slot occupied pocket-cassette-slot";
    const head = document.createElement("div");
    head.className = "pedestal-head";
    const num = document.createElement("span");
    num.className = "pedestal-num";
    num.textContent = `Slot ${slot + 1}`;
    head.appendChild(num);

    const artWrap = document.createElement("div");
    artWrap.className = "pocket-item-art-wrap";
    const art = document.createElement("img");
    art.className = "pocket-cassette-img";
    art.src = item.art || "/assets/casette.png";
    art.alt = item.name || "Cassette";
    art.draggable = false;
    artWrap.appendChild(art);

    const name = document.createElement("div");
    name.className = "pocket-item-name";
    name.textContent = item.name || "Cassette";
    const meta = document.createElement("div");
    meta.className = "pocket-item-meta";
    const count = Math.max(0, Number(item.trackCount) || 0);
    meta.textContent = `${count} track${count === 1 ? "" : "s"}`;

    const actions = document.createElement("div");
    actions.className = "pocket-actions";
    const equipBtn = document.createElement("button");
    equipBtn.type = "button";
    equipBtn.className = "btn small primary";
    equipBtn.textContent = "Equip";
    equipBtn.title = "Equip this cassette in the Music tab";
    equipBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "package:equip", { slot });
    });
    const trashBtn = document.createElement("button");
    trashBtn.type = "button";
    trashBtn.className = "btn small";
    trashBtn.textContent = "Trash";
    trashBtn.title = "Trash this cassette";
    trashBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "package:trash", { slot });
    });
    actions.append(equipBtn, trashBtn);
    el.append(head, artWrap, name, meta, actions);
    if (actions.children.length < 3) el.appendChild(makePocketSlotFiller());
    return el;
  }
  if (kind === "book") {
    el.className = "pocket-slot occupied pocket-book-slot";
    const head = document.createElement("div");
    head.className = "pedestal-head";
    const num = document.createElement("span");
    num.className = "pedestal-num";
    num.textContent = `Slot ${slot + 1}`;
    head.appendChild(num);
    const artWrap = document.createElement("div");
    artWrap.className = "pocket-item-art-wrap";
    const art = document.createElement("img");
    art.className = "pocket-book-art";
    art.dataset.bookArtKey = bookArtCacheKey(item.seriesKey, item.art);
    art.src = getBookArtUrl(item.seriesKey, item.art);
    art.alt = item.name || "Stamp Collector Book";
    art.draggable = false;
    artWrap.appendChild(art);
    const recycleOverlay = document.createElement("div");
    recycleOverlay.className = "pocket-recycle-overlay";
    recycleOverlay.style.display = "none";
    const confirmPocketRecycleBtn = document.createElement("button");
    confirmPocketRecycleBtn.type = "button";
    confirmPocketRecycleBtn.className = "btn small primary pocket-recycle-confirm-btn";
    const confirmRecycleIcon = document.createElement("img");
    confirmRecycleIcon.src = "/assets/recycle.png";
    confirmRecycleIcon.alt = "";
    confirmRecycleIcon.className = "recycle-btn-icon";
    confirmRecycleIcon.draggable = false;
    confirmPocketRecycleBtn.append(confirmRecycleIcon, document.createTextNode("Recycle"));
    confirmPocketRecycleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (activeRecycleAnimation) return;
      cancelPendingPocketRecycle();
      beginPocketRecycle(slot, el, item, "book");
    });
    recycleOverlay.addEventListener("click", (e) => e.stopPropagation());
    recycleOverlay.appendChild(confirmPocketRecycleBtn);
    artWrap.appendChild(recycleOverlay);
    const name = document.createElement("div");
    name.className = "pocket-item-name";
    name.textContent = item.name || "Stamp Collector Book";
    const meta = document.createElement("div");
    meta.className = "pocket-item-meta";
    meta.textContent = `${Number(item.slotCount) || 0} slots`;
    const actions = document.createElement("div");
    actions.className = "pocket-actions";
    const equipBtn = document.createElement("button");
    equipBtn.type = "button";
    equipBtn.className = "btn small primary";
    equipBtn.textContent = "Equip";
    equipBtn.title = "Equip this collector book";
    equipBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "collectorBook:equip", { slot });
    });
    const trashBtn = document.createElement("button");
    trashBtn.type = "button";
    trashBtn.className = "btn small";
    trashBtn.textContent = "Trash";
    trashBtn.title = "Trash this collector book";
    trashBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "collectorBook:trash", { slot });
    });
    const recycleBtn = document.createElement("button");
    recycleBtn.type = "button";
    recycleBtn.className = "btn small pocket-recycle-btn";
    recycleBtn.textContent = pocketRecycleButtonLabel("book", item);
    recycleBtn.title = pocketRecycleButtonTitle("book", item);
    recycleBtn.addEventListener("click", () => {
      if (activeRecycleAnimation) return;
      if (
        pendingPocketRecycle?.slot === slot &&
        pendingPocketRecycle?.kind === "book" &&
        pendingPocketRecycle?.itemId === pocketRecycleItemId("book", item)
      ) {
        cancelPendingPocketRecycle();
        return;
      }
      showPocketRecycleOverlay(slot, item, el, recycleOverlay, recycleBtn, "book");
    });
    actions.append(equipBtn, trashBtn, recycleBtn);
    el.append(head, artWrap, name, meta, actions);
    return el;
  }
  if (kind === "catalog") {
    el.className = "pocket-slot occupied pocket-catalog-slot";
    const head = document.createElement("div");
    head.className = "pedestal-head";
    const num = document.createElement("span");
    num.className = "pedestal-num";
    num.textContent = `Slot ${slot + 1}`;
    head.appendChild(num);

    const artWrap = document.createElement("div");
    artWrap.className = "pocket-item-art-wrap";
    const art = document.createElement("img");
    art.className = "pocket-catalog-art";
    art.src = "/assets/cmc.png";
    art.alt = "Chippy's Mailorder Catalog";
    art.draggable = false;
    artWrap.appendChild(art);

    const recycleOverlay = document.createElement("div");
    recycleOverlay.className = "pocket-recycle-overlay";
    recycleOverlay.style.display = "none";
    const confirmPocketRecycleBtn = document.createElement("button");
    confirmPocketRecycleBtn.type = "button";
    confirmPocketRecycleBtn.className = "btn small primary pocket-recycle-confirm-btn";
    const confirmRecycleIcon = document.createElement("img");
    confirmRecycleIcon.src = "/assets/recycle.png";
    confirmRecycleIcon.alt = "";
    confirmRecycleIcon.className = "recycle-btn-icon";
    confirmRecycleIcon.draggable = false;
    confirmPocketRecycleBtn.append(confirmRecycleIcon, document.createTextNode("Recycle"));
    confirmPocketRecycleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (activeRecycleAnimation) return;
      cancelPendingPocketRecycle();
      beginPocketRecycle(slot, el, item, "catalog");
    });
    recycleOverlay.addEventListener("click", (e) => e.stopPropagation());
    recycleOverlay.appendChild(confirmPocketRecycleBtn);
    artWrap.appendChild(recycleOverlay);

    const name = document.createElement("div");
    name.className = "pocket-item-name";
    name.textContent = "Chippy's Mailorder Catalog";
    const meta = document.createElement("div");
    meta.className = "pocket-item-meta";
    meta.textContent = `Issue ${item.issueDate}`;

    const actions = document.createElement("div");
    actions.className = "pocket-actions";
    const readBtn = document.createElement("button");
    readBtn.type = "button";
    readBtn.className = "btn small primary";
    readBtn.textContent = "Read";
    readBtn.title = "Open Chippy's Mailorder Catalog";
    readBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      catalogPendingOpen = true;
      socketEmitWithErrorTarget("pocketMsg", "catalog:read", { issueDate: item.issueDate, slot });
    });
    const trashBtn = document.createElement("button");
    trashBtn.type = "button";
    trashBtn.className = "btn small";
    trashBtn.textContent = "Trash";
    trashBtn.title = "Trash Chippy's Mailorder Catalog";
    trashBtn.addEventListener("click", () => {
      setMsg($("pocketMsg"), "", "");
      socketEmitWithErrorTarget("pocketMsg", "catalog:trash", { issueDate: item.issueDate, slot });
    });
    const recycleBtn = document.createElement("button");
    recycleBtn.type = "button";
    recycleBtn.className = "btn small pocket-recycle-btn";
    recycleBtn.textContent = "Recycle (+5 RP)";
    recycleBtn.title = "Recycle this mailorder catalog for 5 RP";
    recycleBtn.addEventListener("click", () => {
      if (activeRecycleAnimation) return;
      if (
        pendingPocketRecycle?.slot === slot &&
        pendingPocketRecycle?.kind === "catalog" &&
        pendingPocketRecycle?.itemId === item.issueDate
      ) {
        cancelPendingPocketRecycle();
        return;
      }
      showPocketRecycleOverlay(slot, item, el, recycleOverlay, recycleBtn, "catalog");
    });
    actions.append(readBtn, trashBtn, recycleBtn);
    el.append(head, artWrap, name, meta, actions);
    return el;
  }

  const card = item;
  el.className = "pocket-slot occupied";
  const head = document.createElement("div");
  head.className = "pedestal-head";
  const num = document.createElement("span");
  num.className = "pedestal-num";
  num.textContent = `Slot ${slot + 1}`;
  head.appendChild(num);

  const imgWrap = makePostcardFlipElement(card, { altPrefix: "Pocketed postcard" });
  const recycleOverlay = document.createElement("div");
  recycleOverlay.className = "pocket-recycle-overlay";
  recycleOverlay.style.display = "none";
  const confirmPocketRecycleBtn = document.createElement("button");
  confirmPocketRecycleBtn.type = "button";
  confirmPocketRecycleBtn.className = "btn small primary pocket-recycle-confirm-btn";
  const confirmRecycleIcon = document.createElement("img");
  confirmRecycleIcon.src = "/assets/recycle.png";
  confirmRecycleIcon.alt = "";
  confirmRecycleIcon.className = "recycle-btn-icon";
  confirmRecycleIcon.draggable = false;
  confirmPocketRecycleBtn.append(confirmRecycleIcon, document.createTextNode("Recycle"));
  confirmPocketRecycleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (activeRecycleAnimation) return;
    cancelPendingPocketRecycle();
    beginPocketRecycle(slot, el, card, "postcard");
  });
  recycleOverlay.addEventListener("click", (e) => e.stopPropagation());
  recycleOverlay.appendChild(confirmPocketRecycleBtn);
  imgWrap.appendChild(recycleOverlay);

  const from = document.createElement("div");
  from.className = "pocket-from";
  from.textContent = `From ${card.fromName || "Unknown"}`;

  const actions = document.createElement("div");
  actions.className = "pocket-actions";
  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "btn small primary pocket-send-btn";
  sendBtn.textContent = "Edit";
  sendBtn.title = "Edit this postcard in the Editor";
  sendBtn.addEventListener("click", () => {
    if (activeRecycleAnimation) return;
    cancelPendingPocketRecycle();
    socketEmitWithErrorTarget("pocketMsg", "pocket:edit", { slot });
  });

  const recycleBtn = document.createElement("button");
  recycleBtn.type = "button";
  recycleBtn.className = "btn small pocket-recycle-btn";
  recycleBtn.textContent = "Recycle (+10 RP)";
  recycleBtn.title = "Recycle this postcard for 10 RP";
  recycleBtn.addEventListener("click", () => {
    if (activeRecycleAnimation) return;
    if (
      pendingPocketRecycle?.slot === slot &&
      pendingPocketRecycle?.kind === "postcard" &&
      pendingPocketRecycle?.itemId === card.letterId
    ) {
      cancelPendingPocketRecycle();
      return;
    }
    showPocketRecycleOverlay(slot, card, el, recycleOverlay, recycleBtn, "postcard");
  });

  const trashBtn = document.createElement("button");
  trashBtn.type = "button";
  trashBtn.className = "btn small";
  trashBtn.textContent = "Trash";
  trashBtn.title = "Trash this postcard";
  trashBtn.addEventListener("click", () => {
    if (activeRecycleAnimation) return;
    cancelPendingPocketRecycle();
    setMsg($("pocketMsg"), "", "");
    socketEmitWithErrorTarget("pocketMsg", "pocket:trash", { slot });
  });

  actions.append(sendBtn, recycleBtn, trashBtn);
  el.append(head, imgWrap, from, actions);
  return el;
}
function renderPocketGrid(grid) {
  if (!grid) return;
  cancelPendingPocketRecycle();
  grid.innerHTML = "";
  const capacity = pocketCapacity();
  for (let i = 0; i < capacity; i++) {
    grid.appendChild(makePocketSlotElement(i, pocketSlots?.[i] || null));
  }
}

function refreshPocketUI() {
  const info = $("pocketInfo");
  const grid = $("pocketGrid");
  if (!info || !grid) return;
  const occupied = (pocketSlots || []).filter(Boolean).length;
  const capacity = pocketCapacity();
  info.innerHTML = `<b>Your pocket holds up to ${capacity} items.</b><br><span class="muted">Pocket slots: <b>${occupied} / ${capacity}</b> used.</span>`;
  if (activeRecycleAnimation?.kind === "pocket") return;
  renderPocketGrid(grid);
  renderGallerySubmitPanel();
  renderPostOfficeSellPanel();
}
// ---------- Postage, stamps & 3D postcard ----------
const RARITY_ORDER = ["common", "uncommon", "rare", "epic", "legendary"];
function rarityById(id) {
  return postage.rarities.find((r) => r.id === id);
}
function rarityStars(rarityId) {
  const r = rarityById(rarityId);
  return Array.isArray(r?.stars) ? r.stars : [];
}
function stampMeta(id) {
  return postage.stamps.find((s) => s.id === id);
}
function makeStarsElement(rarityId, className = "stamp-stars") {
  const wrap = document.createElement("div");
  wrap.className = className;
  const stars = rarityStars(rarityId);
  for (const color of stars) {
    const img = document.createElement("img");
    img.src = `/assets/stars/${color}-star.png`;
    img.alt = "";
    img.draggable = false;
    wrap.appendChild(img);
  }
  const label = `${stars.length} star${stars.length === 1 ? "" : "s"} rarity`;
  wrap.setAttribute("aria-label", label);
  wrap.title = label;
  return wrap;
}
function makeGradeImprintElement(value, className = "") {
  const wrap = document.createElement("div");
  wrap.className = "grade-imprint" + (className ? ` ${className}` : "");
  const img = document.createElement("img");
  img.src = "/assets/square_blue_crystal.png";
  img.alt = "";
  img.className = "grade-imprint-crystal";
  img.draggable = false;
  const num = document.createElement("span");
  num.className = "grade-imprint-num";
  num.textContent = String(value);
  wrap.append(img, num);
  wrap.setAttribute("aria-label", `Final grade: ${value} crystals`);
  return wrap;
}

function renderPostcardGradeImprint() {
  const el = $("postcardGradeImprint");
  const val = $("postcardGradeValue");
  if (!el || !val) return;
  const grade = reusedPocketCard?.gradeRating;
  if (grade == null) {
    el.style.display = "none";
    val.textContent = "";
    return;
  }
  val.textContent = String(grade);
  el.style.display = "inline-flex";
  el.setAttribute("aria-label", `Final grade: ${grade} crystals`);
}

function makeStampElement(
  stamp,
  { count = null, showName = false, showStars = false, placeholder = false } = {}
) {
  const div = document.createElement("div");
  div.className = "stamp" + (placeholder ? " stamp-placeholder" : "");
  const img = document.createElement("img");
  img.className = "stamp-art";
  if (placeholder) {
    img.dataset.placeholderDitherSrc = stamp.art;
    img.src = getDitheredPlaceholderStampUrl(stamp.art);
    img.alt = "";
  } else {
    img.src = stamp.art;
    img.alt = stamp.name;
  }
  img.draggable = false;
  div.appendChild(img);
  if (showName) {
    const name = document.createElement("div");
    name.className = "stamp-name";
    name.textContent = stamp.name;
    div.appendChild(name);
  }
  if (showStars) {
    div.appendChild(makeStarsElement(stamp.rarity));
  }
  if (count != null) {
    const badge = document.createElement("div");
    badge.className = "stamp-qty";
    badge.textContent = String(count);
    badge.title = `You own ${count}`;
    div.appendChild(badge);
  }
  return div;
}

const PACK_BURST_FRAME_COUNT = 60;
const PACK_BURST_DURATION_MS = 950;
const PACK_STAMP_FLIGHT_MS = 850;
const PACK_REVEAL_SFX = ["/assets/sfx/sticker-rip.mp3", "/assets/sfx/paper-folder.mp3"];

function packBurstFrameSrc(index) {
  return `/assets/starburst/burst${String(index + 1).padStart(4, "0")}.png`;
}

function preloadPackBurstFrames() {
  if (packBurstFrameImages) return;
  packBurstFrameImages = [];
  for (let i = 0; i < PACK_BURST_FRAME_COUNT; i++) {
    const img = new Image();
    img.src = packBurstFrameSrc(i);
    packBurstFrameImages.push(img);
  }
}

function packRarityRank(stampId) {
  const meta = stampMeta(stampId);
  const idx = RARITY_ORDER.indexOf(meta?.rarity);
  return idx >= 0 ? idx : RARITY_ORDER.length;
}

function closePackOpeningModal() {
  const state = packOpeningState;
  if (state) {
    if (state.raf) cancelAnimationFrame(state.raf);
    if (state.finishTimer) clearTimeout(state.finishTimer);
  }
  packOpeningState = null;
  const modal = $("packOpeningModal");
  if (modal) modal.style.display = "none";
  const stampWrap = $("packOpeningStamp");
  if (stampWrap) {
    stampWrap.classList.remove("revealing");
    stampWrap.innerHTML = "";
    stampWrap.onanimationend = null;
  }
  const burst = $("packOpeningBurst");
  if (burst) burst.style.display = "none";
  const nextBtn = $("btnPackNext");
  if (nextBtn) nextBtn.disabled = true;
}

function openPackOpeningModal(pack, stamps) {
  const ordered = (Array.isArray(stamps) ? stamps : [])
    .map((id, index) => ({ id, index }))
    .sort((a, b) => packRarityRank(a.id) - packRarityRank(b.id) || a.index - b.index)
    .map((item) => item.id);
  if (ordered.length === 0) return;
  closePackOpeningModal();
  preloadPackBurstFrames();
  packOpeningState = {
    pack,
    stamps: ordered,
    index: 0,
    raf: 0,
    finishTimer: 0,
    token: 0,
    lastFrame: 0,
  };
  const title = $("packOpeningTitleText");
  if (title) title.textContent = pack?.name || "Postage Pack";
  const modal = $("packOpeningModal");
  if (modal) modal.style.display = "flex";
  const nextBtn = $("btnPackNext");
  if (nextBtn) {
    nextBtn.disabled = true;
    nextBtn.textContent = "Next";
  }
  playPackOpeningReveal();
}

function playPackOpeningReveal() {
  const state = packOpeningState;
  if (!state) return;
  if (state.raf) {
    cancelAnimationFrame(state.raf);
    state.raf = 0;
  }
  if (state.finishTimer) {
    clearTimeout(state.finishTimer);
    state.finishTimer = 0;
  }
  state.token += 1;
  const token = state.token;
  const stampId = state.stamps[state.index];
  const meta = stampMeta(stampId);
  const burst = $("packOpeningBurst");
  const stampWrap = $("packOpeningStamp");
  const nextBtn = $("btnPackNext");
  if (!stampWrap) return;
  if (nextBtn) nextBtn.disabled = true;
  stampWrap.classList.remove("revealing");
  stampWrap.innerHTML = "";
  if (!meta) {
    if (nextBtn) nextBtn.disabled = false;
    return;
  }
  stampWrap.appendChild(makeStampElement(meta, { showName: true, showStars: true }));
  playUiSfx(PACK_REVEAL_SFX[Math.floor(Math.random() * PACK_REVEAL_SFX.length)], 0.85);
  const angle = Math.random() * Math.PI * 2;
  const distance = 210 + Math.random() * 110;
  const startX = Math.round(Math.cos(angle) * distance);
  const startY = Math.round(Math.sin(angle) * distance);
  const spinDir = Math.random() < 0.5 ? -1 : 1;
  const startRot = spinDir * (220 + Math.floor(Math.random() * 300));
  const wobble = (Math.random() < 0.5 ? -1 : 1) * (4 + Math.floor(Math.random() * 7));
  stampWrap.style.setProperty("--pack-start-x", `${startX}px`);
  stampWrap.style.setProperty("--pack-start-y", `${startY}px`);
  stampWrap.style.setProperty("--pack-start-rot", `${startRot}deg`);
  stampWrap.style.setProperty("--pack-wobble", `${wobble}deg`);
  void stampWrap.offsetWidth;
  stampWrap.classList.add("revealing");
  if (burst) {
    burst.style.display = "block";
    burst.src = packBurstFrameSrc(0);
    state.lastFrame = 0;
    const startTime = performance.now();
    const animateBurst = (now) => {
      if (!packOpeningState || packOpeningState !== state || state.token !== token) return;
      const elapsed = Math.max(0, now - startTime);
      const cycle = elapsed % PACK_BURST_DURATION_MS;
      const frame = Math.max(
        0,
        Math.min(
          PACK_BURST_FRAME_COUNT - 1,
          Math.floor((cycle / PACK_BURST_DURATION_MS) * PACK_BURST_FRAME_COUNT)
        )
      );
      if (frame !== state.lastFrame) {
        state.lastFrame = frame;
        burst.src = packBurstFrameSrc(frame);
      }
      state.raf = requestAnimationFrame(animateBurst);
    };
    state.raf = requestAnimationFrame(animateBurst);
  }
  const finishReveal = () => {
    if (!packOpeningState || packOpeningState !== state || state.token !== token) return;
    if (state.finishTimer) {
      clearTimeout(state.finishTimer);
      state.finishTimer = 0;
    }
    stampWrap.onanimationend = null;
    if (nextBtn) nextBtn.disabled = false;
  };
  stampWrap.onanimationend = finishReveal;
  state.finishTimer = setTimeout(finishReveal, PACK_STAMP_FLIGHT_MS + 180);
}

$("btnPackNext")?.addEventListener("click", () => {
  const state = packOpeningState;
  const nextBtn = $("btnPackNext");
  if (!state || (nextBtn && nextBtn.disabled)) return;
  if (state.index < state.stamps.length - 1) {
    state.index += 1;
    playPackOpeningReveal();
  } else {
    closePackOpeningModal();
  }
});
$("btnClosePackOpening")?.addEventListener("click", closePackOpeningModal);

function renderPostagePacks() {
  const wrap = $("postagePacks");
  if (!wrap || !me) return;
  wrap.innerHTML = "";
  const atPO = isAtPostOffice();
  for (const pack of postage.packs || []) {
    const card = document.createElement("div");
    card.className = "pack-card";
    const name = document.createElement("div");
    name.className = "pack-name";
    name.textContent = pack.name;
    const desc = document.createElement("div");
    desc.className = "pack-desc";
    desc.textContent = `${pack.stamps} random stamps · weighted by rarity`;
    const cost = document.createElement("div");
    cost.className = "pack-cost";
    setTextWithIcons(cost, `${pack.costCrystals} {crystal}`);
    const btn = document.createElement("button");
    btn.className = "btn primary";
    setTextWithIcons(btn, atPO ? `Buy Pack (${pack.costCrystals} {crystal})` : "Visit Post Office");
    btn.disabled = !atPO || (me.crystals || 0) < pack.costCrystals;
    btn.title = !atPO
      ? "Travel to the Post Office to buy postage packs"
      : (me.crystals || 0) < pack.costCrystals
        ? "Not enough crystals"
        : "";
    btn.addEventListener("click", () => {
      setMsg($("postageMsg"), "Opening pack...", "");
      socketEmitWithErrorTarget("postageMsg", "postage:buy", { packId: pack.id });
    });
    card.append(name, desc, cost, btn);
    wrap.appendChild(card);
  }
}

function sortByPersistedOrder(items, orderIds, getId) {
  const order = Array.isArray(orderIds) ? orderIds : [];
  if (order.length === 0) return items.slice();
  const rank = new Map();
  order.forEach((id, idx) => { if (!rank.has(id)) rank.set(id, idx); });
  return items.slice().sort((a, b) => {
    const ra = rank.has(getId(a)) ? rank.get(getId(a)) : Infinity;
    const rb = rank.has(getId(b)) ? rank.get(getId(b)) : Infinity;
    if (ra === rb) return 0;
    return ra - rb;
  });
}

function cancelPostageReorder() {
  if (!postageReorderDrag) return;
  const d = postageReorderDrag;
  postageReorderDrag = null;
  window.removeEventListener("pointermove", onPostageReorderMove);
  window.removeEventListener("pointerup", endPostageReorder);
  window.removeEventListener("pointercancel", onPostageReorderCancel);
  if (d.ghost) d.ghost.remove();
  if (d.card) d.card.classList.remove("postage-dragging");
  if (d.grid) d.grid.classList.remove("postage-reordering");
  try { d.card?.releasePointerCapture?.(d.pointerId); } catch {}
}

function applyLocalPostageOrder(kind, ids) {
  if (!me || !Array.isArray(ids)) return;
  const visible = new Set(ids);
  if (kind === "stamps") {
    const rest = (Array.isArray(me.stampOrder) ? me.stampOrder : []).filter((id) => !visible.has(id));
    me.stampOrder = [...ids, ...rest];
    socketEmitWithErrorTarget("postageMsg", "postage:reorder", { kind: "stamps", ids: me.stampOrder });
  } else if (kind === "cancelled") {
    const rest = (Array.isArray(me.cancelledOrder) ? me.cancelledOrder : []).filter((id) => !visible.has(id));
    me.cancelledOrder = [...ids, ...rest];
    socketEmitWithErrorTarget("postageMsg", "postage:reorder", { kind: "cancelled", ids: me.cancelledOrder });
  }
}

function createPostageDragGhost(card, rect, clientX, clientY, offsetX, offsetY) {
  const ghost = card.cloneNode(true);
  ghost.classList.remove("postage-dragging");
  ghost.classList.add("postage-drag-ghost");
  ghost.removeAttribute("id");
  ghost.setAttribute("aria-hidden", "true");
  ghost.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  ghost.querySelectorAll(".postage-drag-handle").forEach((el) => el.remove());
  const sourceCanvases = card.querySelectorAll("canvas");
  const ghostCanvases = ghost.querySelectorAll("canvas");
  ghostCanvases.forEach((ghostCanvas, idx) => {
    const sourceCanvas = sourceCanvases[idx];
    if (!sourceCanvas) return;
    ghostCanvas.width = sourceCanvas.width;
    ghostCanvas.height = sourceCanvas.height;
    try {
      ghostCanvas.getContext("2d")?.drawImage(sourceCanvas, 0, 0);
    } catch {}
  });
  ghost.style.width = `${rect.width}px`;
  ghost.style.height = `${rect.height}px`;
  ghost.style.transform = `translate3d(${clientX - offsetX}px, ${clientY - offsetY}px, 0)`;
  return ghost;
}

function onPostageReorderMove(e) {
  const d = postageReorderDrag;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
    const rect = d.card.getBoundingClientRect();
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    d.ghost = createPostageDragGhost(
      d.card,
      rect,
      e.clientX,
      e.clientY,
      d.offsetX,
      d.offsetY
    );
    document.body.appendChild(d.ghost);
    d.card.classList.add("postage-dragging");
    d.grid.classList.add("postage-reordering");
    d.active = true;
    if (activeCollectorBookId) playCollectorBookPopSfx();
    return;
  }
  d.lastX = e.clientX;
  d.lastY = e.clientY;
  if (d.ghost) {
    d.ghost.style.transform = `translate3d(${e.clientX - d.offsetX}px, ${e.clientY - d.offsetY}px, 0)`;
  }
}

function nearestPostageDropSlot(grid, clientX, clientY) {
  const slots = [...grid.querySelectorAll(":scope > .stamp-card.reorderable-stamp-card")];
  if (slots.length === 0) return { slots, index: 0 };
  let bestIndex = 0;
  let bestDist = Infinity;
  for (let i = 0; i < slots.length; i++) {
    const r = slots[i].getBoundingClientRect();
    const inside =
      clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
    if (inside) return { slots, index: i };
    const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
    const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = i;
    }
  }
  return { slots, index: bestIndex };
}

function onPostageReorderCancel(e) {
  const d = postageReorderDrag;
  if (!d) return;
  if (e && e.pointerId !== undefined && e.pointerId !== d.pointerId) return;
  cancelPostageReorder();
}

function endPostageReorder(e) {
  const d = postageReorderDrag;
  if (!d) return;
  if (e && e.pointerId !== undefined && e.pointerId !== d.pointerId) return;
  const wasActive = d.active;
  const card = d.card;
  const grid = d.grid;
  const kind = d.kind;
  const pointerId = d.pointerId;
  const dropX = Number.isFinite(e?.clientX) ? e.clientX : d.lastX;
  const dropY = Number.isFinite(e?.clientY) ? e.clientY : d.lastY;
  postageReorderDrag = null;
  window.removeEventListener("pointermove", onPostageReorderMove);
  window.removeEventListener("pointerup", endPostageReorder);
  window.removeEventListener("pointercancel", onPostageReorderCancel);
  if (d.ghost) d.ghost.remove();
  card.classList.remove("postage-dragging");
  grid.classList.remove("postage-reordering");
  try { card.releasePointerCapture?.(pointerId); } catch {}
  if (!wasActive) return;
  const dropEl = document.elementFromPoint(dropX, dropY);
  const slotEl = dropEl?.closest?.(".collector-book-slot");
  const bookPanel = dropEl?.closest?.("#collectorBookPanel");
  if (slotEl || bookPanel) {
    const sourceKind = kind === "stamps" ? "stamp" : "cancelled";
    const sourceId = card.dataset.reorderId || "";
    const sourceStampId = card.dataset.stampId || (kind === "stamps" ? sourceId : "");
    if (slotEl?.dataset.filled === "1") {
      setMsg($("collectorBookMsg"), "That collector book slot is already filled.", "error");
      return;
    }
    const bookId = slotEl?.dataset.bookId || activeCollectorBookId;
    const book = collectorBooks.find((b) => b.id === bookId);
    let slotIndex = slotEl ? Number(slotEl.dataset.slotIndex) : null;
    if (slotIndex == null && book) {
      const match = (Array.isArray(book.slots) ? book.slots : []).find(
        (slot) => !slot.filled && slot.stampId === sourceStampId
      );
      if (match) slotIndex = match.index;
    }
    if (!book || slotIndex == null || !Number.isInteger(slotIndex)) {
      setMsg($("collectorBookMsg"), "Drop that stamp on its empty collector book slot.", "error");
      return;
    }
    setMsg($("collectorBookMsg"), "", "");
    const targetSlot = Array.isArray(book.slots) ? book.slots.find((slot) => slot.index === slotIndex) : null;
    const targetStampId = slotEl?.dataset.stampId || targetSlot?.stampId || "";
    socketEmitWithErrorTarget("collectorBookMsg", "collectorBook:place", {
      bookId: book.id,
      slotIndex,
      sourceKind,
      sourceId,
    });
    if (targetStampId === sourceStampId) playCollectorBookPopSfx();
    return;
  }
  const beforeIds = [...grid.querySelectorAll(":scope > .stamp-card.reorderable-stamp-card")]
    .map((el) => el.dataset.reorderId)
    .filter((id) => typeof id === "string" && id.length > 0);
  const { slots, index } = nearestPostageDropSlot(grid, dropX, dropY);
  const otherCards = slots.filter((el) => el !== card);
  const reference = otherCards[index] || null;
  if (reference) grid.insertBefore(card, reference);
  else grid.appendChild(card);
  const ids = [...grid.querySelectorAll(":scope > .stamp-card.reorderable-stamp-card")]
    .map((el) => el.dataset.reorderId)
    .filter((id) => typeof id === "string" && id.length > 0);
  if (ids.length > 1 && ids.join("|") !== beforeIds.join("|")) {
    applyLocalPostageOrder(kind, ids);
  }
}

function startPostageCardReorder(e, card, grid, kind) {
  if (postageReorderDrag) return;
  if (e.pointerType === "mouse" && e.button !== 0) return;
  if (e.pointerType !== "mouse" && e.button !== 0 && e.pointerType !== "touch" && e.pointerType !== "pen") return;
  const onHandle = !!(e.target.closest && e.target.closest(".postage-drag-handle"));
  if (e.pointerType !== "mouse" && !onHandle) return;
  if (e.target.closest && e.target.closest("button")) return;
  e.preventDefault();
  const rect = card.getBoundingClientRect();
  postageReorderDrag = {
    card,
    grid,
    kind,
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    active: false,
    ghost: null,
    offsetX: e.clientX - rect.left,
    offsetY: e.clientY - rect.top,
    lastX: e.clientX,
    lastY: e.clientY,
  };
  try { card.setPointerCapture?.(e.pointerId); } catch {}
  window.addEventListener("pointermove", onPostageReorderMove);
  window.addEventListener("pointerup", endPostageReorder);
  window.addEventListener("pointercancel", onPostageReorderCancel);
}

function decoratePostageReorderCard(card, id, kind, grid) {
  card.classList.add("reorderable-stamp-card");
  card.dataset.reorderId = id;
  card.dataset.reorderKind = kind;
  const handle = document.createElement("span");
  handle.className = "postage-drag-handle";
  handle.title = "Drag to reorder";
  handle.setAttribute("aria-label", "Drag to reorder");
  card.appendChild(handle);
  card.addEventListener("pointerdown", (e) => startPostageCardReorder(e, card, grid, kind));
  return card;
}

function refreshPostageUI() {
  cancelPostageReorder();
  const loc = $("postageLocation");
  if (loc) {
    const person = currentPerson();
    if (!postOffice) {
      loc.textContent = "Post Office location unavailable.";
    } else if (isAtPostOffice()) {
      loc.innerHTML = `<b>You are at the Post Office.</b><br><span class="muted">Open the <b>YOU ARE HERE</b> tab to buy postage packs.</span>`;
    } else if (person?.aboard) {
      loc.innerHTML = `<b>You are riding the train to ${escapeHtml(stationName(person.ridingTo))}.</b><br><span class="muted">Postage packs are sold at the <b>Post Office</b>. Travel there to buy them.</span>`;
    } else {
      loc.innerHTML = `<b>You are at ${escapeHtml(stationName(person?.stationId))}.</b><br><span class="muted">Postage packs are sold at the <b>Post Office</b>. Travel there to buy them.</span>`;
    }
  }
  renderPostagePacks();

  const odds = $("postageOdds");
  if (odds && postage.rarities.length) {
    odds.innerHTML = "";
    const now = gameNow();
    const discontinuedAt = Number(postage.gweirdoDiscontinuedAt);
    const gweirdosAvailable = !Number.isFinite(discontinuedAt) || now < discontinuedAt;
    const rarityRows = postage.rarities
      .map((rarity) => ({
        rarity,
        stamps: postage.stamps.filter(
          (stamp) =>
            stamp.rarity === rarity.id && (stamp.playerMade || gweirdosAvailable)
        ),
      }))
      .filter((row) => row.stamps.length > 0);
    if (rarityRows.length > 0) {
      const totalWeight = rarityRows.reduce(
        (sum, row) => sum + Math.max(0, Number(row.rarity.weight) || 0),
        0
      );
      const prefix = document.createElement("span");
      prefix.textContent = "Rarity table per pack: ";
      odds.appendChild(prefix);
      rarityRows.forEach((row, idx) => {
        if (idx > 0) {
          const sep = document.createElement("span");
          sep.className = "rarity-odds-sep";
          sep.textContent = " · ";
          odds.appendChild(sep);
        }
        const r = row.rarity;
        const group = document.createElement("span");
        group.className = "rarity-odds-group";
        group.appendChild(makeStarsElement(r.id, "rarity-stars"));
        const rawWeight = Math.max(0, Number(r.weight) || 0);
        const pct = totalWeight > 0 ? Math.round((rawWeight / totalWeight) * 100) : 0;
        const text = document.createElement("span");
        text.textContent = `${pct}% (${row.stamps.length} stamps)`;
        group.appendChild(text);
        odds.appendChild(group);
      });
    }
  }

  const grid = $("stampInventory");
  if (grid && me) {
    grid.innerHTML = "";
    const entries = sortByPersistedOrder(
      postage.stamps
        .filter((s) => (me.stamps?.[s.id] || 0) > 0)
        .sort((a, b) => {
          const ra = RARITY_ORDER.indexOf(a.rarity);
          const rb = RARITY_ORDER.indexOf(b.rarity);
          if (ra !== rb) return ra - rb;
          return a.id.localeCompare(b.id);
        }),
      me.stampOrder,
      (s) => s.id
    );
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted small";
      empty.textContent = "No stamps yet - visit the Post Office to buy packs.";
      grid.appendChild(empty);
    } else {
      for (const stamp of entries) {
        const card = document.createElement("div");
        card.className = "stamp-card";
        const count = me.stamps[stamp.id];
        card.dataset.stampId = stamp.id;
        card.appendChild(makeStampElement(stamp, { count, showName: true, showStars: true }));
        const stars = rarityStars(stamp.rarity);
        card.setAttribute("aria-label", `${stamp.name}, ${stars.length} star rarity, ${count} owned`);
        decoratePostageReorderCard(card, stamp.id, "stamps", grid);
        grid.appendChild(card);
      }
    }
  }

  const cancelledGrid = $("cancelledStampInventory");
  if (cancelledGrid && me) {
    cancelledGrid.innerHTML = "";
    const collectibles = Array.isArray(me.cancelledStamps) ? me.cancelledStamps : [];
    const valid = sortByPersistedOrder(
      collectibles.filter((item) => stampMeta(item.stampId)),
      me.cancelledOrder,
      (item) => item.id
    );
    if (valid.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted small";
      empty.textContent = "No cancelled stamps yet - lift stamps from postcards in your Pocket.";
      cancelledGrid.appendChild(empty);
    } else {
      for (const item of valid) {
        const card = makeCancelledStampCard(item);
        card.dataset.stampId = item.stampId;
        decoratePostageReorderCard(card, item.id, "cancelled", cancelledGrid);
        cancelledGrid.appendChild(card);
      }
    }
  }
  renderCollectorBooks();
}

const BOOK_COLOR_SCHEMES = [
  { base: "#ff004d", light: "#ff77a8", dark: "#be1250" },
  { base: "#ffa300", light: "#ffccaa", dark: "#742f29" },
  { base: "#ffec27", light: "#fff1e8", dark: "#ffa300" },
  { base: "#00e436", light: "#a8e72e", dark: "#008751" },
  { base: "#29adff", light: "#c2c3c7", dark: "#065ab5" },
  { base: "#83769c", light: "#c2c3c7", dark: "#754665" },
  { base: "#ff77a8", light: "#fff1e8", dark: "#be1250" },
  { base: "#ab5236", light: "#ffccaa", dark: "#742f29" },
  { base: "#00b543", light: "#a8e72e", dark: "#008751" },
  { base: "#754665", light: "#ffccaa", dark: "#422136" },
];
const bookArtCache = new Map();
const bookMaskImage = new Image();
let bookMaskReady = false;

function bookHashString(value) {
  const str = String(value || "");
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function bookArtCacheKey(seriesKey, fallbackArt) {
  const baseKey = String(seriesKey || "book").split("#")[0];
  return `${baseKey}|${bookHashString(fallbackArt)}`;
}

function updateBookArtDom(key, url) {
  document.querySelectorAll("img[data-book-art-key]").forEach((img) => {
    if (img.dataset.bookArtKey === key) img.src = url;
  });
}

function bookHexToRgb(hex) {
  const h = String(hex || "#000000").replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16) || 0,
    parseInt(h.slice(2, 4), 16) || 0,
    parseInt(h.slice(4, 6), 16) || 0,
  ];
}

// Stamp art used as a placeholder in collector books is reduced to a heavy
// two-tone ordered dither so it reads as an empty slot preview, not a stamp.
const BOOK_PLACEHOLDER_DITHER_LIGHT = [194, 195, 199];
const BOOK_PLACEHOLDER_DITHER_DARK = [95, 87, 79];
const BOOK_PLACEHOLDER_BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];
const bookPlaceholderArtCache = new Map();
const BOOK_PLACEHOLDER_TRANSPARENT =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function ditherPlaceholderImageData(imageData, width, height) {
  const data = imageData.data;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 16) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
        continue;
      }
      const lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
      const threshold = (BOOK_PLACEHOLDER_BAYER_4X4[(y % 4) * 4 + (x % 4)] + 0.5) / 16;
      const color = lum > threshold ? BOOK_PLACEHOLDER_DITHER_LIGHT : BOOK_PLACEHOLDER_DITHER_DARK;
      data[i] = color[0];
      data[i + 1] = color[1];
      data[i + 2] = color[2];
      data[i + 3] = 255;
    }
  }
  return imageData;
}

function makeDitheredPlaceholderCanvas(img, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext("2d");
  if (!c) return canvas;
  c.imageSmoothingEnabled = false;
  c.drawImage(img, 0, 0, width, height);
  const imageData = c.getImageData(0, 0, width, height);
  ditherPlaceholderImageData(imageData, width, height);
  c.putImageData(imageData, 0, 0);
  return canvas;
}

function getDitheredPlaceholderStampUrl(src) {
  const key = String(src || "");
  if (!key) return BOOK_PLACEHOLDER_TRANSPARENT;
  const cached = bookPlaceholderArtCache.get(key);
  if (cached) return cached.url || BOOK_PLACEHOLDER_TRANSPARENT;
  const entry = { url: "" };
  bookPlaceholderArtCache.set(key, entry);
  const img = new Image();
  img.onload = () => {
    try {
      const canvas = makeDitheredPlaceholderCanvas(img, 64, 64);
      entry.url = canvas.toDataURL("image/png");
      document.querySelectorAll("img[data-placeholder-dither-src]").forEach((el) => {
        if (el.dataset.placeholderDitherSrc === key) el.src = entry.url;
      });
    } catch {}
  };
  img.src = key;
  return BOOK_PLACEHOLDER_TRANSPARENT;
}

function generateBookArtDataUrl(seriesKey, stampArt) {
  return new Promise((resolve, reject) => {
    const stamp = new Image();
    stamp.onerror = () => reject(new Error("Could not load stamp cover art"));
    stamp.onload = () => {
      try {
        const size = 32;
        const maskCanvas = document.createElement("canvas");
        maskCanvas.width = size;
        maskCanvas.height = size;
        const mctx = maskCanvas.getContext("2d");
        if (!mctx) return reject(new Error("No canvas context"));
        mctx.imageSmoothingEnabled = false;
        mctx.drawImage(bookMaskImage, 0, 0, size, size);
        const maskData = mctx.getImageData(0, 0, size, size).data;

        const scheme = BOOK_COLOR_SCHEMES[
          bookHashString(String(seriesKey || "book").split("#")[0]) % BOOK_COLOR_SCHEMES.length
        ];
        const palette = {
          outline: bookHexToRgb("#291814"),
          base: bookHexToRgb(scheme.base),
          light: bookHexToRgb(scheme.light),
          dark: bookHexToRgb(scheme.dark),
        };
        const out = new ImageData(size, size);
        const putPixel = (x, y, rgb) => {
          if (x < 0 || y < 0 || x >= size || y >= size) return;
          const i = (y * size + x) * 4;
          out.data[i] = rgb[0];
          out.data[i + 1] = rgb[1];
          out.data[i + 2] = rgb[2];
          out.data[i + 3] = 255;
        };

        // The 24x24 stamp art is placed at (4, 1), behind the book mask.
        const artCanvas = document.createElement("canvas");
        artCanvas.width = size;
        artCanvas.height = size;
        const actx = artCanvas.getContext("2d");
        if (!actx) return reject(new Error("No canvas context"));
        actx.imageSmoothingEnabled = false;
        actx.drawImage(stamp, 4, 1, 24, 24);
        const artData = actx.getImageData(0, 0, size, size).data;

        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            const i = (y * size + x) * 4;
            const r = maskData[i];
            const g = maskData[i + 1];
            const b = maskData[i + 2];
            const a = maskData[i + 3];
            if (a < 16) {
              // Transparent mask opening: reveal the 24x24 stamp art cover.
              if (artData[i + 3] >= 128) {
                putPixel(x, y, [artData[i], artData[i + 1], artData[i + 2]]);
              }
              continue;
            }
            const isGreenBackground = r <= 8 && g >= 220 && b <= 70;
            if (isGreenBackground) continue;
            const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
            if (hex === "#000000") putPixel(x, y, palette.outline);
            else if (y >= 26) {
              if (hex === "#fff1e8" || hex === "#c2c3c7") putPixel(x, y, palette.light);
              else if (hex === "#ffccaa") putPixel(x, y, palette.base);
              else putPixel(x, y, palette.dark);
            } else if (hex === "#83769c") putPixel(x, y, palette.dark);
            else if (hex === "#fff1e8" || hex === "#c2c3c7") putPixel(x, y, palette.light);
            else putPixel(x, y, palette.dark);
          }
        }

        const outCanvas = document.createElement("canvas");
        outCanvas.width = size;
        outCanvas.height = size;
        const octx = outCanvas.getContext("2d");
        if (!octx) return reject(new Error("No canvas context"));
        octx.putImageData(out, 0, 0);
        resolve(outCanvas.toDataURL("image/png"));
      } catch (err) {
        reject(err);
      }
    };
    stamp.src = stampArt;
  });
}

function getBookArtUrl(seriesKey, fallbackArt) {
  const fallback = fallbackArt || "/assets/stamp.png";
  const key = bookArtCacheKey(seriesKey, fallback);
  let entry = bookArtCache.get(key);
  if (entry) return entry.url;
  entry = { url: fallback, key };
  bookArtCache.set(key, entry);
  if (bookMaskReady) {
    generateBookArtDataUrl(seriesKey, fallback)
      .then((url) => {
        entry.url = url;
        updateBookArtDom(key, url);
      })
      .catch(() => {});
  }
  return entry.url;
}

bookMaskImage.onload = () => {
  bookMaskReady = true;
  bookArtCache.clear();
  if (catalogModalOpen) renderCourrierCatalogModal();
  renderCollectorBooks();
  if (activeCollectorBookId) renderCollectorBookPanel();
};
bookMaskImage.src = "/assets/book-mask.png";

function openCourrierCatalogModal() {
  const modal = $("courrierCatalogModal");
  if (!modal) return;
  catalogModalOpen = true;
  modal.style.display = "flex";
  renderCourrierCatalogModal();
  const first = modal.querySelector("#btnCatalogOrderForm");
  (first || $("btnCloseCourrierCatalog"))?.focus();
}

function closeCourrierCatalogModal() {
  catalogModalOpen = false;
  catalogPendingOpen = false;
  const modal = $("courrierCatalogModal");
  if (modal) modal.style.display = "none";
  const msg = $("courrierCatalogMsg");
  if (msg) setMsg(msg, "", "");
}

function renderCourrierCatalogModal() {
  const list = $("courrierCatalogList");
  if (!list) return;
  const titleEl = $("courrierCatalogTitle");
  if (titleEl) {
    titleEl.textContent = catalogState.issueDate
      ? `Chippy's Mailorder Catalog - Issue ${catalogState.issueDate}`
      : "Chippy's Mailorder Catalog";
  }
  const info = $("courrierCatalogInfo");
  if (info) {
    info.textContent = catalogState.issueDate
      ? `Mailorder issue date: ${catalogState.issueDate} · all items cost 1 stamp each`
      : "all items cost 1 stamp each";
  }
  list.innerHTML = "";
  const items = Array.isArray(catalogState.items) ? catalogState.items : [];
  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "courrier-catalog-empty";
    empty.textContent = "No items are available in this mailorder issue.";
    list.appendChild(empty);
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "courrier-catalog-item";
    const art = document.createElement("img");
    art.className = "courrier-catalog-art";
    if (item.kind === "book") {
      art.classList.add("book-art");
      art.dataset.bookArtKey = bookArtCacheKey(item.seriesKey, item.art);
      art.src = getBookArtUrl(item.seriesKey, item.art);
    } else {
      art.src = item.art || "/assets/stamp.png";
    }
    art.alt = "";
    art.draggable = false;
    const infoWrap = document.createElement("div");
    infoWrap.className = "courrier-catalog-info";
    const name = document.createElement("div");
    name.className = "courrier-catalog-name";
    name.textContent = item.formName || item.name || "Catalog Item";
    const meta = document.createElement("div");
    meta.className = "courrier-catalog-meta";
    if (item.desc) {
      meta.textContent = item.desc;
    } else if (item.kind === "book") {
      meta.textContent = `${Number(item.slotCount) || 0} slot collector book`;
    } else {
      const count = Number(item.trackCount) || 0;
      meta.textContent = `${count} track${count === 1 ? "" : "s"} cassette`;
    }
    infoWrap.append(name, meta);
    row.append(art, infoWrap);
    list.appendChild(row);
  }
  const orderRow = document.createElement("div");
  orderRow.className = "courrier-catalog-order-row";
  if (catalogState.bizAttached) {
    const attachedBiz = document.createElement("div");
    attachedBiz.className = "courrier-catalog-attached-biz";
    const attachedBizImg = document.createElement("img");
    attachedBizImg.className = "courrier-catalog-attached-biz-img";
    attachedBizImg.src = "/assets/postcard-biz-postage-side.png";
    attachedBizImg.alt = "Attached Biz postcard";
    attachedBizImg.draggable = false;
    attachedBiz.appendChild(attachedBizImg);
    const orderBtn = document.createElement("button");
    orderBtn.type = "button";
    orderBtn.id = "btnCatalogOrderForm";
    orderBtn.className = "btn primary";
    orderBtn.textContent = "Order";
    orderBtn.title = "Fill out a mailorder postcard";
    orderBtn.addEventListener("click", () =>
      requestMailorderOrderForm(catalogState.issueDate, catalogState.slot)
    );
    orderRow.append(attachedBiz, orderBtn);
  } else {
    const note = document.createElement("div");
    note.className = "courrier-catalog-detached-note";
    note.textContent = "The order form has already been detached.";
    orderRow.appendChild(note);
  }
  list.appendChild(orderRow);
}

function imageDataMatches(baseline) {
  if (!baseline || !artCanvas) return true;
  const current = artCanvas.getContext("2d").getImageData(0, 0, artCanvas.width, artCanvas.height).data;
  const base = baseline.data;
  if (current.length !== base.length) return false;
  for (let i = 0; i < current.length; i += 4) {
    if (
      current[i] !== base[i] ||
      current[i + 1] !== base[i + 1] ||
      current[i + 2] !== base[i + 2] ||
      current[i + 3] !== base[i + 3]
    ) {
      return false;
    }
  }
  return true;
}

function postcardEditorHasEdits() {
  if (reusedPocketCard) return true;
  if (affixedStampId) return true;
  if (mailorderStampSlots.some(Boolean)) return true;
  if (activeTextEdit || polygonDraft || drawing) return true;
  const sel = $("stationSelect");
  if (sel && editorBaselineDestination && sel.value !== editorBaselineDestination) return true;
  if (editorCanvasBaseline && !imageDataMatches(editorCanvasBaseline)) return true;
  if (editorPostageBaseline && postageStyleCanvas) {
    const current = postageStyleCanvas.getContext("2d").getImageData(0, 0, postageStyleCanvas.width, postageStyleCanvas.height).data;
    const baseline = editorPostageBaseline.data;
    if (current.length !== baseline.length) return true;
    for (let i = 0; i < current.length; i += 4) {
      if (
        current[i] !== baseline[i] ||
        current[i + 1] !== baseline[i + 1] ||
        current[i + 2] !== baseline[i + 2] ||
        current[i + 3] !== baseline[i + 3]
      ) {
        return true;
      }
    }
  }
  return false;
}

function captureEditorBaseline() {
  if (!artCanvas) return;
  const artCtx = artCanvas.getContext("2d");
  editorCanvasBaseline = artCtx ? artCtx.getImageData(0, 0, artCanvas.width, artCanvas.height) : null;
  if (isPaperStyleEditorMode() && isCustomPaper(activePostcardPaper()) && postageStyleCanvas) {
    const postageCtx = postageStyleCanvas.getContext("2d");
    editorPostageBaseline = postageCtx
      ? postageCtx.getImageData(0, 0, postageStyleCanvas.width, postageStyleCanvas.height)
      : null;
  } else {
    editorPostageBaseline = null;
  }
  const sel = $("stationSelect");
  editorBaselineDestination = sel ? sel.value : "";
}

function openEditorConflictModal() {
  const modal = $("editorConflictModal");
  if (!modal) return;
  modal.style.display = "flex";
  $("btnConflictPocket")?.focus();
}

function closeEditorConflictModal() {
  const modal = $("editorConflictModal");
  if (modal) modal.style.display = "none";
}

function cancelEditorConflictModal() {
  pendingOrderFormIssueDate = "";
  pendingOrderFormSlot = null;
  closeEditorConflictModal();
}

function selectMailorderDestination() {
  const sel = $("stationSelect");
  if (!sel) return;
  const value = String(clubhouseLoc?.id ?? -4);
  if (![...sel.options].some((opt) => opt.value === value)) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = "Chippy's Mailorder Catalog";
    sel.appendChild(opt);
  }
  sel.value = value;
}

function beginBlankPostcardEdit(slot, styleId = null, { paperStyleEditor = false } = {}) {
  const item = Array.isArray(pocketSlots) ? pocketSlots[slot] : null;
  const id = normalizePostcardPaper(styleId || item?.styleId || "alpha");
  avoidAutomaticBizPaper = false;
  const editingStyle = !!paperStyleEditor && isCustomPaper(id);
  if (editingStyle) {
    if (
      !item ||
      item.kind !== "paper_style" ||
      normalizePostcardPaper(item.styleId) !== id
    ) {
      return;
    }
  } else if (postcardPaperStock(id) <= 0) {
    return;
  }
  composerPaper = id;
  composerBlankSlot = slot;
  resetPostcard(true);
  paperStyleEditorActive = !!paperStyleEditor && isCustomPaper(id);
  setCropMarksVisible(paperStyleEditorActive);
  prepareEditorCanvasForPaper(id);
  refreshPostcardEditorAccess();
  captureEditorBaseline();
  setMsg($("letterMsg"), "", "");
  const postcardTab = document.querySelector('.tab[data-tab="letter"]');
  if (postcardTab && !postcardTab.classList.contains("active")) postcardTab.click();
}

function beginMailorderOrderForm(blankSlot = null) {
  avoidAutomaticBizPaper = false;
  const items = Array.isArray(catalogState.items) && catalogState.items.length > 0
    ? catalogState.items.slice()
    : currentCmcItems();
  closeEditorConflictModal();
  closeCourrierCatalogModal();
  composerPaper = "biz";
  composerBlankSlot = blankSlot != null ? blankSlot : (blankPostcardSlotsForStyle("biz")[0] ?? null);
  resetPostcard(true);
  mailorderFormItemIds = items.map((item) => String(item?.id || "")).filter(Boolean).slice(0, 5);
  drawMailorderFormTemplate(items);
  selectMailorderDestination();
  refreshPostcardEditorAccess();
  captureEditorBaseline();
  setMsg($("letterMsg"), "", "");
  const postcardTab = document.querySelector('.tab[data-tab="letter"]');
  if (postcardTab && !postcardTab.classList.contains("active")) postcardTab.click();
}

function catalogIssueBizAttached(issueDate, slot = catalogState.slot) {
  const date = String(issueDate || "");
  if (!date) return false;
  if (catalogState.issueDate !== date) return false;
  if (slot != null && catalogState.slot != null && Number(slot) !== catalogState.slot) return false;
  return !!catalogState.bizAttached;
}

function requestCatalogBizDetach(issueDate, slot = catalogState.slot) {
  const date = String(issueDate || "");
  if (!date || pendingDetachCatalogBizIssueDate) return;
  const slotValue = slot != null && Number.isInteger(Number(slot)) ? Number(slot) : null;
  pendingOrderFormIssueDate = date;
  pendingOrderFormSlot = slotValue;
  pendingDetachCatalogBizIssueDate = date;
  const orderBtn = $("btnCatalogOrderForm");
  if (orderBtn) orderBtn.disabled = true;
  socketEmitWithErrorTarget("courrierCatalogMsg", "catalog:detach-biz", {
    issueDate: date,
    ...(slotValue != null ? { slot: slotValue } : {}),
  });
}

function requestMailorderOrderForm(issueDate = catalogState.issueDate, slot = catalogState.slot) {
  const date = String(issueDate || "");
  if (!catalogIssueBizAttached(date, slot)) return;
  pendingOrderFormIssueDate = date;
  pendingOrderFormSlot = slot != null && Number.isInteger(Number(slot)) ? Number(slot) : null;
  if (postcardEditorHasEdits()) {
    openEditorConflictModal();
    return;
  }
  requestCatalogBizDetach(date, pendingOrderFormSlot);
}

function conflictPocketAndOpenOrderForm() {
  closeEditorConflictModal();
  pendingOpenOrderFormAfterPocket = true;
  const btn = $("btnPocketPostcard");
  if (btn && !btn.disabled) {
    btn.click();
  } else {
    pendingOpenOrderFormAfterPocket = false;
  }
}

function conflictRecycleAndOpenOrderForm() {
  closeEditorConflictModal();
  if (reusedPocketCard && reusedPocketCard.letterId) {
    const slot = Number(reusedPocketCard.slot);
    if (Number.isInteger(slot) && slot >= 0) {
      pendingOpenOrderFormAfterRecycle = true;
      socketEmitWithErrorTarget("letterMsg", "pocket:recycle", { slot });
      return;
    }
  }
  resetPostcard();
  const issueDate = pendingOrderFormIssueDate;
  if (issueDate) requestCatalogBizDetach(issueDate, pendingOrderFormSlot);
  else beginMailorderOrderForm();
}

$("btnConflictPocket")?.addEventListener("click", conflictPocketAndOpenOrderForm);
$("btnConflictRecycle")?.addEventListener("click", conflictRecycleAndOpenOrderForm);
$("btnConflictCancel")?.addEventListener("click", cancelEditorConflictModal);
$("editorConflictModal")?.addEventListener("click", (e) => {
  if (e.target === $("editorConflictModal")) cancelEditorConflictModal();
});
$("btnCloseCourrierCatalog")?.addEventListener("click", closeCourrierCatalogModal);
$("courrierCatalogModal")?.addEventListener("click", (e) => {
  if (e.target === $("courrierCatalogModal")) closeCourrierCatalogModal();
});

function closeCatalogPickupModal() {
  const modal = $("catalogPickupModal");
  if (modal) modal.style.display = "none";
}

function playCatalogPickupAnimation(issueDate, slot = null) {
  const modal = $("catalogPickupModal");
  if (!modal) return;
  pickedCatalogIssueDate = issueDate;
  pickedCatalogSlot = slot != null && Number.isInteger(Number(slot)) ? Number(slot) : null;
  const art = $("catalogPickupArt");
  const text = $("catalogPickupText");
  if (art) {
    art.removeAttribute("data-book-art-key");
    art.src = "/assets/cmc.png";
    art.alt = "Chippy's Mailorder Catalog";
  }
  if (text) text.textContent = `Chippy's Mailorder Catalog - Issue ${issueDate}`;
  modal.style.display = "flex";
  const card = modal.querySelector(".catalog-pickup-card");
  if (card) {
    card.style.animation = "none";
    void card.offsetWidth;
    card.style.animation = "";
  }
}

$("btnOpenPickedCatalog")?.addEventListener("click", () => {
  const issueDate = pickedCatalogIssueDate;
  const slot = pickedCatalogSlot;
  closeCatalogPickupModal();
  if (!issueDate) return;
  catalogPendingOpen = true;
  socketEmitWithErrorTarget("pocketMsg", "catalog:read", {
    issueDate,
    ...(slot != null ? { slot } : {}),
  });
});
$("btnCloseCatalogPickup")?.addEventListener("click", closeCatalogPickupModal);
$("catalogPickupModal")?.addEventListener("click", (e) => {
  if (e.target === $("catalogPickupModal")) closeCatalogPickupModal();
});


function collectorBookFilledCount(book) {
  if (!book || !Array.isArray(book.slots)) return 0;
  return book.slots.filter((slot) => slot && slot.filled).length;
}

function renderCollectorBooks() {
  const list = $("collectorBooksList");
  if (!list) return;
  list.innerHTML = "";
  if (!Array.isArray(collectorBooks) || collectorBooks.length === 0) {
    const empty = document.createElement("div");
    empty.className = "collector-books-empty";
    empty.textContent = "No Stamp Collector Books yet. Pick up Chippy's Mailorder Catalog at the Post Office.";
    list.appendChild(empty);
    return;
  }
  for (const book of collectorBooks) {
    const card = document.createElement("div");
    card.className = "collector-book-card";
    card.dataset.bookId = book.id;
    const firstStampArt = stampMeta(book.stampIds?.[0])?.art || "/assets/stamp.png";
    const bookArt = document.createElement("img");
    bookArt.className = "collector-book-card-art";
    bookArt.alt = "";
    bookArt.draggable = false;
    bookArt.dataset.bookArtKey = bookArtCacheKey(book.seriesKey, firstStampArt);
    bookArt.src = getBookArtUrl(book.seriesKey, firstStampArt);
    const info = document.createElement("div");
    info.className = "collector-book-card-info";
    const name = document.createElement("div");
    name.className = "collector-book-card-name";
    name.textContent = book.name || "Stamp Collector Book";
    const progress = document.createElement("div");
    progress.className = "collector-book-card-progress";
    const total = Array.isArray(book.stampIds) ? book.stampIds.length : 0;
    progress.textContent = `${collectorBookFilledCount(book)} / ${total} slots filled`;
    info.append(name, progress);
    const actions = document.createElement("div");
    actions.className = "collector-book-card-actions";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn small primary collector-book-open-btn";
    const open = activeCollectorBookId === book.id;
    btn.textContent = open ? "Close" : "Open";
    btn.addEventListener("click", () => {
      if (activeCollectorBookId === book.id) closeCollectorBook();
      else openCollectorBook(book.id);
    });
    const unequipBtn = document.createElement("button");
    unequipBtn.type = "button";
    unequipBtn.className = "btn small collector-book-unequip-btn";
    unequipBtn.textContent = "Unequip";
    unequipBtn.title = "Unequip this collector book back to your pocket";
    unequipBtn.addEventListener("click", () => {
      setMsg($("collectorBookMsg"), "", "");
      socketEmitWithErrorTarget("collectorBookMsg", "collectorBook:unequip", { bookId: book.id });
    });
    actions.append(btn, unequipBtn);
    card.append(bookArt, info, actions);
    list.appendChild(card);
  }
}

function renderCollectorBookPanel() {
  const panel = $("collectorBookPanel");
  const title = $("collectorBookPanelTitle");
  const body = $("collectorBookPanelBody");
  if (!panel || !title || !body) return;
  const book = collectorBooks.find((b) => b.id === activeCollectorBookId);
  if (!book) {
    closeCollectorBook();
    return;
  }
  title.textContent = book.name || "Stamp Collector Book";
  const panelArt = $("collectorBookPanelArt");
  if (panelArt) {
    const firstStampArt = stampMeta(book.stampIds?.[0])?.art || "/assets/stamp.png";
    panelArt.dataset.bookArtKey = bookArtCacheKey(book.seriesKey, firstStampArt);
    panelArt.src = getBookArtUrl(book.seriesKey, firstStampArt);
  }
  body.innerHTML = "";
  const grid = document.createElement("div");
  grid.className = "collector-book-slots";
  const slots = Array.isArray(book.slots)
    ? book.slots
    : (Array.isArray(book.stampIds) ? book.stampIds : []).map((stampId, index) => ({
        index,
        stampId,
        filled: false,
      }));
  for (const slot of slots) {
    const meta = stampMeta(slot.stampId);
    const slotEl = document.createElement("div");
    slotEl.className = "collector-book-slot " + (slot.filled ? "filled" : "empty");
    slotEl.dataset.bookId = book.id;
    slotEl.dataset.slotIndex = String(slot.index);
    slotEl.dataset.stampId = slot.stampId;
    slotEl.dataset.filled = slot.filled ? "1" : "0";
    const num = document.createElement("span");
    num.className = "collector-book-slot-num";
    num.textContent = `#${slot.index + 1}`;
    const stampWrap = document.createElement("div");
    stampWrap.className = "collector-book-slot-stamp";
    if (meta) {
      const stampEl = makeStampElement(meta, { placeholder: !slot.filled });
      if (slot.filled && slot.kind === "cancelled" && slot.cancel) {
        stampEl.appendChild(makeCancelMark(slot.cancel, { keep: true }));
      }
      stampWrap.appendChild(stampEl);
    }
    const name = document.createElement("span");
    name.className = "collector-book-slot-name";
    name.textContent = meta?.name || slot.stampId;
    slotEl.append(num, stampWrap, name);
    if (slot.filled) {
      slotEl.title = `${meta?.name || slot.stampId} - drag back to the postage area to remove`;
      slotEl.addEventListener("pointerdown", (e) => startCollectorBookSlotDrag(e, book, slot, slotEl));
    } else {
      slotEl.title = `Slot ${slot.index + 1}: ${meta?.name || slot.stampId} (empty)`;
    }
    grid.appendChild(slotEl);
  }
  body.appendChild(grid);
}

function openCollectorBook(bookId) {
  if (!collectorBooks.some((book) => book.id === bookId)) return;
  activeCollectorBookId = bookId;
  document.getElementById("app")?.classList.add("book-open");
  document.querySelector(".layout")?.classList.add("book-open");
  const panel = $("collectorBookPanel");
  if (panel) panel.style.display = "flex";
  renderCollectorBookPanel();
  renderCollectorBooks();
  requestAnimationFrame(() => {
    if (phaserScene) phaserScene.fitCamera();
    if (selectedStationId != null) scheduleBuildingPopupPosition();
  });
}

function closeCollectorBook() {
  if (collectorBookDrag) cleanupCollectorBookDrag();
  activeCollectorBookId = null;
  document.getElementById("app")?.classList.remove("book-open");
  document.querySelector(".layout")?.classList.remove("book-open");
  const panel = $("collectorBookPanel");
  if (panel) panel.style.display = "none";
  const body = $("collectorBookPanelBody");
  if (body) body.innerHTML = "";
  renderCollectorBooks();
  requestAnimationFrame(() => {
    if (phaserScene) phaserScene.fitCamera();
    if (selectedStationId != null) scheduleBuildingPopupPosition();
  });
}

function cleanupCollectorBookDrag() {
  const d = collectorBookDrag;
  if (!d) return;
  collectorBookDrag = null;
  window.removeEventListener("pointermove", d.onMove);
  window.removeEventListener("pointerup", d.onUp);
  window.removeEventListener("pointercancel", d.onCancel);
  if (d.ghost) d.ghost.remove();
  if (d.slotEl) d.slotEl.classList.remove("dragging");
}

function startCollectorBookSlotDrag(e, book, slot, slotEl) {
  if (!slot.filled) return;
  if (e.pointerType === "mouse" && e.button !== 0) return;
  e.preventDefault();
  if (collectorBookDrag) cleanupCollectorBookDrag();
  const startX = e.clientX;
  const startY = e.clientY;
  const d = {
    pointerId: e.pointerId,
    active: false,
    ghost: null,
    slotEl,
    onMove: null,
    onUp: null,
    onCancel: null,
  };
  d.onMove = (ev) => {
    if (ev.pointerId !== d.pointerId) return;
    if (!d.active) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
      const stampEl = slotEl.querySelector(".collector-book-slot-stamp .stamp");
      if (!stampEl) return;
      const ghost = document.createElement("div");
      ghost.className = "collector-book-drag-ghost";
      ghost.appendChild(stampEl.cloneNode(true));
      document.body.appendChild(ghost);
      d.ghost = ghost;
      d.active = true;
      slotEl.classList.add("dragging");
    }
    if (d.ghost) {
      const rect = d.ghost.getBoundingClientRect();
      d.ghost.style.left = `${ev.clientX - rect.width / 2}px`;
      d.ghost.style.top = `${ev.clientY - rect.height / 2}px`;
    }
  };
  d.onUp = (ev) => {
    if (ev.pointerId !== d.pointerId) return;
    const wasActive = d.active;
    cleanupCollectorBookDrag();
    if (!wasActive) return;
    const dropEl = document.elementFromPoint(ev.clientX, ev.clientY);
    if (dropEl && dropEl.closest("#tab-postage")) {
      setMsg($("collectorBookMsg"), "", "");
      socketEmitWithErrorTarget("collectorBookMsg", "collectorBook:remove", {
        bookId: book.id,
        slotIndex: slot.index,
      });
    }
  };
  d.onCancel = (ev) => {
    if (ev.pointerId !== d.pointerId) return;
    cleanupCollectorBookDrag();
  };
  collectorBookDrag = d;
  window.addEventListener("pointermove", d.onMove);
  window.addEventListener("pointerup", d.onUp);
  window.addEventListener("pointercancel", d.onCancel);
}

$("btnCloseCollectorBook")?.addEventListener("click", closeCollectorBook);

const COLLECTOR_BOOK_POP_SFX = [
  "/assets/sfx/pop-1.mp3",
  "/assets/sfx/pop-4.mp3",
  "/assets/sfx/pop-5.mp3",
];
function playCollectorBookPopSfx() {
  const src = COLLECTOR_BOOK_POP_SFX[Math.floor(Math.random() * COLLECTOR_BOOK_POP_SFX.length)];
  playUiSfx(src, 0.85);
}

function ownedStampsSorted() {
  if (!me) return [];
  return postage.stamps
    .filter((s) => (me.stamps?.[s.id] || 0) > 0)
    .sort((a, b) => {
      const ra = RARITY_ORDER.indexOf(a.rarity);
      const rb = RARITY_ORDER.indexOf(b.rarity);
      if (ra !== rb) return ra - rb;
      return a.id.localeCompare(b.id);
    });
}

function mailorderRemainingStampCounts(excludeSlot = null) {
  const used = new Map();
  mailorderStampSlots.forEach((stampId, index) => {
    if (!stampId || index === excludeSlot) return;
    used.set(stampId, (used.get(stampId) || 0) + 1);
  });
  const remaining = new Map();
  for (const stamp of ownedStampsSorted()) {
    const have = Math.max(0, Number(me?.stamps?.[stamp.id]) || 0);
    const available = Math.max(0, have - (used.get(stamp.id) || 0));
    if (available > 0) remaining.set(stamp.id, available);
  }
  return remaining;
}

let stampModalOpen = false;
let stampLiftAnim = null;
const STAMP_PEEL_SFX = "/assets/sfx/sticker-peel.mp3";
const STAMP_LIFT_ANIM_MS = 900;
const STAMP_LIFT_HOLD_MS = 550;

function refreshStampSelect() {
  if (!me) return;
  const owned = ownedStampsSorted();
  if (affixedStampId && !owned.some((s) => s.id === affixedStampId)) {
    affixedStampId = null;
  }
  renderAffixedStamp();
  if (stampModalOpen) renderStampModal();
}

function renderAffixedStamp() {
  const slot = $("postcardStampSlot");
  const biz = activePostcardPaper() === "biz";
  const styleEditor = isPaperStyleEditorMode();
  if (slot) {
    slot.innerHTML = "";
    if (!biz && !styleEditor) {
      const meta = affixedStampId ? stampMeta(affixedStampId) : null;
      const history = postcardStampStack.map((id) => stampMeta(id)).filter(Boolean);
      const hasHistory = history.length > 0;
      const hasCancel = postcardCancels.length > 0;
      if (meta || hasHistory || hasCancel) {
        const stack = buildStampStackElement(
          postcardStampStack,
          postcardCancels,
          meta,
          { showPlus: !meta && !hasHistory }
        );
        slot.appendChild(stack);
      } else {
        const plus = document.createElement("div");
        plus.className = "stamp-slot-empty";
        plus.setAttribute("aria-hidden", "true");
        plus.textContent = "+";
        slot.appendChild(plus);
      }
      const topHistory = hasHistory ? history[history.length - 1] : null;
      slot.title = meta
        ? `Affixed: ${meta.name} - click to change`
        : topHistory
          ? `Previous stamp cancelled: ${topHistory.name} - click to affix a new stamp`
          : hasCancel
            ? "Cancelled postage marks - click to affix a new stamp"
            : "Choose a stamp";
    } else {
      slot.title = "No postage necessary";
    }
  }
  const bizContainer = $("bizPostageSlots");
  if (bizContainer) {
    bizContainer.innerHTML = "";
    if (biz) {
      for (let i = 0; i < 5; i++) {
        bizContainer.appendChild(
          makeBizPostageSlotElement(i, mailorderStampSlots[i], {
            interactive: true,
            emptyPlus: true,
            onSlotClick: (idx) => {
              if (postcardRotation < 90) return;
              openStampModal(idx);
            },
          })
        );
      }
    }
  }
  const summary = $("affixStampSummary");
  if (summary) {
    if (styleEditor) {
      summary.textContent = "";
    } else if (biz) {
      const count = mailorderStampSlots.filter(Boolean).length;
      summary.textContent = `Mailorder postage: ${count} / 5 affixed`;
    } else {
      const meta = affixedStampId ? stampMeta(affixedStampId) : null;
      const history = postcardStampStack.map((id) => stampMeta(id)).filter(Boolean);
      const hasHistory = history.length > 0;
      const hasCancel = postcardCancels.length > 0;
      const topHistory = hasHistory ? history[history.length - 1] : null;
      if (meta) summary.textContent = `Affixed: ${meta.name}`;
      else if (topHistory) summary.textContent = `Previous stamp cancelled (${topHistory.name}). Click the stamp box to affix a new stamp.`;
      else if (hasCancel) summary.textContent = "Cancelled postage marks remain on this postcard. Click the stamp box to affix a new stamp.";
      else summary.textContent = "Click the stamp box on the postage side to choose a stamp.";
      if (isPostcardMaxed()) {
        summary.textContent += ` ${POSTCARD_DAMAGED_MSG}`;
      }
    }
  }
}
function currentAffixedStampMeta() {
  if (!affixedStampId) return null;
  if ((me?.stamps?.[affixedStampId] || 0) <= 0) return null;
  return stampMeta(affixedStampId) || null;
}

function renderStampModal() {
  const grid = $("stampModalGrid");
  if (!grid) return;
  grid.innerHTML = "";
  const owned = ownedStampsSorted();
  const modalTitle = $("stampModalTitle");
  const modalHint = document.querySelector("#stampModal .modal-hint");
  const bizSlot =
    activePostcardPaper() === "biz" && stampModalBizSlot != null ? stampModalBizSlot : null;
  const bizSlotLabel =
    bizSlot == null ? "" : bizSlot === 4 ? "No postage necessary" : `Mailorder postage slot ${bizSlot + 1}`;
  if (modalTitle) {
    modalTitle.textContent = bizSlot != null ? bizSlotLabel : "Choose a stamp";
  }
  if (modalHint) {
    modalHint.textContent =
      bizSlot != null
        ? bizSlot === 4
          ? "Optionally affix a stamp in the no postage necessary spot."
          : "Choose a stamp to affix in this mailorder postage slot."
        : `Lift the latest cancelled stamp for ${STAMP_LIFT_RP_COST} RP, or pick one of your own stamps to affix atop the stack.`;
  }
  if (bizSlot != null) {
    const currentId = mailorderStampSlots[bizSlot];
    const currentMeta = currentId ? stampMeta(currentId) : null;
    if (currentMeta) {
      const title = document.createElement("div");
      title.className = "modal-stamp-section-title";
      title.textContent = `Affixed in ${bizSlotLabel.toLowerCase()}:`;
      grid.appendChild(title);
      const stackWrap = document.createElement("div");
      stackWrap.className = "stamp-lift-stack";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stamp-card stamp-lift-btn stamp-remove-top-btn";
      btn.dataset.stampId = currentId;
      btn.disabled = stampModalBusy;
      btn.title = "Remove the affixed stamp";
      btn.appendChild(makeStampElement(currentMeta, { showName: true, showStars: true }));
      const action = document.createElement("div");
      action.className = "stamp-lift-action";
      action.textContent = "Remove Stamp";
      btn.appendChild(action);
      btn.addEventListener("click", () => {
        if (btn.disabled || stampModalBusy) return;
        playUiSfx(STAMP_PEEL_SFX, 0.9);
        mailorderStampSlots[bizSlot] = null;
        renderAffixedStamp();
        updateSendState();
        renderStampModal();
      });
      stackWrap.appendChild(btn);
      grid.appendChild(stackWrap);
      const title2 = document.createElement("div");
      title2.className = "modal-stamp-section-title";
      title2.textContent = "Affix one of your stamps in this slot:";
      grid.appendChild(title2);
    } else {
      const title = document.createElement("div");
      title.className = "modal-stamp-section-title";
      title.textContent = `Affix a stamp in ${bizSlotLabel.toLowerCase()}:`;
      grid.appendChild(title);
    }
    if (owned.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted small";
      empty.textContent = "No stamps yet - visit the Post Office to buy packs.";
      grid.appendChild(empty);
      return;
    }
    const remainingCounts = mailorderRemainingStampCounts(bizSlot);
    const available = owned.filter((stamp) => (remainingCounts.get(stamp.id) || 0) > 0);
    if (available.length === 0) {
      const empty = document.createElement("div");
      empty.className = "muted small";
      empty.textContent =
        "All of your stamps are already affixed to this postcard. Remove one from another slot first.";
      grid.appendChild(empty);
      return;
    }
    for (const stamp of available) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = `stamp-card stamp-pick-btn${stamp.id === currentId ? " selected" : ""}`;
      card.dataset.stampId = stamp.id;
      card.title = `Affix ${stamp.name} in ${bizSlotLabel.toLowerCase()}`;
      const count = remainingCounts.get(stamp.id) || 0;
      card.appendChild(makeStampElement(stamp, { count, showName: true, showStars: true }));
      const stars = rarityStars(stamp.rarity);
      card.setAttribute("aria-label", `${stamp.name}, ${stars.length} star rarity, ${count} available`);
      card.addEventListener("click", () => {
        const currentRemaining = mailorderRemainingStampCounts(bizSlot);
        if ((currentRemaining.get(stamp.id) || 0) <= 0) return;
        mailorderStampSlots[bizSlot] = stamp.id;
        renderAffixedStamp();
        updateSendState();
        closeStampModal();
      });
      grid.appendChild(card);
    }
    return;
  }
  const affixedMeta = currentAffixedStampMeta();
  const stackCount = postcardStampStack.length;
  const totalStackCount = stackCount + (affixedMeta ? 1 : 0);
  if (affixedMeta) {
    // The unsent affixed stamp is the highest stamp in the stack; covered
    // cancelled stamps cannot be lifted until this top stamp is removed.
    const title = document.createElement("div");
    title.className = "modal-stamp-section-title";
    title.textContent =
      totalStackCount > 1
        ? `Highest stamp on this postcard (${totalStackCount} stacked):`
        : "Highest stamp on this postcard:";
    grid.appendChild(title);
    const stackWrap = document.createElement("div");
    stackWrap.className = "stamp-lift-stack" + (totalStackCount > 1 ? " stacked" : "");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "stamp-card stamp-lift-btn stamp-remove-top-btn";
    btn.dataset.stampId = affixedStampId;
    btn.disabled = stampModalBusy;
    btn.title = "Remove the affixed stamp";
    btn.appendChild(makeStampElement(affixedMeta, { showName: true, showStars: true }));
    const action = document.createElement("div");
    action.className = "stamp-lift-action";
    action.textContent = "Remove Stamp";
    btn.appendChild(action);
    btn.addEventListener("click", () => {
      if (btn.disabled || stampModalBusy) return;
      playUiSfx(STAMP_PEEL_SFX, 0.9);
      affixedStampId = null;
      renderAffixedStamp();
      updateSendState();
      renderStampModal();
    });
    stackWrap.appendChild(btn);
    if (totalStackCount > 1) {
      const countBadge = document.createElement("div");
      countBadge.className = "stamp-lift-count";
      countBadge.textContent = `×${totalStackCount}`;
      countBadge.title = `${totalStackCount} stamps stacked`;
      stackWrap.appendChild(countBadge);
    }
    grid.appendChild(stackWrap);
    const title2 = document.createElement("div");
    title2.className = "modal-stamp-section-title";
    title2.textContent = "Affix one of your stamps atop the stack:";
    grid.appendChild(title2);
  } else if (stackCount > 0) {
    const topStampId = postcardStampStack[stackCount - 1];
    const topStamp = stampMeta(topStampId);
    const title = document.createElement("div");
    title.className = "modal-stamp-section-title";
    title.textContent =
      stackCount > 1
        ? `Latest cancelled stamp on this postcard (${stackCount} stacked):`
        : "Latest cancelled stamp on this postcard:";
    grid.appendChild(title);
    if (topStamp) {
      const stackWrap = document.createElement("div");
      stackWrap.className = "stamp-lift-stack" + (stackCount > 1 ? " stacked" : "");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stamp-card stamp-lift-btn";
      btn.dataset.stampId = topStampId;
      const canAfford = (me?.rp || 0) >= STAMP_LIFT_RP_COST;
      btn.disabled = stampModalBusy || !canAfford;
      btn.title = canAfford
        ? `Lift the latest cancelled stamp for ${STAMP_LIFT_RP_COST} RP`
        : `Need ${STAMP_LIFT_RP_COST} RP to lift a stamp`;
      const stampEl = makeStampElement(topStamp, { showName: true, showStars: true });
      stampEl.classList.add("stamp-alpha");
      let topCancel = null;
      for (let i = postcardCancels.length - 1; i >= 0; i--) {
        if (!postcardCancels[i].masked) {
          topCancel = postcardCancels[i];
          break;
        }
      }
      if (!topCancel && postcardCancels.length > 0) {
        topCancel = postcardCancels[postcardCancels.length - 1];
      }
      if (topCancel) {
        stampEl.appendChild(makeCancelMark(topCancel, { keep: true }));
      }
      btn.appendChild(stampEl);
      const action = document.createElement("div");
      action.className = "stamp-lift-action";
      action.textContent = canAfford
        ? `Lift Stamp (${STAMP_LIFT_RP_COST} RP)`
        : `Lift Stamp - need ${STAMP_LIFT_RP_COST} RP`;
      btn.appendChild(action);
      btn.addEventListener("click", () => {
        if (btn.disabled || stampModalBusy || !reusedPocketCard?.letterId) return;
        startStampLiftAnimation(reusedPocketCard.letterId);
      });
      stackWrap.appendChild(btn);
      if (stackCount > 1) {
        const countBadge = document.createElement("div");
        countBadge.className = "stamp-lift-count";
        countBadge.textContent = `×${stackCount}`;
        countBadge.title = `${stackCount} cancelled stamps stacked`;
        stackWrap.appendChild(countBadge);
        const sub = document.createElement("div");
        sub.className = "muted small stamp-stack-note";
        sub.textContent = "Older cancelled stamps are hidden beneath the latest one. All cancellation lines remain visible on the postcard.";
        grid.appendChild(stackWrap);
        grid.appendChild(sub);
      } else {
        grid.appendChild(stackWrap);
      }
    }
    const title2 = document.createElement("div");
    title2.className = "modal-stamp-section-title";
    title2.textContent = "Affix one of your stamps atop the stack:";
    grid.appendChild(title2);
  }
  if (owned.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.textContent = totalStackCount > 0
      ? "No stamps in your inventory to affix."
      : "No stamps yet - visit the Post Office to buy packs.";
    grid.appendChild(empty);
    return;
  }
  for (const stamp of owned) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `stamp-card stamp-pick-btn${stamp.id === affixedStampId ? " selected" : ""}`;
    card.dataset.stampId = stamp.id;
    card.title = `Affix ${stamp.name} atop the stack`;
    const count = me.stamps[stamp.id];
    card.appendChild(makeStampElement(stamp, { count, showName: true, showStars: true }));
    const stars = rarityStars(stamp.rarity);
    card.setAttribute("aria-label", `${stamp.name}, ${stars.length} star rarity, ${count} owned`);
    card.addEventListener("click", () => {
      affixedStampId = stamp.id;
      renderAffixedStamp();
      updateSendState();
      closeStampModal();
    });
    grid.appendChild(card);
  }
}

function buildStampLiftStage(topStampId, underStampIds, cancels, topCancelIndex) {
  const stage = $("stampLiftStage");
  if (!stage) return;
  stage.classList.remove("peeling");
  stage.innerHTML = "";
  const scene = document.createElement("div");
  scene.className = "stamp-lift-scene";
  const corner = document.createElement("div");
  corner.className = "stamp-lift-corner";
  const postcard = document.createElement("div");
  postcard.className = "stamp-lift-postcard";
  const slot = document.createElement("div");
  slot.className = "postcard-stamp-slot stamp-lift-slot";
  const stack = document.createElement("div");
  stack.className = "stamp-stack stamp-lift-stack";
  for (const id of underStampIds) {
    const meta = stampMeta(id);
    if (!meta) continue;
    const el = makeStampElement(meta);
    el.classList.add("stamp-stack-history", "stamp-lift-under-stamp");
    stack.appendChild(el);
  }
  cancels.forEach((cancel, idx) => {
    if (idx === topCancelIndex) return;
    const mark = makeCancelMark(cancel, { masked: !!cancel.masked });
    mark.classList.add("stamp-stack-cancel");
    stack.appendChild(mark);
  });
  if (topCancelIndex >= 0 && cancels[topCancelIndex]) {
    const remnant = makeCancelMark(cancels[topCancelIndex], { masked: true });
    remnant.classList.add("stamp-stack-cancel", "stamp-lift-remnant");
    stack.appendChild(remnant);
  }
  const topMeta = stampMeta(topStampId);
  if (topMeta) {
    const peel = document.createElement("div");
    peel.className = "stamp-lift-peel";
    const topEl = makeStampElement(topMeta);
    topEl.classList.add("stamp-lift-top");
    peel.appendChild(topEl);
    if (topCancelIndex >= 0 && cancels[topCancelIndex]) {
      const topMark = makeCancelMark(cancels[topCancelIndex], { keep: true });
      topMark.classList.add("stamp-stack-cancel", "stamp-lift-top-cancel");
      topEl.appendChild(topMark);
    }
    stack.appendChild(peel);
  }
  slot.appendChild(stack);
  corner.appendChild(postcard);
  scene.append(corner, slot);
  stage.appendChild(scene);
}

function closeStampLiftAnimation() {
  const state = stampLiftAnim;
  if (!state) return;
  clearTimeout(state.timer);
  stampLiftAnim = null;
  const modal = $("stampLiftModal");
  if (modal) modal.style.display = "none";
  const stage = $("stampLiftStage");
  if (stage) {
    stage.classList.remove("peeling");
    stage.innerHTML = "";
  }
  stampModalBusy = false;
  if (stampModalOpen) renderStampModal();
}

function startStampLiftAnimation(letterId) {
  if (!reusedPocketCard || reusedPocketCard.letterId !== letterId || stampLiftAnim) return false;
  const stamps = Array.isArray(postcardStampStack) ? postcardStampStack.slice() : [];
  if (stamps.length === 0) return false;
  if ((me?.rp || 0) < STAMP_LIFT_RP_COST) return false;
  const modal = $("stampLiftModal");
  const stage = $("stampLiftStage");
  if (!modal || !stage) return false;
  const topStampId = stamps[stamps.length - 1];
  const underStampIds = stamps.slice(0, -1);
  const cancels = postcardCancels.map((c) => ({ ...c }));
  let topCancelIndex = -1;
  for (let i = cancels.length - 1; i >= 0; i--) {
    if (!cancels[i].masked) {
      topCancelIndex = i;
      break;
    }
  }
  if (topCancelIndex < 0 && cancels.length > 0) topCancelIndex = cancels.length - 1;
  buildStampLiftStage(topStampId, underStampIds, cancels, topCancelIndex);
  stampModalBusy = true;
  if (stampModalOpen) renderStampModal();
  modal.style.display = "flex";
  playUiSfx(STAMP_PEEL_SFX, 0.9);
  void stage.offsetWidth;
  stage.classList.add("peeling");
  const state = {
    letterId,
    stage,
    timer: 0,
    phase: "peeling",
  };
  state.timer = setTimeout(() => {
    if (stampLiftAnim !== state) return;
    state.phase = "requesting";
    socketEmitWithErrorTarget("letterMsg", "pocket:lift-stamp", { letterId });
  }, STAMP_LIFT_ANIM_MS);
  stampLiftAnim = state;
  return true;
}

function openStampModal(bizSlot = null) {
  if (isPaperStyleEditorMode()) return;
  const modal = $("stampModal");
  if (!modal) return;
  stampModalBizSlot =
    bizSlot == null || !Number.isInteger(Number(bizSlot)) || Number(bizSlot) < 0 || Number(bizSlot) > 4
      ? null
      : Number(bizSlot);
  stampModalOpen = true;
  stampModalBusy = false;
  renderStampModal();
  modal.style.display = "flex";
  const current = modal.querySelector(".stamp-pick-btn.selected");
  const first = modal.querySelector(".stamp-pick-btn");
  (current || first || $("btnCloseStampModal"))?.focus();
}

function closeStampModal() {
  if (stampLiftAnim) return;
  const modal = $("stampModal");
  stampModalOpen = false;
  stampModalBusy = false;
  stampModalBizSlot = null;
  if (modal) modal.style.display = "none";
}

function refreshPostcardLabels() {
  const from = $("postcardFromText");
  if (from) from.textContent = me?.name || "";
}

function updateSendState() {
  const btn = $("btnSend");
  if (!btn) return;
  if (isPaperStyleEditorMode()) {
    btn.disabled = true;
    btn.title = "Pocket this paper style to keep editing it later";
    return;
  }
  if (activePostcardPaper() === "biz") {
    const destValue = $("stationSelect")?.value || "";
    const cmcValue = String(clubhouseLoc?.id ?? -4);
    const toCmc = destValue === cmcValue;
    const hasPostage = mailorderStampSlots.some(Boolean);
    btn.disabled = !toCmc && !hasPostage;
    btn.title = btn.disabled ? "Affix a postage stamp first" : "";
    return;
  }
  const hasStamp = !!(affixedStampId && (me?.stamps?.[affixedStampId] || 0) > 0);
  const maxed = isPostcardMaxed();
  btn.disabled = !hasStamp || maxed;
  btn.title = maxed
    ? POSTCARD_DAMAGED_MSG
    : !hasStamp
      ? "Affix a postage stamp first"
      : "";
}

function setPostcardRotation(deg, animate = true) {
  postcardRotation = Math.max(0, Math.min(180, deg));
  const onPostageSide = postcardRotation >= 90;
  const artBtn = $("btnSpinArt");
  if (artBtn) artBtn.disabled = !onPostageSide;
  const postageBtn = $("btnSpinPostage");
  if (postageBtn) postageBtn.disabled = onPostageSide;
  const el = $("postcard3d");
  if (!el) return;
  el.classList.toggle("dragging", !animate);
  el.style.setProperty("--pc-rot", `${postcardRotation}deg`);
  el.classList.toggle("flipped", onPostageSide);
  el.classList.toggle("front-flat", postcardRotation < 1);
  if (postcardRotation >= 1) {
    if (activeTextEdit) commitActiveTextEdit();
    const input = $("textInput");
    if (input) input.style.display = "none";
  }
  if (artCanvas && postageStyleCanvas) {
    const styleEditor = isPaperStyleEditorMode();
    const target = styleEditor && onPostageSide ? postageStyleCanvas : artCanvas;
    if (canvas !== target) {
      setActiveDrawingCanvas(target);
      updateUndoButton();
    }
  }
}

function resetPostcard(keepMessage = false) {
  cancelActiveTextEdit();
  resetDrawingToolState();
  if (postcardEditorFullscreen) setPostcardEditorFullscreen(false);
  affixedStampId = null;
  mailorderStampSlots = [null, null, null, null, null];
  mailorderFormItemIds = [];
  postcardStampStack = [];
  postcardCancels = [];
  reusedPocketCard = null;
  paperStyleEditorActive = false;
  stampModalBizSlot = null;
  renderPostcardGradeImprint();
  stampModalBusy = false;
  const avoidBizPaper = !reusedPocketCard && resetToNonBizPaperAfterSend;
  if (avoidBizPaper) {
    resetToNonBizPaperAfterSend = false;
    const nonBizStyles = availableBlankPaperStyleIds().filter((id) => id !== "biz");
    composerPaper = nonBizStyles[0] || "alpha";
    composerBlankSlot = nonBizStyles[0] ? (blankPostcardSlotsForStyle(composerPaper)[0] ?? null) : null;
  }
  ensureComposerPaperStock();
  const paper = activePostcardPaper();
  const bizPaper = paper === "biz";
  const hint = $("postcardHint");
  if (hint) {
    hint.textContent =
      bizPaper
        ? "Fill in the order form, draw freely, or spin to the postage side to affix postage and send."
        : isCustomPaper(paper)
          ? isPaperStyleEditorMode()
            ? "Draw your paperstyle on the art side and borders, then spin to draw the postage side."
            : "Draw on the art side, then spin to the postage side."
          : "Draw on the art side, then spin to the postage side to affix a stamp.";
  }
  setPostcardRotation(0, false);
  $("postcard3d")?.classList.remove("dragging");
  setCropMarksVisible(isPaperStyleEditorMode());
  prepareEditorCanvasForPaper(paper);
  if (bizPaper) {
    const items = currentCmcItems();
    mailorderFormItemIds = items.map((item) => String(item?.id || "")).filter(Boolean).slice(0, 5);
    drawMailorderFormTemplate(items);
    selectMailorderDestination();
  } else {
    const sel = $("stationSelect");
    const cmcValue = String(clubhouseLoc?.id ?? -4);
    if (sel && String(sel.value) === cmcValue) {
      const first = [...sel.options].find((opt) => opt.value !== cmcValue && opt.value !== "random");
      if (first) sel.value = first.value;
    }
  }
  resetUndoHistory();
  refreshStampSelect();
  refreshPostcardEditorAccess();
  captureEditorBaseline();
  updateSendState();
  const msg = $("letterMsg");
  if (msg && !keepMessage) setMsg(msg, "", "");
}

function stopMailboxCloseAnimation() {
  if (mailboxAnimDelayTimer) {
    clearTimeout(mailboxAnimDelayTimer);
    mailboxAnimDelayTimer = null;
  }
  if (mailboxAnimTimer) {
    clearInterval(mailboxAnimTimer);
    mailboxAnimTimer = null;
  }
  if (mailboxCloseSfxTimer) {
    clearTimeout(mailboxCloseSfxTimer);
    mailboxCloseSfxTimer = null;
  }
  $("postcardSentOverlay")?.classList.remove("show-button");
}

function startMailboxCloseAnimation(delayMs = 0) {
  stopMailboxCloseAnimation();
  const imgEl = $("mailboxAnimImg");
  if (imgEl) imgEl.src = MAILBOX_ANIM_FRAMES[0];
  const beginFrames = () => {
    let frame = 0;
    mailboxAnimTimer = setInterval(() => {
      frame++;
      if (frame >= MAILBOX_ANIM_FRAMES.length) {
        clearInterval(mailboxAnimTimer);
        mailboxAnimTimer = null;
        $("postcardSentOverlay")?.classList.add("show-button");
        return;
      }
      const el = $("mailboxAnimImg");
      if (el) el.src = MAILBOX_ANIM_FRAMES[frame];
    }, 90);
  };
  if (delayMs > 0) {
    mailboxAnimDelayTimer = setTimeout(() => {
      mailboxAnimDelayTimer = null;
      beginFrames();
    }, delayMs);
  } else {
    beginFrames();
  }
}

function dismissPostcardSentState({ resetEditor = true } = {}) {
  const tabBody = $("tab-letter");
  const overlay = $("postcardSentOverlay");
  const wasSent = !!(tabBody && tabBody.classList.contains("postcard-sent"));
  if (postcardSentResetTimer) {
    clearTimeout(postcardSentResetTimer);
    postcardSentResetTimer = null;
  }
  if (postcardSentRestoreTimer) {
    clearTimeout(postcardSentRestoreTimer);
    postcardSentRestoreTimer = null;
  }
  stopMailboxCloseAnimation();
  if (overlay) overlay.classList.remove("leaving");
  if (tabBody) {
    tabBody.classList.remove("postcard-sent");
    tabBody.scrollTop = 0;
  }
  postcardSentRestoring = false;
  if (resetEditor && wasSent) resetPostcard();
}

function showPostcardSentAnimation(message) {
  if (postcardEditorFullscreen) setPostcardEditorFullscreen(false);
  const tabBody = $("tab-letter");
  const overlay = $("postcardSentOverlay");
  const postcardTab = document.querySelector('.tab[data-tab="letter"]');
  if (postcardTab && !postcardTab.classList.contains("active")) postcardTab.click();
  if (!tabBody || !overlay) {
    resetPostcard();
    setMsg($("letterMsg"), message, "ok");
    return;
  }
  if (postcardSentResetTimer) {
    clearTimeout(postcardSentResetTimer);
    postcardSentResetTimer = null;
  }
  postcardSentRestoring = false;
  overlay.classList.remove("leaving");
  stopMailboxCloseAnimation();
  tabBody.classList.remove("postcard-sent");
  tabBody.scrollTop = 0;
  void tabBody.offsetWidth;
  tabBody.classList.add("postcard-sent");
  // Hold frame 1 until the editor/overlay entrance transition has finished.
  startMailboxCloseAnimation(420);
  mailboxCloseSfxTimer = setTimeout(() => {
    mailboxCloseSfxTimer = null;
    playMailboxCloseSfx();
  }, 600);
  postcardSentResetTimer = setTimeout(() => {
    resetPostcard();
    setMsg($("letterMsg"), message, "ok");
    postcardSentResetTimer = null;
  }, 320);
}

function restorePostcardEditor() {
  const tabBody = $("tab-letter");
  const overlay = $("postcardSentOverlay");
  if (!tabBody || !overlay) return;
  if (!tabBody.classList.contains("postcard-sent") || postcardSentRestoring) return;
  if (!overlay.classList.contains("show-button")) return;
  postcardSentRestoring = true;
  stopMailboxCloseAnimation();
  overlay.classList.add("leaving");
  if (postcardSentResetTimer) {
    clearTimeout(postcardSentResetTimer);
    postcardSentResetTimer = null;
  }
  postcardSentRestoreTimer = setTimeout(() => {
    postcardSentRestoreTimer = null;
    resetPostcard();
    tabBody.classList.remove("postcard-sent");
    overlay.classList.remove("leaving");
    tabBody.scrollTop = 0;
    postcardSentRestoring = false;
  }, 270);
}

async function composePostcardImage() {
  if (activeTextEdit) commitActiveTextEdit();
  if (polygonDraft) finishPolygonDraft();
  if (spraySession) finishSprayStroke(true);
  const paper = activePostcardPaper();
  const frame = await loadPostcardPaperImage(paper);
  const off = document.createElement("canvas");
  off.width = 296;
  off.height = 206;
  const octx = off.getContext("2d");
  octx.imageSmoothingEnabled = false;
  if (frame.naturalWidth) octx.drawImage(frame, 0, 0);
  else {
    const meta = postcardPaperMeta(paper);
    if (paper === "biz") octx.fillStyle = "#ffccaa";
    else if (paper === "dummy") octx.fillStyle = "#f3ef7d";
    else octx.fillStyle = "#fff1e8";
    void meta;
    octx.fillRect(0, 0, 296, 206);
  }
  if (isPaperStyleEditorMode() && isCustomPaper(paper)) {
    const art = $("drawCanvas");
    if (art.width === CUSTOM_ART_CANVAS_WIDTH && art.height === CUSTOM_ART_CANVAS_HEIGHT) {
      octx.drawImage(
        art,
        CUSTOM_STYLE_BLEED,
        CUSTOM_STYLE_BLEED,
        CUSTOM_STYLE_WIDTH,
        CUSTOM_STYLE_HEIGHT,
        0,
        0,
        CUSTOM_STYLE_WIDTH,
        CUSTOM_STYLE_HEIGHT
      );
    } else {
      octx.drawImage(art, 0, 0, art.width, art.height, 0, 0, CUSTOM_STYLE_WIDTH, CUSTOM_STYLE_HEIGHT);
    }
  } else {
    octx.drawImage($("drawCanvas"), 16, 16);
  }
  return off.toDataURL("image/png");
}

async function composePostcardPostageImage() {
  if (activeTextEdit) commitActiveTextEdit();
  if (polygonDraft) finishPolygonDraft();
  if (spraySession) finishSprayStroke(true);
  const paper = activePostcardPaper();
  if (!isPaperStyleEditorMode() || !isCustomPaper(paper)) return undefined;
  const postage = $("postageStyleCanvas");
  if (!postage) return undefined;
  if (postage.width === CUSTOM_ART_CANVAS_WIDTH && postage.height === CUSTOM_ART_CANVAS_HEIGHT) {
    const off = document.createElement("canvas");
    off.width = CUSTOM_STYLE_WIDTH;
    off.height = CUSTOM_STYLE_HEIGHT;
    const octx = off.getContext("2d");
    if (!octx) return undefined;
    octx.imageSmoothingEnabled = false;
    octx.drawImage(
      postage,
      CUSTOM_STYLE_BLEED,
      CUSTOM_STYLE_BLEED,
      CUSTOM_STYLE_WIDTH,
      CUSTOM_STYLE_HEIGHT,
      0,
      0,
      CUSTOM_STYLE_WIDTH,
      CUSTOM_STYLE_HEIGHT
    );
    return off.toDataURL("image/png");
  }
  return postage.toDataURL("image/png");
}

function setCropMarksVisible(visible) {
  cropMarksVisible = !!visible;
  const editor = $("postcardEditor");
  if (editor) editor.classList.toggle("show-crop-marks", cropMarksVisible);
  const btn = $("btnCropMarks");
  if (btn) {
    btn.classList.toggle("active", cropMarksVisible);
    btn.setAttribute("aria-pressed", cropMarksVisible ? "true" : "false");
  }
}

$("btnCropMarks")?.addEventListener("click", () => {
  setCropMarksVisible(!cropMarksVisible);
});

// 3D postcard controls
(function setupPostcard3D() {
  const stage = $("postcardStage");
  if (!stage) return;
  $("btnSpinArt")?.addEventListener("click", () => setPostcardRotation(0, true));
  $("btnSpinPostage")?.addEventListener("click", () => setPostcardRotation(180, true));
  const stampSlot = $("postcardStampSlot");
  const openModalFromSlot = () => {
    if (postcardRotation < 90) return;
    if (isPaperStyleEditorMode()) return;
    openStampModal();
  };
  stampSlot?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openModalFromSlot();
  });
  stampSlot?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openModalFromSlot();
    }
  });
  $("btnCloseStampModal")?.addEventListener("click", closeStampModal);
  $("stampModal")?.addEventListener("click", (e) => {
    if (e.target === $("stampModal")) closeStampModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (stampLiftAnim) return;
    if (stampModalOpen) {
      closeStampModal();
      return;
    }
    if (activeTextEdit) return;
    if (cancelPolygonDraft()) return;
    exitPostcardEditorFullscreen();
  });
  setPostcardRotation(0, false);
})();

// Fullscreen zoom for the postcard editor.
function fitPostcardEditorFullscreen() {
  if (!postcardEditorFullscreen) return;
  const editor = $("postcardEditor");
  const stage = $("postcardStage");
  if (!editor || !stage) return;
  const rect = stage.getBoundingClientRect();
  const sideButtons = [$("btnSpinArt"), $("btnSpinPostage")].filter(Boolean);
  const sideSpace =
    sideButtons.reduce((sum, btn) => sum + (btn.getBoundingClientRect().width || 0), 0) +
    (sideButtons.length > 1 ? 24 : 0);
  const availW = Math.max(1, rect.width - 8 - sideSpace);
  const availH = Math.max(1, rect.height - 8);
  const custom = isPaperStyleEditorMode();
  const fitW = custom ? CUSTOM_ART_CANVAS_WIDTH : 296;
  const fitH = custom ? CUSTOM_ART_CANVAS_HEIGHT : 206;
  const scale = Math.min(availW / fitW, availH / fitH);
  let width = Math.floor(296 * scale);
  let height = Math.round((width * 206) / 296);
  if (height > availH) {
    height = Math.floor(availH);
    width = Math.round((height * 296) / 206);
  }
  width = Math.max(148, width);
  height = Math.max(103, height);
  editor.style.setProperty("--fullscreen-stage-w", `${width}px`);
  editor.style.setProperty("--fullscreen-stage-h", `${height}px`);
}

function setPostcardEditorFullscreen(enabled) {
  const editor = $("postcardEditor");
  const button = $("btnPostcardFullscreen");
  const next = !!enabled;
  if (!editor || postcardEditorFullscreen === next) return;
  if (next) {
    if (activeTextEdit) commitActiveTextEdit();
    if (spraySession) finishSprayStroke(true);
  }
  postcardEditorFullscreen = next;
  editor.classList.toggle("editor-fullscreen", next);
  if (next) {
    fitPostcardEditorFullscreen();
    requestAnimationFrame(fitPostcardEditorFullscreen);
  } else {
    editor.style.removeProperty("--fullscreen-stage-w");
    editor.style.removeProperty("--fullscreen-stage-h");
  }
  if (button) {
    button.textContent = next ? "⤡" : "⛶";
    button.title = next ? "Exit fullscreen zoom" : "Fullscreen zoom";
    button.setAttribute("aria-label", next ? "Exit fullscreen zoom" : "Fullscreen zoom");
    button.setAttribute("aria-pressed", next ? "true" : "false");
  }
}

function exitPostcardEditorFullscreen() {
  if (!postcardEditorFullscreen) return false;
  setPostcardEditorFullscreen(false);
  return true;
}

$("btnPostcardFullscreen")?.addEventListener("click", () => {
  setPostcardEditorFullscreen(!postcardEditorFullscreen);
});
if (typeof ResizeObserver !== "undefined") {
  const stage = $("postcardStage");
  if (stage) {
    postcardFullscreenResizeObserver = new ResizeObserver(() => fitPostcardEditorFullscreen());
    postcardFullscreenResizeObserver.observe(stage);
  }
}
window.addEventListener("resize", () => {
  if (postcardEditorFullscreen) fitPostcardEditorFullscreen();
});

// ---------- Drawing (MSPaint-like basic) ----------
artCanvas = $("drawCanvas");
postageStyleCanvas = $("postageStyleCanvas");
let tool = "pencil";
let drawing = false;
let startX = 0, startY = 0;
let snapshot = null;
let undoBefore = null;
let undoAfter = null;
let undoTarget = null;
let undoShowingBefore = false;
let pendingUndoBefore = null;
let fgColor = "#000000";
let bgColor = "#fff1e8";
let brushSize = 3;
let rectShapeMode = "stroke";
let ellipseShapeMode = "stroke";
let polygonShapeMode = "stroke";
let textRenderMode = "aa";
let sprayRate = "medium";
let drawPrimaryColor = fgColor;
let drawSecondaryColor = bgColor;
let drawShapeMode = "stroke";
let textDrag = null;
let activeTextEdit = null;
let polygonDraft = null;
let polygonLastPointer = null;
let spraySession = null;
let activeFreehandImage = null;
let lastFreehandPoint = null;
let canvasBaseImage = null;
let canvasBaseImageKey = "";
setActiveDrawingCanvas(artCanvas);

// PICO-8 Secret Palette (policy: only these colors allowed)
const palette = [
  "#000000","#1d2b53","#7e2553","#008751","#ab5236","#5f574f","#c2c3c7","#fff1e8",
  "#ff004d","#ffa300","#ffec27","#00e436","#29adff","#83769c","#ff77a8","#ffccaa",
  "#291814","#111d35","#422136","#125359","#742f29","#49333b","#a28879","#f3ef7d",
  "#be1250","#ff6c24","#a8e72e","#00b543","#065ab5","#754665","#ff6e59","#ff9d81"
];

const TEXT_CONTEXT_OPTIONS = [
  { mode: "aa", label: "Anti-aliasing", title: "Anti-aliased text edges" },
  { mode: "hard", label: "hard-edge", title: "Hard-edged text edges" },
];

const SPRAY_RATE_OPTIONS = [
  { id: "thin", label: "Thin", title: "Thin spray rate", density: 0.45, intervalMs: 55, waveWidth: 1 },
  { id: "medium", label: "Medium", title: "Medium spray rate", density: 0.8, intervalMs: 40, waveWidth: 2 },
  { id: "thick", label: "Thick", title: "Thick spray rate", density: 1.25, intervalMs: 28, waveWidth: 3 },
  { id: "verythick", label: "Very thick", title: "Very thick spray rate", density: 1.9, intervalMs: 20, waveWidth: 4 },
];
const SPRAY_WAVE_PATH =
  "M1 7 Q2.75 1 4.5 7 T8 7 T11.5 7 T15 7 T18.5 7 T22 7 T25.5 7 T29 7";

function sprayRateOption(id = sprayRate) {
  return SPRAY_RATE_OPTIONS.find((opt) => opt.id === id) || SPRAY_RATE_OPTIONS[1];
}

const SHAPE_CONTEXT_OPTIONS = {
  rect: [
    { mode: "stroke", label: "stroke only", title: "Box with foreground stroke only" },
    { mode: "both", label: "stroke & fill", title: "Box filled with background and stroked with foreground" },
    { mode: "fill", label: "fill only", title: "Box filled with the drawing color" },
  ],
  ellipse: [
    { mode: "stroke", label: "stroke only", title: "Circle with foreground stroke only" },
    { mode: "both", label: "stroke & fill", title: "Circle filled with background and stroked with foreground" },
    { mode: "fill", label: "fill only", title: "Circle filled with the drawing color" },
  ],
  polygon: [
    { mode: "stroke", label: "stroke only", title: "Polygon with foreground stroke only" },
    { mode: "both", label: "stroke & fill", title: "Polygon filled with background and stroked with foreground" },
    { mode: "fill", label: "fill only", title: "Polygon filled with the drawing color" },
  ],
};

function isMobileEditor() {
  try {
    return window.matchMedia("(max-width: 820px), (pointer: coarse)").matches;
  } catch {
    return false;
  }
}

function eventDrawColors(e) {
  const rightClick = e.button === 2 && !isMobileEditor();
  return {
    rightClick,
    primary: rightClick ? bgColor : fgColor,
    secondary: rightClick ? fgColor : bgColor,
  };
}

function renderShapeContextOptions() {
  const container = $("shapeContextOptions");
  if (!container) return;
  if (isPostcardGradeLocked()) {
    container.classList.remove("shape-context-empty");
    container.removeAttribute("aria-hidden");
    container.innerHTML = "";
    const eraseBtn = document.createElement("button");
    eraseBtn.type = "button";
    eraseBtn.className = "erase-grade-edit-btn";
    eraseBtn.textContent = "Erase grade to edit";
    eraseBtn.title = "Erase this postcard's grading to edit its artwork";
    eraseBtn.addEventListener("click", openEraseGradeModal);
    container.appendChild(eraseBtn);
    return;
  }
  const isText = tool === "text";
  const isSpray = tool === "spray";
  const shape =
    tool === "rect" ? "rect" : tool === "ellipse" ? "ellipse" : tool === "polygon" ? "polygon" : null;
  if (!shape && !isText && !isSpray) {
    container.classList.add("shape-context-empty");
    container.setAttribute("aria-hidden", "true");
    container.innerHTML = "";
    return;
  }
  container.classList.remove("shape-context-empty");
  container.removeAttribute("aria-hidden");
  container.innerHTML = "";
  const label = document.createElement("span");
  label.className = "shape-context-label";
  if (isSpray) {
    label.textContent = "Spray";
    container.appendChild(label);
    for (const opt of SPRAY_RATE_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "shape-option-btn" + (opt.id === sprayRate ? " active" : "");
      btn.dataset.sprayRate = opt.id;
      btn.title = opt.title;
      btn.setAttribute("aria-label", `${opt.label} spray rate`);
      btn.style.setProperty("--shape-fg", fgColor);
      const preview = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      preview.setAttribute("viewBox", "0 0 30 14");
      preview.setAttribute("class", "shape-option-preview spray-rate-preview");
      preview.setAttribute("aria-hidden", "true");
      const wave = document.createElementNS("http://www.w3.org/2000/svg", "path");
      wave.setAttribute("d", SPRAY_WAVE_PATH);
      wave.setAttribute("fill", "none");
      wave.setAttribute("stroke", "var(--shape-fg)");
      wave.setAttribute("stroke-width", String(opt.waveWidth));
      wave.setAttribute("stroke-linecap", "round");
      preview.appendChild(wave);
      btn.appendChild(preview);
      btn.addEventListener("click", () => {
        if (isPostcardArtLocked()) return;
        sprayRate = opt.id;
        renderShapeContextOptions();
      });
      container.appendChild(btn);
    }
    return;
  }
  if (isText) {
    label.textContent = "Text";
    container.appendChild(label);
    for (const opt of TEXT_CONTEXT_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "shape-option-btn" + (opt.mode === textRenderMode ? " active" : "");
      btn.dataset.textMode = opt.mode;
      btn.title = opt.title;
      btn.style.setProperty("--shape-fg", fgColor);
      btn.style.setProperty("--shape-bg", bgColor);
      const preview = document.createElement("span");
      preview.className = `text-option-preview text-mode-${opt.mode}`;
      preview.textContent = "A";
      preview.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.textContent = opt.label;
      btn.append(preview, text);
      btn.addEventListener("click", () => {
        if (isPostcardArtLocked()) return;
        textRenderMode = opt.mode;
        renderShapeContextOptions();
      });
      container.appendChild(btn);
    }
    return;
  }
  const currentMode =
    shape === "rect" ? rectShapeMode : shape === "ellipse" ? ellipseShapeMode : polygonShapeMode;
  label.textContent = shape === "rect" ? "Box" : shape === "ellipse" ? "Circle" : "Polygon";
  container.appendChild(label);
  for (const opt of SHAPE_CONTEXT_OPTIONS[shape]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shape-option-btn" + (opt.mode === currentMode ? " active" : "");
    btn.dataset.shapeMode = opt.mode;
    btn.title = opt.title;
    btn.style.setProperty("--shape-fg", fgColor);
    btn.style.setProperty("--shape-bg", bgColor);
    let preview;
    if (shape === "polygon") {
      preview = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      preview.setAttribute("viewBox", "0 0 20 15");
      preview.setAttribute("class", "shape-option-preview polygon-svg");
      preview.setAttribute("aria-hidden", "true");
      const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
      poly.setAttribute("points", "10,1 18,4.5 16,13.5 4,13.5 2,4.5");
      poly.setAttribute("stroke-width", "2");
      poly.setAttribute("stroke-linejoin", "miter");
      if (opt.mode === "fill") {
        poly.setAttribute("fill", fgColor);
        poly.setAttribute("stroke", "none");
      } else if (opt.mode === "both") {
        poly.setAttribute("fill", bgColor);
        poly.setAttribute("stroke", fgColor);
      } else {
        poly.setAttribute("fill", "none");
        poly.setAttribute("stroke", fgColor);
      }
      preview.appendChild(poly);
    } else {
      preview = document.createElement("span");
      preview.className = `shape-option-preview${shape === "ellipse" ? " circle" : ""} mode-${opt.mode}`;
      preview.setAttribute("aria-hidden", "true");
    }
    const text = document.createElement("span");
    text.textContent = opt.label;
    btn.append(preview, text);
    btn.addEventListener("click", () => {
      if (isPostcardArtLocked()) return;
      if (shape === "rect") rectShapeMode = opt.mode;
      else if (shape === "ellipse") ellipseShapeMode = opt.mode;
      else polygonShapeMode = opt.mode;
      renderShapeContextOptions();
    });
    container.appendChild(btn);
  }
}

function refreshColorSelector() {
  const fgSwatch = $("fgSwatch");
  const bgSwatch = $("bgSwatch");
  if (fgSwatch) fgSwatch.style.background = fgColor;
  if (bgSwatch) bgSwatch.style.background = bgColor;
  const wrap = $("colorPalette");
  if (wrap) {
    wrap.querySelectorAll(".color-swatch").forEach((sw) => {
      const c = sw.dataset.color;
      sw.classList.toggle("active", c === fgColor);
      sw.classList.toggle("bg-active", c === bgColor);
    });
  }
  renderShapeContextOptions();
}

function setFgColor(color) {
  if (isPostcardArtLocked()) return;
  fgColor = color;
  refreshColorSelector();
}

function setBgColor(color) {
  if (isPostcardArtLocked()) return;
  bgColor = color;
  refreshColorSelector();
}

function buildPalette() {
  const wrap = $("colorPalette");
  wrap.innerHTML = "";
  palette.forEach((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "color-swatch";
    b.dataset.color = c;
    b.style.background = c;
    b.title = `${c} - left click: foreground, right click: background`;
    b.addEventListener("click", () => setFgColor(c));
    b.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (isMobileEditor()) return;
      setBgColor(c);
    });
    wrap.appendChild(b);
  });
  refreshColorSelector();
}
buildPalette();

const postcardEditorEl = $("postcardEditor");
postcardEditorEl?.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});
[artCanvas, postageStyleCanvas].forEach((el) => {
  el?.addEventListener("contextmenu", (e) => {
    e.preventDefault();
  });
});

function clearCanvas() {
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = "#fff1e8"; // PICO-8 white
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.restore();
}
clearCanvas();
ctx.lineCap = "round";
ctx.lineJoin = "round";
ctx.strokeStyle = fgColor;
ctx.fillStyle = fgColor;
ctx.lineWidth = brushSize;

function captureCanvas() {
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

function updateUndoButton() {
  const btn = $("btnUndo");
  if (!btn) return;
  const locked = isPostcardArtLocked();
  const hasHistory = !!(undoBefore && undoAfter && undoTarget === canvas);
  const isRedo = hasHistory && undoShowingBefore;
  btn.disabled = locked || !hasHistory;
  btn.classList.toggle("redo", isRedo);
  const label = isRedo ? "Redo the undone action" : "Undo the last action";
  btn.title = label;
  btn.setAttribute("aria-label", label);
}

function resetUndoHistory() {
  undoBefore = null;
  undoAfter = null;
  undoTarget = null;
  undoShowingBefore = false;
  pendingUndoBefore = null;
  updateUndoButton();
}

function commitUndoAction(before) {
  if (!before) return;
  undoBefore = before;
  undoAfter = captureCanvas();
  undoTarget = canvas;
  undoShowingBefore = false;
  pendingUndoBefore = null;
  updateUndoButton();
}

function toggleUndo() {
  if (polygonDraft) {
    cancelPolygonDraft();
    return;
  }
  if (!undoBefore || !undoAfter || undoTarget !== canvas) return;
  if (!undoShowingBefore) {
    ctx.putImageData(undoBefore, 0, 0);
    undoShowingBefore = true;
  } else {
    ctx.putImageData(undoAfter, 0, 0);
    undoShowingBefore = false;
  }
  updateUndoButton();
}
updateUndoButton();

document.querySelectorAll(".tool[data-tool]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (isPostcardArtLocked()) return;
    if (activeTextEdit) commitActiveTextEdit();
    if (polygonDraft) finishPolygonDraft();
    if (spraySession) finishSprayStroke(true);
    document.querySelectorAll(".tool[data-tool]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    tool = btn.dataset.tool;
    [artCanvas, postageStyleCanvas].forEach((el) => {
      if (el) el.style.cursor = tool === "text" ? "text" : "crosshair";
    });
    renderShapeContextOptions();
  });
});

$("brushSize").addEventListener("input", (e) => {
  if (isPostcardArtLocked()) return;
  brushSize = Number(e.target.value);
  ctx.lineWidth = brushSize;
});
$("btnUndo").addEventListener("click", toggleUndo);

function posFromEvent(e) {
  const r = canvas.getBoundingClientRect();
  const scaleX = canvas.width / r.width;
  const scaleY = canvas.height / r.height;
  return {
    x: (e.clientX - r.left) * scaleX,
    y: (e.clientY - r.top) * scaleY,
  };
}

function takeSnapshot() { snapshot = ctx.getImageData(0, 0, canvas.width, canvas.height); }
function restoreSnapshot() { if (snapshot) ctx.putImageData(snapshot, 0, 0); }

function floodFill(x, y, fillColor) {
  // Simple flood fill on canvas
  const w = canvas.width, h = canvas.height;
  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  const sx = Math.floor(x), sy = Math.floor(y);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return;
  const target = getPixel(data, w, sx, sy);
  const fill = hexToRgba(fillColor);
  if (colorsMatch(target, fill)) return;
  const stack = [[sx, sy]];
  while (stack.length) {
    const [cx, cy] = stack.pop();
    let i = (cy * w + cx) * 4;
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
    if (!colorsMatch(getPixel(data, w, cx, cy), target)) continue;
    // move left
    let left = cx;
    while (left >= 0 && colorsMatch(getPixel(data, w, left, cy), target)) left--;
    left++;
    let right = cx;
    while (right < w && colorsMatch(getPixel(data, w, right, cy), target)) right++;
    for (let px = left; px < right; px++) {
      i = (cy * w + px) * 4;
      data[i] = fill[0]; data[i+1] = fill[1]; data[i+2] = fill[2]; data[i+3] = 255;
      if (cy > 0 && colorsMatch(getPixel(data, w, px, cy - 1), target)) stack.push([px, cy - 1]);
      if (cy < h - 1 && colorsMatch(getPixel(data, w, px, cy + 1), target)) stack.push([px, cy + 1]);
    }
  }
  ctx.putImageData(img, 0, 0);
}
function getPixel(data, w, x, y) {
  const i = (y * w + x) * 4;
  return [data[i], data[i+1], data[i+2], data[i+3]];
}
function colorsMatch(a,b) { return a[0]===b[0] && a[1]===b[1] && a[2]===b[2] && a[3]===b[3]; }
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function hexToRgba(hex) {
  const [r, g, b] = hexToRgb(hex);
  return [r, g, b, 255];
}

// All raster drawing is done pixel-by-pixel with integer coordinates so no
// anti-aliased fringe is left around strokes, shapes, polygons or text.
function setPixelRgb(data, w, h, x, y, rgb) {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= w || py >= h) return;
  const i = (py * w + px) * 4;
  data[i] = rgb[0];
  data[i + 1] = rgb[1];
  data[i + 2] = rgb[2];
  data[i + 3] = 255;
}

const brushOffsetCache = new Map();
function getBrushOffsets(size) {
  const n = Math.max(1, Math.min(64, Math.round(Number(size) || 1)));
  if (brushOffsetCache.has(n)) return brushOffsetCache.get(n);
  const offsets = [];
  if (n === 1) {
    offsets.push([0, 0]);
  } else {
    const lo = -Math.floor(n / 2);
    const hi = lo + n - 1;
    const center = n % 2 === 0 ? -0.5 : 0;
    const radius = (n - 0.5) / 2;
    const r2 = radius * radius + 1e-9;
    for (let dy = lo; dy <= hi; dy++) {
      for (let dx = lo; dx <= hi; dx++) {
        const cx = dx - center;
        const cy = dy - center;
        if (cx * cx + cy * cy <= r2) offsets.push([dx, dy]);
      }
    }
  }
  brushOffsetCache.set(n, offsets);
  return offsets;
}

function stampBrushAt(data, w, h, x, y, offsets, rgb) {
  for (const [dx, dy] of offsets) setPixelRgb(data, w, h, x + dx, y + dy, rgb);
}

function canvasBaseItemsForForm() {
  const source =
    Array.isArray(catalogState.items) && catalogState.items.length > 0
      ? catalogState.items
      : currentCmcItems();
  const byId = new Map(source.map((item) => [String(item?.id || ""), item]));
  const ids =
    Array.isArray(mailorderFormItemIds) && mailorderFormItemIds.length > 0
      ? mailorderFormItemIds.slice(0, 5)
      : source.slice(0, 5).map((item) => String(item?.id || ""));
  const ordered = ids
    .filter(Boolean)
    .map((id) => byId.get(id) || { id, name: "Item", desc: "" });
  return ordered.length > 0 ? ordered : source.slice(0, 5);
}

function getCanvasBaseImage() {
  const paper = activePostcardPaper();
  const custom = isCustomPaper(paper);
  const customPostage = custom && canvas === postageStyleCanvas;
  const items = paper === "biz" ? canvasBaseItemsForForm() : [];
  const sideKey = custom ? (customPostage ? "postage" : "art") : "art";
  const key =
    `${paper}:${sideKey}:${paperStyleRevision}:${canvas.width}x${canvas.height}:` +
    items
      .map((item) => `${item.id || ""}:${item.formName || item.name || ""}:${item.desc || ""}`)
      .join("|");
  if (canvasBaseImage && canvasBaseImageKey === key) return canvasBaseImage;
  const baseCanvas = document.createElement("canvas");
  baseCanvas.width = canvas.width;
  baseCanvas.height = canvas.height;
  const bctx = baseCanvas.getContext("2d");
  if (!bctx) return captureCanvas();
  bctx.imageSmoothingEnabled = false;
  if (paper === "biz") {
    drawMailorderFormTemplate(items, bctx, baseCanvas);
  } else if (
    baseCanvas.width === CUSTOM_STYLE_WIDTH &&
    baseCanvas.height === CUSTOM_STYLE_HEIGHT
  ) {
    bctx.fillStyle = "#fff1e8";
    bctx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
    const img = getPostcardPaperFaceImage(paper, "art");
    if (img.complete && img.naturalWidth > 0) {
      bctx.drawImage(img, 0, 0, baseCanvas.width, baseCanvas.height);
    }
  } else if (paper === "dummy") {
    bctx.fillStyle = "#f3ef7d";
    bctx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
  } else if (custom) {
    bctx.fillStyle = "#fff1e8";
    bctx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
    const img = getPostcardPaperFaceImage(paper, sideKey);
    if (img.complete && img.naturalWidth > 0) {
      if (
        baseCanvas.width === CUSTOM_ART_CANVAS_WIDTH &&
        baseCanvas.height === CUSTOM_ART_CANVAS_HEIGHT
      ) {
        bctx.drawImage(
          img,
          CUSTOM_STYLE_BLEED,
          CUSTOM_STYLE_BLEED,
          CUSTOM_STYLE_WIDTH,
          CUSTOM_STYLE_HEIGHT
        );
      } else if (
        !isPaperStyleEditorMode() &&
        baseCanvas.width === 264 &&
        baseCanvas.height === 176
      ) {
        bctx.drawImage(img, 16, 16, 264, 176, 0, 0, baseCanvas.width, baseCanvas.height);
      } else if (baseCanvas.width === CUSTOM_STYLE_WIDTH && baseCanvas.height === CUSTOM_STYLE_HEIGHT) {
        bctx.drawImage(img, 0, 0, baseCanvas.width, baseCanvas.height);
      } else {
        const scale = Math.min(baseCanvas.width / img.naturalWidth, baseCanvas.height / img.naturalHeight);
        const w = img.naturalWidth * scale;
        const h = img.naturalHeight * scale;
        bctx.drawImage(img, (baseCanvas.width - w) / 2, (baseCanvas.height - h) / 2, w, h);
      }
    }
  } else {
    bctx.fillStyle = "#fff1e8";
    bctx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
  }
  canvasBaseImage = bctx.getImageData(0, 0, baseCanvas.width, baseCanvas.height);
  canvasBaseImageKey = key;
  return canvasBaseImage;
}

function restorePixelFromBase(data, baseData, w, h, x, y) {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= w || py >= h) return;
  const i = (py * w + px) * 4;
  data[i] = baseData[i];
  data[i + 1] = baseData[i + 1];
  data[i + 2] = baseData[i + 2];
  data[i + 3] = baseData[i + 3];
}

function eraseBrushAt(data, baseData, w, h, x, y, offsets) {
  for (const [dx, dy] of offsets) restorePixelFromBase(data, baseData, w, h, x + dx, y + dy);
}

function drawEraseLine(data, baseData, w, h, x1, y1, x2, y2, offsets) {
  let x = x1;
  let y = y1;
  const dx = Math.abs(x2 - x1);
  const sx = x1 < x2 ? 1 : -1;
  const dy = -Math.abs(y2 - y1);
  const sy = y1 < y2 ? 1 : -1;
  let err = dx + dy;
  while (true) {
    eraseBrushAt(data, baseData, w, h, x, y, offsets);
    if (x === x2 && y === y2) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

function drawPixelLine(data, w, h, x1, y1, x2, y2, offsets, rgb) {
  let x = x1;
  let y = y1;
  const dx = Math.abs(x2 - x1);
  const sx = x1 < x2 ? 1 : -1;
  const dy = -Math.abs(y2 - y1);
  const sy = y1 < y2 ? 1 : -1;
  let err = dx + dy;
  while (true) {
    stampBrushAt(data, w, h, x, y, offsets, rgb);
    if (x === x2 && y === y2) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

function fillPixelRect(data, w, h, x0, y0, x1, y1, rgb) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) setPixelRgb(data, w, h, x, y, rgb);
  }
}

function strokePixelRect(data, w, h, x0, y0, x1, y1, offsets, rgb) {
  drawPixelLine(data, w, h, x0, y0, x1, y0, offsets, rgb);
  drawPixelLine(data, w, h, x0, y1, x1, y1, offsets, rgb);
  drawPixelLine(data, w, h, x0, y0, x0, y1, offsets, rgb);
  drawPixelLine(data, w, h, x1, y0, x1, y1, offsets, rgb);
}

function drawPixelRectShape(data, w, h, x1, y1, x2, y2, mode, primaryRgb, secondaryRgb, size) {
  const x0 = Math.min(x1, x2);
  const xE = Math.max(x1, x2);
  const y0 = Math.min(y1, y2);
  const yE = Math.max(y1, y2);
  const offsets = getBrushOffsets(size);
  if (mode === "fill") {
    fillPixelRect(data, w, h, x0, y0, xE, yE, primaryRgb);
  } else if (mode === "both") {
    fillPixelRect(data, w, h, x0, y0, xE, yE, secondaryRgb);
    strokePixelRect(data, w, h, x0, y0, xE, yE, offsets, primaryRgb);
  } else {
    strokePixelRect(data, w, h, x0, y0, xE, yE, offsets, primaryRgb);
  }
}

function drawPixelEllipseShape(data, w, h, x1, y1, x2, y2, mode, primaryRgb, secondaryRgb, size) {
  const xMin = Math.min(x1, x2);
  const xMax = Math.max(x1, x2);
  const yMin = Math.min(y1, y2);
  const yMax = Math.max(y1, y2);
  const cx = (xMin + xMax) / 2;
  const cy = (yMin + yMax) / 2;
  const rx = (xMax - xMin) / 2;
  const ry = (yMax - yMin) / 2;
  const inside = (x, y) => {
    if (x < xMin || x > xMax || y < yMin || y > yMax) return false;
    if (rx === 0 && ry === 0) return x === xMin && y === yMin;
    if (rx === 0) return x === xMin;
    if (ry === 0) return y === yMin;
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    return dx * dx + dy * dy <= 1 + 1e-9;
  };
  if (mode === "fill") {
    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) {
        if (inside(x, y)) setPixelRgb(data, w, h, x, y, primaryRgb);
      }
    }
    return;
  }
  if (mode === "both") {
    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) {
        if (inside(x, y)) setPixelRgb(data, w, h, x, y, secondaryRgb);
      }
    }
  }
  const offsets = getBrushOffsets(size);
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (!inside(x, y)) continue;
      const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      if (edge) stampBrushAt(data, w, h, x, y, offsets, primaryRgb);
    }
  }
}

function fillPolygonPixels(data, w, h, points, rgb) {
  if (!points.length) return;
  if (points.length === 1) {
    setPixelRgb(data, w, h, points[0].x, points[0].y, rgb);
    return;
  }
  if (points.length === 2) {
    drawPixelLine(data, w, h, points[0].x, points[0].y, points[1].x, points[1].y, getBrushOffsets(1), rgb);
    return;
  }
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  for (let y = minY; y <= maxY; y++) {
    const yc = y + 0.5;
    const xs = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if ((a.y <= yc && b.y > yc) || (b.y <= yc && a.y > yc)) {
        const t = (yc - a.y) / (b.y - a.y);
        xs.push(a.x + t * (b.x - a.x));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const startX = Math.ceil(xs[k] - 0.5);
      const endX = Math.floor(xs[k + 1] - 0.5);
      for (let x = startX; x <= endX; x++) setPixelRgb(data, w, h, x, y, rgb);
    }
  }
  // Include the 1px boundary so fill-only and fill+stroke reach exact vertices.
  const onePx = getBrushOffsets(1);
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    drawPixelLine(data, w, h, a.x, a.y, b.x, b.y, onePx, rgb);
  }
}

function strokePolygonPixels(data, w, h, points, offsets, rgb) {
  if (!points.length) return;
  if (points.length === 1) {
    stampBrushAt(data, w, h, points[0].x, points[0].y, offsets, rgb);
    return;
  }
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    drawPixelLine(data, w, h, a.x, a.y, b.x, b.y, offsets, rgb);
  }
}

function drawPixelPolygonShape(data, w, h, points, mode, primaryRgb, secondaryRgb, size) {
  if (!points.length) return;
  if (mode === "fill") {
    fillPolygonPixels(data, w, h, points, primaryRgb);
  } else if (mode === "both") {
    fillPolygonPixels(data, w, h, points, secondaryRgb);
    strokePolygonPixels(data, w, h, points, getBrushOffsets(size), primaryRgb);
  } else {
    strokePolygonPixels(data, w, h, points, getBrushOffsets(size), primaryRgb);
  }
}

function drawPixelsFromImage(source, drawFn) {
  const img = ctx.createImageData(source.width, source.height);
  img.data.set(source.data);
  drawFn(img.data, img.width, img.height);
  ctx.putImageData(img, 0, 0);
}

function renderShapeFromSnapshot(drawFn) {
  if (!snapshot) return;
  drawPixelsFromImage(snapshot, drawFn);
}

function updateTextBoxDraft() {
  const draft = $("textBoxDraft");
  if (!draft || !textDrag) return;
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const scaleX = r.width / canvas.width;
  const scaleY = r.height / canvas.height;
  let x = Math.min(textDrag.startX, textDrag.curX);
  let y = Math.min(textDrag.startY, textDrag.curY);
  let w = Math.abs(textDrag.curX - textDrag.startX);
  let h = Math.abs(textDrag.curY - textDrag.startY);
  x = Math.max(0, Math.min(canvas.width, x));
  y = Math.max(0, Math.min(canvas.height, y));
  w = Math.max(0, Math.min(canvas.width - x, w));
  h = Math.max(0, Math.min(canvas.height - y, h));
  draft.style.display = "block";
  draft.style.left = `${x * scaleX}px`;
  draft.style.top = `${y * scaleY}px`;
  draft.style.width = `${w * scaleX}px`;
  draft.style.height = `${h * scaleY}px`;
}

function cancelTextBoxDraft() {
  textDrag = null;
  const draft = $("textBoxDraft");
  if (draft) draft.style.display = "none";
}

function cancelActiveTextEdit() {
  cancelTextBoxDraft();
  activeTextEdit = null;
  const input = $("textInput");
  if (input) {
    input.style.display = "none";
    input.value = "";
  }
}

function wrapCanvasText(text, maxWidth) {
  const lines = [];
  const paragraphs = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  for (const para of paragraphs) {
    if (para === "") {
      lines.push("");
      continue;
    }
    const words = para.split(/\s+/).filter(Boolean);
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) {
        lines.push(line);
        line = "";
      }
      if (ctx.measureText(word).width <= maxWidth) {
        line = word;
      } else {
        let chunk = "";
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width <= maxWidth || !chunk) {
            chunk += ch;
          } else {
            lines.push(chunk);
            chunk = ch;
          }
        }
        line = chunk;
      }
    }
    lines.push(line);
  }
  return lines;
}

function drawTextBoxText(text, edit) {
  const padX = 5;
  const padY = 4;
  const maxWidth = Math.max(1, edit.width - padX * 2);
  const lineHeight = Math.max(1, Math.round(edit.fontSize * 1.18));
  const off = document.createElement("canvas");
  off.width = canvas.width;
  off.height = canvas.height;
  const octx = off.getContext("2d");
  if (!octx) return;
  octx.imageSmoothingEnabled = false;
  octx.save();
  octx.beginPath();
  octx.rect(edit.x, edit.y, edit.width, edit.height);
  octx.clip();
  octx.fillStyle = edit.color;
  octx.font = `${edit.fontSize}px Astonpoliz, sans-serif`;
  octx.textBaseline = "top";
  octx.textAlign = "left";
  const lines = wrapCanvasText(text, maxWidth);
  lines.forEach((line, idx) => {
    octx.fillText(line, edit.x + padX, edit.y + padY + idx * lineHeight);
  });
  octx.restore();
  const src = octx.getImageData(0, 0, off.width, off.height).data;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const rgb = hexToRgb(edit.color);
  const antiAliased = textRenderMode !== "hard";
  for (let i = 0; i < src.length; i += 4) {
    const alpha = src[i + 3];
    if (antiAliased) {
      if (alpha === 0) continue;
      if (alpha === 255) {
        img.data[i] = rgb[0];
        img.data[i + 1] = rgb[1];
        img.data[i + 2] = rgb[2];
        img.data[i + 3] = 255;
      } else {
        const a = alpha / 255;
        img.data[i] = Math.round(rgb[0] * a + img.data[i] * (1 - a));
        img.data[i + 1] = Math.round(rgb[1] * a + img.data[i + 1] * (1 - a));
        img.data[i + 2] = Math.round(rgb[2] * a + img.data[i + 2] * (1 - a));
        img.data[i + 3] = 255;
      }
    } else if (alpha >= 128) {
      img.data[i] = rgb[0];
      img.data[i + 1] = rgb[1];
      img.data[i + 2] = rgb[2];
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

function finishTextBoxDrag(drag) {
  const draft = $("textBoxDraft");
  if (draft) draft.style.display = "none";
  let x = Math.min(drag.startX, drag.curX);
  let y = Math.min(drag.startY, drag.curY);
  let w = Math.abs(drag.curX - drag.startX);
  let h = Math.abs(drag.curY - drag.startY);
  x = Math.max(0, Math.min(canvas.width - 1, x));
  y = Math.max(0, Math.min(canvas.height - 1, y));
  if (w < 10 || h < 10) {
    w = Math.min(140, canvas.width - x);
    h = Math.min(48, canvas.height - y);
  }
  w = Math.max(24, Math.min(canvas.width - x, Math.round(w)));
  h = Math.max(20, Math.min(canvas.height - y, Math.round(h)));
  x = Math.round(x);
  y = Math.round(y);
  const fontSize = Math.min(48, Math.max(14, Math.round(brushSize * 5)));
  const input = $("textInput");
  if (!input) return;
  const r = canvas.getBoundingClientRect();
  const scaleX = r.width > 0 ? r.width / canvas.width : 1;
  const scaleY = r.height > 0 ? r.height / canvas.height : 1;
  activeTextEdit = {
    x,
    y,
    width: w,
    height: h,
    color: drag.color,
    fontSize,
    before: drag.before,
  };
  input.style.display = "block";
  input.style.left = `${x * scaleX}px`;
  input.style.top = `${y * scaleY}px`;
  input.style.width = `${w * scaleX}px`;
  input.style.height = `${h * scaleY}px`;
  input.style.fontSize = `${fontSize * scaleY}px`;
  input.style.lineHeight = "1.18";
  input.style.color = drag.color;
  input.style.caretColor = drag.color;
  input.value = "";
  input.focus();
}

function commitActiveTextEdit() {
  if (!activeTextEdit) return;
  const edit = activeTextEdit;
  const input = $("textInput");
  const value = input ? input.value : "";
  activeTextEdit = null;
  if (input) {
    input.style.display = "none";
    input.value = "";
  }
  const draft = $("textBoxDraft");
  if (draft) draft.style.display = "none";
  if (value.trim() && edit.before) {
    ctx.putImageData(edit.before, 0, 0);
    drawTextBoxText(value, edit);
    commitUndoAction(edit.before);
  }
}

const textInputEl = $("textInput");
textInputEl?.addEventListener("keydown", (e) => {
  if (!activeTextEdit) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    cancelActiveTextEdit();
    return;
  }
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    commitActiveTextEdit();
  }
});
textInputEl?.addEventListener("blur", () => {
  if (activeTextEdit) commitActiveTextEdit();
});
textInputEl?.addEventListener("input", () => {
  textInputEl.scrollTop = 0;
});
textInputEl?.addEventListener("scroll", () => {
  textInputEl.scrollTop = 0;
});

function clampPixelPoint(p) {
  return {
    x: Math.max(0, Math.min(canvas.width - 1, Math.floor(p.x))),
    y: Math.max(0, Math.min(canvas.height - 1, Math.floor(p.y))),
  };
}

function pixelPointFromEvent(e) {
  return clampPixelPoint(posFromEvent(e));
}

function resetDrawingToolState() {
  if (spraySession) finishSprayStroke(false);
  drawing = false;
  pendingUndoBefore = null;
  activeFreehandImage = null;
  lastFreehandPoint = null;
  polygonDraft = null;
  polygonLastPointer = null;
  textDrag = null;
  snapshot = null;
}

function sprayBurstAt(session, cx, cy, density = 1) {
  const radius = session.radius;
  const count = Math.max(1, Math.round(radius * 0.55 * density * (session.rateDensity || 1)));
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = radius * Math.sqrt(Math.random());
    const x = Math.round(cx + Math.cos(angle) * dist);
    const y = Math.round(cy + Math.sin(angle) * dist);
    setPixelRgb(session.img.data, canvas.width, canvas.height, x, y, session.rgb);
  }
}

function sprayTick() {
  const session = spraySession;
  if (!session) return;
  const dx = session.x - session.lastX;
  const dy = session.y - session.lastY;
  const dist = Math.hypot(dx, dy);
  if (dist >= 1) {
    const spacing = Math.max(1.5, session.radius * 0.5);
    const steps = Math.min(16, Math.max(1, Math.round(dist / spacing)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      sprayBurstAt(session, session.lastX + dx * t, session.lastY + dy * t, 0.8);
    }
    session.lastX = session.x;
    session.lastY = session.y;
  }
  sprayBurstAt(session, session.x, session.y, 1);
  ctx.putImageData(session.img, 0, 0);
}

function startSprayStroke(p, colorHex, size) {
  if (spraySession) finishSprayStroke(true);
  drawing = true;
  pendingUndoBefore = captureCanvas();
  const rate = sprayRateOption();
  const session = {
    img: captureCanvas(),
    x: p.x,
    y: p.y,
    lastX: p.x,
    lastY: p.y,
    rgb: hexToRgb(colorHex),
    radius: Math.max(1.5, Number(size) * 1.5),
    rateDensity: rate.density,
    timer: null,
  };
  spraySession = session;
  sprayBurstAt(session, p.x, p.y, 1);
  ctx.putImageData(session.img, 0, 0);
  session.timer = setInterval(sprayTick, rate.intervalMs);
}

function finishSprayStroke(commit = true) {
  const session = spraySession;
  if (!session) return;
  if (session.timer) clearInterval(session.timer);
  spraySession = null;
  drawing = false;
  if (commit) {
    sprayBurstAt(session, session.x, session.y, 1);
    ctx.putImageData(session.img, 0, 0);
  }
  const before = pendingUndoBefore;
  pendingUndoBefore = null;
  if (commit && before) commitUndoAction(before);
}

function renderPolygonPreview() {
  const draft = polygonDraft;
  if (!draft) return;
  const rgb = hexToRgb(draft.primary);
  const offsets = getBrushOffsets(draft.brushSize);
  drawPixelsFromImage(draft.before, (data, w, h) => {
    const pts = draft.points;
    for (let i = 0; i < pts.length - 1; i++) {
      drawPixelLine(data, w, h, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, offsets, rgb);
    }
    const last = pts[pts.length - 1];
    const cursor = polygonLastPointer || last;
    if (last && cursor) drawPixelLine(data, w, h, last.x, last.y, cursor.x, cursor.y, offsets, rgb);
  });
}

function addPolygonPoint(p) {
  const draft = polygonDraft;
  if (!draft) return;
  const pts = draft.points;
  const last = pts[pts.length - 1];
  if (!last || last.x !== p.x || last.y !== p.y) pts.push({ x: p.x, y: p.y });
  polygonLastPointer = { x: p.x, y: p.y };
  renderPolygonPreview();
}

function finishPolygonDraft() {
  const draft = polygonDraft;
  if (!draft) return;
  polygonDraft = null;
  polygonLastPointer = null;
  const points = [];
  for (const pt of draft.points) {
    const prev = points[points.length - 1];
    if (!prev || prev.x !== pt.x || prev.y !== pt.y) points.push({ x: pt.x, y: pt.y });
  }
  if (points.length > 1 && points[0].x === points[points.length - 1].x && points[0].y === points[points.length - 1].y) {
    points.pop();
  }
  const primary = hexToRgb(draft.primary);
  const secondary = hexToRgb(draft.secondary);
  drawPixelsFromImage(draft.before, (data, w, h) => {
    drawPixelPolygonShape(data, w, h, points, draft.mode, primary, secondary, draft.brushSize);
  });
  commitUndoAction(draft.before);
}

function cancelPolygonDraft(restore = true) {
  const draft = polygonDraft;
  if (!draft) return false;
  polygonDraft = null;
  polygonLastPointer = null;
  if (restore && draft.before) ctx.putImageData(draft.before, 0, 0);
  return true;
}

function handleCanvasMouseDown(e) {
  const target = e.currentTarget;
  if (target !== artCanvas && target !== postageStyleCanvas) return;
  if (isPostcardArtLocked()) return;
  const customPaper = isCustomPaper(activePostcardPaper());
  const styleEditor = isPaperStyleEditorMode();
  if (target === postageStyleCanvas && (!styleEditor || postcardRotation < 90)) return;
  if (target === artCanvas && customPaper && postcardRotation >= 90) return;
  if (canvas !== target) {
    if (activeTextEdit) commitActiveTextEdit();
    setActiveDrawingCanvas(target);
    updateUndoButton();
  }
  if (e.button !== 0 && e.button !== 2) return;
  if (e.button === 2 && isMobileEditor()) return;
  const colors = eventDrawColors(e);
  const raw = posFromEvent(e);
  const p = clampPixelPoint(raw);
  if (tool === "text") {
    e.preventDefault();
    if (activeTextEdit) commitActiveTextEdit();
    cancelTextBoxDraft();
    textDrag = {
      startX: raw.x,
      startY: raw.y,
      curX: raw.x,
      curY: raw.y,
      color: colors.primary,
      before: captureCanvas(),
    };
    drawing = true;
    updateTextBoxDraft();
    return;
  }
  if (tool === "polygon" && polygonDraft) {
    e.preventDefault();
    if (e.button !== 0) return;
    addPolygonPoint(p);
    if (e.detail >= 2) finishPolygonDraft();
    return;
  }
  if (tool === "fill") {
    e.preventDefault();
    const before = captureCanvas();
    floodFill(p.x, p.y, colors.primary);
    commitUndoAction(before);
    return;
  }
  e.preventDefault();
  if (tool === "spray") {
    startSprayStroke(p, colors.primary, brushSize);
    return;
  }
  drawing = true;
  startX = p.x;
  startY = p.y;
  drawPrimaryColor = colors.primary;
  drawSecondaryColor = colors.secondary;
  drawShapeMode =
    tool === "rect"
      ? rectShapeMode
      : tool === "ellipse"
        ? ellipseShapeMode
        : tool === "polygon"
          ? polygonShapeMode
          : "stroke";
  pendingUndoBefore = captureCanvas();
  ctx.strokeStyle = drawPrimaryColor;
  ctx.fillStyle = drawSecondaryColor;
  ctx.lineWidth = brushSize;
  if (tool === "pencil" || tool === "eraser") {
    activeFreehandImage = captureCanvas();
    lastFreehandPoint = { x: p.x, y: p.y };
    if (tool === "eraser") {
      const base = getCanvasBaseImage();
      eraseBrushAt(
        activeFreehandImage.data,
        base.data,
        canvas.width,
        canvas.height,
        p.x,
        p.y,
        getBrushOffsets(brushSize)
      );
    } else {
      const rgb = hexToRgb(drawPrimaryColor);
      stampBrushAt(activeFreehandImage.data, canvas.width, canvas.height, p.x, p.y, getBrushOffsets(brushSize), rgb);
    }
    ctx.putImageData(activeFreehandImage, 0, 0);
  } else {
    takeSnapshot();
  }
}

function handleCanvasDblClick(e) {
  if (e.currentTarget !== canvas) return;
  if (tool !== "polygon" || !polygonDraft) return;
  e.preventDefault();
  addPolygonPoint(pixelPointFromEvent(e));
  finishPolygonDraft();
}

function handleCanvasMouseMove(e) {
  if (e.currentTarget !== canvas) return;
  const raw = posFromEvent(e);
  const p = clampPixelPoint(raw);
  if (tool === "polygon" && polygonDraft) {
    polygonLastPointer = { x: p.x, y: p.y };
    renderPolygonPreview();
    return;
  }
  if (!drawing) return;
  if (tool === "text" && textDrag) {
    textDrag.curX = raw.x;
    textDrag.curY = raw.y;
    updateTextBoxDraft();
    return;
  }
  if (tool === "spray" && spraySession) {
    spraySession.x = p.x;
    spraySession.y = p.y;
    return;
  }
  if ((tool === "pencil" || tool === "eraser") && activeFreehandImage) {
    const from = lastFreehandPoint || p;
    if (tool === "eraser") {
      const base = getCanvasBaseImage();
      drawEraseLine(
        activeFreehandImage.data,
        base.data,
        canvas.width,
        canvas.height,
        from.x,
        from.y,
        p.x,
        p.y,
        getBrushOffsets(brushSize)
      );
    } else {
      const rgb = hexToRgb(drawPrimaryColor);
      drawPixelLine(
        activeFreehandImage.data,
        canvas.width,
        canvas.height,
        from.x,
        from.y,
        p.x,
        p.y,
        getBrushOffsets(brushSize),
        rgb
      );
    }
    lastFreehandPoint = { x: p.x, y: p.y };
    ctx.putImageData(activeFreehandImage, 0, 0);
    return;
  }
  if (tool === "line") {
    const offsets = getBrushOffsets(brushSize);
    const rgb = hexToRgb(drawPrimaryColor);
    renderShapeFromSnapshot((data, w, h) => {
      drawPixelLine(data, w, h, startX, startY, p.x, p.y, offsets, rgb);
    });
  } else if (tool === "rect") {
    const primary = hexToRgb(drawPrimaryColor);
    const secondary = hexToRgb(drawSecondaryColor);
    renderShapeFromSnapshot((data, w, h) => {
      drawPixelRectShape(data, w, h, startX, startY, p.x, p.y, drawShapeMode, primary, secondary, brushSize);
    });
  } else if (tool === "ellipse") {
    const primary = hexToRgb(drawPrimaryColor);
    const secondary = hexToRgb(drawSecondaryColor);
    renderShapeFromSnapshot((data, w, h) => {
      drawPixelEllipseShape(data, w, h, startX, startY, p.x, p.y, drawShapeMode, primary, secondary, brushSize);
    });
  } else if (tool === "polygon") {
    const offsets = getBrushOffsets(brushSize);
    const rgb = hexToRgb(drawPrimaryColor);
    renderShapeFromSnapshot((data, w, h) => {
      drawPixelLine(data, w, h, startX, startY, p.x, p.y, offsets, rgb);
    });
  }
}

[artCanvas, postageStyleCanvas].forEach((el) => {
  if (!el) return;
  el.addEventListener("mousedown", handleCanvasMouseDown);
  el.addEventListener("dblclick", handleCanvasDblClick);
  el.addEventListener("mousemove", handleCanvasMouseMove);
});

window.addEventListener("resize", scheduleBuildingPopupPosition);
window.addEventListener("blur", () => {
  if (spraySession) finishSprayStroke(true);
});
window.addEventListener("mouseup", (e) => {
  if (!drawing) return;
  if (tool === "text" && textDrag) {
    const drag = textDrag;
    textDrag = null;
    drawing = false;
    pendingUndoBefore = null;
    finishTextBoxDrag(drag);
    return;
  }
  if (tool === "spray" && spraySession) {
    finishSprayStroke(true);
    return;
  }
  const p = pixelPointFromEvent(e);
  if (tool === "polygon" && !polygonDraft) {
    const before = pendingUndoBefore;
    drawing = false;
    pendingUndoBefore = null;
    polygonDraft = {
      points: [
        { x: startX, y: startY },
        { x: p.x, y: p.y },
      ],
      before,
      mode: drawShapeMode,
      primary: drawPrimaryColor,
      secondary: drawSecondaryColor,
      brushSize,
    };
    polygonLastPointer = { x: p.x, y: p.y };
    renderPolygonPreview();
    return;
  }
  if (tool === "pencil" || tool === "eraser") {
    activeFreehandImage = null;
    lastFreehandPoint = null;
  }
  drawing = false;
  const before = pendingUndoBefore;
  pendingUndoBefore = null;
  commitUndoAction(before);
});

// ---------- Phaser scene (LDtk track + top-down train + stations) ----------
let phaserScene = null;

const TRAIN_DIRS = ["e", "se", "s", "sw", "w", "nw", "n", "ne"];
const TRAIN_DIR_VECTORS = {
  e: { fx: 1, fy: 0 },
  se: { fx: Math.SQRT1_2, fy: Math.SQRT1_2 },
  s: { fx: 0, fy: 1 },
  sw: { fx: -Math.SQRT1_2, fy: Math.SQRT1_2 },
  w: { fx: -1, fy: 0 },
  nw: { fx: -Math.SQRT1_2, fy: -Math.SQRT1_2 },
  n: { fx: 0, fy: -1 },
  ne: { fx: Math.SQRT1_2, fy: -Math.SQRT1_2 },
};
const TRAIN_CARS = [
  { kind: "loco", textureKind: "loco", gap: 0 },   // front car
  { kind: "van", textureKind: "van", gap: 28, horizontalGap: 27 }, // loco -> van pivot spacing
  { kind: "van", textureKind: "van", gap: 28, horizontalGap: 26 }, // van -> van pivot spacing
];
const BLUE_LOCO_TEXTURE_KIND = "loco_blue";
const TRAIN_TEXTURE_KINDS = [...new Set([...TRAIN_CARS.map((car) => car.textureKind), BLUE_LOCO_TEXTURE_KIND])];
const TRAIN_COUNT = 2;
const MAP_PAN_OVERSCROLL_SCREENS = 16;
const MAP_HOME_SHOW_PX = 200;
const MAP_MIN_ZOOM = 1;
const MAP_MAX_ZOOM = 5;
const MAP_ZOOM_REFRESH_DELAY_MS = 140;
const MAP_WHEEL_STEP_DELTA = 40;
const MAP_WHEEL_MIN_INTERVAL_MS = 90;

function readLdtkMapCenter(world) {
  const levels = Array.isArray(world?.levels) ? world.levels : [];
  for (const level of levels) {
    for (const layer of level?.layerInstances || []) {
      for (const ent of layer?.entityInstances || []) {
        const identifier = String(ent?.__identifier || "");
        const tags = Array.isArray(ent?.__tags) ? ent.__tags : [];
        if (identifier !== "MapCenter" && !tags.includes("MapCenter")) continue;
        const px = Array.isArray(ent.px) ? ent.px : null;
        if (!px || px.length < 2) continue;
        const w = Number(ent.width) || 16;
        const h = Number(ent.height) || 16;
        const piv = Array.isArray(ent.__pivot) ? ent.__pivot : [0, 0];
        const x = Number(px[0]) + (0.5 - Number(piv[0] || 0)) * w;
        const y = Number(px[1]) + (0.5 - Number(piv[1] || 0)) * h;
        if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
      }
    }
  }
  return null;
}

class MainScene extends Phaser.Scene {
  constructor() {
    super("MainScene");
    this.stationNodes = new Map();
    this.peopleNodes = [];
    this.mailNodes = [];
    this.trackPath = null;
    this.trainCars = [];
    this.trains = [];
    this.ready = false;
    this.level = null;
    this.mapCenter = null;
    this.tilesetCols = 16;
    this.trackObstacles = [];
    this.titleRect = null;
    this.stationLabelRects = [];
    this.postOfficeNode = null;
    this.galleryNode = null;
    this.idOfficeNode = null;
    this.clubhouseNode = null;
    this.printingShopNode = null;
    this.cameraPan = null;
    this.panMoved = false;
    this.mapPointers = new Map();
    this.pinchState = null;
    this.zoomRefreshTimer = 0;
    this.mapWheelAccum = 0;
    this.lastWheelZoomAt = 0;
    this.wheelHandler = null;
  }

  preload() {
    this.load.spritesheet("track-tiles", "/assets/track/ry_tiles_16_demo.png", {
      frameWidth: 16,
      frameHeight: 16,
    });
    this.load.json("crystal-world", "/world/crystal-express.ldtk");
    this.load.spritesheet("villagers", "/assets/RTS/villagers.png", {
      frameWidth: 16,
      frameHeight: 16,
    });
    this.load.spritesheet("station-sprites", "/assets/station.png?v=3", {
      frameWidth: 48,
      frameHeight: 48,
    });
    this.load.spritesheet("station-player-sprites", "/assets/station-player.png?v=2", {
      frameWidth: 48,
      frameHeight: 48,
    });
    this.load.spritesheet("dust-particle", "/assets/dustparticle.png", {
      frameWidth: 128,
      frameHeight: 128,
    });
    this.load.spritesheet("trees", "/assets/trees.png", {
      frameWidth: 48,
      frameHeight: 48,
    });
    this.load.spritesheet("pond-small", "/assets/pond-small.png", {
      frameWidth: 32,
      frameHeight: 32,
    });
    this.load.spritesheet("flowers", "/assets/flowers.png", {
      frameWidth: 32,
      frameHeight: 32,
    });
    this.load.spritesheet("station-fire", "/assets/fire.png", {
      frameWidth: 16,
      frameHeight: 32,
    });
    this.load.spritesheet("station-explosion", "/assets/explosion-sheet.png", {
      frameWidth: 32,
      frameHeight: 32,
    });
    this.load.spritesheet("post-office", "/assets/post-office.png?v=5", {
      frameWidth: 48,
      frameHeight: 48,
    });
    this.load.image("station-dirt", "/assets/station-dirt.png");
    this.load.image("station-cracks", "/assets/station-cracks.png");
    this.load.image("mailbag", "/assets/mailbag-small.png");
    this.load.image("mailbag-station", "/assets/mailbag-station.png");
    this.load.image("art-gallery", "/assets/art-gallery.png");
    this.load.image("id-office", "/assets/id-office.png");
    this.load.image("crystal-clubhouse", "/assets/crystal-clubhouse.png");
    this.load.image("printing-shop", "/assets/printing-shop.png");
    this.load.image("ui-label-wood", "/assets/ui/wood.png");
    this.load.image("ui-label-trim", "/assets/ui/label-gold-trim.png");
    for (const textureKind of TRAIN_TEXTURE_KINDS) {
      for (const dir of TRAIN_DIRS) {
        this.load.spritesheet(
          `${textureKind}_${dir}`,
          `/assets/vehicles/trains/${textureKind}_${dir}_32x4.png?v=7`,
          { frameWidth: 32, frameHeight: 32 }
        );
      }
    }
  }

  create() {
    this.cameras.main.setBackgroundColor("#00b543");
    if (!this.anims.exists("dust-puff")) {
      // 6x6 sheet of 128x128 frames; frames 0..32 are the visible dust puff cycle.
      this.anims.create({
        key: "dust-puff",
        frames: this.anims.generateFrameNumbers("dust-particle", { start: 0, end: 32 }),
        frameRate: 20,
        repeat: -1,
      });
    }
    if (!this.anims.exists("pond-ripple")) {
      this.anims.create({
        key: "pond-ripple",
        frames: this.anims.generateFrameNumbers("pond-small", { start: 0, end: 1 }),
        frameRate: 3,
        repeat: -1,
      });
    }
    if (!this.anims.exists("station-burn")) {
      this.anims.create({
        key: "station-burn",
        frames: this.anims.generateFrameNumbers("station-fire", { start: 0, end: 63 }),
        frameRate: 12,
        repeat: -1,
      });
    }
    if (!this.anims.exists("station-explode")) {
      this.anims.create({
        key: "station-explode",
        frames: this.anims.generateFrameNumbers("station-explosion", { start: 0, end: 5 }),
        frameRate: 12,
        hideOnComplete: true,
      });
    }
    if (!this.anims.exists("post-office-flag")) {
      this.anims.create({
        key: "post-office-flag",
        frames: [
          { key: "post-office", frame: 2 },
          { key: "post-office", frame: 1 },
          { key: "post-office", frame: 0 },
        ],
        frameRate: 6,
        repeat: -1,
      });
    }
    const world = this.cache.json.get("crystal-world");
    this.level = world?.levels?.[0] || null;
    this.mapCenter =
      readLdtkMapCenter(world) || {
        x: (this.level?.pxWid || 416) / 2,
        y: (this.level?.pxHei || 288) / 2,
      };
    this.tilesetCols = world?.defs?.tilesets?.[0]?.__cWid || 16;
    this.trackPath = buildTrackPathFromLdtk(world);
    this.createDotTextures();

    if (this.level) this.drawTrackLayer(this.level);
    this.drawLdtkDecor();
    this.createTrain();
    this.fitCamera();
    this.setupCameraPan();
    this.createStationClockTexture();

    this.scale.on("resize", this.fitCamera, this);

    this.ready = true;
    syncSceneStations();
    this.renderPeople();
    this.renderMail();
    this.applyServerTrainState(trainStates);
  }

  mapZoomValue() {
    return Math.max(1, Number(this.mapZoom) || 1);
  }

  labelWorldSize(label) {
    if (!label) return { w: 0, h: 0 };
    const w = Number(label.getData?.("mapW"));
    const h = Number(label.getData?.("mapH"));
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { w, h };
    }
    return { w: Number(label.width) || 0, h: Number(label.height) || 0 };
  }

  cameraAreaRect() {
    const vw = this.scale.width || window.innerWidth || 900;
    const vh = this.scale.height || window.innerHeight || 660;
    const panel = document.querySelector(".game-panel");
    const rect = panel ? panel.getBoundingClientRect() : null;
    return rect && rect.width > 0 && rect.height > 0
      ? { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
      : { x: 0, y: 0, w: vw, h: vh };
  }

  clampCameraScroll() {
    const cam = this.cameras.main;
    const zoom = cam.zoom || 1;
    const vw = this.scale.width || window.innerWidth || 900;
    const vh = this.scale.height || window.innerHeight || 660;
    const w = this.level?.pxWid || 416;
    const h = this.level?.pxHei || 288;
    const area = this.cameraAreaRect();
    const viewW = area.w / zoom;
    const viewH = area.h / zoom;
    // Allow panning far past each map edge into empty grass.
    const marginX = viewW * MAP_PAN_OVERSCROLL_SCREENS;
    const marginY = viewH * MAP_PAN_OVERSCROLL_SCREENS;
    const minWorldX = -marginX;
    const maxWorldX = w + marginX;
    const minWorldY = -marginY;
    const maxWorldY = h + marginY;
    // Phaser camera scroll is relative to the unzoomed viewport center.
    const minX = minWorldX - vw / 2 - (area.x - vw / 2) / zoom;
    const maxX = maxWorldX - vw / 2 - (area.x + area.w - vw / 2) / zoom;
    const minY = minWorldY - vh / 2 - (area.y - vh / 2) / zoom;
    const maxY = maxWorldY - vh / 2 - (area.y + area.h - vh / 2) / zoom;
    cam.scrollX = Math.max(minX, Math.min(maxX, cam.scrollX));
    cam.scrollY = Math.max(minY, Math.min(maxY, cam.scrollY));
  }

  panCameraBy(dx, dy) {
    const cam = this.cameras.main;
    const zoom = cam.zoom || 1;
    cam.scrollX -= dx / zoom;
    cam.scrollY -= dy / zoom;
    this.clampCameraScroll();
    this.updateMapHomeButton();
    if (selectedStationId != null) scheduleBuildingPopupPosition();
  }

  updateMapHomeButton() {
    const btn = this.mapHomeButton || document.getElementById("btnMapHome");
    if (!btn) return;
    const cam = this.cameras.main;
    const zoom = cam.zoom || 1;
    const home = this.cameraHomeScroll(zoom);
    this.homeScroll = home;
    const scrolledPx = Math.hypot(cam.scrollX - home.x, cam.scrollY - home.y) * zoom;
    const away = !!home && scrolledPx >= MAP_HOME_SHOW_PX;
    btn.classList.toggle("visible", away);
    btn.setAttribute("aria-hidden", away ? "false" : "true");
    btn.tabIndex = away ? 0 : -1;
  }

  cancelCameraHomeAnimation() {
    if (this.cameraHomeRaf) {
      cancelAnimationFrame(this.cameraHomeRaf);
      this.cameraHomeRaf = 0;
    }
  }

  goHomeCamera() {
    const cam = this.cameras.main;
    const home = this.cameraHomeScroll(this.cameraZoom());
    this.homeScroll = home;
    if (!home) return;
    this.cancelCameraHomeAnimation();
    const start = performance.now();
    const fromX = cam.scrollX;
    const fromY = cam.scrollY;
    const dx = home.x - fromX;
    const dy = home.y - fromY;
    if (Math.hypot(dx, dy) < 0.5) {
      cam.scrollX = home.x;
      cam.scrollY = home.y;
      this.updateMapHomeButton();
      return;
    }
    const duration = 450;
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const e = 1 - Math.pow(1 - t, 3);
      cam.scrollX = fromX + dx * e;
      cam.scrollY = fromY + dy * e;
      if (selectedStationId != null) scheduleBuildingPopupPosition();
      this.updateMapHomeButton();
      if (t < 1) {
        this.cameraHomeRaf = requestAnimationFrame(step);
      } else {
        this.cameraHomeRaf = 0;
        this.updateMapHomeButton();
      }
    };
    this.cameraHomeRaf = requestAnimationFrame(step);
  }

  cameraZoom() {
    return this.cameras.main.zoom || 1;
  }

  clampMapZoom(zoom) {
    return Math.max(MAP_MIN_ZOOM, Math.min(MAP_MAX_ZOOM, Math.round(Number(zoom) || MAP_MIN_ZOOM)));
  }

  screenToMapWorld(sx, sy, zoom = this.cameraZoom()) {
    const cam = this.cameras.main;
    const centerX = cam.scrollX + cam.width / 2;
    const centerY = cam.scrollY + cam.height / 2;
    return {
      x: centerX + (sx - cam.x - cam.width / 2) / zoom,
      y: centerY + (sy - cam.y - cam.height / 2) / zoom,
    };
  }

  mapWorldToScroll(worldX, worldY, screenX, screenY, zoom = this.cameraZoom()) {
    const cam = this.cameras.main;
    return {
      x: worldX - cam.width / 2 - (screenX - cam.x - cam.width / 2) / zoom,
      y: worldY - cam.height / 2 - (screenY - cam.y - cam.height / 2) / zoom,
    };
  }

  cameraHomeScroll(zoom = this.cameraZoom()) {
    const w = this.level?.pxWid || 416;
    const h = this.level?.pxHei || 288;
    const center = this.mapCenter || { x: w / 2, y: h / 2 };
    const area = this.cameraAreaRect();
    return this.mapWorldToScroll(
      center.x,
      center.y,
      area.x + area.w / 2,
      area.y + area.h / 2,
      zoom
    );
  }

  scheduleZoomSceneRefresh() {
    if (this.zoomRefreshTimer) clearTimeout(this.zoomRefreshTimer);
    this.zoomRefreshTimer = setTimeout(() => {
      this.zoomRefreshTimer = 0;
      if (!this.ready) return;
      this.renderStations();
      this.renderPeople();
      if (selectedStationId != null) {
        this.highlightStation(selectedStationId);
        scheduleBuildingPopupPosition();
      }
    }, MAP_ZOOM_REFRESH_DELAY_MS);
  }

  setMapZoomAt(nextZoom, anchorX, anchorY) {
    const cam = this.cameras.main;
    const oldZoom = this.cameraZoom();
    const zoom = this.clampMapZoom(nextZoom);
    if (zoom === oldZoom) return false;
    const world = this.screenToMapWorld(anchorX, anchorY, oldZoom);
    this.cancelCameraHomeAnimation();
    this.mapZoom = zoom;
    cam.setZoom(zoom);
    const scroll = this.mapWorldToScroll(world.x, world.y, anchorX, anchorY, zoom);
    cam.scrollX = scroll.x;
    cam.scrollY = scroll.y;
    this.clampCameraScroll();
    this.updateMapHomeButton();
    if (selectedStationId != null) scheduleBuildingPopupPosition();
    this.scheduleZoomSceneRefresh();
    return true;
  }

  zoomMapBy(direction, anchorX, anchorY) {
    if (isAnyModalOpen()) return false;
    return this.setMapZoomAt(this.cameraZoom() + direction, anchorX, anchorY);
  }

  startPinch() {
    const entries = [...this.mapPointers.entries()].slice(0, 2);
    if (entries.length < 2) return;
    const [id1, p1] = entries[0];
    const [id2, p2] = entries[1];
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2;
    const zoom = this.cameraZoom();
    this.cancelCameraHomeAnimation();
    this.cameraPan = null;
    document.getElementById("game-container")?.classList.remove("map-panning");
    this.pinchState = {
      ids: [id1, id2],
      startZoom: zoom,
      startDist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
      anchorWorld: this.screenToMapWorld(midX, midY, zoom),
    };
  }

  endMapPointer(pointer) {
    this.mapPointers.delete(pointer.id);
    if (this.pinchState) {
      if (this.pinchState.ids.includes(pointer.id)) this.pinchState = null;
      this.cameraPan = null;
      document.getElementById("game-container")?.classList.remove("map-panning");
      return;
    }
    if (this.cameraPan && this.cameraPan.id === pointer.id) {
      this.cameraPan = null;
      document.getElementById("game-container")?.classList.remove("map-panning");
    }
  }

  setupCameraPan() {
    this.mapHomeButton = document.getElementById("btnMapHome");
    this.mapHomeButton?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.goHomeCamera();
    });
    this.updateMapHomeButton();

    this.input.on("pointerdown", (pointer, currentlyOver) => {
      if (isAnyModalOpen()) return;
      if (pointer.button === 2 || pointer.rightButtonDown?.()) return;
      this.mapPointers.set(pointer.id, { x: pointer.x, y: pointer.y });
      if (this.mapPointers.size >= 2) {
        this.startPinch();
        return;
      }
      if (Array.isArray(currentlyOver) && currentlyOver.length > 0) return;
      this.cancelCameraHomeAnimation();
      this.cameraPan = { id: pointer.id, x: pointer.x, y: pointer.y };
      this.panMoved = false;
      document.getElementById("game-container")?.classList.add("map-panning");
    });

    this.input.on("pointermove", (pointer) => {
      const tracked = this.mapPointers.get(pointer.id);
      if (tracked) {
        tracked.x = pointer.x;
        tracked.y = pointer.y;
      }
      if (this.pinchState && this.pinchState.ids.includes(pointer.id)) {
        const p1 = this.mapPointers.get(this.pinchState.ids[0]);
        const p2 = this.mapPointers.get(this.pinchState.ids[1]);
        if (!p1 || !p2) return;
        const dist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const ratio = dist / this.pinchState.startDist;
        const nextZoom = this.clampMapZoom(this.pinchState.startZoom * ratio);
        const cam = this.cameras.main;
        const changed = nextZoom !== this.cameraZoom();
        if (changed) {
          this.mapZoom = nextZoom;
          cam.setZoom(nextZoom);
          this.scheduleZoomSceneRefresh();
        }
        const midX = (p1.x + p2.x) / 2;
        const midY = (p1.y + p2.y) / 2;
        const scroll = this.mapWorldToScroll(
          this.pinchState.anchorWorld.x,
          this.pinchState.anchorWorld.y,
          midX,
          midY,
          nextZoom
        );
        cam.scrollX = scroll.x;
        cam.scrollY = scroll.y;
        this.clampCameraScroll();
        this.updateMapHomeButton();
        if (selectedStationId != null) scheduleBuildingPopupPosition();
        return;
      }
      const pan = this.cameraPan;
      if (!pan || pointer.id !== pan.id || !pointer.isDown) return;
      const dx = pointer.x - pan.x;
      const dy = pointer.y - pan.y;
      if (!this.panMoved && Math.hypot(dx, dy) > 3) this.panMoved = true;
      if (!this.panMoved) return;
      pan.x = pointer.x;
      pan.y = pointer.y;
      this.panCameraBy(dx, dy);
    });

    const endPointer = (pointer) => this.endMapPointer(pointer);
    this.input.on("pointerup", endPointer);
    this.input.on("pointerupoutside", endPointer);
    this.input.on("gameout", endPointer);

    const canvas = this.game.canvas;
    this.wheelHandler = (e) => {
      if (isAnyModalOpen()) return;
      e.preventDefault();
      const delta = Number(e.deltaY) || 0;
      if (!delta) return;
      this.mapWheelAccum += delta;
      if (Math.abs(this.mapWheelAccum) < MAP_WHEEL_STEP_DELTA) return;
      const now = performance.now();
      if (now - this.lastWheelZoomAt < MAP_WHEEL_MIN_INTERVAL_MS) return;
      const direction = this.mapWheelAccum < 0 ? 1 : -1;
      this.mapWheelAccum = 0;
      this.lastWheelZoomAt = now;
      this.setMapZoomAt(this.cameraZoom() + direction, e.clientX, e.clientY);
    };
    canvas.addEventListener("wheel", this.wheelHandler, { passive: false });
    this.events.once("shutdown", () => {
      if (this.wheelHandler) canvas.removeEventListener("wheel", this.wheelHandler);
    });
  }

  fitCamera() {
    const cam = this.cameras.main;
    const w = this.level?.pxWid || 416;
    const h = this.level?.pxHei || 288;
    const vw = this.scale.width || window.innerWidth || 900;
    const vh = this.scale.height || window.innerHeight || 660;
    const area = this.cameraAreaRect();
    const fit = Math.min(area.w / w, area.h / h);
    // Integer camera zoom keeps art pixels crisp; larger maps open at 2x
    // desktop zoom so the player can drag around the world.
    const zoom = this.clampMapZoom(Math.max(fit >= 1 ? 2 : 1, Math.round(fit)));
    const zoomChanged = zoom !== this.mapZoom;
    this.mapZoom = zoom;
    cam.setZoom(zoom);
    // Center the world in the left game column, then clamp to the pan range.
    const home = this.cameraHomeScroll(zoom);
    cam.scrollX = home.x;
    cam.scrollY = home.y;
    this.clampCameraScroll();
    this.homeScroll = { x: cam.scrollX, y: cam.scrollY };
    this.updateMapHomeButton();
    if (zoomChanged && this.ready) {
      this.renderStations();
      this.renderPeople();
      if (selectedStationId != null) {
        this.highlightStation(selectedStationId);
        scheduleBuildingPopupPosition();
      }
    } else if (selectedStationId != null) {
      scheduleBuildingPopupPosition();
    }
  }

  // Pixel-art station dots with a chunky outline (no anti-aliased strokes).
  createDotTextures() {
    const makeDot = (key, size, thickness, fill) => {
      if (this.textures.exists(key)) return;
      const canvas = this.textures.createCanvas(key, size, size);
      const ctx = canvas.getContext();
      const c = (size - 1) / 2;
      const ro = size / 2;
      const ri = ro - thickness;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const d = Math.hypot(x - c, y - c);
          if (d <= ro) {
            ctx.fillStyle = d <= ri ? fill : "#291814";
            ctx.fillRect(x, y, 1, 1);
          }
        }
      }
      canvas.refresh();
    };
    const makeRing = (key, dotSize) => {
      if (this.textures.exists(key)) return;
      const size = dotSize + 4;
      const canvas = this.textures.createCanvas(key, size, size);
      const ctx = canvas.getContext();
      const c = (size - 1) / 2;
      const ro = size / 2;
      const ri = dotSize / 2;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const d = Math.hypot(x - c, y - c);
          if (d > ri && d <= ro) {
            ctx.fillStyle = "#ff004d";
            ctx.fillRect(x, y, 1, 1);
          }
        }
      }
      canvas.refresh();
    };
    makeDot("dot-gm", 10, 2, "#ffec27");
    makeDot("dot-postoffice", 10, 2, "#ff77a8");
    makeDot("dot-gallery", 10, 2, "#ff6c24");
    makeDot("dot-idoffice", 10, 2, "#7e2553");
    makeDot("dot-clubhouse", 10, 2, "#065ab5");
    makeDot("dot-printingshop", 10, 2, "#ffa300");
    makeDot("dot-building", 10, 2, "#ffa300");
    makeDot("dot-mine", 10, 2, "#00e436");
    makeDot("dot-active", 8, 2, "#29adff");
    makeDot("dot-unclaimed", 6, 1, "#83769c");
    makeRing("dot-ring-10", 10);
    makeRing("dot-ring-8", 8);
    makeRing("dot-ring-6", 6);
  }

  createStationClockTexture() {
    const key = "station-clock-hands";
    if (this.textures.exists(key)) this.textures.remove(key);
    const texture = this.textures.createCanvas(key, 48, 48);
    if (!texture) return;
    this.stationClockTexture = texture;
    this.updateStationClockHands();
    if (this.stationClockTimer) clearInterval(this.stationClockTimer);
    this.stationClockTimer = setInterval(() => this.updateStationClockHands(), 1000);
    this.events.once("shutdown", () => {
      if (this.stationClockTimer) {
        clearInterval(this.stationClockTimer);
        this.stationClockTimer = null;
      }
    });
  }

  updateStationClockHands() {
    const texture = this.stationClockTexture;
    if (!texture) return;
    const ctx = texture.getContext();
    if (!ctx) return;
    ctx.clearRect(0, 0, 48, 48);
    const now = new Date();
    const minutes = now.getMinutes() + now.getSeconds() / 60;
    const hours = (now.getHours() % 12) + minutes / 60;
    const minuteAngle = (minutes * Math.PI) / 30;
    const hourAngle = (hours * Math.PI) / 6;
    const centerX = 23;
    const centerY = 14;
    const drawHand = (angle, length) => {
      const endX = Math.round(centerX + Math.sin(angle) * length);
      const endY = Math.round(centerY - Math.cos(angle) * length);
      ctx.fillStyle = "#291814";
      let x = centerX;
      let y = centerY;
      const dx = Math.abs(endX - x);
      const sx = x < endX ? 1 : -1;
      const dy = -Math.abs(endY - y);
      const sy = y < endY ? 1 : -1;
      let err = dx + dy;
      while (true) {
        ctx.fillRect(x, y, 1, 1);
        if (x === endX && y === endY) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x += sx; }
        if (e2 <= dx) { err += dx; y += sy; }
      }
    };
    drawHand(minuteAngle, 2.5);
    drawHand(hourAngle, 1.5);
    texture.refresh();
  }

  playStationExplosion(stationId) {
    if (!this.trackPath) return;
    const s = stations.find((st) => st.id === stationId);
    if (!s) return;
    const geom = stationGeometry(this.trackPath, s);
    const fx = this.add
      .sprite(geom.bx, geom.by, "station-explosion", 0)
      .setDepth(1800);
    fx.play("station-explode");
    fx.once("animationcomplete", () => fx.destroy());
  }

  // Draw every painted cell from the LDtk "Tracks" tile layer.
  drawTrackLayer(level) {
    const layer =
      (level.layerInstances || []).find(
        (l) => l.__type === "Tiles" && l.__identifier === "Tracks"
      ) || (level.layerInstances || []).find((l) => l.__type === "Tiles");
    if (!layer || !Array.isArray(layer.gridTiles)) return;

    const grid = layer.__gridSize || 16;
    this.trackObstacles = (layer.gridTiles || []).map((gt) => ({
      x: gt.px[0],
      y: gt.px[1],
      w: grid,
      h: grid,
    }));
    for (const gt of layer.gridTiles) {
      const [sx, sy] = gt.src;
      const frame =
        Math.round(sx / grid) + Math.round(sy / grid) * this.tilesetCols;
      this.add
        .image(gt.px[0], gt.px[1], "track-tiles", frame)
        .setOrigin(0, 0)
        .setDepth(10);
    }
  }

  // Ponds and trees are placed in LDtk (entity layers "Ponds" and "Trees").
  drawLdtkDecor() {
    const level = this.level;
    if (!level) return;
    for (const layer of level.layerInstances || []) {
      if (layer.__type !== "Entities") continue;
      if (layer.__identifier === "Trees") {
        for (const ent of layer.entityInstances || []) this.placeLdtkTree(ent);
      } else if (layer.__identifier === "Ponds") {
        for (const ent of layer.entityInstances || []) this.placeLdtkPond(ent);
      } else if (layer.__identifier === "Flowers") {
        for (const ent of layer.entityInstances || []) this.placeLdtkFlower(ent);
      }
    }
  }

  entityTopLeft(ent, fallbackW, fallbackH) {
    const w = Number(ent.width) || fallbackW;
    const h = Number(ent.height) || fallbackH;
    const piv = Array.isArray(ent.__pivot) ? ent.__pivot : [0, 0];
    const px = Array.isArray(ent.px) ? ent.px : [0, 0];
    return { x: px[0] - piv[0] * w, y: px[1] - piv[1] * h, w, h };
  }

  placeLdtkTree(ent) {
    const { x, y, h } = this.entityTopLeft(ent, 48, 48);
    let frame = 0;
    const tile = ent.__tile;
    if (tile && typeof tile.x === "number" && typeof tile.y === "number") {
      const col = Math.floor(tile.x / 48);
      const row = Math.floor(tile.y / 48);
      frame = Math.max(0, Math.min(3, row * 2 + col));
    } else if (typeof ent.__identifier === "string") {
      const m = /^Tree([1-4])$/.exec(ent.__identifier);
      if (m) frame = Number(m[1]) - 1;
    }
    // Y-sorted with the villagers so either can overlap the other correctly.
    this.add.image(x, y, "trees", frame).setOrigin(0, 0).setDepth(100 + y + h);
  }

  placeLdtkPond(ent) {
    const { x, y } = this.entityTopLeft(ent, 32, 32);
    const pond = this.add.sprite(x, y, "pond-small", 0).setOrigin(0, 0).setDepth(5);
    pond.play("pond-ripple");
  }

  placeLdtkFlower(ent) {
    const { x, y } = this.entityTopLeft(ent, 32, 32);
    let frame = 0;
    const tile = ent.__tile;
    if (tile && typeof tile.x === "number" && typeof tile.y === "number") {
      frame = Math.floor(tile.x / 32) + Math.floor(tile.y / 32) * 8;
    } else if (typeof ent.__identifier === "string") {
      const m = /^Flower(\d+)$/.exec(ent.__identifier);
      if (m) frame = Number(m[1]) - 1;
    }
    frame = Math.max(0, Math.min(23, frame));
    this.add.image(x, y, "flowers", frame).setOrigin(0, 0).setDepth(6);
  }

  createTrain() {
    this.trains = [];
    this.trainCars = [];
    for (let trainIndex = 0; trainIndex < TRAIN_COUNT; trainIndex++) {
      const cars = TRAIN_CARS.map((car) => {
        const textureKind =
          trainIndex === 1 && car.kind === "loco" ? BLUE_LOCO_TEXTURE_KIND : car.textureKind;
        const container = this.add.container(0, 0).setDepth(100).setVisible(false);
        const sprite = this.add
          .image(0, 0, `${car.textureKind}_e`, 0)
          .setOrigin(0.5, 0.5); // pivot = pixel (16, 16) of the 32x32 frame
        sprite.setInteractive({ useHandCursor: true });
        sprite.on("pointerdown", (pointer) => {
          if (isAnyModalOpen() || eventTargetIsInside("#buildingPopupLayer, #galleryPostcardModal, #clubhousePostcardModal", pointer)) return;
          playTrainWhistle(trainIndex === 1 ? "blue" : "red");
        });
        container.add(sprite);
        const bags = [];
        if (car.kind === "van") {
          // Up to 3 mailbags can sit on each green van roof (drawn above the car).
          for (let i = 0; i < 3; i++) {
            const bag = this.add.image(0, 0, "mailbag").setOrigin(0.5, 0.5).setVisible(false);
            container.add(bag);
            bags.push(bag);
          }
        }
        const carState = { ...car, textureKind, container, sprite, bags, riders: [], dir: "e", trainId: trainIndex };
        this.trainCars.push(carState);
        return carState;
      });
      this.trains.push({
        id: trainIndex,
        cars,
        displayT: 0,
        targetT: 0,
        stopped: true,
        carriedLetters: 0,
      });
    }
  }

  applyServerTrainState(data) {
    if (!data) return;
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data.trains)
        ? data.trains
        : data.train
          ? [data.train]
          : typeof data.t === "number"
            ? [data]
            : [];
    for (let i = 0; i < list.length; i++) {
      const incoming = list[i];
      if (!incoming) continue;
      const tr = this.trains.find((item) => item.id === incoming.id) || this.trains[i];
      if (!tr) continue;
      const stopped = incoming.stoppedAtStationId != null;
      tr.stopped = stopped;
      if (typeof incoming.t === "number") tr.targetT = incoming.t;
      if (typeof incoming.carrying === "number") tr.carriedLetters = incoming.carrying;
      if (stopped) {
        tr.displayT = tr.targetT;
      } else {
        const drift = ((tr.targetT - tr.displayT + 1.5) % 1) - 0.5;
        if (Math.abs(drift) > 0.02) tr.displayT = tr.targetT;
      }
    }
    if (this.ready) this.renderTrain();
  }

  update(time, delta) {
    if (!this.ready) return;
    this.updateConstruction();
    const speed = Number(config.TRAIN_SPEED) || 0.00002;
    const dt = Math.min(delta || 16, 100);
    for (const tr of this.trains) {
      if (tr.stopped) continue;
      let nextT = (tr.displayT + speed * dt) % 1;
      const drift = ((tr.targetT - nextT + 1.5) % 1) - 0.5;
      if (Math.abs(drift) > 0.03) {
        nextT = tr.targetT; // resync after stalls / tab switch
      } else {
        nextT = (nextT + drift * 0.08 + 1) % 1;
      }
      tr.displayT = nextT;
    }
    this.renderTrain();
  }

  renderTrain() {
    if (!this.trackPath || !this.trains.length) return;
    for (const tr of this.trains) {
      const L = this.trackPath.length;
      let s = tr.displayT * L;
      let frontDir = "e";
      for (let i = 0; i < tr.cars.length; i++) {
        const car = tr.cars[i];
        if (i > 0) {
          const gap =
            (frontDir === "e" || frontDir === "w") && Number.isFinite(car.horizontalGap)
              ? car.horizontalGap
              : car.gap;
          s = this.trackPath.backtrack(s, gap);
        }
        const p = this.trackPath.pointAt(s);
        const dir = pickTrainDirection(p.dx, p.dy);
        frontDir = dir;
        car.dir = dir;
        const key = `${car.textureKind}_${dir}`;
        const spr = car.sprite;
        if (spr.texture.key !== key) spr.setTexture(key, 0);
        // Four-frame wheel rotation tied to distance travelled; held at frame 0
        // while stopped at a station.
        const wheelFrame = ((Math.floor(s / 3) % 4) + 4) % 4;
        spr.setFrame(tr.stopped ? 0 : wheelFrame);
        car.container.setPosition(p.x, p.y);
        // Above every rail dot (900 + y) and regular building labels, but below
        // stations that sit directly below a horizontal track (depth 1500);
        // y-sorted among cars.
        car.container.setDepth(1000 + p.y);
        car.container.setVisible(true);
      }
    }
    this.updateMailbags();
    this.positionRiders();
  }

  // Keep riding players sitting on top of the green van roofs, and nudge their
  // name tags away from station/player labels they would overlap.
  positionRiders() {
    const vans = this.trainCars.filter((c) => c.kind === "van");
    const offsets = [0, -5, 5, -9, 9];
    const placed = this.currentLabelObstacles();
    for (const van of vans) {
      const { fx, fy } = TRAIN_DIR_VECTORS[van.dir] || TRAIN_DIR_VECTORS.e;
      van.riders.forEach((rider, i) => {
        const off = offsets[i % offsets.length];
        const x = fx * off;
        const y = fy * off - 4;
        rider.sprite.setPosition(x, y);
        const wx = van.container.x + x;
        const wy = van.container.y + y;
        const dims = this.labelWorldSize(rider.label);
        const pos = pickLabelPosition(wx, wy, dims.w, dims.h, placed);
        rider.label.setPosition(pos.x - van.container.x, pos.y - van.container.y);
      });
    }
  }

  // One mailbag per 5 letters being hauled (1-5 letters still shows 1 bag).
  // Bags are split across each train's two green vans (max 3 per van).
  updateMailbags() {
    for (const tr of this.trains) {
      const letters = Math.max(0, Number(tr.carriedLetters) || 0);
      const wanted = letters > 0 ? Math.ceil(letters / 5) : 0;
      const total = Math.min(6, wanted);
      const vans = tr.cars.filter((c) => c.kind === "van");
      vans.forEach((van, vi) => {
        const n = Math.min(3, vi === 0 ? Math.ceil(total / 2) : Math.floor(total / 2));
        const offsets = n === 1 ? [0] : n === 2 ? [-5, 5] : [-5.5, 0, 5.5];
        const { fx, fy } = TRAIN_DIR_VECTORS[van.dir] || TRAIN_DIR_VECTORS.e;
        van.bags.forEach((bag, bi) => {
          const show = bi < n;
          bag.setVisible(show);
          if (!show) return;
          const off = offsets[bi];
          bag.setPosition(fx * off, fy * off - 4);
        });
      });
    }
  }

  renderPeople() {
    for (const node of this.peopleNodes) {
      node.container.destroy();
      node.label.destroy();
    }
    this.peopleNodes = [];
    // Remove any riders previously attached to the green vans.
    for (const car of this.trainCars) {
      if (!car.riders) continue;
      for (const rider of car.riders) {
        car.container.remove(rider.sprite, true);
        car.container.remove(rider.label, true);
      }
      car.riders = [];
    }
    if (!Array.isArray(people) || !this.trackPath) return;

    // Group available players by station so multiple players at one station
    // stand side by side in front of the building.
    const stationSlots = new Map();
    const standing = people
      .filter((p) => !p.aboard)
      .slice()
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));

    // Reserve space for all station/post office labels + the map title first.
    const placedLabelRects = (this.stationLabelRects || []).slice();
    if (this.titleRect) placedLabelRects.push(this.titleRect);

    const levelW = this.level?.pxWid || 416;
    const levelH = this.level?.pxHei || 288;
    const tracks = this.trackObstacles || [];
    const slotOffsets = [-17, 17, -33, 33, 0, -49, 49];
    const placedPeopleRects = [];
    const standingSpotFree = (x, y) => {
      if (x < 8 || y < 8 || x > levelW - 8 || y > levelH - 8) return false;
      const rect = { x: x - 8, y: y - 8, w: 16, h: 16 };
      for (const tr of tracks) {
        if (rectsOverlap(rect, tr, 1)) return false;
      }
      for (const pr of placedPeopleRects) {
        if (rectsOverlap(rect, pr, 1)) return false;
      }
      return true;
    };
    const pickStandingSpot = (geom, slotIdx) => {
      const trySpot = (rawX, rawY) => {
        const x = Math.round(rawX);
        const y = Math.round(rawY);
        return standingSpotFree(x, y) ? { x, y } : null;
      };
      // Preserve the usual front-of-building row when it is clear of the rails.
      const preferredOffset = slotOffsets[slotIdx % slotOffsets.length];
      const frontOffsets = [preferredOffset, ...slotOffsets.filter((o) => o !== preferredOffset)];
      for (const off of frontOffsets) {
        const spot = trySpot(geom.bx + off, geom.by + 18);
        if (spot) return spot;
      }
      // Buildings beside/above a track cannot use the front row. Search rings
      // just outside the building footprint, preferring spots near the door
      // and never overlapping a rail tile or another standing player.
      const door = { x: geom.bx, y: geom.by + 18 };
      const ringCandidates = [];
      for (const r of [34, 42, 50, 58]) {
        for (let k = 0; k < 24; k++) {
          const angle = (k / 24) * Math.PI * 2;
          const x = geom.bx + Math.cos(angle) * r;
          const y = geom.by + Math.sin(angle) * r;
          ringCandidates.push({
            x,
            y,
            score: Math.hypot(x - door.x, y - door.y) + (r - 34) * 2,
          });
        }
      }
      ringCandidates.sort((a, b) => a.score - b.score);
      for (const c of ringCandidates) {
        const spot = trySpot(c.x, c.y);
        if (spot) return spot;
      }
      // Guaranteed fallback: scan the whole level for the closest track-free spot.
      let best = null;
      let bestDist = Infinity;
      const step = 4;
      for (let y = 8; y <= levelH - 8; y += step) {
        for (let x = 8; x <= levelW - 8; x += step) {
          const d = Math.hypot(x - door.x, y - door.y);
          if (d >= bestDist) continue;
          if (!standingSpotFree(x, y)) continue;
          bestDist = d;
          best = { x, y };
        }
      }
      return best || { x: geom.bx, y: geom.by + 18 };
    };

    for (const person of standing) {
      const s = locationForId(person.stationId);
      if (!s) continue;
      const geom = stationGeometry(this.trackPath, s);
      const idx = stationSlots.get(s.id) || 0;
      stationSlots.set(s.id, idx + 1);
      // Stand near the building door, but never on a rail tile.
      const spot = pickStandingSpot(geom, idx);
      const px = spot.x;
      const py = spot.y;
      placedPeopleRects.push({ x: px - 8, y: py - 8, w: 16, h: 16 });

      const col = Math.max(0, Math.min(7, Number(person.col) || 0));
      const row = Math.max(1, Math.min(10, Number(person.row) || 1));
      const frame = row * 8 + col;
      const c = this.add
        .container(px, py)
        .setDepth((geom.belowTrack ? 1550 : 550) + py);
      const sprite = this.add.sprite(0, 0, "villagers", frame).setOrigin(0.5, 0.5);
      c.add(sprite);
      this.bindVillagerClick(sprite, person);
      // Name tags are scene-level objects on the topmost layer so they're never
      // covered by station dots/labels or the train.
      const isSelf = !!me && person.id === me.id;
      const zoom = this.mapZoomValue();
      const label = this.add.text(px, py, person.name || "Player", {
        fontFamily: "Astonpoliz, sans-serif",
        fontSize: `${8 * zoom}px`,
        fontStyle: "normal",
        color: "#291814",
        backgroundColor: isSelf ? "#00e436" : "#fff1e8",
        padding: { x: 2 * zoom, y: 1 * zoom },
      });
      label.setOrigin(0.5, 0.5);
      label.setResolution(1);
      label.setData("mapW", label.width / zoom);
      label.setData("mapH", label.height / zoom);
      label.setScale(1 / zoom);
      label.setDepth(2000);
      const dims = this.labelWorldSize(label);
      const pos = pickLabelPosition(px, py, dims.w, dims.h, placedLabelRects);
      label.setPosition(pos.x, pos.y);
      this.peopleNodes.push({
        container: c,
        sprite,
        label,
        anchorX: px,
        anchorY: py,
        labelRect: pos.rect,
      });
    }

    // Players who are aboard a train ride visibly on that train's two green vans.
    const vansByTrain = new Map();
    for (const car of this.trainCars) {
      if (car.kind !== "van") continue;
      if (!vansByTrain.has(car.trainId)) vansByTrain.set(car.trainId, []);
      vansByTrain.get(car.trainId).push(car);
    }
    const riding = people
      .filter((p) => p.aboard)
      .slice()
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const riderCounts = new Map();
    riding.forEach((person) => {
      const trainId = Number(person.trainId) === 1 ? 1 : 0;
      const vans = vansByTrain.get(trainId) || vansByTrain.get(0) || [];
      if (vans.length === 0) return;
      const riderIndex = riderCounts.get(trainId) || 0;
      riderCounts.set(trainId, riderIndex + 1);
      const van = vans[riderIndex % vans.length];
      if (!van) return;
      const col = Math.max(0, Math.min(7, Number(person.col) || 0));
      const row = Math.max(1, Math.min(10, Number(person.row) || 1));
      const frame = row * 8 + col;
      const sprite = this.add.sprite(0, 0, "villagers", frame).setOrigin(0.5, 0.5);
      this.bindVillagerClick(sprite, person);
      const isSelf = !!me && person.id === me.id;
      const zoom = this.mapZoomValue();
      const label = this.add.text(0, 0, person.name || "Player", {
        fontFamily: "Astonpoliz, sans-serif",
        fontSize: `${8 * zoom}px`,
        fontStyle: "normal",
        color: "#291814",
        backgroundColor: isSelf ? "#00e436" : "#fff1e8",
        padding: { x: 2 * zoom, y: 1 * zoom },
      });
      label.setOrigin(0.5, 0.5);
      label.setResolution(1);
      label.setData("mapW", label.width / zoom);
      label.setData("mapH", label.height / zoom);
      label.setScale(1 / zoom);
      van.container.add(sprite);
      van.container.add(label);
      van.riders.push({ sprite, label, person });
    });
    this.positionRiders();
  }

  // Obstacles used when laying out labels: everything that currently has a name tag.
  currentLabelObstacles() {
    const rects = (this.stationLabelRects || []).slice();
    for (const n of this.peopleNodes) {
      if (n.label) {
        const dims = this.labelWorldSize(n.label);
        rects.push({
          x: n.label.x - dims.w / 2,
          y: n.label.y - dims.h / 2,
          w: dims.w,
          h: dims.h,
        });
      }
    }
    if (this.titleRect) rects.push(this.titleRect);
    return rects;
  }

  relayoutPlayerLabels() {
    const placed = (this.stationLabelRects || []).slice();
    if (this.titleRect) placed.push(this.titleRect);
    for (const node of this.peopleNodes) {
      if (!node.label) continue;
      const dims = this.labelWorldSize(node.label);
      const pos = pickLabelPosition(
        node.anchorX,
        node.anchorY,
        dims.w,
        dims.h,
        placed
      );
      node.label.setPosition(pos.x, pos.y);
      node.labelRect = pos.rect;
    }
    this.positionRiders();
  }

  updatePostOfficeMailFlag() {
    const building = this.postOfficeNode?.building;
    if (!building) return;
    const waiting = Math.max(0, Number(stationMail?.waiting?.[postOffice?.id ?? -1] || 0));
    if (waiting > 0) {
      if (!building.anims.isPlaying || building.anims.currentAnim?.key !== "post-office-flag") {
        building.play("post-office-flag");
      }
    } else {
      building.anims.stop();
      building.setFrame(3);
    }
  }

  // Waiting letters are shown as mailbags piled in front of their origin station.
  renderMail() {
    for (const img of this.mailNodes) img.destroy();
    this.mailNodes = [];
    if (!this.trackPath || !stations || !stations.length) {
      this.updatePostOfficeMailFlag();
      return;
    }
    const waiting = stationMail?.waiting || {};
    const mailLocations = [...stations];
    if (postOffice) mailLocations.push(postOffice);
    if (galleryLoc) mailLocations.push(galleryLoc);
    if (clubhouseLoc) mailLocations.push(clubhouseLoc);
    if (printingShopLoc) mailLocations.push(printingShopLoc);
    for (const s of mailLocations) {
      const count = Math.max(0, Number(waiting[s.id] || 0));
      if (!count) continue;
      const geom = stationGeometry(this.trackPath, s);
      const shown = Math.min(count, 4);
      const baseDepth = geom.belowTrack ? 1520 : 520;
      for (let i = 0; i < shown; i++) {
        const bag = this.add
          .image(geom.bx + 2 - i * 3, geom.by + 12 + i * 1.5, "mailbag-station")
          .setOrigin(0.5, 0.5)
          .setDepth(baseDepth + i);
        this.mailNodes.push(bag);
      }
    }
    this.updatePostOfficeMailFlag();
  }

  makeBuildingLabel(x, y, text, locationId) {
    const zoom = this.mapZoomValue();
    const txt = this.add.text(0, 0, text, {
      fontFamily: "Astonpoliz, sans-serif",
      fontSize: `${8 * zoom}px`,
      fontStyle: "normal",
      color: "#fff1e8",
      padding: { x: 2 * zoom, y: 1 * zoom },
    });
    txt.setOrigin(0.5, 0.5);
    txt.setResolution(1);
    const w = Math.ceil(txt.width) + 4 * zoom;
    const h = Math.ceil(txt.height) + 4 * zoom;
    const wood = this.add.tileSprite(0, 0, w, h, "ui-label-wood").setOrigin(0.5, 0.5);
    wood.tilePositionX = Math.abs(Math.round(x * 7)) % 256;
    wood.tilePositionY = Math.abs(Math.round(y * 11)) % 256;
    // Build a pixel-exact 1:1 trim texture for this label so edges/corners
    // never get resampled or blurred by 9-slice scaling.
    const trimKey = `ui-label-trim-${++this.labelTrimSeq || (this.labelTrimSeq = 1)}`;
    if (this.textures.exists(trimKey)) this.textures.remove(trimKey);
    const trimTex = this.textures.createCanvas(trimKey, w, h);
    const tc = trimTex.getContext();
    tc.imageSmoothingEnabled = false;
    tc.clearRect(0, 0, w, h);
    const trimSource = this.textures.get("ui-label-trim").getSourceImage();
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = 64;
    srcCanvas.height = 16;
    const sc = srcCanvas.getContext("2d");
    sc.imageSmoothingEnabled = false;
    sc.drawImage(trimSource, 0, 0, 64, 16, 0, 0, 64, 16);
    const cs = 4;
    const tile = (sx, sy, sw, sh, dx0, dy0, dw, dh) => {
      for (let y = 0; y < dh; y += sh) {
        for (let x = 0; x < dw; x += sw) {
          const cw = Math.min(sw, dw - x);
          const ch = Math.min(sh, dh - y);
          tc.drawImage(srcCanvas, sx, sy, cw, ch, dx0 + x, dy0 + y, cw, ch);
        }
      }
    };
    const iw = w - cs * 2;
    const ih = h - cs * 2;
    if (iw > 0 && ih > 0) {
      tile(4, 0, 24, cs, cs, 0, iw, cs);
      tile(4, 12, 24, cs, cs, h - cs, iw, cs);
      tile(0, 4, cs, 8, 0, cs, cs, ih);
      tile(60, 4, cs, 8, w - cs, cs, cs, ih);
    }
    tc.drawImage(srcCanvas, 0, 0, cs, cs, 0, 0, cs, cs);
    tc.drawImage(srcCanvas, 60, 0, cs, cs, w - cs, 0, cs, cs);
    tc.drawImage(srcCanvas, 0, 12, cs, cs, 0, h - cs, cs, cs);
    tc.drawImage(srcCanvas, 60, 12, cs, cs, w - cs, h - cs, cs, cs);
    trimTex.refresh();
    const trim = this.add.image(0, 0, trimKey).setOrigin(0.5, 0.5);
    const hit = this.add.zone(0, 0, w, h).setOrigin(0.5, 0.5);
    if (locationId != null) this.bindLocationClick(hit, locationId);
    const label = this.add.container(x, y, [wood, trim, hit, txt]);
    label.setData("mapW", w / zoom);
    label.setData("mapH", h / zoom);
    label.setScale(1 / zoom);
    label.setSize(w / zoom, h / zoom);
    label.setDepth(1900);
    label.once("destroy", () => {
      if (this.textures.exists(trimKey)) this.textures.remove(trimKey);
    });
    return label;
  }

  bindLocationClick(target, locationId) {
    if (!target) return;
    target.setInteractive({ useHandCursor: true });
    target.on("pointerdown", (pointer) => {
      if (isAnyModalOpen() || eventTargetIsInside("#buildingPopupLayer, #galleryPostcardModal, #clubhousePostcardModal", pointer)) return;
      selectMapLocation(locationId);
    });
  }

  bindVillagerClick(sprite, person) {
    if (!sprite) return;
    sprite.setInteractive({ useHandCursor: true });
    sprite.on("pointerdown", (pointer) => {
      if (isAnyModalOpen() || eventTargetIsInside("#buildingPopupLayer, #galleryPostcardModal, #clubhousePostcardModal", pointer)) return;
      playVillagerLaugh(person?.voiceId);
    });
  }

  createLocationDot(locationId, bx, by, dotX, dotY, dotKey, ringKey) {
    const x = bx + dotX;
    const y = by + dotY;
    // Rail dots render above buildings (500) but below the train (1000 + y).
    const dot = this.add.image(x, y, dotKey).setOrigin(0.5, 0.5).setDepth(900 + y);
    const selRing = this.add
      .image(x, y, ringKey)
      .setOrigin(0.5, 0.5)
      .setDepth(901 + y)
      .setVisible(false);
    this.bindLocationClick(dot, locationId);
    return { dot, selRing };
  }

  renderStations() {
    for (const node of this.stationNodes.values()) {
      if (node.dustTweens) {
        for (const tw of node.dustTweens) tw.remove();
      }
      if (node.label) node.label.destroy();
      if (node.dot) node.dot.destroy();
      if (node.selRing) node.selRing.destroy();
      node.container.destroy();
    }
    this.stationNodes.clear();
    if (this.postOfficeNode) {
      if (this.postOfficeNode.label) this.postOfficeNode.label.destroy();
      if (this.postOfficeNode.dot) this.postOfficeNode.dot.destroy();
      if (this.postOfficeNode.selRing) this.postOfficeNode.selRing.destroy();
      this.postOfficeNode.container.destroy();
      this.postOfficeNode = null;
    }
    if (this.galleryNode) {
      if (this.galleryNode.label) this.galleryNode.label.destroy();
      if (this.galleryNode.dot) this.galleryNode.dot.destroy();
      if (this.galleryNode.selRing) this.galleryNode.selRing.destroy();
      this.galleryNode.container.destroy();
      this.galleryNode = null;
    }
    if (this.idOfficeNode) {
      if (this.idOfficeNode.label) this.idOfficeNode.label.destroy();
      if (this.idOfficeNode.dot) this.idOfficeNode.dot.destroy();
      if (this.idOfficeNode.selRing) this.idOfficeNode.selRing.destroy();
      this.idOfficeNode.container.destroy();
      this.idOfficeNode = null;
    }
    if (this.clubhouseNode) {
      if (this.clubhouseNode.label) this.clubhouseNode.label.destroy();
      if (this.clubhouseNode.dot) this.clubhouseNode.dot.destroy();
      if (this.clubhouseNode.selRing) this.clubhouseNode.selRing.destroy();
      this.clubhouseNode.container.destroy();
      this.clubhouseNode = null;
    }
    if (this.printingShopNode) {
      if (this.printingShopNode.label) this.printingShopNode.label.destroy();
      if (this.printingShopNode.dot) this.printingShopNode.dot.destroy();
      if (this.printingShopNode.selRing) this.printingShopNode.selRing.destroy();
      this.printingShopNode.container.destroy();
      this.printingShopNode = null;
    }
    if (!stations || !stations.length || !this.trackPath) return;

    const geoms = new Map();
    for (const s of stations) geoms.set(s.id, stationGeometry(this.trackPath, s));
    const poGeom = postOffice ? stationGeometry(this.trackPath, postOffice) : null;
    const galleryGeom = galleryLoc ? stationGeometry(this.trackPath, galleryLoc) : null;
    const idOfficeGeom = idOfficeLoc ? stationGeometry(this.trackPath, idOfficeLoc) : null;
    const clubhouseGeom = clubhouseLoc ? stationGeometry(this.trackPath, clubhouseLoc) : null;
    const printingShopGeom = printingShopLoc ? stationGeometry(this.trackPath, printingShopLoc) : null;
    const buildingRects = stations.map((s) => {
      const g = geoms.get(s.id);
      return { x: g.bx - 24, y: g.by - 24, w: 48, h: 48 };
    });
    if (postOffice && poGeom) {
      buildingRects.push({ x: poGeom.bx - 24, y: poGeom.by - 24, w: 48, h: 48 });
    }
    if (galleryLoc && galleryGeom) {
      buildingRects.push({ x: galleryGeom.bx - 16, y: galleryGeom.by - 16, w: 32, h: 32 });
    }
    if (idOfficeLoc && idOfficeGeom) {
      buildingRects.push({ x: idOfficeGeom.bx - 16, y: idOfficeGeom.by - 16, w: 32, h: 32 });
    }
    if (clubhouseLoc && clubhouseGeom) {
      buildingRects.push({ x: clubhouseGeom.bx - 16, y: clubhouseGeom.by - 16, w: 32, h: 32 });
    }
    if (printingShopLoc && printingShopGeom) {
      buildingRects.push({ x: printingShopGeom.bx - 16, y: printingShopGeom.by - 16, w: 32, h: 32 });
    }
    const placedLabels = [];

    for (const s of stations) {
      const geom = geoms.get(s.id);
      const { p, nx, ny, bx, by, belowTrack } = geom;

      // Stations whose building sits directly below a horizontal track run draw
      // above the train (depth 1500) so trains pass behind those buildings.
      const c = this.add.container(bx, by).setDepth(belowTrack ? 1500 : 500);
      const frame = stationBuildingFrame(s);
      const stationTexture = stationUsesPlayerAppearance(s)
        ? "station-player-sprites"
        : "station-sprites";
      const building = this.add
        .image(0, 0, stationTexture, frame)
        .setOrigin(0.5, 0.5);
      const health = stationHealthPercent(s);
      const showWear = stationUsesPlayerAppearance(s) && s.status === "active";
      const dirt = this.add
        .image(0, 0, "station-dirt")
        .setOrigin(0.5, 0.5)
        .setVisible(showWear && health < 66);
      const cracks = this.add
        .image(0, 0, "station-cracks")
        .setOrigin(0.5, 0.5)
        .setVisible(showWear && health < 33);
      const clock = this.add
        .image(0, 0, "station-clock-hands")
        .setOrigin(0.5, 0.5)
        .setVisible(frame === 3);

      // Ownership/state dot on the track, right next to the building.
      const dotStyle = stationDotStyle(s);
      const { dot, selRing } = this.createLocationDot(
        s.id,
        bx,
        by,
        Math.round(-nx * 32),
        Math.round(-ny * 32),
        dotStyle.tex,
        dotStyle.ring
      );

      const selBox = this.add.rectangle(0, 0, 51, 51);
      selBox.setStrokeStyle(2, 0xff004d);
      selBox.setVisible(false);

      // Name label lives at scene level (depth 1900) so it stays above buildings,
      // mailbags, trains and below player name tags. Position is chosen to avoid
      // the rails, buildings, other labels and the map title.
      const label = this.makeBuildingLabel(bx, by, s.name, s.id);
      this.placeStationLabel(label, geom, placedLabels, buildingRects);

      const fireSprites = [];
      const fireVisible = !!s.burning || (showWear && health <= 0);
      const flames = [
        { x: -12, y: 4, scale: 0.85, frame: 0 },
        { x: 0, y: -3, scale: 1.0, frame: 21 },
        { x: 12, y: 4, scale: 0.85, frame: 42 },
      ];
      for (const f of flames) {
        const flame = this.add
          .sprite(f.x, f.y, "station-fire", f.frame)
          .setOrigin(0.5, 1)
          .setScale(f.scale)
          .setVisible(fireVisible);
        flame.play({ key: "station-burn", startFrame: f.frame });
        fireSprites.push(flame);
      }
      const children = [building, dirt, cracks, clock, ...fireSprites];
      const dustTweens = [];
      if (s.status === "building") {
        // Several dust particles puff outward in different directions while the
        // station is under construction, fading out as they travel away.
        const count = 8;
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
          const startR = 4 + Math.random() * 10;
          const travel = 24 + Math.random() * 18;
          const scale = 0.2 + Math.random() * 0.12;
          const duration = 1300 + Math.random() * 700;
          const delay = Math.random() * 700;
          const startX = Math.cos(angle) * startR;
          const startY = Math.sin(angle) * startR - 4;
          const dust = this.add
            .sprite(startX, startY, "dust-particle", 0)
            .setOrigin(0.5, 0.5)
            .setScale(scale)
            .setAlpha(0);
          dust.play({ key: "dust-puff", startFrame: Math.floor(Math.random() * 33) });
          children.push(dust);
          dustTweens.push(
            this.tweens.add({
              targets: dust,
              x: startX + Math.cos(angle) * travel,
              y: startY + Math.sin(angle) * travel,
              alpha: { from: 0.85, to: 0 },
              duration,
              delay,
              repeat: -1,
              repeatDelay: Math.random() * 500,
            })
          );
        }
      }
      children.push(selBox);
      c.add(children);

      this.bindLocationClick(building, s.id);

      this.stationNodes.set(s.id, {
        container: c,
        building,
        dirt,
        cracks,
        fireSprites,
        clock,
        dot,
        selRing,
        selBox,
        label,
        station: s,
        dotStyle,
        dustTweens,
      });
    }
    // Post Office building (placed like a station, always built, inspectable, with a stop dot)
    if (postOffice && poGeom) {
      const { nx, ny, bx, by, belowTrack } = poGeom;
      const c = this.add.container(bx, by).setDepth(belowTrack ? 1500 : 500);
      const building = this.add.sprite(0, 0, "post-office", 3).setOrigin(0.5, 0.5);
      const { dot, selRing } = this.createLocationDot(
        postOffice.id,
        bx,
        by,
        Math.round(-nx * 32),
        Math.round(-ny * 32),
        "dot-postoffice",
        "dot-ring-10"
      );
      const selBox = this.add.rectangle(0, 0, 51, 51);
      selBox.setStrokeStyle(2, 0xff004d);
      selBox.setVisible(false);
      const label = this.makeBuildingLabel(bx, by, postOffice.name || "Post Office", postOffice.id);
      this.placeStationLabel(label, poGeom, placedLabels, buildingRects);
      this.bindLocationClick(building, postOffice.id);
      c.add([building, selBox]);
      this.postOfficeNode = { container: c, building, label, dot, selRing, selBox, location: postOffice };
    }
    // Art Gallery building (placed like a station, inspectable, with a stop dot)
    if (galleryLoc && galleryGeom) {
      const { nx, ny, bx, by, belowTrack } = galleryGeom;
      const c = this.add.container(bx, by).setDepth(belowTrack ? 1500 : 500);
      const building = this.add.image(0, 0, "art-gallery").setOrigin(0.5, 0.5);
      const { dot, selRing } = this.createLocationDot(
        galleryLoc.id,
        bx,
        by,
        Math.round(-nx * 32),
        Math.round(-ny * 32),
        "dot-gallery",
        "dot-ring-10"
      );
      const selBox = this.add.rectangle(0, 0, 35, 35);
      selBox.setStrokeStyle(2, 0xff004d);
      selBox.setVisible(false);
      const label = this.makeBuildingLabel(bx, by, galleryLoc.name || "Art Gallery", galleryLoc.id);
      this.placeStationLabel(label, galleryGeom, placedLabels, buildingRects);
      this.bindLocationClick(building, galleryLoc.id);
      c.add([building, selBox]);
      this.galleryNode = { container: c, building, label, dot, selRing, selBox, location: galleryLoc };
    }
    // ID Office building (appearance + name changes)
    if (idOfficeLoc && idOfficeGeom) {
      const { nx, ny, bx, by, belowTrack } = idOfficeGeom;
      const c = this.add.container(bx, by).setDepth(belowTrack ? 1500 : 500);
      const building = this.add.image(0, 0, "id-office").setOrigin(0.5, 0.5);
      const { dot, selRing } = this.createLocationDot(
        idOfficeLoc.id,
        bx,
        by,
        Math.round(-nx * 32),
        Math.round(-ny * 32),
        "dot-idoffice",
        "dot-ring-10"
      );
      const selBox = this.add.rectangle(0, 0, 35, 35);
      selBox.setStrokeStyle(2, 0xff004d);
      selBox.setVisible(false);
      const label = this.makeBuildingLabel(bx, by, idOfficeLoc.name || "ID Office", idOfficeLoc.id);
      this.placeStationLabel(label, idOfficeGeom, placedLabels, buildingRects);
      this.bindLocationClick(building, idOfficeLoc.id);
      c.add([building, selBox]);
      this.idOfficeNode = { container: c, building, label, dot, selRing, selBox, location: idOfficeLoc };
    }
    // Crystal Clubhouse building (crystal packs + bulletin board)
    if (clubhouseLoc && clubhouseGeom) {
      const { nx, ny, bx, by, belowTrack } = clubhouseGeom;
      const c = this.add.container(bx, by).setDepth(belowTrack ? 1500 : 500);
      const building = this.add.image(0, 0, "crystal-clubhouse").setOrigin(0.5, 0.5);
      const { dot, selRing } = this.createLocationDot(
        clubhouseLoc.id,
        bx,
        by,
        Math.round(-nx * 32),
        Math.round(-ny * 32),
        "dot-clubhouse",
        "dot-ring-10"
      );
      const selBox = this.add.rectangle(0, 0, 35, 35);
      selBox.setStrokeStyle(2, 0xff004d);
      selBox.setVisible(false);
      const label = this.makeBuildingLabel(bx, by, clubhouseLoc.name || "Crystal Clubhouse", clubhouseLoc.id);
      this.placeStationLabel(label, clubhouseGeom, placedLabels, buildingRects);
      // Keep the clubhouse label directly above its lower-left building, clear
      // of the tree and the short horizontal track run below it.
      {
        const labelIdx = placedLabels.length - 1;
        const levelW = this.level?.pxWid || 416;
        const levelH = this.level?.pxHei || 288;
        const lx = Math.max(label.width / 2 + 1, Math.min(clubhouseGeom.bx - 14, levelW - label.width / 2 - 1));
        const ly = Math.max(label.height / 2 + 1, Math.min(clubhouseGeom.by - 32, levelH - label.height / 2 - 1));
        label.setPosition(lx, ly);
        const rect = {
          x: lx - label.width / 2,
          y: ly - label.height / 2,
          w: label.width,
          h: label.height,
        };
        if (labelIdx >= 0) placedLabels[labelIdx] = rect;
        else placedLabels.push(rect);
      }
      this.bindLocationClick(building, clubhouseLoc.id);
      c.add([building, selBox]);
      this.clubhouseNode = { container: c, building, label, dot, selRing, selBox, location: clubhouseLoc };
    }
    if (printingShopLoc && printingShopGeom) {
      const { nx, ny, bx, by, belowTrack } = printingShopGeom;
      const c = this.add.container(bx, by).setDepth(belowTrack ? 1500 : 500);
      const building = this.add.image(0, 0, "printing-shop").setOrigin(0.5, 0.5);
      const { dot, selRing } = this.createLocationDot(
        printingShopLoc.id,
        bx,
        by,
        Math.round(-nx * 32),
        Math.round(-ny * 32),
        "dot-printingshop",
        "dot-ring-10"
      );
      const selBox = this.add.rectangle(0, 0, 35, 35);
      selBox.setStrokeStyle(2, 0xff004d);
      selBox.setVisible(false);
      const label = this.makeBuildingLabel(bx, by, printingShopLoc.name || "Printing Shop", printingShopLoc.id);
      this.placeStationLabel(label, printingShopGeom, placedLabels, buildingRects);
      this.bindLocationClick(building, printingShopLoc.id);
      c.add([building, selBox]);
      this.printingShopNode = { container: c, building, label, dot, selRing, selBox, location: printingShopLoc };
    }

    this.stationLabelRects = placedLabels.slice();
    if (this.peopleNodes.length > 0) this.relayoutPlayerLabels();
    this.updatePostOfficeMailFlag();
  }

  placeStationLabel(label, geom, placedLabels, buildingRects) {
    const lw = label.width;
    const lh = label.height;
    const levelW = this.level?.pxWid || 416;
    const levelH = this.level?.pxHei || 288;
    const sides = [];
    const addSide = (ux, uy) => {
      if (Math.abs(ux) + Math.abs(uy) < 0.1) return;
      if (sides.some((d) => Math.abs(d[0] - ux) < 0.1 && Math.abs(d[1] - uy) < 0.1)) return;
      sides.push([ux, uy]);
    };
    addSide(geom.nx, geom.ny); // away from the track (preferred)
    addSide(geom.p.dx, geom.p.dy); // along the track
    addSide(-geom.p.dx, -geom.p.dy);
    addSide(-geom.nx, -geom.ny); // toward the track (last resort)

    // Building labels are laid out against static world geometry and the other
    // building labels only. Player tags relocate around these labels, so the
    // building-label layout stays stable and two building labels can never
    // overlap each other.
    const labelRects = placedLabels;
    const staticObstacles = [...buildingRects];
    if (this.titleRect) staticObstacles.push(this.titleRect);
    const tracks = this.trackObstacles || [];

    const hitsLabel = (rect, pad = 2) =>
      labelRects.some((o) => rectsOverlap(rect, o, pad));
    const hitsStatic = (rect, pad = 2) => {
      for (const o of staticObstacles) {
        if (rectsOverlap(rect, o, pad)) return true;
      }
      for (const tr of tracks) {
        if (rectsOverlap(rect, tr, 1)) return true;
      }
      return false;
    };
    const inBounds = (rect) =>
      rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= levelW && rect.y + rect.h <= levelH;
    const makeAt = (lx, ly) => ({
      lx,
      ly,
      rect: { x: lx - lw / 2, y: ly - lh / 2, w: lw, h: lh },
    });

    // Candidate spots around the building: preferred sides, expanding sideways
    // and outward until a clear spot is found.
    const lateralOffsets = [0];
    for (let d = 12; d <= 120; d += 12) lateralOffsets.push(d, -d);
    const radialExtras = [0, 12, 24, 36, 48, 60];
    const candidates = [];
    for (const [ux, uy] of sides) {
      const vertical = Math.abs(uy) >= Math.abs(ux);
      for (const extra of radialExtras) {
        for (const lat of lateralOffsets) {
          let lx;
          let ly;
          if (vertical) {
            lx = geom.bx + lat;
            ly = geom.by + Math.sign(uy || 1) * (24 + lh / 2 + 3 + extra);
          } else {
            lx = geom.bx + Math.sign(ux) * (24 + lw / 2 + 3 + extra);
            ly = geom.by + lat;
          }
          candidates.push(makeAt(lx, ly));
        }
      }
    }

    // Pass 1: near the building, clear of bounds, rails, buildings and labels.
    let chosen = candidates.find(
      (c) => inBounds(c.rect) && !hitsStatic(c.rect, 2) && !hitsLabel(c.rect, 2)
    );
    // Pass 2: stay near the building and in bounds, but only guarantee that
    // no other label is overlapped.
    if (!chosen) {
      chosen = candidates.find((c) => inBounds(c.rect) && !hitsLabel(c.rect, 2));
    }
    // Pass 3: scan the level for the closest spot clear of all building labels.
    if (!chosen) {
      const step = 4;
      let best = null;
      let bestCost = Infinity;
      for (let ly = lh / 2; ly <= levelH - lh / 2; ly += step) {
        for (let lx = lw / 2; lx <= levelW - lw / 2; lx += step) {
          const c = makeAt(lx, ly);
          if (hitsLabel(c.rect, 2)) continue;
          let cost = Math.hypot(lx - geom.bx, ly - geom.by);
          if (hitsStatic(c.rect, 2)) cost += 1000;
          if (cost < bestCost) {
            bestCost = cost;
            best = c;
          }
        }
      }
      if (best) chosen = best;
    }
    // Pass 4: if the level is extremely crowded, search just outside the level
    // bounds so label separation still wins over staying inside the viewport.
    if (!chosen) {
      const step = 4;
      let best = null;
      let bestCost = Infinity;
      for (let ly = -lh; ly <= levelH + lh; ly += step) {
        for (let lx = -lw; lx <= levelW + lw; lx += step) {
          const c = makeAt(lx, ly);
          if (hitsLabel(c.rect, 2)) continue;
          const cost = Math.hypot(lx - geom.bx, ly - geom.by);
          if (cost < bestCost) {
            bestCost = cost;
            best = c;
          }
        }
      }
      if (best) chosen = best;
    }
    if (!chosen) {
      // Absolute last resort (should be unreachable): minimize overlap area.
      let best = null;
      let bestOverlap = Infinity;
      const step = 8;
      for (let ly = lh / 2; ly <= levelH - lh / 2; ly += step) {
        for (let lx = lw / 2; lx <= levelW - lw / 2; lx += step) {
          const c = makeAt(lx, ly);
          let overlap = 0;
          for (const o of labelRects) {
            const ox = Math.max(0, Math.min(c.rect.x + c.rect.w, o.x + o.w) - Math.max(c.rect.x, o.x));
            const oy = Math.max(0, Math.min(c.rect.y + c.rect.h, o.y + o.h) - Math.max(c.rect.y, o.y));
            overlap += ox * oy;
          }
          if (overlap < bestOverlap) {
            bestOverlap = overlap;
            best = c;
          }
        }
      }
      chosen = best || makeAt(geom.bx, geom.by);
    }

    label.setPosition(chosen.lx, chosen.ly);
    placedLabels.push(chosen.rect);
  }

  updateConstruction() {
    const now = gameNow();
    for (const node of this.stationNodes.values()) {
      const s = node.station;
      if (!s) continue;
      if (s.status === "building") {
        const frame = stationBuildingFrame(s, now);
        node.building.setFrame(frame);
        node.clock?.setVisible(frame === 3);
      }
      const showWear = stationUsesPlayerAppearance(s) && s.status === "active";
      const health = stationHealthPercent(s, now);
      node.dirt?.setVisible(showWear && health < 66);
      node.cracks?.setVisible(showWear && health < 33);
      const fireVisible = !!s.burning || (showWear && health <= 0);
      if (node.fireSprites) {
        for (const flame of node.fireSprites) flame.setVisible(fireVisible);
      }
    }
  }

  buildingScreenRect(locationId) {
    let container = null;
    let building = null;
    const stationNode = this.stationNodes?.get(locationId);
    if (stationNode) {
      container = stationNode.container;
      building = stationNode.building;
    } else if (this.postOfficeNode?.location?.id === locationId) {
      container = this.postOfficeNode.container;
      building = this.postOfficeNode.building;
    } else if (this.galleryNode?.location?.id === locationId) {
      container = this.galleryNode.container;
      building = this.galleryNode.building;
    } else if (this.idOfficeNode?.location?.id === locationId) {
      container = this.idOfficeNode.container;
      building = this.idOfficeNode.building;
    } else if (this.clubhouseNode?.location?.id === locationId) {
      container = this.clubhouseNode.container;
      building = this.clubhouseNode.building;
    } else if (this.printingShopNode?.location?.id === locationId) {
      container = this.printingShopNode.container;
      building = this.printingShopNode.building;
    }
    const cam = this.cameras?.main;
    if (!container || !building || !cam) return null;
    const zoom = cam.zoom || 1;
    const view = cam.worldView;
    const x = (container.x - view.x) * zoom;
    const y = (container.y - view.y) * zoom;
    return {
      x,
      y,
      halfW: ((building.displayWidth || 32) * zoom) / 2,
      halfH: ((building.displayHeight || 32) * zoom) / 2,
      zoom,
    };
  }

  highlightStation(stationId) {
    for (const [id, node] of this.stationNodes.entries()) {
      const selected = id === stationId;
      node.selBox.setVisible(selected);
      node.selRing.setVisible(selected);
    }
    if (this.postOfficeNode) {
      const selected = this.postOfficeNode.location?.id === stationId;
      this.postOfficeNode.selBox?.setVisible(selected);
      this.postOfficeNode.selRing?.setVisible(selected);
    }
    if (this.galleryNode) {
      const selected = this.galleryNode.location?.id === stationId;
      this.galleryNode.selBox?.setVisible(selected);
      this.galleryNode.selRing?.setVisible(selected);
    }
    if (this.idOfficeNode) {
      const selected = this.idOfficeNode.location?.id === stationId;
      this.idOfficeNode.selBox?.setVisible(selected);
      this.idOfficeNode.selRing?.setVisible(selected);
    }
    if (this.clubhouseNode) {
      const selected = this.clubhouseNode.location?.id === stationId;
      this.clubhouseNode.selBox?.setVisible(selected);
      this.clubhouseNode.selRing?.setVisible(selected);
    }
    if (this.printingShopNode) {
      const selected = this.printingShopNode.location?.id === stationId;
      this.printingShopNode.selBox?.setVisible(selected);
      this.printingShopNode.selRing?.setVisible(selected);
    }
  }
}

function pickTrainDirection(dx, dy) {
  const angle = Math.atan2(dy, dx);
  const index = Math.round(angle / (Math.PI / 4));
  return TRAIN_DIRS[((index % TRAIN_DIRS.length) + TRAIN_DIRS.length) % TRAIN_DIRS.length];
}

function stationUsesPlayerAppearance(s) {
  return !!(s && s.owner && s.owner !== "GM");
}

// station.png has 4 frames: 0-2 = construction stages, 3 = fully built.
function stationBuildingFrame(s, now = gameNow()) {
  if (s.status === "building") {
    const total = Number(config.BUILD_TIME_MS) || 5000;
    const remaining = Math.max(0, (s.buildEndsAt || now) - now);
    const progress = 1 - Math.min(1, remaining / total);
    if (progress < 1 / 3) return 0;
    if (progress < 2 / 3) return 1;
    return 2;
  }
  if (s.status === "gm" || s.status === "active") return 3;
  return 0; // unclaimed plot shows the foundation stage
}

function stationDotStyle(s) {
  const mine = me && s.owner === me.id;
  if (s.status === "gm") return { tex: "dot-gm", ring: "dot-ring-10" };
  if (s.status === "building") return { tex: "dot-building", ring: "dot-ring-10" };
  if (mine) return { tex: "dot-mine", ring: "dot-ring-10" };
  if (s.status === "unclaimed") return { tex: "dot-unclaimed", ring: "dot-ring-6" };
  return { tex: "dot-active", ring: "dot-ring-8" };
}

function rectsOverlap(a, b, pad = 0) {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w > b.x - pad &&
    a.y < b.y + b.h + pad &&
    a.y + a.h > b.y - pad
  );
}

// Pick a centre point for a label (w x h) anchored to a 16x16 sprite at (ax, ay)
// so it doesn't overlap any rect already in placedRects. Tries above the head
// first, then side/below/stacked positions; falls back to least overlap.
function pickLabelPosition(ax, ay, w, h, placedRects) {
  const hw = w / 2;
  const hh = h / 2;
  const half = 8;
  const gap = 2;
  const pad = 2;
  const candidates = [];

  // Above the sprite (stacked rows).
  for (let row = 0; row < 6; row++) {
    candidates.push({ x: ax, y: ay - half - gap - hh - row * (h + pad) });
  }
  // Left and right of the sprite, then stacked upward.
  for (const side of [-1, 1]) {
    candidates.push({ x: ax + side * (half + gap + hw), y: ay });
    for (let row = 0; row < 4; row++) {
      candidates.push({ x: ax + side * (half + gap + hw), y: ay - half - gap - hh - row * (h + pad) });
    }
  }
  // Below the sprite (stacked).
  for (let row = 0; row < 4; row++) {
    candidates.push({ x: ax, y: ay + half + gap + hh + row * (h + pad) });
  }
  // Wider diagonals.
  for (const side of [-1, 1]) {
    candidates.push({ x: ax + side * (half + gap + hw + w), y: ay - half - gap - hh });
    candidates.push({ x: ax + side * (half + gap + hw + w), y: ay });
    candidates.push({ x: ax + side * (half + gap + hw), y: ay + half + gap + hh });
  }

  const rectFor = (c) => ({ x: c.x - hw, y: c.y - hh, w, h });
  for (const c of candidates) {
    const rect = rectFor(c);
    if (!placedRects.some((r) => rectsOverlap(rect, r, pad))) {
      placedRects.push(rect);
      return { x: c.x, y: c.y, rect };
    }
  }

  let best = null;
  let bestOverlap = Infinity;
  for (const c of candidates) {
    const rect = rectFor(c);
    let overlap = 0;
    for (const r of placedRects) {
      const ox = Math.max(0, Math.min(rect.x + rect.w, r.x + r.w) - Math.max(rect.x, r.x));
      const oy = Math.max(0, Math.min(rect.y + rect.h, r.y + r.h) - Math.max(rect.y, r.y));
      overlap += ox * oy;
    }
    if (overlap < bestOverlap) {
      bestOverlap = overlap;
      best = { x: c.x, y: c.y, rect };
    }
  }
  placedRects.push(best.rect);
  return best;
}

// Station building geometry derived from the LDtk loop. The server chooses
// which side of the track each station sits on (s.nx, s.ny point from the track
// point toward the building).
function stationGeometry(trackPath, s) {
  const p = trackPath.pointAt(s.t * trackPath.length);
  const hasNormal = Number.isFinite(Number(s.nx)) && Number.isFinite(Number(s.ny));
  const nx = hasNormal ? Number(s.nx) : -p.dy;
  const ny = hasNormal ? Number(s.ny) : p.dx;
  return {
    p,
    nx,
    ny,
    bx: Math.round(p.x + nx * 32),
    by: Math.round(p.y + ny * 32),
    belowTrack: ny > 0.5,
  };
}

function syncSceneStations() {
  if (!phaserScene || !phaserScene.ready) return;
  phaserScene.renderStations();
  if (selectedStationId != null) {
    phaserScene.highlightStation(selectedStationId);
    scheduleBuildingPopupPosition();
  }
}

function syncSceneMail() {
  if (!phaserScene || !phaserScene.ready) return;
  phaserScene.renderMail();
}

function highlightStation(id) {
  if (phaserScene) phaserScene.highlightStation(id);
}

function syncScenePeople() {
  if (!phaserScene || !phaserScene.ready) return;
  phaserScene.renderPeople();
}

function updateTrainFromServer(t) {
  if (!phaserScene || !phaserScene.ready) return;
  phaserScene.applyServerTrainState(t);
}

function startPhaser() {
  const container = document.getElementById("game-container");
  const gameConfig = {
    type: Phaser.AUTO,
    parent: "game-container",
    width: Math.max(320, container?.clientWidth || 1200),
    height: Math.max(240, container?.clientHeight || 660),
    backgroundColor: "#00b543", // PICO-8 emerald
    pixelArt: true,
    antialias: false,
    roundPixels: true,
    input: {
      activePointers: 3,
    },
    scene: [MainScene],
    scale: {
      mode: Phaser.Scale.RESIZE,
      autoCenter: Phaser.Scale.NO_CENTER,
    },
  };
  const game = new Phaser.Game(gameConfig);
  const iv = setInterval(() => {
    const s = game.scene.keys.MainScene;
    if (s && s.ready) {
      phaserScene = s;
      window.__crystal = {
        game,
        scene: s,
        socket,
        get mgGrid() { return mgGrid.map((row) => row.slice()); },
        set mgGrid(grid) {
          mgGrid = Array.isArray(grid) ? grid.map((row) => row.slice()) : [];
          mgSelected = null;
          mgBusy = false;
          mgGameOver = false;
          resetMgShiftOverlay();
          renderMgGrid();
        },
        get mgGameOver() { return mgGameOver; },
        get me() { return me; },
        get people() { return people; },
        get mail() { return stationMail; },
        get postOffice() { return postOffice; },
        get gallery() { return galleryLoc; },
        get idOffice() { return idOfficeLoc; },
        get clubhouse() { return clubhouseLoc; },
        get printingShop() { return printingShopLoc; },
        get clubhouseState() { return clubhouseState; },
        get devEnabled() { return devEnabled; },
        get cassette() {
          return {
            status: cassetteStatus,
            cassetteId: cassetteCurrentId,
            cassetteName: currentCassette()?.name || "",
            trackIndex: cassetteTrackIndex,
            track: currentCassetteTrack()?.src || "",
            time: cassetteAudio && Number.isFinite(cassetteAudio.currentTime) ? cassetteAudio.currentTime : 0,
          };
        },
        get galleryState() { return galleryState; },
        get postage() { return postage; },
      }; // debug handle
      syncSceneStations();
      syncScenePeople();
      syncSceneMail();
      updateTrainFromServer(trainStates);
      clearInterval(iv);
    }
  }, 50);
}

window.addEventListener("load", () => {
  const start = () => {
    startPhaser();
    initMinigame();
  };
  // Wait for Astonpoliz so Phaser's canvas-drawn text/labels use it too.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(start).catch(start);
  } else {
    start();
  }
});

// ---------- Minigame: Train Parts Match (Bejeweled-like, 9x9) ----------
const MG_SIZE = 9;
const MG_PARTS = ["wheel", "coal", "hat", "flag_r", "recycle", "postcard"];
const MG_BLUE_CRYSTAL = "blue_crystal";
const MG_BLUE_CRYSTAL_CHANCE = 0.01; // 1 in 100 spawn chance
const MG_SPARKLE_SOUND = "/assets/sfx/pop-sparkle.mp3";
const MG_TASK_COMPLETE_SOUND = "/assets/sfx/task-complete.mp3";
// Available match pop variants: pop-1, pop-4 and pop-5 (normalized from assets/sfx/pops-5.mp3).
// big-pop.mp3 is kept separate because it is a different sound.
const MG_POP_SOUNDS = [
  "/assets/sfx/pop-1.mp3",
  "/assets/sfx/pop-4.mp3",
  "/assets/sfx/pop-5.mp3",
];
const mgPopPreload = MG_POP_SOUNDS.map((src) => {
  const audio = new Audio();
  audio.preload = "auto";
  audio.src = src;
  return audio;
});
function playMatchPop() {
  if (!mgPopPreload.length) return;
  const index = Math.floor(Math.random() * mgPopPreload.length);
  const audio = new Audio(MG_POP_SOUNDS[index]);
  audio.volume = 0.7;
  const played = audio.play();
  if (played && typeof played.catch === "function") played.catch(() => {});
}
function playMgSound(src, volume = 0.8) {
  const audio = new Audio(src);
  audio.volume = volume;
  const played = audio.play();
  if (played && typeof played.catch === "function") played.catch(() => {});
}
const MG_PART_IMAGES = {
  wheel: "/assets/gear.png",
  coal: "/assets/coal.png",
  hat: "/assets/hardhat.png",
  flag_r: "/assets/flag-red.png",
  recycle: "/assets/recycle.png",
  postcard: "/assets/postcard3.png",
  [MG_BLUE_CRYSTAL]: "/assets/blue-crystal-neu.png",
};
// All PT Job symbols use PNG icons.
const MG_DISPLAY = {
  wheel: "",
  coal: "",
  hat: "",
  flag_r: "",
  recycle: "",
  postcard: "",
  [MG_BLUE_CRYSTAL]: "",
};

let mgGrid = [];
let mgSelected = null;
let mgScore = 0;
let mgRpEarnedTotal = 0; // total credited this run to server
let mgBusy = false;
let mgGameOver = false;
let mgAutoStarted = false;
let mgDrag = null;
let mgIgnoreClick = false;

function mgConfig() {
  // Medium is the only PT Job difficulty.
  return { rpPerMatch: 1, bonusPerExtra: 1 };
}

function resetMgShiftOverlay() {
  const grid = $("mgGrid");
  if (grid) {
    grid.classList.remove("game-over");
    grid.removeAttribute("aria-disabled");
  }
  const overlay = $("mgGameOver");
  if (overlay) {
    overlay.classList.remove("show");
    overlay.setAttribute("aria-hidden", "true");
  }
}

function initMinigame() {
  $("btnMgStart").addEventListener("click", startMinigame);
  resetMgShiftOverlay();
  renderMgGrid();
}

function startMinigame() {
  mgScore = 0;
  mgRpEarnedTotal = 0;
  mgSelected = null;
  mgBusy = false;
  mgGameOver = false;
  resetMgShiftOverlay();
  mgGrid = makeMgGrid();
  // Ensure a playable opening: no pre-made matches, and at least one swap works.
  let guard = 0;
  while ((findMatches().length > 0 || !hasPossibleMove()) && guard < 200) {
    mgGrid = makeMgGrid();
    guard++;
  }
  setMsg($("exchangeMsg"), "", "");
  updateMgHud();
  renderMgGrid();
}

function makeMgGrid() {
  const g = [];
  for (let r = 0; r < MG_SIZE; r++) {
    const row = [];
    for (let c = 0; c < MG_SIZE; c++) {
      row.push(randomPart());
    }
    g.push(row);
  }
  return g;
}

function randomPart() {
  const roll = Math.random();
  if (roll < MG_BLUE_CRYSTAL_CHANCE) return MG_BLUE_CRYSTAL;
  const idx = Math.min(
    MG_PARTS.length - 1,
    Math.floor(((roll - MG_BLUE_CRYSTAL_CHANCE) / (1 - MG_BLUE_CRYSTAL_CHANCE)) * MG_PARTS.length)
  );
  return MG_PARTS[Math.max(0, idx)];
}

function renderMgGrid() {
  const wrap = $("mgGrid");
  wrap.innerHTML = "";
  for (let r = 0; r < MG_SIZE; r++) {
    for (let c = 0; c < MG_SIZE; c++) {
      const cell = document.createElement("div");
      cell.className = "mg-cell";
      cell.dataset.r = String(r);
      cell.dataset.c = String(c);
      const val = mgGrid[r]?.[c];
      if (val && MG_PART_IMAGES[val]) {
        const img = document.createElement("img");
        img.src = MG_PART_IMAGES[val];
        img.alt = val;
        img.className = "mg-part-img";
        img.draggable = false;
        cell.appendChild(img);
      } else {
        cell.textContent = val ? MG_DISPLAY[val] : "";
      }
      if (mgSelected && mgSelected.r === r && mgSelected.c === c) cell.classList.add("selected");
      cell.addEventListener("click", () => {
        if (mgIgnoreClick) {
          mgIgnoreClick = false;
          return;
        }
        onMgCellClick(r, c);
      });
      cell.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        if (!mgGrid.length || mgBusy || mgGameOver) return;
        mgDrag = {
          pointerId: e.pointerId,
          startR: r,
          startC: c,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
        };
      });
      wrap.appendChild(cell);
    }
  }
}

function updateMgHud() {
  $("mgScore").textContent = String(mgScore);
  $("mgRp").textContent = String(mgRpEarnedTotal);
}

async function onMgCellClick(r, c) {
  if (mgBusy || mgGameOver) return;
  if (!mgGrid.length) startMinigame();
  if (!mgSelected) {
    mgSelected = { r, c };
    renderMgGrid();
    return;
  }
  const sr = mgSelected.r, sc = mgSelected.c;
  if (sr === r && sc === c) {
    mgSelected = null;
    renderMgGrid();
    return;
  }
  // must be adjacent
  const dist = Math.abs(sr - r) + Math.abs(sc - c);
  if (dist !== 1) {
    mgSelected = { r, c };
    renderMgGrid();
    return;
  }
  await attemptSwap(sr, sc, r, c);
}

async function attemptSwap(r1, c1, r2, c2) {
  if (mgBusy || mgGameOver) return;
  mgSelected = null;
  mgBusy = true;
  swapCells(r1, c1, r2, c2);
  renderMgGrid();
  const matches = findMatches();
  if (matches.length === 0) {
    // swap back
    await delay(120);
    swapCells(r1, c1, r2, c2);
    mgSelected = null;
    mgBusy = false;
    renderMgGrid();
    return;
  }
  await resolveMatches();
  updateMgHud();
  renderMgGrid();
  if (!hasPossibleMove()) {
    finishMgShift();
  }
  mgBusy = false;
}

function finishMgShift() {
  if (mgGameOver) return;
  mgGameOver = true;
  mgSelected = null;
  mgDrag = null;
  mgIgnoreClick = false;
  clearMgDragHighlight();
  const grid = $("mgGrid");
  if (grid) {
    grid.classList.add("game-over");
    grid.setAttribute("aria-disabled", "true");
  }
  const overlay = $("mgGameOver");
  if (overlay) {
    overlay.classList.add("show");
    overlay.setAttribute("aria-hidden", "false");
  }
  playMgSound(MG_TASK_COMPLETE_SOUND, 0.85);
  socketEmitWithErrorTarget("exchangeMsg", "minigame:shift-complete");
  setMsg($("exchangeMsg"), `SHIFT COMPLETE! You earned ${mgRpEarnedTotal} RP and 1 crystal.`, "ok");
}

function mgCellAtPoint(x, y) {
  const el = document.elementFromPoint(x, y);
  const cell = el && el.closest ? el.closest(".mg-cell") : null;
  if (!cell) return null;
  const r = Number(cell.dataset.r);
  const c = Number(cell.dataset.c);
  if (!Number.isInteger(r) || !Number.isInteger(c)) return null;
  return { r, c, el: cell };
}

function clearMgDragHighlight() {
  document.querySelectorAll("#mgGrid .mg-cell.drag-over").forEach((el) => el.classList.remove("drag-over"));
}

function suppressMgClick() {
  mgIgnoreClick = true;
  setTimeout(() => { mgIgnoreClick = false; }, 0);
}

window.addEventListener("pointermove", (e) => {
  if (!mgDrag || e.pointerId !== mgDrag.pointerId) return;
  if (!mgDrag.moved) {
    const dx = e.clientX - mgDrag.startX;
    const dy = e.clientY - mgDrag.startY;
    if (Math.hypot(dx, dy) >= 8) mgDrag.moved = true;
  }
  if (!mgDrag.moved) return;
  const target = mgCellAtPoint(e.clientX, e.clientY);
  clearMgDragHighlight();
  if (
    target &&
    Math.abs(target.r - mgDrag.startR) + Math.abs(target.c - mgDrag.startC) === 1
  ) {
    target.el.classList.add("drag-over");
  }
});

window.addEventListener("pointerup", (e) => {
  if (!mgDrag || e.pointerId !== mgDrag.pointerId) return;
  const drag = mgDrag;
  mgDrag = null;
  clearMgDragHighlight();
  if (mgBusy || mgGameOver) return;
  const target = mgCellAtPoint(e.clientX, e.clientY);
  if (drag.moved) {
    if (
      target &&
      Math.abs(target.r - drag.startR) + Math.abs(target.c - drag.startC) === 1
    ) {
      suppressMgClick();
      attemptSwap(drag.startR, drag.startC, target.r, target.c);
    } else if (target && target.r === drag.startR && target.c === drag.startC) {
      suppressMgClick();
      onMgCellClick(drag.startR, drag.startC);
    }
    return;
  }
  suppressMgClick();
  onMgCellClick(drag.startR, drag.startC);
});

window.addEventListener("pointercancel", (e) => {
  if (!mgDrag || e.pointerId !== mgDrag.pointerId) return;
  mgDrag = null;
  clearMgDragHighlight();
});

function swapCells(r1, c1, r2, c2) {
  const tmp = mgGrid[r1][c1];
  mgGrid[r1][c1] = mgGrid[r2][c2];
  mgGrid[r2][c2] = tmp;
}

// The round only ends when no adjacent swap can produce a match.
function hasPossibleMove() {
  for (let r = 0; r < MG_SIZE; r++) {
    for (let c = 0; c < MG_SIZE; c++) {
      if (c + 1 < MG_SIZE && swapCreatesMatch(r, c, r, c + 1)) return true;
      if (r + 1 < MG_SIZE && swapCreatesMatch(r, c, r + 1, c)) return true;
    }
  }
  return false;
}

function swapCreatesMatch(r1, c1, r2, c2) {
  swapCells(r1, c1, r2, c2);
  const ok = findMatches().length > 0;
  swapCells(r1, c1, r2, c2);
  return ok;
}

function findMatches() {
  const matched = new Set();
  // horizontal
  for (let r = 0; r < MG_SIZE; r++) {
    let runStart = 0;
    for (let c = 1; c <= MG_SIZE; c++) {
      const same = c < MG_SIZE && mgGrid[r][c] && mgGrid[r][c] === mgGrid[r][runStart];
      if (!same) {
        const len = c - runStart;
        if (len >= 3 && mgGrid[r][runStart]) {
          for (let k = runStart; k < c; k++) matched.add(`${r},${k}`);
        }
        runStart = c;
      }
    }
  }
  // vertical
  for (let c = 0; c < MG_SIZE; c++) {
    let runStart = 0;
    for (let r = 1; r <= MG_SIZE; r++) {
      const same = r < MG_SIZE && mgGrid[r][c] && mgGrid[r][c] === mgGrid[runStart][c];
      if (!same) {
        const len = r - runStart;
        if (len >= 3 && mgGrid[runStart][c]) {
          for (let k = runStart; k < r; k++) matched.add(`${k},${c}`);
        }
        runStart = r;
      }
    }
  }
  return Array.from(matched).map((s) => {
    const [r, c] = s.split(",").map(Number);
    return { r, c };
  });
}

async function resolveMatches() {
  let combo = 0;
  while (true) {
    const matches = findMatches();
    if (matches.length === 0) break;
    combo++;
    const explodedBlue = matches.filter(({ r, c }) => mgGrid[r][c] === MG_BLUE_CRYSTAL);
    const clearedSet = new Set(matches.map(({ r, c }) => `${r},${c}`));
    // Each blue crystal in a 3+ line explodes, clearing every adjacent tile.
    if (explodedBlue.length > 0) {
      playMgSound(MG_SPARKLE_SOUND, 0.8);
      if (explodedBlue.length >= 3) socketEmitWithErrorTarget("exchangeMsg", "minigame:crystal-reward");
      for (const { r, c } of explodedBlue) {
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = r + dr;
            const nc = c + dc;
            if (nr < 0 || nr >= MG_SIZE || nc < 0 || nc >= MG_SIZE) continue;
            if (mgGrid[nr][nc] != null) clearedSet.add(`${nr},${nc}`);
          }
        }
      }
    } else {
      playMatchPop();
    }
    const cleared = Array.from(clearedSet).map((s) => {
      const [r, c] = s.split(",").map(Number);
      return { r, c };
    });
    // score / RP
    const cfg = mgConfig();
    const base = cleared.length;
    const gainedScore = base * 10 + (combo - 1) * 5;
    mgScore += gainedScore;
    const rpGain = Math.max(1, Math.floor((base - 2) * cfg.rpPerMatch + (combo > 1 ? cfg.bonusPerExtra : 0)));
    mgRpEarnedTotal += rpGain;
    // credit server (small increments)
    socketEmitWithErrorTarget("exchangeMsg", "minigame:reward", { rpEarned: rpGain });
    updateMgHud();

    // animate pop / blue crystal explosion sheet
    markClear(cleared, explodedBlue);
    await delay(explodedBlue.length > 0 ? 440 : 180);

    // remove
    for (const { r, c } of cleared) mgGrid[r][c] = null;
    renderMgGrid();
    await delay(100);

    // gravity
    for (let c = 0; c < MG_SIZE; c++) {
      let write = MG_SIZE - 1;
      for (let r = MG_SIZE - 1; r >= 0; r--) {
        if (mgGrid[r][c]) {
          mgGrid[write][c] = mgGrid[r][c];
          if (write !== r) mgGrid[r][c] = null;
          write--;
        }
      }
      for (let r = write; r >= 0; r--) {
        mgGrid[r][c] = randomPart();
      }
    }
    renderMgGrid();
    await delay(120);
  }
}

function markClear(cleared, explodedBlue) {
  const wrap = $("mgGrid");
  const explodedKeys = new Set(explodedBlue.map(({ r, c }) => `${r},${c}`));
  for (const { r, c } of cleared) {
    const idx = r * MG_SIZE + c;
    const cell = wrap.children[idx];
    if (!cell) continue;
    if (explodedKeys.has(`${r},${c}`)) {
      cell.classList.add("exploding");
      const fx = document.createElement("div");
      fx.className = "mg-explosion";
      cell.appendChild(fx);
    } else {
      cell.classList.add("pop");
    }
  }
}

function delay(ms) { return new Promise((res) => setTimeout(res, ms)); }
