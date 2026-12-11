import {
  TABLE, BALL_R, POCKETS, BALL_COLORS, ballGroup,
  canPlaceCue, HEAD_SPOT, makeBall, stepBalls, strikeCueBall, shotSpeedForPower, allStopped,
} from "/physics.js";

const $ = (id) => document.getElementById(id);
const canvas = $("table");
const ctx = canvas.getContext("2d");
const DPR = 2; // canvas backing store is 2000x1080 for 1000x540 logical units
ctx.scale(DPR, DPR);

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// ---------- connection ----------
let ws = null;
let wsOpen = false;
let connId = null;
let myRole = null; // 'player' | 'spectator'
let mySlot = null;
let roomState = null;
let roomCode = null;

const connStatus = $("connStatus");
function setConnStatus(text, cls) {
  connStatus.textContent = text;
  connStatus.className = "pill" + (cls ? " " + cls : "");
}

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.addEventListener("open", () => {
    wsOpen = true;
    setConnStatus("connected ☆", "ok");
    loadRooms();
  });
  ws.addEventListener("close", () => {
    wsOpen = false;
    setConnStatus("disconnected — retrying", "bad");
    setTimeout(connect, 2000);
    if (roomState) { /* keep last table on screen while reconnecting */ }
  });
  ws.addEventListener("message", (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handleMessage(msg);
  });
}

function send(obj) {
  if (wsOpen && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  else toast("Not connected yet — hang on a sec!");
}

let pingAt = 0;
setInterval(() => {
  if (!wsOpen) return;
  pingAt = performance.now();
  send({ type: "ping" });
}, 5000);

// ---------- toasts & chat ----------
function toast(text) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = text;
  $("toasts").appendChild(el);
  setTimeout(() => { el.style.opacity = "0"; el.style.transition = "opacity .3s"; }, 2600);
  setTimeout(() => el.remove(), 2950);
}

function chatLine(name, text, { system = false, slot = null, role = null } = {}) {
  const log = $("chatLog");
  const div = document.createElement("div");
  div.className = "chat-msg" + (system ? " system" : "");
  if (system) {
    div.textContent = text;
  } else {
    const who = document.createElement("span");
    who.className = "who";
    who.style.color = role === "spectator" ? "#7a7396" : slot === 0 ? "#e63e73" : "#3f7de0";
    who.textContent = (role === "spectator" ? "👀 " : "") + name + ": ";
    div.appendChild(who);
    div.appendChild(document.createTextNode(text));
  }
  log.appendChild(div);
  while (log.children.length > 120) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

// ---------- sound (tiny synth, no assets) ----------
let audioCtx = null;
function ensureAudio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
  }
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
}
document.addEventListener("pointerdown", ensureAudio, { passive: true });

function blip(freqA, freqB, dur, gain, type = "sine", when = 0) {
  if (!audioCtx) return;
  const t = audioCtx.currentTime + when;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freqA, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqB), t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(audioCtx.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

function playFx(fxList) {
  for (const fx of fxList) {
    if (fx.type === "shoot") {
      blip(320, 70, 0.09, 0.25, "triangle");
      blip(2400, 900, 0.03, 0.12, "square");
    } else if (fx.type === "ballhit") {
      const s = clamp(fx.strength / 900, 0.1, 1);
      blip(1900 + s * 900, 700, 0.035, 0.05 + s * 0.22, "square");
    } else if (fx.type === "rail") {
      blip(210, 90, 0.07, clamp(fx.strength / 2500, 0.03, 0.15), "triangle");
    } else if (fx.type === "pocket") {
      blip(520, 130, 0.18, 0.22, "sine");
      blip(1318, 1568, 0.12, 0.07, "sine", 0.09);
    } else if (fx.type === "place") {
      blip(880, 660, 0.06, 0.12, "sine");
    } else if (fx.type === "miscue") {
      blip(170, 55, 0.14, 0.22, "square");
      blip(900, 300, 0.05, 0.1, "square", 0.02);
    } else if (fx.type === "rack") {
      for (let i = 0; i < 5; i++) blip(1500 + i * 150, 600, 0.04, 0.12, "square", i * 0.05);
    }
  }
}

// ---------- snapshots / interpolation ----------
const snapshots = []; // {t, balls: Map(id -> {x,y,vx,vy,active})}
function pushSnapshot(state) {
  const map = new Map(state.balls.map((b) => [b.id, { x: b.x, y: b.y, vx: b.vx, vy: b.vy, active: b.active }]));
  snapshots.push({ t: performance.now(), balls: map });
  while (snapshots.length > 14) snapshots.shift();
}

function displayBalls() {
  if (!roomState) return [];
  if (snapshots.length === 0) return roomState.balls;
  const now = performance.now() - 18; // render slightly in the past: smooth interpolation
  let prev = snapshots[0];
  let next = snapshots[snapshots.length - 1];
  for (let i = 0; i < snapshots.length - 1; i++) {
    if (snapshots[i].t <= now && snapshots[i + 1].t >= now) {
      prev = snapshots[i];
      next = snapshots[i + 1];
      break;
    }
  }
  const out = [];
  for (const id of next.balls.keys()) {
    const nb = next.balls.get(id);
    const pb = prev.balls.get(id);
    if (!nb.active || !pb || !pb.active || prev === next) {
      out.push({ id, x: nb.x, y: nb.y, active: nb.active });
    } else {
      const span = next.t - prev.t;
      const a = span > 0 ? clamp((now - prev.t) / span, 0, 1) : 1;
      out.push({ id, x: pb.x + (nb.x - pb.x) * a, y: pb.y + (nb.y - pb.y) * a, active: true });
    }
  }
  return out;
}

// ---------- aiming ----------
let aimAngle = 0;
let mouse = { x: HEAD_SPOT.x + 200, y: HEAD_SPOT.y, inside: false };
let charging = false;
let chargeStart = 0;
let chargePower = 0;
let lastAimSent = 0;
let lastAimAngleSent = null;
let remoteAim = null; // {slot, angle, power, at}
const spin = { x: 0, y: 0 };

function isMyTurnAiming() {
  return roomState && myRole === "player" && roomState.phase === "aiming" && roomState.turnSlot === mySlot;
}
function cueBallFrom(list) {
  return list.find((b) => b.id === 0);
}

// While aiming every ball is stationary, so aim from the authoritative
// server positions — never from interpolated render positions.
function currentCue() {
  if (!roomState) return null;
  return cueBallFrom(roomState.phase === "aiming" ? roomState.balls : displayBalls());
}

const CHARGE_MS = 1500; // time to reach full power while holding
const AIM_DEADZONE = 20; // ignore pointer wobble within this range of the cue ball

function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function aimFromPointer(cue, pos) {
  if (Math.hypot(pos.x - cue.x, pos.y - cue.y) < AIM_DEADZONE) return null;
  return Math.atan2(pos.y - cue.y, pos.x - cue.x);
}

function updateCharge() {
  chargePower = clamp((performance.now() - chargeStart) / CHARGE_MS, 0, 1);
  $("powerSlider").value = Math.round(chargePower * 100);
}

function sendAim(force = false) {
  if (!isMyTurnAiming() || roomState.ballInHand) return;
  const now = performance.now();
  const power = charging ? chargePower : origPower();
  if (!force && now - lastAimSent < 45) return;
  if (!force && lastAimAngleSent !== null && Math.abs(aimAngle - lastAimAngleSent) < 0.002 && !charging) return;
  lastAimSent = now;
  lastAimAngleSent = aimAngle;
  send({ type: "aim", angle: aimAngle, power });
}

function origPower() {
  return Number($("powerSlider").value) / 100;
}

function doShoot(power) {
  const p = clamp(power, 0.03, 1);
  send({ type: "shoot", angle: aimAngle, power: p, spinX: spin.x, spinY: spin.y });
  chargePower = 0;
}

function canvasPos(ev) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((ev.clientX - rect.left) / rect.width) * TABLE.width,
    y: ((ev.clientY - rect.top) / rect.height) * TABLE.height,
  };
}

canvas.addEventListener("pointermove", (ev) => {
  const pos = canvasPos(ev);
  mouse = { ...pos, inside: true };
  if (!roomState || !isMyTurnAiming() || roomState.ballInHand) return;

  if (charging) {
    // While holding to charge, sideways drag rotates the aim precisely in
    // proportion to pixels moved (Shift = extra fine). The cursor's absolute
    // position no longer fights the aim, so the cue stays exactly placed.
    const sens = ev.shiftKey ? 0.00012 : 0.00085;
    aimAngle += (ev.movementX || 0) * sens;
    updateCharge();
    sendAim();
    return;
  }

  // Free move: aim follows the pointer direction, smoothed and with a
  // deadzone around the cue ball so tiny wobbles don't swing the cue.
  const cue = currentCue();
  if (!cue?.active) return;
  const raw = aimFromPointer(cue, pos);
  if (raw !== null) {
    aimAngle = lerpAngle(aimAngle, raw, ev.shiftKey ? 0.08 : 0.45);
    sendAim();
  }
});

// Mouse wheel: precise aim trim (Shift = extra fine).
canvas.addEventListener("wheel", (ev) => {
  if (!isMyTurnAiming() || roomState.ballInHand) return;
  ev.preventDefault();
  aimAngle += Math.sign(ev.deltaY) * (ev.shiftKey ? 0.00012 : 0.0008);
  sendAim();
}, { passive: false });
canvas.addEventListener("pointerleave", () => { mouse.inside = false; });

canvas.addEventListener("pointerdown", (ev) => {
  ensureAudio();
  const pos = canvasPos(ev);
  mouse = { ...pos, inside: true };
  if (!roomState) return;

  if (isMyTurnAiming() && roomState.ballInHand) {
    const balls = roomState.balls;
    if (canPlaceCue(balls, pos.x, pos.y)) {
      send({ type: "placeCue", x: pos.x, y: pos.y });
    } else {
      toast("Can't place there — pick a clear spot on the cloth!");
    }
    return;
  }

  const cue = currentCue();
  if (cue && isMyTurnAiming() && !roomState.ballInHand) {
    const raw = aimFromPointer(cue, pos);
    if (raw !== null) aimAngle = raw;
    if (raw !== null && ev.pointerType !== "touch") {
      charging = true;
      chargeStart = performance.now();
      chargePower = 0;
      try { canvas.setPointerCapture(ev.pointerId); } catch { /* synthetic pointers */ }
      sendAim(true);
    }
  }
});

canvas.addEventListener("pointerup", (ev) => {
  if (charging) {
    charging = false;
    const elapsed = performance.now() - chargeStart;
    chargePower = clamp(elapsed / CHARGE_MS, 0, 1);
    if (chargePower >= 0.04) {
      doShoot(chargePower);
    }
    chargePower = 0;
  }
});
canvas.addEventListener("pointercancel", () => { charging = false; chargePower = 0; });

$("shootBtn").addEventListener("click", () => {
  ensureAudio();
  if (isMyTurnAiming() && !roomState.ballInHand) doShoot(origPower());
});

$("powerSlider").addEventListener("input", () => {
  sendAim();
});

function nudgeAim(delta) {
  aimAngle += delta;
  sendAim();
}

// Hold-to-trim buttons: a slow, repeatable rotation for pixel-perfect aim.
function bindHold(id, delta) {
  const el = $(id);
  let timer = null;
  const start = (ev) => {
    ev.preventDefault();
    nudgeAim(delta);
    clearInterval(timer);
    timer = setInterval(() => nudgeAim(delta), 30);
  };
  const stop = () => { clearInterval(timer); timer = null; };
  el.addEventListener("pointerdown", start);
  for (const type of ["pointerup", "pointerleave", "pointercancel"]) el.addEventListener(type, stop);
}
bindHold("aimLeft", -0.0009);
bindHold("aimRight", 0.0009);

document.addEventListener("keydown", (ev) => {
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" && document.activeElement.id !== "powerSlider") return;
  if (!roomState) return;
  if (ev.code === "ArrowLeft") { nudgeAim(ev.shiftKey ? -0.00012 : -0.0007); ev.preventDefault(); }
  else if (ev.code === "ArrowRight") { nudgeAim(ev.shiftKey ? 0.00012 : 0.0007); ev.preventDefault(); }
  else if (ev.code === "ArrowUp") { $("powerSlider").value = clamp(origPower() * 100 + 4, 3, 100); ev.preventDefault(); }
  else if (ev.code === "ArrowDown") { $("powerSlider").value = clamp(origPower() * 100 - 4, 3, 100); ev.preventDefault(); }
  else if (ev.code === "Space" && !ev.repeat && isMyTurnAiming() && !roomState.ballInHand) {
    charging = true;
    chargeStart = performance.now();
    chargePower = 0;
    ev.preventDefault();
  }
});
document.addEventListener("keyup", (ev) => {
  if (ev.code === "Space" && charging) {
    charging = false;
    chargePower = clamp((performance.now() - chargeStart) / CHARGE_MS, 0, 1);
    if (chargePower >= 0.04 && isMyTurnAiming()) doShoot(chargePower);
    chargePower = 0;
  }
});
// While holding Space/mouse to charge, keep the power moving.
setInterval(() => {
  if (!charging) return;
  updateCharge();
  sendAim();
}, 50);

// ---------- spin pad ----------
const spinPad = $("spinPad");
const spinDot = $("spinDot");
function setSpinFromEvent(ev) {
  const rect = spinPad.getBoundingClientRect();
  let dx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  let dy = ((ev.clientY - rect.top) / rect.height) * 2 - 1;
  const len = Math.hypot(dx, dy);
  if (len > 1) { dx /= len; dy /= len; }
  spin.x = Math.round(dx * 100) / 100;
  spin.y = Math.round(-dy * 100) / 100; // up on the pad = follow (top spin)
  spinDot.style.left = `${50 + spin.x * 38}%`;
  spinDot.style.top = `${50 - spin.y * 38}%`;
  // Near the rim the strike is strained: pace leaks and the ball squirts.
  spinPad.classList.toggle("danger", Math.hypot(spin.x, spin.y) > 0.95);
}
let spinDragging = false;
spinPad.addEventListener("pointerdown", (ev) => { spinDragging = true; try { spinPad.setPointerCapture(ev.pointerId); } catch { /* synthetic pointers */ } setSpinFromEvent(ev); });
spinPad.addEventListener("pointermove", (ev) => { if (spinDragging) setSpinFromEvent(ev); });
spinPad.addEventListener("pointerup", () => { spinDragging = false; });
spinPad.addEventListener("dblclick", () => {
  spin.x = 0; spin.y = 0;
  spinDot.style.left = "50%"; spinDot.style.top = "50%";
  spinPad.classList.remove("danger");
});

// ---------- lobby ----------
function savedName() {
  return ($("nameInput").value || localStorage.getItem("sparkleName") || "").trim();
}
function storeName() {
  const n = savedName();
  if (n) localStorage.setItem("sparkleName", n);
  return n || "Guest";
}
$("nameInput").value = localStorage.getItem("sparkleName") || "";

$("createBtn").addEventListener("click", () => {
  ensureAudio();
  send({ type: "create", name: storeName() });
});
function joinWith(code, mode) {
  ensureAudio();
  const c = (code || $("codeInput").value || "").trim().toUpperCase();
  if (!c) return toast("Enter a room code first!");
  send({ type: "join", code: c, name: storeName(), mode });
}
$("joinBtn").addEventListener("click", () => joinWith(null, "player"));
$("spectateBtn").addEventListener("click", () => joinWith(null, "spectate"));
$("codeInput").addEventListener("keydown", (ev) => { if (ev.key === "Enter") joinWith(null, "player"); });

async function loadRooms() {
  if (!$("lobbyView").hidden === false) return;
  try {
    const res = await fetch("/api/rooms");
    const { rooms } = await res.json();
    const list = $("roomList");
    list.innerHTML = "";
    if (!rooms.length) {
      list.innerHTML = `<p class="hint">No open rooms yet — be the first to create one! ☆</p>`;
      return;
    }
    for (const r of rooms) {
      const card = document.createElement("div");
      card.className = "room-card";
      const phaseText = r.phase === "waiting" ? "waiting for player 2"
        : r.phase === "over" ? "game over"
        : r.phase === "rolling" ? "mid-shot…" : "in game";
      card.innerHTML = `
        <div>
          <div class="room-code-big">${r.code}</div>
          <div class="room-meta">${r.players.join(" vs ") || "—"} · 👀 ${r.spectatorCount} · ${phaseText}</div>
        </div>`;
      const btns = document.createElement("div");
      btns.style.display = "flex"; btns.style.gap = "8px";
      if (r.openSeats && r.phase !== "over") {
        const jb = document.createElement("button");
        jb.className = "btn btn-light btn-accent";
        jb.textContent = "Join";
        jb.addEventListener("click", () => joinWith(r.code, "player"));
        btns.appendChild(jb);
      }
      const sb = document.createElement("button");
      sb.className = "btn btn-ghost";
      sb.textContent = "Spectate";
      sb.addEventListener("click", () => joinWith(r.code, "spectate"));
      btns.appendChild(sb);
      card.appendChild(btns);
      list.appendChild(card);
    }
  } catch { /* server busy; next poll retries */ }
}
setInterval(() => { if (!$("lobbyView").hidden) loadRooms(); }, 3000);

// ---------- game HUD ----------
let lastHudKey = "";
let lastPhase = null;
function updateHud(state) {
  const key = JSON.stringify([
    state.phase, state.turnSlot, state.groups, state.pocketed, state.ballInHand,
    state.winnerSlot, state.players.map((p) => p?.name), state.spectators, state.lastResult, state.openTable,
  ]);
  if (key === lastHudKey) return;
  lastHudKey = key;

  $("roomCodeText").textContent = state.code;
  $("waitingCode").textContent = state.code;
  $("waitingOverlay").hidden = state.phase !== "waiting";
  $("roleBadge").textContent = myRole === "spectator" ? "👀 watching"
    : mySlot !== null && mySlot !== undefined ? `Player ${mySlot + 1}` : "";

  // One announcement pill: the server's narration covers results and turns;
  // ball-in-hand replaces it with the placement instruction when it's yours.
  const announce = $("announceText");
  if (state.phase === "aiming" && state.ballInHand && myRole === "player" && state.turnSlot === mySlot) {
    announce.textContent = "Ball in hand — click the table to place the cue ball ☆";
  } else if (state.lastResult) {
    announce.textContent = state.lastResult;
  } else if (state.phase === "rolling") {
    announce.textContent = "Balls rolling…";
  } else if (state.phase === "waiting") {
    announce.textContent = "Waiting for Player 2… ☆";
  } else {
    announce.textContent = "";
  }

  const canShoot = isMyTurnAiming() && !state.ballInHand;
  $("shootBtn").disabled = !canShoot;
  $("rematchBtn").disabled = myRole !== "player";

  // Two small chips floating on the table corners: who, what group, how many left.
  for (let slot = 0; slot < 2; slot++) {
    const chip = $(`chip${slot}`);
    const p = state.players[slot];
    chip.className = "chip " + (slot === 0 ? "chip-l" : "chip-r")
      + (state.phase === "aiming" && state.turnSlot === slot ? " active" : "")
      + (state.phase === "over" && state.winnerSlot === slot ? " winner" : "");
    if (!p) {
      chip.textContent = `P${slot + 1} · empty seat`;
      continue;
    }
    let group = "open table";
    if (state.phase === "over" && state.winnerSlot !== null) {
      group = state.winnerSlot === slot ? "🏆 winner" : "good game";
    } else if (state.groups[slot]) {
      group = state.remaining[slot] === 0
        ? "on the 8! ●"
        : `${state.groups[slot]}s · ${state.remaining[slot]} left`;
    }
    chip.textContent = `P${slot + 1} ${p.name}${p.connId === connId ? " (you)" : ""} · ${group}`;
  }

  const specChip = $("specChip");
  specChip.hidden = state.spectators.length === 0;
  specChip.textContent = `👀 ${state.spectators.length}`;
  specChip.title = state.spectators.join(", ");
}

// ---------- messages ----------
function handleMessage(msg) {
  switch (msg.type) {
    case "welcome": {
      connId = msg.connId;
      myRole = msg.role;
      mySlot = msg.slot;
      roomCode = msg.code;
      $("lobbyView").hidden = true;
      $("gameView").hidden = false;
      $("chatLog").innerHTML = "";
      $("chatDrawer").hidden = false; // chat is docked on the right by default
      unread = 0;
      updateChatBadge();
      syncChatLayout();
      chatLine("Sparkle", `Welcome to room ${msg.code}! ${myRole === "spectator" ? "Enjoy the show ☆" : "Good luck!"}`, { system: true });
      lastAimSent = 0;
      break;
    }
    case "state": {
      roomState = msg.state;
      pushSnapshot(msg.state);
      if (msg.fx?.length) playFx(msg.fx);
      // default aim at the nearest legal-ish target when a fresh turn begins
      if (msg.state.phase === "aiming" && lastPhase !== "aiming") {
        remoteAim = null; // stale aim from a previous turn must not linger
        const cue = cueBallFrom(msg.state.balls);
        const target = msg.state.balls.find((b) => b.active && b.id !== 0 && b.id !== 8) || msg.state.balls.find((b) => b.active && b.id === 8);
        if (cue && cue.active && target) aimAngle = Math.atan2(target.y - cue.y, target.x - cue.x);
        lastAimAngleSent = null;
      }
      if (msg.state.phase === "over" && lastPhase !== "over") {
        blip(659, 659, 0.14, 0.15, "sine", 0);
        blip(784, 784, 0.14, 0.15, "sine", 0.13);
        blip(988, 1318, 0.3, 0.18, "sine", 0.26);
      }
      lastPhase = msg.state.phase;
      updateHud(msg.state);
      break;
    }
    case "aim": {
      remoteAim = { ...msg, at: performance.now() };
      break;
    }
    case "emote": {
      showEmote(msg);
      chatLine(msg.name, msg.emote, { slot: msg.slot, role: msg.role });
      if ($("chatDrawer").hidden) { unread++; updateChatBadge(); }
      break;
    }
    case "chat": {
      chatLine(msg.name, msg.text, { system: msg.system, slot: msg.slot, role: msg.role });
      if ($("chatDrawer").hidden) { unread++; updateChatBadge(); }
      break;
    }
    case "notice":
      toast(msg.text);
      break;
    case "pong":
      if (wsOpen) setConnStatus(`connected ☆ ${Math.round(performance.now() - pingAt)}ms`, "ok");
      break;
    case "left": {
      roomState = null;
      snapshots.length = 0;
      lastHudKey = "";
      myRole = null; mySlot = null; connId = null; roomCode = null;
      $("gameView").hidden = true;
      $("lobbyView").hidden = false;
      $("chatDrawer").hidden = true;
      unread = 0;
      updateChatBadge();
      syncChatLayout();
      loadRooms();
      break;
    }
  }
}

// ---------- room buttons ----------
$("copyCodeBtn").addEventListener("click", async () => {
  if (!roomCode) return;
  try { await navigator.clipboard.writeText(roomCode); toast(`Room code ${roomCode} copied! ☆`); }
  catch { toast(`Room code: ${roomCode}`); }
});
$("leaveBtn").addEventListener("click", () => send({ type: "leave" }));
$("rematchBtn").addEventListener("click", () => send({ type: "restart" }));

// Chat is docked on the right side of the screen by default (the stage
// makes room for it); the toggle collapses it and shows an unread count.
let unread = 0;
function updateChatBadge() {
  const badge = $("chatBadge");
  badge.hidden = unread === 0;
  badge.textContent = unread;
}
function syncChatLayout() {
  document.body.classList.toggle("chat-open", !$("chatDrawer").hidden);
}
$("chatToggle").addEventListener("click", () => {
  const drawer = $("chatDrawer");
  drawer.hidden = !drawer.hidden;
  syncChatLayout();
  if (!drawer.hidden) {
    unread = 0;
    updateChatBadge();
    $("chatInput").focus();
  }
});

// ---------- emotes ----------
const EMOTES = ["❤️", "⭐", "😆", "😮", "👏", "🔥", "💯", "🎉", "😭", "💥"];
{
  const row = $("emoteRow");
  for (const emote of EMOTES) {
    const btn = document.createElement("button");
    btn.className = "emote-btn";
    btn.type = "button";
    btn.textContent = emote;
    btn.title = `Send ${emote}`;
    btn.addEventListener("click", () => {
      ensureAudio();
      send({ type: "emote", emote });
    });
    row.appendChild(btn);
  }
}

function showEmote({ name, slot, emote }) {
  const layer = $("emoteLayer");
  if (!layer) return;
  const el = document.createElement("div");
  el.className = "emote-float";
  el.textContent = emote;
  let x, y;
  if (slot === 0) { x = 11; y = 23; }
  else if (slot === 1) { x = 82; y = 23; }
  else {
    let h = 7;
    for (const ch of String(name || "?")) h = (h * 31 + ch.charCodeAt(0)) % 997;
    x = 38 + (h % 24);
    y = 9 + (h % 8);
  }
  el.style.left = `${x}%`;
  el.style.top = `${y}%`;
  layer.appendChild(el);
  setTimeout(() => el.remove(), 1950);
  blip(880, 1320, 0.12, 0.06, "sine");
}
function sendChat() {
  const text = $("chatInput").value.trim();
  if (!text) return;
  send({ type: "chat", text });
  $("chatInput").value = "";
}
$("chatBtn").addEventListener("click", sendChat);
$("chatInput").addEventListener("keydown", (ev) => { if (ev.key === "Enter") sendChat(); });

// ---------- table drawing ----------
const SPARKLES = Array.from({ length: 46 }, (_, i) => {
  const x = TABLE.left + 30 + ((i * 137) % (TABLE.right - TABLE.left - 60));
  const y = TABLE.top + 24 + ((i * 89) % (TABLE.bottom - TABLE.top - 48));
  return { x, y, s: 2.5 + (i % 4), o: 0.10 + (i % 5) * 0.03 };
});

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawSparkle(x, y, s, alpha, color = "#ffffff") {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - s * 2.2);
  ctx.quadraticCurveTo(x, y, x + s * 2.2, y);
  ctx.quadraticCurveTo(x, y, x, y + s * 2.2);
  ctx.quadraticCurveTo(x, y, x - s * 2.2, y);
  ctx.quadraticCurveTo(x, y, x, y - s * 2.2);
  ctx.fill();
  ctx.restore();
}

function drawTable() {
  ctx.clearRect(0, 0, TABLE.width, TABLE.height);

  // Outer pink/purple rail frame
  const frameGrad = ctx.createLinearGradient(0, 0, TABLE.width, TABLE.height);
  frameGrad.addColorStop(0, "#ff8fb5");
  frameGrad.addColorStop(0.5, "#ff5d8f");
  frameGrad.addColorStop(1, "#8f7bff");
  roundRect(2, 2, TABLE.width - 4, TABLE.height - 4, 30);
  ctx.fillStyle = frameGrad;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#2b2440";
  ctx.stroke();

  // Cushion band
  roundRect(TABLE.left - 26, TABLE.top - 26, (TABLE.right - TABLE.left) + 52, (TABLE.bottom - TABLE.top) + 52, 22);
  const cushionGrad = ctx.createLinearGradient(0, TABLE.top - 26, 0, TABLE.bottom + 26);
  cushionGrad.addColorStop(0, "#ff7ba9");
  cushionGrad.addColorStop(1, "#e63e73");
  ctx.fillStyle = cushionGrad;
  ctx.fill();
  ctx.strokeStyle = "rgba(43,36,64,.85)";
  ctx.lineWidth = 3;
  ctx.stroke();

  // Diamond sights on the rails
  ctx.fillStyle = "#fff9f0";
  const railDiamonds = [];
  for (let i = 1; i <= 3; i++) {
    railDiamonds.push({ x: TABLE.left + i * (TABLE.right - TABLE.left) / 4, y: TABLE.top - 14 });
    railDiamonds.push({ x: TABLE.left + i * (TABLE.right - TABLE.left) / 4, y: TABLE.bottom + 14 });
  }
  for (let i = 1; i <= 2; i++) {
    railDiamonds.push({ x: TABLE.left - 14, y: TABLE.top + i * (TABLE.bottom - TABLE.top) / 3 });
    railDiamonds.push({ x: TABLE.right + 14, y: TABLE.top + i * (TABLE.bottom - TABLE.top) / 3 });
  }
  for (const d of railDiamonds) {
    ctx.save();
    ctx.translate(d.x, d.y);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-4, -4, 8, 8);
    ctx.strokeStyle = "#2b2440";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-4, -4, 8, 8);
    ctx.restore();
  }

  // Cloth
  const clothGrad = ctx.createRadialGradient(
    (TABLE.left + TABLE.right) / 2, (TABLE.top + TABLE.bottom) / 2, 60,
    (TABLE.left + TABLE.right) / 2, (TABLE.top + TABLE.bottom) / 2, 620,
  );
  clothGrad.addColorStop(0, "#3fd8c2");
  clothGrad.addColorStop(1, "#159a92");
  ctx.fillStyle = clothGrad;
  ctx.fillRect(TABLE.left, TABLE.top, TABLE.right - TABLE.left, TABLE.bottom - TABLE.top);
  ctx.strokeStyle = "rgba(43,36,64,.9)";
  ctx.lineWidth = 3;
  ctx.strokeRect(TABLE.left, TABLE.top, TABLE.right - TABLE.left, TABLE.bottom - TABLE.top);

  // Cloth sparkle pattern
  ctx.save();
  ctx.beginPath();
  ctx.rect(TABLE.left, TABLE.top, TABLE.right - TABLE.left, TABLE.bottom - TABLE.top);
  ctx.clip();
  for (const s of SPARKLES) drawSparkle(s.x, s.y, s.s, s.o);
  // Baulk line + spots
  ctx.strokeStyle = "rgba(255,255,255,.4)";
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 7]);
  ctx.beginPath();
  ctx.moveTo(HEAD_SPOT.x, TABLE.top);
  ctx.lineTo(HEAD_SPOT.x, TABLE.bottom);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "rgba(255,255,255,.55)";
  for (const p of [HEAD_SPOT, { x: TABLE.left + (TABLE.right - TABLE.left) * 0.72, y: HEAD_SPOT.y }]) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Pockets
  for (const p of POCKETS) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r + 3, 0, Math.PI * 2);
    ctx.fillStyle = "#ffd23f";
    ctx.fill();
    ctx.strokeStyle = "#2b2440";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    const pg = ctx.createRadialGradient(p.x - 4, p.y - 4, 2, p.x, p.y, p.r);
    pg.addColorStop(0, "#4a4460");
    pg.addColorStop(1, "#0c0a14");
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fillStyle = pg;
    ctx.fill();
  }
}

function drawBall(b) {
  const { x, y } = b;
  const r = BALL_R;
  const color = BALL_COLORS[b.id];

  // Shadow
  ctx.beginPath();
  ctx.ellipse(x + 3, y + r * 0.75, r * 0.95, r * 0.42, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(10,40,38,.35)";
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.clip();

  if (b.id === 0) {
    const g = ctx.createRadialGradient(x - r * 0.4, y - r * 0.45, 1, x, y, r * 1.25);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(1, "#d9d4e8");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    // cute pink melee dots on the cue ball
    ctx.fillStyle = "#ff5d8f";
    for (const [dx, dy] of [[-4, 3], [4, 5], [1, -5]]) {
      ctx.beginPath();
      ctx.arc(x + dx, y + dy, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (b.id > 8) {
    // striped
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    const g = ctx.createLinearGradient(x, y - r, x, y + r);
    g.addColorStop(0, color);
    g.addColorStop(1, color);
    ctx.fillStyle = color;
    ctx.fillRect(x - r, y - r * 0.58, r * 2, r * 1.16);
  } else {
    const g = ctx.createRadialGradient(x - r * 0.4, y - r * 0.45, 1, x, y, r * 1.3);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.25, color);
    g.addColorStop(1, color);
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  if (b.id !== 0) {
    ctx.beginPath();
    ctx.arc(x, y, r * 0.56, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.fillStyle = "#2b2440";
    ctx.font = `800 ${r * 0.72}px "Baloo 2", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(b.id), x, y + 0.5);
    if (b.id === 8) {
      // tiny sparkle on the 8-ball's shoulder
      drawSparkle(x + r * 0.55, y - r * 0.6, 2.4, 0.9, "#ffd23f");
    }
  }
  ctx.restore();

  // Outline + gloss
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(43,36,64,.75)";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(x - r * 0.38, y - r * 0.48, r * 0.26, r * 0.15, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,.65)";
  ctx.fill();
}

/**
 * Shot prediction by rollout: clone the table, strike the cue ball with the
 * exact server strike calculation, and step the real physics forward.
 * Because it uses the same simulation as the server, the guide accounts for
 * sliding/grip, draw & follow after contact, cushion rebounds on the way,
 * miscue squirt at extreme strike points — everything. Results are cached
 * per (positions, angle, power, spin) so a steady aim costs nothing.
 */
const ROLLOUT_DT = 1 / 120;
const ROLLOUT_MAX_STEPS = 220; // ~1.8 s of simulation
const ROLLOUT_POST_STEPS = 70; // ~0.6 s of cue-ball path after first contact
let rolloutCache = { key: null, result: null };

function predictShot(angle, power, spinX, spinY, balls) {
  const key = [
    angle.toFixed(4), power.toFixed(3), spinX, spinY,
    balls.filter((b) => b.active).map((b) => `${b.id}:${b.x.toFixed(0)},${b.y.toFixed(0)}`).join(";"),
  ].join("|");
  if (rolloutCache.key === key) return rolloutCache.result;

  const sim = balls.filter((b) => b.active).map((b) => makeBall(b.id, b.x, b.y));
  const simCue = sim.find((b) => b.id === 0);
  if (!simCue) return { prePath: [], postPath: null, firstHit: null };
  strikeCueBall(simCue, angle, shotSpeedForPower(power), spinX, spinY);

  const prePath = [{ x: simCue.x, y: simCue.y }];
  let postPath = null;
  let firstHit = null;
  let hitStep = -1;

  for (let step = 0; step < ROLLOUT_MAX_STEPS; step++) {
    const events = [];
    stepBalls(sim, ROLLOUT_DT, events);

    if (!firstHit) {
      const hitEvent = events.find((e) => e.type === "ballhit" && (e.a === 0 || e.b === 0));
      if (hitEvent) {
        const oid = hitEvent.a === 0 ? hitEvent.b : hitEvent.a;
        const ob = sim.find((b) => b.id === oid);
        const osp = Math.hypot(ob.vx, ob.vy);
        firstHit = {
          id: oid,
          ghost: { x: simCue.x, y: simCue.y },
          objDir: osp > 0 ? { x: ob.vx / osp, y: ob.vy / osp } : { x: Math.cos(angle), y: Math.sin(angle) },
          objSpeed: osp,
        };
        hitStep = step;
        postPath = [{ x: simCue.x, y: simCue.y }];
        prePath.push({ x: simCue.x, y: simCue.y });
      }
    }

    (firstHit ? postPath : prePath).push({ x: simCue.x, y: simCue.y });

    if (!simCue.active) break; // cue ball pocketed
    if (firstHit) {
      const secondContact = step > hitStep
        && events.some((e) => e.type === "ballhit" && (e.a === 0 || e.b === 0));
      if (secondContact) break;
      if (events.some((e) => e.type === "rail" && e.id === 0)) break;
      if (step - hitStep > ROLLOUT_POST_STEPS) break;
    }
    if (allStopped(sim)) break;
  }

  const result = { prePath, postPath, firstHit };
  rolloutCache = { key, result };
  return result;
}

function strokePath(path, color, width, dash) {
  if (!path || path.length < 2) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.lineJoin = "round";
  ctx.beginPath();
  path.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.stroke();
  ctx.restore();
}

/** Draw the rollout prediction: cue path, ghost ball, object-ball line,
 *  and the cue ball's true follow-through curve after contact. */
function aimGuide(cue, angle, balls, power, spinX, spinY) {
  const r = predictShot(angle, power, spinX, spinY, balls);
  strokePath(r.prePath, "rgba(255,255,255,.92)", 2.5, [9, 7]);

  if (r.firstHit) {
    const { ghost, objDir, objSpeed, id } = r.firstHit;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ghost.x, ghost.y, BALL_R, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255,255,255,.95)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,.18)";
    ctx.fill();
    ctx.restore();

    const ob = balls.find((b) => b.id === id);
    if (ob) {
      const len = clamp(objSpeed * 0.09, 24, 85);
      ctx.save();
      ctx.strokeStyle = "#ffd23f";
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(ob.x + objDir.x * (BALL_R + 2), ob.y + objDir.y * (BALL_R + 2));
      ctx.lineTo(ob.x + objDir.x * (BALL_R + len), ob.y + objDir.y * (BALL_R + len));
      ctx.stroke();
      ctx.restore();
    }

    // Post-contact cue path: bends back on draw, chases on follow.
    strokePath(r.postPath, "#ff8fb5", 3, [6, 5]);
  }
}

function drawCue(cue, angle, power, sideOffset = 0) {
  const pullback = 12 + power * 48; // steady: the tip sits exactly on the aim line
  const tipDist = BALL_R + 6 + pullback;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const px = -dy; // shooter's right-hand perpendicular
  const py = dx;
  // The stick line shifts sideways by the strike-point offset, so side
  // english visibly aims off-centre (vertical offset is out-of-plane).
  const ox = cue.x + px * sideOffset;
  const oy = cue.y + py * sideOffset;
  const tip = { x: ox - dx * tipDist, y: oy - dy * tipDist };
  const butt = { x: ox - dx * (tipDist + 300), y: oy - dy * (tipDist + 300) };

  const seg = (from, to, wA, wB, color) => {
    ctx.beginPath();
    ctx.moveTo(from.x + px * wA, from.y + py * wA);
    ctx.lineTo(to.x + px * wB, to.y + py * wB);
    ctx.lineTo(to.x - px * wB, to.y - py * wB);
    ctx.lineTo(from.x - px * wA, from.y - py * wA);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

  ctx.save();
  ctx.shadowColor = "rgba(10,20,20,.35)";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 3;
  ctx.shadowOffsetY = 5;
  const tipEnd = lerp(tip, butt, 0.025);
  const ferruleEnd = lerp(tip, butt, 0.07);
  const wrapStart = lerp(tip, butt, 0.68);
  seg(tip, tipEnd, 2.2, 2.6, "#5ec8e6");          // blue tip
  seg(tipEnd, ferruleEnd, 2.6, 3.0, "#ffffff");    // ferrule
  seg(ferruleEnd, wrapStart, 3.0, 5.2, "#f4c99b"); // shaft
  seg(wrapStart, butt, 5.2, 7.2, "#8f7bff");       // wrap
  const capStart = lerp(tip, butt, 0.96);
  seg(capStart, butt, 6.8, 7.2, "#2b2440");        // butt cap
  ctx.restore();
}

function legalTargets(state, balls) {
  const slot = state.turnSlot;
  const group = state.groups[slot];
  if (!group) {
    return balls.filter((b) => b.active && b.id !== 0 && (b.id !== 8 || state.shotCount === 0));
  }
  if (state.remaining[slot] === 0) return balls.filter((b) => b.active && b.id === 8);
  return balls.filter((b) => b.active && ballGroup(b.id) === group);
}

function draw() {
  requestAnimationFrame(draw);
  if (!roomState) {
    ctx.clearRect(0, 0, TABLE.width, TABLE.height);
    return;
  }
  const state = roomState;
  // While aiming, render authoritative positions so the cue, guide and ghost
  // ball line up pixel-perfectly with where the shot will actually go.
  const balls = state.phase === "aiming" ? roomState.balls : displayBalls();

  drawTable();

  // Legal-target rings for whoever is shooting
  if (state.phase === "aiming") {
    ctx.save();
    ctx.strokeStyle = "rgba(255, 210, 63, .95)";
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    for (const b of legalTargets(state, balls)) {
      ctx.beginPath();
      ctx.arc(b.x, b.y, BALL_R + 4.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  const cue = cueBallFrom(balls);
  const myAim = isMyTurnAiming() && !state.ballInHand && cue?.active;
  const remote = remoteAim
    && state.phase === "aiming" && cue?.active
    && (myRole === "spectator" || remoteAim.slot !== mySlot)
    && remoteAim.slot === state.turnSlot;

  const showAngle = myAim ? aimAngle : remote ? remoteAim.angle : null;
  const showPower = myAim ? (charging ? chargePower : origPower()) : remote ? remoteAim.power : 0;

  if (showAngle !== null && cue) {
    // Our own spin prediction; opponents' spin isn't broadcast, so show the
    // stun path for remote aim.
    aimGuide(cue, showAngle, balls, showPower, myAim ? spin.x : 0, myAim ? spin.y : 0);
  }

  for (const b of balls) {
    if (b.active) drawBall(b);
  }

  // Ball-in-hand placement ghost
  if (isMyTurnAiming() && state.ballInHand && mouse.inside) {
    const ok = canPlaceCue(state.balls, mouse.x, mouse.y);
    ctx.save();
    ctx.beginPath();
    ctx.arc(mouse.x, mouse.y, BALL_R, 0, Math.PI * 2);
    ctx.fillStyle = ok ? "rgba(255,255,255,.85)" : "rgba(255,80,110,.65)";
    ctx.fill();
    ctx.strokeStyle = ok ? "#2ee6a8" : "#ff3355";
    ctx.lineWidth = 3;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.restore();
  } else if (isMyTurnAiming() && state.ballInHand && cue && !cue.active) {
    // cue ball visible at head spot as a hint before the mouse arrives
    drawBall({ id: 0, x: HEAD_SPOT.x, y: HEAD_SPOT.y, active: true });
  }

  if (showAngle !== null && cue) {
    drawCue(cue, showAngle, showPower, myAim ? spin.x * BALL_R * 0.78 : 0);
  }

  canvas.classList.toggle("placing", Boolean(isMyTurnAiming() && state.ballInHand));
}

// On small screens chat starts collapsed (bottom sheet via the 💬 button);
// on desktop it is docked open on the right.
if (window.matchMedia("(max-width: 1023px)").matches) $("chatDrawer").hidden = true;
syncChatLayout();

connect();
requestAnimationFrame(draw);
