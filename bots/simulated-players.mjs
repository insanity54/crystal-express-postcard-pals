// Lightweight simulated players for Crystal Express: Postcard Pals.
// Four headless Socket.IO clients (no browser) that connect to the game server,
// rename themselves, buy postage at the Post Office, "draw" & mail postcards
// with an affixed stamp, earn RP (simulated minigame rewards), exchange RP for
// tickets, and ride the train between the stations and the Post Office.
//
// Run manually:  bun bots/simulated-players.mjs
// In Tilt:      tilt enable sim-players   /   tilt disable sim-players

import { io } from "socket.io-client";
import { randomUUID } from "node:crypto";

const GAME_URL = (process.env.GAME_URL || "http://localhost:3000").replace(/\/$/, "");
const BOT_NAMES = ["Bot Ada", "Bot Babbage", "Bot Curie", "Bot Turing"];
const BOT_COUNT = Math.max(1, Math.min(4, Number(process.env.SIM_PLAYERS || 4)));
const POST_OFFICE_ID = -1;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randInt = (n) => Math.floor(Math.random() * n);
const pick = (arr) => arr[randInt(arr.length)];

function ts() {
  return new Date().toISOString().slice(11, 19);
}

function makeLogger(name) {
  return (msg) => console.log(`[${ts()}] [${name}] ${msg}`);
}

// Synthetic "hand-drawn" postcard art image (SVG data URL) so the bot doesn't need a canvas.
function makeDoodle(name) {
  const palette = ["#ff004d", "#ffa300", "#ffec27", "#00e436", "#29adff", "#ff77a8", "#ff6e59", "#a8e72e", "#742f29"];
  let shapes = "";
  const count = 2 + randInt(3);
  for (let i = 0; i < count; i++) {
    const color = pick(palette);
    const kind = randInt(3);
    const x = 8 + randInt(130);
    const y = 8 + randInt(70);
    const w = 12 + randInt(36);
    const h = 8 + randInt(26);
    if (kind === 0) {
      shapes += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${color}" stroke-width="3"/>`;
    } else if (kind === 1) {
      shapes += `<ellipse cx="${x}" cy="${y}" rx="${w / 2}" ry="${h / 2}" fill="none" stroke="${color}" stroke-width="3"/>`;
    } else {
      const x2 = 8 + randInt(140);
      const y2 = 8 + randInt(80);
      shapes += `<line x1="${x}" y1="${y}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="3" stroke-linecap="round"/>`;
    }
  }
  const safeName = name.replace(/[^a-zA-Z0-9 ]/g, "");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100">` +
    `<rect width="160" height="100" fill="#fff1e8"/>${shapes}` +
    `<text x="8" y="93" font-size="9" fill="#291814">${safeName}</text></svg>`;
  return "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
}

function startBot(index) {
  const name = BOT_NAMES[index % BOT_NAMES.length];
  const log = makeLogger(name);

  const state = {
    player: null,
    stations: [],
    postOffice: null,
    postage: { rarities: [], stamps: [], packs: [] },
    people: [],
    myPerson: null,
    ready: false,
    lastLetter: null,
    lastPostage: null,
    lastError: null,
  };

  const botSessionId = randomUUID();
  const socket = io(GAME_URL, {
    transports: ["websocket"],
    auth: { sessionId: botSessionId },
    reconnection: true,
    reconnectionDelay: 800,
    reconnectionDelayMax: 4000,
  });

  async function waitFor(predicate, timeoutMs, label) {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`timeout waiting for ${label}`);
      }
      await sleep(40);
    }
  }

  const refreshMe = () => {
    state.myPerson = state.player
      ? state.people.find((p) => p.id === state.player.id) || null
      : null;
  };

  const placeName = (id) => {
    if (state.postOffice && id === state.postOffice.id) return state.postOffice.name || "Post Office";
    return state.stations.find((s) => s.id === id)?.name || `Station #${id}`;
  };

  const ownedStamps = () => {
    const stamps = state.player?.stamps || {};
    return Object.entries(stamps).filter(([, count]) => count > 0);
  };

  socket.on("connect", () => {
    log(`connecting (${socket.id})`);
  });

  socket.on("disconnect", () => {
    state.ready = false;
    log("disconnected");
  });

  socket.on("init", (data) => {
    state.player = data.player;
    state.stations = Array.isArray(data.stations) ? data.stations : [];
    state.postOffice = data.postOffice || null;
    state.postage = data.postage || state.postage;
    state.people = Array.isArray(data.people) ? data.people : [];
    refreshMe();
    state.ready = true;
    log(`joined as ${state.player.name} at ${placeName(state.myPerson?.stationId)}`);
    if (state.player.name !== name) socket.emit("player:rename", name);
  });

  socket.on("people:update", (list) => {
    state.people = Array.isArray(list) ? list : [];
    refreshMe();
  });

  socket.on("player:update", (p) => {
    if (!state.player || !p || p.id !== state.player.id) return;
    state.player = p;
  });

  socket.on("station:update", (s) => {
    const i = state.stations.findIndex((x) => x.id === s.id);
    if (i >= 0) state.stations[i] = s;
    else state.stations.push(s);
  });

  socket.on("postage:result", (payload) => {
    state.lastPostage = payload || {};
  });

  socket.on("letter:sent", (payload) => {
    state.lastLetter = payload || {};
  });

  socket.on("letter:incoming", ({ fromName, toStationId }) => {
    log(`incoming postcard for ${placeName(toStationId)} from ${fromName}`);
  });

  socket.on("travel:update", ({ message }) => {
    if (message) log(message);
  });

  socket.on("rp:exchanged", ({ rp, tickets }) => {
    if (state.player) {
      state.player.rp = rp;
      state.player.tickets = tickets;
    }
  });

  socket.on("error:msg", (msg) => {
    state.lastError = msg;
    log(`server error: ${msg}`);
  });

  async function topUpCrystals(minCrystals) {
    if (!state.player || state.player.crystals >= minCrystals) return;
    log(`low on crystals (${state.player.crystals}, need ${minCrystals}) — using prototype shop stub`);
    const res = await fetch(`${GAME_URL}/api/btcpay/create-invoice`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ packId: "p300", playerId: state.player.id }),
    });
    if (!res.ok) throw new Error(`crystal top-up failed: HTTP ${res.status}`);
    await waitFor(() => state.player && state.player.crystals >= minCrystals, 5000, "crystal top-up");
  }

  async function buyPack() {
    const pack =
      state.postage.packs.find((p) => p.id === "collector-pack") || state.postage.packs[0];
    if (!pack) throw new Error("no postage packs available");
    await topUpCrystals(pack.costCrystals);
    state.lastPostage = null;
    state.lastError = null;
    const before = state.player ? state.player.crystals : 0;
    socket.emit("postage:buy", { packId: pack.id });
    await waitFor(
      () => state.lastPostage !== null || state.lastError !== null,
      6000,
      "postage pack purchase"
    );
    if (state.lastError) throw new Error(`postage purchase rejected: ${state.lastError}`);
    log(
      `bought ${pack.name} (crystals ${before} → ${state.player?.crystals}, stamps: ${state.lastPostage?.stamps?.join(", ")})`
    );
  }

  async function ensurePostcard() {
    if (!state.player) throw new Error("no player state");
    if ((state.player.postcards || 0) > 0) return;
    let safety = 0;
    while ((state.player.rp || 0) < 3 && safety < 30) {
      safety++;
      socket.emit("minigame:reward", { rpEarned: 3 });
      await sleep(80);
    }
    if ((state.player.rp || 0) < 3) throw new Error("not enough RP to buy a postcard");
    const before = state.player.postcards || 0;
    const rpBefore = state.player.rp || 0;
    state.lastError = null;
    socket.emit("postcard:buy", { quantity: 1 });
    await waitFor(
      () => (state.player && (state.player.postcards || 0) > before) || state.lastError !== null,
      4000,
      "postcard purchase"
    );
    if (state.lastError) throw new Error(`postcard purchase rejected: ${state.lastError}`);
    log(`bought a postcard for 3 RP (RP ${rpBefore} → ${state.player.rp}, postcards ${state.player.postcards})`);
  }

  async function sendPostcard() {
    const readyStations = state.stations.filter(
      (s) => s.status === "gm" || s.status === "active" || s.status === "building"
    );
    if (readyStations.length === 0) throw new Error("no destination stations available");
    await ensurePostcard();
    const stamps = ownedStamps();
    if (stamps.length === 0) throw new Error("no stamps in inventory");
    const stampId = pick(stamps)[0];
    const dest = pick(readyStations);
    const imageData = makeDoodle(name);
    state.lastLetter = null;
    state.lastError = null;
    socket.emit("letter:send", { toStationId: dest.id, imageData, stampId });
    await waitFor(
      () => state.lastLetter !== null || state.lastError !== null,
      6000,
      "postcard delivery to server"
    );
    if (state.lastError) throw new Error(`postcard send rejected: ${state.lastError}`);
    log(`drew & mailed a postcard with stamp ${stampId} to ${dest.name}`);
  }

  async function earnTicket() {
    // Simulate a little minigame play by awarding small RP chunks (server clamps each award).
    const matches = 1 + randInt(2);
    for (let i = 0; i < matches; i++) {
      socket.emit("minigame:reward", { rpEarned: 2 + randInt(5) });
      await sleep(80 + randInt(140));
    }
    await waitFor(() => state.player && state.player.rp >= 50, 1500, "RP update").catch(() => {});

    let safety = 0;
    while (state.player && state.player.tickets < 1 && state.player.rp < 50 && safety < 40) {
      socket.emit("minigame:reward", { rpEarned: 3 + randInt(6) });
      safety++;
      await sleep(60 + randInt(120));
    }
    if (!state.player || state.player.tickets < 1) {
      const rpBefore = state.player?.rp ?? 0;
      state.lastError = null;
      socket.emit("rp:exchange");
      await waitFor(
        () => (state.player && state.player.tickets >= 1) || state.lastError !== null,
        4000,
        "ticket exchange"
      );
      if (state.lastError) throw new Error(`ticket exchange rejected: ${state.lastError}`);
      log(`played minigame (RP ${rpBefore} → ${state.player.rp}), exchanged 50 RP → 1 ticket`);
    } else {
      log(`played minigame (RP ${state.player.rp}, already has ${state.player.tickets} ticket)`);
    }
  }

  async function travelTo(destId) {
    const me = state.myPerson;
    if (!me) throw new Error("no player state");
    const destName = placeName(destId);
    const originName = placeName(me.stationId);
    if (me.stationId === destId) return;

    state.lastError = null;
    socket.emit("player:travel", { toStationId: destId });
    await waitFor(
      () => (state.myPerson && state.myPerson.ridingTo === destId) || state.lastError !== null,
      5000,
      "travel booking"
    );
    if (state.lastError) throw new Error(`travel rejected: ${state.lastError}`);
    log(`bought ticket: ${originName} → ${destName} (waiting for train)`);

    await waitFor(
      () => state.myPerson && state.myPerson.aboard === true,
      180000,
      "boarding train"
    );
    log(`boarded the train to ${destName}`);

    await waitFor(
      () =>
        state.myPerson &&
        !state.myPerson.aboard &&
        state.myPerson.ridingTo == null &&
        state.myPerson.stationId === destId,
      180000,
      "arriving at destination"
    );
    log(`arrived at ${destName}`);
  }

  async function rideTrain() {
    const me = state.myPerson;
    if (!me) throw new Error("no player state");
    const choices = state.stations.filter((s) => s.id !== me.stationId);
    if (choices.length === 0) throw new Error("no other stations");
    const dest = pick(choices);
    await travelTo(dest.id);
  }

  async function loop() {
    await waitFor(() => state.ready && state.player, 30000, "initial connection");
    // Make sure our display name is set (also after server restarts).
    if (state.player.name !== name) {
      socket.emit("player:rename", name);
      await waitFor(() => state.player && state.player.name === name, 4000, "rename").catch(() => {});
    }

    let cycle = 0;
    while (true) {
      cycle++;
      try {
        // Wait until we're standing at a station/Post Office (not aboard / waiting for train).
        await waitFor(
          () =>
            state.ready &&
            state.player &&
            state.myPerson &&
            !state.myPerson.aboard &&
            state.myPerson.ridingTo == null,
          190000,
          "standing at station"
        );

        if (ownedStamps().length === 0) {
          if (state.myPerson.stationId !== POST_OFFICE_ID) {
            log(`— cycle ${cycle}: earn a ticket to visit the Post Office —`);
            await earnTicket();
            log(`— cycle ${cycle}: ride the train to the Post Office —`);
            await travelTo(POST_OFFICE_ID);
          }
          log(`— cycle ${cycle}: buy a postage pack —`);
          await buyPack();
        }

        log(`— cycle ${cycle}: draw & send a postcard —`);
        await sendPostcard();
        await sleep(200 + randInt(500));

        log(`— cycle ${cycle}: earn a ticket —`);
        await earnTicket();

        log(`— cycle ${cycle}: ride the train —`);
        await rideTrain();
        await sleep(400 + randInt(900));
      } catch (err) {
        log(`cycle ${cycle} failed: ${String(err?.message || err).split("\n")[0]}`);
        await sleep(1500);
      }
    }
  }

  loop().catch((err) => log(`fatal: ${err?.message || err}`));
}

console.log(`[sim-players] starting ${BOT_COUNT} lightweight socket bot(s) against ${GAME_URL}`);
for (let i = 0; i < BOT_COUNT; i++) startBot(i);

const shutdown = (signal) => {
  console.log(`\n[sim-players] ${signal} received — stopping bots`);
  process.exit(0);
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
