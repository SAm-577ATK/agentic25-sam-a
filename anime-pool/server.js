// Pocket Sparkle Pool — server.
//
// One Bun process, zero dependencies. The server is authoritative over the
// physics (in game/physics.js): clients only send shots, placements and aim,
// and receive compact state snapshots. While balls roll we broadcast at
// 60 Hz; while aiming we broadcast only when something changes, so a game
// over WebSocket feels instant. Pool is turn-based — nobody has to shoot
// while balls are moving — which is what makes the netcode this forgiving.

import {
  TABLE, BALL_R, FOOT_SPOT, HEAD_SPOT,
  createBalls, stepBalls, allStopped, canPlaceCue, findFreeSpot, makeBall,
  shotSpeedForPower, strikeCueBall, chooseAutoSpin, ballGroup, TABLE_STYLES, PARTICLE_INFO,
} from "./game/physics.js";
import { evaluateShot, FOUL_TEXT, WIN_TEXT } from "./game/rules.js";

const root = import.meta.dir;
const PORT = Number(process.env.PORT || 3000);
const TICK_MS = 1000 / 60;

const rooms = new Map(); // code -> room
const EMOTES = new Set(["❤️", "⭐", "😆", "😮", "👏", "🔥", "💯", "🎉", "😭", "💥"]);
const STYLE_IDS = new Set(TABLE_STYLES.map((s) => s.id));
const validStyle = (id) => (STYLE_IDS.has(id) ? id : "classic");

const round1 = (n) => Math.round(n * 10) / 10;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function cleanName(name) {
  const s = String(name ?? "").replace(/[^\p{L}\p{N} _\-\.☆★♥]/gu, "").trim().slice(0, 20);
  return s || "Guest";
}

function roomCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function send(conn, msg) {
  try { conn.ws?.send(JSON.stringify(msg)); } catch { /* socket already gone */ }
}
function broadcast(room, msg) {
  const text = JSON.stringify(msg);
  for (const conn of room.members) {
    try { conn.ws?.send(text); } catch { /* ignore */ }
  }
}
function notice(conn, text) {
  send(conn, { type: "notice", text });
}

function playerName(room, slot) {
  const conn = room.slots[slot];
  return conn ? conn.name : "—";
}

function remainingFor(room, slot) {
  const group = room.groups[slot];
  if (!group) return null;
  return room.balls.filter((b) => b.active && ballGroup(b.id) === group).length;
}

function publicState(room) {
  return {
    code: room.code,
    phase: room.phase, // waiting | aiming | rolling | over
    turnSlot: room.turnSlot,
    breakerSlot: room.breakerSlot,
    winnerSlot: room.winnerSlot,
    groups: room.groups,
    openTable: room.openTable,
    ballInHand: room.ballInHand,
    style: room.style,
    scores: room.scores,
    lastResult: room.lastResult,
    shotCount: room.shotCount,
    players: [0, 1].map((slot) => {
      const conn = room.slots[slot];
      return conn ? { connId: conn.id, name: conn.name, slot } : null;
    }),
    spectators: [...room.spectators].map((c) => c.name),
    spectatorCount: room.spectators.size,
    pocketed: room.balls.filter((b) => !b.active && b.id !== 0).map((b) => b.id),
    remaining: [remainingFor(room, 0), remainingFor(room, 1)],
    balls: room.balls.map((b) => ({
      id: b.id,
      x: round1(b.x),
      y: round1(b.y),
      vx: b.active ? Math.round(b.vx) : 0,
      vy: b.active ? Math.round(b.vy) : 0,
      active: b.active,
      particle: b.particle || null,
    })),
  };
}

// Balls the shooter may legally hit first (mirrors the client's helper) —
// fed to the auto-spin scorer as position-play targets.
function legalTargetIds(room, slot) {
  const active = room.balls.filter((b) => b.active && b.id !== 0);
  const bonus = active.filter((b) => b.id >= 100).map((b) => b.id);
  const group = room.groups[slot];
  if (!group) return [...active.filter((b) => b.id < 100 && (b.id !== 8 || room.shotCount === 0)).map((b) => b.id), ...bonus];
  if (remainingFor(room, slot) === 0) return [...active.filter((b) => b.id === 8).map((b) => b.id), ...bonus];
  return [...active.filter((b) => ballGroup(b.id) === group).map((b) => b.id), ...bonus];
}

function sendState(room, fx = []) {
  broadcast(room, { type: "state", state: publicState(room), fx });
}

function newGame(room) {
  room.balls = createBalls();
  room.scores = [0, 0];
  room.nextBonusId = 101;
  room.groups = [null, null];
  room.openTable = true;
  room.winnerSlot = null;
  room.ballInHand = false;
  room.shot = null;
  room.shotCount = 0;
  room.turnSlot = room.breakerSlot;
  room.phase = room.slots[0] && room.slots[1] ? "aiming" : "waiting";
  room.lastResult = room.phase === "aiming"
    ? `${playerName(room, room.breakerSlot)} breaks! Good luck, both of you ☆`
    : "Waiting for a second player… share the room code!";
}

function makeRoom(conn, style = "classic") {
  const room = {
    style: validStyle(style),
    code: roomCode(),
    members: new Set(),
    spectators: new Set(),
    slots: [null, null],
    balls: createBalls(),
    phase: "waiting",
    turnSlot: 0,
    breakerSlot: 0,
    winnerSlot: null,
    groups: [null, null],
    openTable: true,
    ballInHand: false,
    shot: null,
    shotCount: 0,
    scores: [0, 0],
    nextBonusId: 101,
    createdAt: Date.now(),
    lastResult: "Waiting for a second player… share the room code!",
  };
  rooms.set(room.code, room);
  return room;
}

function joinRoom(conn, room, role) {
  conn.room = room;
  conn.role = role;
  conn.roomCode = room.code;
  room.members.add(conn);

  if (role === "player") {
    const slot = room.slots[0] ? 1 : 0;
    room.slots[slot] = conn;
    conn.slot = slot;
    if (room.slots[0] && room.slots[1] && room.phase !== "rolling") {
      newGame(room);
    }
  } else {
    conn.slot = null;
    room.spectators.add(conn);
  }

  send(conn, {
    type: "welcome",
    connId: conn.id,
    code: room.code,
    role,
    slot: conn.slot,
  });
  const msg = role === "player"
    ? `${conn.name} joined as Player ${conn.slot + 1} ☆`
    : `${conn.name} is spectating ☆`;
  // Only player joins touch the banner — a spectator hopping in mid-game
  // shouldn't erase the last shot's result.
  if (role === "player") {
    room.lastResult = room.phase === "aiming"
      ? `${msg} ${playerName(room, room.breakerSlot)} breaks!`
      : msg;
  }
  sendState(room);
  broadcast(room, { type: "chat", name: "Sparkle", text: msg, system: true });
}

function leaveRoom(conn) {
  const room = conn.room;
  if (!room) return;
  room.members.delete(conn);
  room.spectators.delete(conn);

  let resultOverride = null;
  if (conn.slot !== null && room.slots[conn.slot] === conn) {
    room.slots[conn.slot] = null;
    const otherSlot = 1 - conn.slot;
    if ((room.phase === "aiming" || room.phase === "rolling") && room.slots[otherSlot]) {
      room.winnerSlot = otherSlot;
      room.phase = "over";
      room.shot = null;
      resultOverride = `${conn.name} left the table — ${room.slots[otherSlot].name} wins by forfeit!`;
    } else if (room.phase !== "over") {
      room.phase = "waiting";
      room.shot = null;
    }
  }
  conn.slot = null;
  conn.role = null;
  conn.room = null;
  conn.roomCode = null;

  if (room.members.size === 0) {
    rooms.delete(room.code);
  } else {
    // A forfeit message must not be clobbered by a generic "left" line,
    // and a spectator leaving shouldn't erase the last shot's result.
    if (resultOverride) room.lastResult = resultOverride;
    sendState(room);
  }
}

function resolveShot(room) {
  const shot = room.shot;
  const fx = room._fx ?? [];
  room._fx = [];
  if (!shot) { room.phase = "aiming"; sendState(room, fx); return; }

  const decision = evaluateShot({
    slot: shot.slot,
    isBreak: shot.isBreak,
    openTable: shot.openBefore,
    groups: shot.groupsBefore,
    firstHitId: shot.firstHitId,
    pocketedIds: shot.pocketed,
    cuePocketed: shot.cuePocketed,
    railAfterHit: shot.railAfterHit,
    remainingBefore: shot.remainingBefore,
  });

  const shooter = playerName(room, shot.slot);
  const parts = [];
  if (shot.miscue) parts.push(`That miscue hurt ${shooter}! 😵`);
  if (shot.pairMade) parts.push("Pair production! π⁺π⁻ created ✦");
  if (shot.annihilated) parts.push("Annihilation! 💥");

  // Scoring: every pocketed particle carries points (pair-produced mesons
  // are worth the most). Foul shots score nothing.
  let points = 0;
  const pocketNames = shot.pocketed.map((id) => {
    const b = room.balls.find((x) => x.id === id);
    const info = b?.particle || PARTICLE_INFO[id];
    if (info) points += info.points || 0;
    return info ? info.symbol : `#${id}`;
  });
  if (!decision.foul) points += shot.annihilationBonus || 0;
  if (!decision.foul && points > 0) room.scores[shot.slot] += points;

  if (decision.assignment) {
    room.groups = [decision.assignment[0], decision.assignment[1]];
    room.openTable = false;
    parts.push(`${shooter} took ${decision.assignment[shot.slot] === "solid" ? "solids" : "stripes"}!`);
  }

  if (decision.respotEight) {
    const eight = room.balls.find((b) => b.id === 8);
    const spot = findFreeSpot(room.balls, FOOT_SPOT.x, FOOT_SPOT.y);
    eight.x = spot.x; eight.y = spot.y;
    eight.vx = 0; eight.vy = 0; eight.active = true;
    parts.push("8-ball pocketed on the break — re-spotted, play on! ☆");
  }

  if (decision.winnerSlot !== null) {
    room.winnerSlot = decision.winnerSlot;
    room.phase = "over";
    room.ballInHand = false;
    parts.push(`${playerName(room, decision.winnerSlot)} ${WIN_TEXT[decision.winReason]}! 🏆`);
    // Put the cue ball back for a tidy final table.
    const cue = room.balls.find((b) => b.id === 0);
    if (!cue.active) { const s = findFreeSpot(room.balls, HEAD_SPOT.x, HEAD_SPOT.y); cue.x = s.x; cue.y = s.y; cue.vx = 0; cue.vy = 0; cue.active = true; }
  } else {
    room.turnSlot = decision.nextSlot;
    room.ballInHand = decision.ballInHand;
    room.phase = "aiming";
    if (decision.foul) {
      const why = decision.reasons.map((r) => FOUL_TEXT[r]).filter(Boolean).join(" · ");
      parts.push(`${shooter}: foul (${why}). ${playerName(room, decision.nextSlot)} to play${decision.ballInHand ? " — ball in hand!" : "."}`);
    } else if (decision.legalPocket) {
      const names = shot.pocketed
        .map((id, i) => ({ id, name: pocketNames[i] }))
        .filter((x) => x.id !== 8)
        .map((x) => x.name)
        .join(", ");
      parts.push(`${shooter} pocketed ${names}${points > 0 && !decision.foul ? ` (+${points} pts)` : ""} — shoot again! ☆`);
    } else {
      parts.push(`${playerName(room, decision.nextSlot)} to play.`);
    }
  }

  room.shotCount += 1;
  room.shot = null;
  room.lastResult = parts.join(" ");
  sendState(room, fx);
}

// Pair production: a high-energy collision reported by the physics may
// materialise a π⁺π⁻ pair (charge conserved). Capped rarity: at most one
// pair per shot, at most 4 bonus particles alive, probability grows with
// collision energy. New particles eject sideways from the impact point.
function trySpawnPair(room, ev, fx) {
  if (!room.shot || room.shot.pairMade) return;
  const activeBonus = room.balls.filter((b) => b.active && b.id >= 100).length;
  if (activeBonus >= 4) return;
  const probability = clamp((ev.approach - 1020) / 650, 0.12, 0.7);
  if (Math.random() > probability) return;
  room.shot.pairMade = true;
  const offset = BALL_R * 2 + 3;
  const ejectSpeed = 380 + Math.min(220, (ev.approach - 1020) * 0.15);
  for (const sign of [1, -1]) {
    const id = room.nextBonusId++;
    const info = sign > 0 ? PARTICLE_INFO[101] : PARTICLE_INFO[102];
    const ball = makeBall(
      id,
      clamp(ev.x + ev.tx * sign * offset, TABLE.left + BALL_R, TABLE.right - BALL_R),
      clamp(ev.y + ev.ty * sign * offset, TABLE.top + BALL_R, TABLE.bottom - BALL_R),
    );
    ball.particle = { ...info };
    ball.vx = ev.tx * sign * ejectSpeed + ev.nx * sign * 70;
    ball.vy = ev.ty * sign * ejectSpeed + ev.ny * sign * 70;
    room.balls.push(ball);
  }
  fx.push({ type: "pair", x: ev.x, y: ev.y });
}

function stepRoom(room) {
  const events = [];
  stepBalls(room.balls, TICK_MS / 1000, events);
  const fx = [];
  let strongestHit = 0;

  let strongestHitPos = null;
  for (const ev of events) {
    if (ev.type === "ballhit") {
      if (ev.strength > strongestHit) {
        strongestHit = ev.strength;
        const ba = room.balls.find((b) => b.id === ev.a);
        const bb = room.balls.find((b) => b.id === ev.b);
        if (ba && bb) strongestHitPos = { x: (ba.x + bb.x) / 2, y: (ba.y + bb.y) / 2 };
      }
      if (room.shot && room.shot.firstHitId === null && (ev.a === 0 || ev.b === 0)) {
        room.shot.firstHitId = ev.a === 0 ? ev.b : ev.a;
      }
    } else if (ev.type === "rail") {
      fx.push({ type: "rail", strength: Math.round(ev.strength) });
      if (room.shot && room.shot.firstHitId !== null) room.shot.railAfterHit = true;
    } else if (ev.type === "pocket") {
      fx.push({ type: "pocket", id: ev.id, pocket: ev.pocket });
      if (room.shot) {
        if (ev.id === 0) room.shot.cuePocketed = true;
        else room.shot.pocketed.push(ev.id);
      }
    } else if (ev.type === "pairProduction") {
      trySpawnPair(room, ev, fx);
    } else if (ev.type === "annihilation") {
      fx.push({ type: "annihilation", x: ev.x, y: ev.y });
      if (room.shot) {
        room.shot.pocketed.push(ev.a, ev.b);
        room.shot.annihilated = true;
        room.shot.annihilationBonus = (room.shot.annihilationBonus || 0) + 4;
      }
    } else if (ev.type === "decay") {
      fx.push({ type: "decay", x: ev.x, y: ev.y });
    }
  }
  if (strongestHit > 30) {
    fx.push({ type: "ballhit", strength: Math.round(strongestHit), x: strongestHitPos?.x, y: strongestHitPos?.y });
  }
  room._fx = fx;

  if (allStopped(room.balls)) {
    resolveShot(room);
  } else {
    sendState(room, fx);
  }
}

// The one thing the server refuses to trust: the shooter's claimed shot.
function handleShoot(conn, msg) {
  const room = conn.room;
  if (!room) return notice(conn, "Join a room first!");
  if (conn.role !== "player") return notice(conn, "Spectators can't shoot — grab a seat next game! ☆");
  if (room.phase === "waiting") return notice(conn, "Waiting for Player 2 to join…");
  if (room.phase === "rolling") return notice(conn, "Balls are still rolling…");
  if (room.phase === "over") return notice(conn, "Game over — hit Rematch to rack up again!");
  if (conn.slot !== room.turnSlot) return notice(conn, "Not your turn!");
  if (room.ballInHand) return notice(conn, "Place the cue ball first (ball in hand).");

  const angle = Number(msg.angle);
  const power = clamp(Number(msg.power ?? 0.5), 0.03, 1);
  if (!Number.isFinite(angle)) return notice(conn, "Bad shot angle.");

  const cue = room.balls.find((b) => b.id === 0);
  if (!cue.active) return notice(conn, "Cue ball is off the table.");

  // Spin is never chosen by the player: the server picks the strike point
  // whose rollout leaves the cue ball best placed for the next shot.
  const speed = shotSpeedForPower(power);
  const auto = chooseAutoSpin(room.balls, angle, power, legalTargetIds(room, conn.slot));
  const strike = strikeCueBall(cue, angle, speed, auto.spinX, auto.spinY);

  room._remainingBefore = [remainingFor(room, 0) ?? 99, remainingFor(room, 1) ?? 99];
  room.shot = {
    slot: conn.slot,
    isBreak: room.shotCount === 0,
    openBefore: room.openTable,
    groupsBefore: [...room.groups],
    remainingBefore: room._remainingBefore[conn.slot],
    firstHitId: null,
    pocketed: [],
    cuePocketed: false,
    railAfterHit: false,
    miscue: strike.miscue,
    pairMade: false,
    annihilated: false,
    annihilationBonus: 0,
  };
  room.phase = "rolling";
  room.lastResult = strike.miscue ? `${conn.name} miscues it! 😵` : `${conn.name} takes the shot…`;
  const fx = [{ type: "shoot", strength: Math.round(power * 100) }];
  if (strike.miscue) fx.push({ type: "miscue" });
  sendState(room, fx);
}

function handlePlaceCue(conn, msg) {
  const room = conn.room;
  if (!room || conn.role !== "player") return;
  if (room.phase !== "aiming" || !room.ballInHand || conn.slot !== room.turnSlot) {
    return notice(conn, "You can't place the cue ball right now.");
  }
  const x = Number(msg.x);
  const y = Number(msg.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (!canPlaceCue(room.balls, x, y)) {
    return notice(conn, "Can't place there — inside a ball, pocket, or off the cloth!");
  }
  const cue = room.balls.find((b) => b.id === 0);
  cue.x = x; cue.y = y; cue.vx = 0; cue.vy = 0; cue.active = true;
  room.ballInHand = false;
  room.lastResult = `${conn.name} placed the cue ball — aim away! ☆`;
  sendState(room, [{ type: "place" }]);
}

function handleRestart(conn) {
  const room = conn.room;
  if (!room) return;
  if (conn.role !== "player") return notice(conn, "Only players can restart the game.");
  // Alternate the break on every fresh rack.
  room.breakerSlot = 1 - room.breakerSlot;
  newGame(room);
  room.lastResult = `New rack! ${playerName(room, room.breakerSlot)} breaks ☆`;
  sendState(room, [{ type: "rack" }]);
}

const MIME = {
  "/": "text/html; charset=utf-8",
  "/index.html": "text/html; charset=utf-8",
  "/style.css": "text/css; charset=utf-8",
  "/client.js": "text/javascript; charset=utf-8",
  "/physics.js": "text/javascript; charset=utf-8",
};

function roomList() {
  return [...rooms.values()].map((r) => ({
    code: r.code,
    phase: r.phase,
    players: r.slots.filter(Boolean).map((c) => c.name),
    spectatorCount: r.spectators.size,
    openSeats: r.slots.filter(Boolean).length < 2,
    style: r.style,
    createdAt: r.createdAt,
  }));
}

const server = Bun.serve({
  port: PORT,
  fetch(req, wsServer) {
    const url = new URL(req.url);

    if (url.pathname === "/api/rooms") {
      return Response.json({ rooms: roomList() });
    }
    if (url.pathname === "/ws") {
      const ok = wsServer.upgrade(req, {
        data: {
          conn: {
            id: crypto.randomUUID(),
            ws: null,
            name: "Guest",
            room: null,
            roomCode: null,
            role: null,
            slot: null,
          },
        },
      });
      if (!ok) return new Response("WebSocket upgrade failed", { status: 400 });
      return undefined;
    }

    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = MIME[path]
      ? path === "/physics.js"
        ? Bun.file(`${root}/game/physics.js`)
        : Bun.file(`${root}/public${path}`)
      : null;
    if (!file) return new Response("Not found", { status: 404 });
    return new Response(file, { headers: { "content-type": MIME[path] } });
  },
  websocket: {
    open(ws) {
      ws.data.conn.ws = ws;
    },
    message(ws, raw) {
      const conn = ws.data.conn;
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }

      switch (msg.type) {
        case "create": {
          if (conn.room) leaveRoom(conn);
          conn.name = cleanName(msg.name);
          const room = makeRoom(conn, msg.style);
          joinRoom(conn, room, "player");
          break;
        }
        case "join": {
          if (conn.room) leaveRoom(conn);
          conn.name = cleanName(msg.name);
          const code = String(msg.code ?? "").trim().toUpperCase();
          const room = rooms.get(code);
          if (!room) return notice(conn, `No room with code ${code || "?"} — check and try again!`);
          const wantSpectate = msg.mode === "spectate";
          const seatFree = room.slots.some((s) => !s);
          const role = wantSpectate || !seatFree ? "spectator" : "player";
          joinRoom(conn, room, role);
          if (role === "spectator" && !wantSpectate) {
            notice(conn, "Room is full — you're spectating! ☆");
          }
          break;
        }
        case "shoot":
          handleShoot(conn, msg);
          break;
        case "placeCue":
          handlePlaceCue(conn, msg);
          break;
        case "aim": {
          // Live aim broadcast so opponents & spectators see the cue moving.
          const room = conn.room;
          if (!room || conn.role !== "player") break;
          if (room.phase !== "aiming" || conn.slot !== room.turnSlot) break;
          const angle = Number(msg.angle);
          if (!Number.isFinite(angle)) break;
          broadcast(room, {
            type: "aim",
            slot: conn.slot,
            angle,
            power: clamp(Number(msg.power ?? 0), 0, 1),
            // Shooter's predicted auto-spin (advisory, for spectator guides;
            // the authoritative choice is recomputed at shoot time).
            spinX: clamp(Number(msg.spinX ?? 0), -1, 1),
            spinY: clamp(Number(msg.spinY ?? 0), -1, 1),
          });
          break;
        }
        case "restart":
          handleRestart(conn);
          break;
        case "setStyle": {
          const room = conn.room;
          if (!room) break;
          if (conn.role !== "player") {
            notice(conn, "Only players can change the table style.");
            break;
          }
          const style = String(msg.style ?? "");
          if (!STYLE_IDS.has(style)) break;
          room.style = style;
          sendState(room);
          break;
        }
        case "emote": {
          const room = conn.room;
          if (!room) break;
          const emote = String(msg.emote ?? "");
          if (!EMOTES.has(emote)) break;
          broadcast(room, { type: "emote", name: conn.name, slot: conn.slot, role: conn.role, emote });
          break;
        }
        case "chat": {
          const room = conn.room;
          if (!room) break;
          const text = String(msg.text ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
          if (!text) break;
          broadcast(room, { type: "chat", name: conn.name, text, slot: conn.slot, role: conn.role });
          break;
        }
        case "leave":
          leaveRoom(conn);
          send(conn, { type: "left" });
          break;
        case "ping":
          send(conn, { type: "pong" });
          break;
      }
    },
    close(ws) {
      leaveRoom(ws.data.conn);
    },
  },
});

setInterval(() => {
  for (const room of rooms.values()) {
    if (room.phase === "rolling") stepRoom(room);
  }
}, TICK_MS);

console.log(`☆ Pocket Sparkle Pool at http://localhost:${server.port} ☆`);
