import {
  TABLE, BALL_R, POCKETS, BALL_COLORS, ballGroup,
  canPlaceCue, HEAD_SPOT, simulateShot, chooseAutoSpin, TABLE_STYLES, PARTICLE_INFO,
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

// ---------- canvas particle effects (purely visual) ----------
const fxParticles = [];
const fxRings = [];
let fxLastT = 0;

function spawnBurst(x, y, colors, count, speed, life = 0.55, size = 2.6) {
  if (x == null || y == null) return;
  for (let i = 0; i < count; i++) {
    const ang = Math.random() * Math.PI * 2;
    const sp = speed * (0.25 + Math.random() * 0.75);
    const lf = life * (0.6 + Math.random() * 0.7);
    fxParticles.push({
      x, y,
      vx: Math.cos(ang) * sp,
      vy: Math.sin(ang) * sp,
      life: lf, max: lf,
      color: colors[i % colors.length],
      size: size * (0.6 + Math.random() * 0.8),
    });
  }
  while (fxParticles.length > 280) fxParticles.shift();
}

function spawnRing(x, y, color, maxR = 64) {
  if (x == null || y == null) return;
  fxRings.push({ x, y, r: 6, maxR, life: 0.45, max: 0.45, color });
}

function updateFx(dt) {
  for (let i = fxParticles.length - 1; i >= 0; i--) {
    const p = fxParticles[i];
    p.life -= dt;
    if (p.life <= 0) { fxParticles.splice(i, 1); continue; }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    const drag = Math.max(0, 1 - 2.2 * dt);
    p.vx *= drag;
    p.vy *= drag;
  }
  for (let i = fxRings.length - 1; i >= 0; i--) {
    const r = fxRings[i];
    r.life -= dt;
    r.r += 150 * dt;
    if (r.life <= 0) fxRings.splice(i, 1);
  }
}

function drawFxParticles() {
  if (!fxParticles.length && !fxRings.length) return;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const p of fxParticles) {
    const alpha = clamp(p.life / p.max, 0, 1);
    if (p.size >= 2.4) {
      drawSparkle(p.x, p.y, p.size * 0.6, alpha, p.color);
    } else {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  for (const r of fxRings) {
    const alpha = clamp(r.life / r.max, 0, 1);
    ctx.globalAlpha = alpha * 0.9;
    ctx.strokeStyle = r.color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

// Fast-moving particles shed a faint charged trail.
function emitTrails(balls) {
  if (roomState?.phase !== "rolling") return;
  const velById = new Map(roomState.balls.map((b) => [b.id, b]));
  for (const b of balls) {
    if (!b.active) continue;
    const v = velById.get(b.id);
    if (!v || Math.hypot(v.vx, v.vy) < 380 || Math.random() > 0.55) continue;
    const part = b.particle || PARTICLE_INFO[b.id];
    const color = part && part.charge > 0 ? "#35c4e8" : part && part.charge < 0 ? "#ff5d8f" : "#b8b3d9";
    spawnBurst(b.x, b.y, [color], 1, 45, 0.4, 2.1);
  }
}

// Hadron bonds: slow neighbouring quarks in mid-roll briefly link up —
// a pulsing gold bond with an orbiting sparkle at its midpoint.
function drawHadronBonds(balls) {
  if (roomState?.phase !== "rolling") return;
  const now = performance.now();
  const quarkish = (b) => {
    const k = (b.particle || PARTICLE_INFO[b.id])?.kind;
    return k === "quark" || k === "antiquark" || k === "meson";
  };
  ctx.save();
  ctx.strokeStyle = "rgba(255,210,63,.55)";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 6]);
  ctx.lineDashOffset = -(now / 28) % 12;
  let pairIndex = 0;
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (!a.active || !quarkish(a)) continue;
    const va = roomState.balls.find((x) => x.id === a.id);
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      if (!b.active || !quarkish(b)) continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d >= 74) continue;
      const vb = roomState.balls.find((x) => x.id === b.id);
      const relSpeed = Math.hypot((va?.vx || 0) - (vb?.vx || 0), (va?.vy || 0) - (vb?.vy || 0));
      if (relSpeed > 190) continue;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const ang = now / 280 + pairIndex * 1.7;
      drawSparkle(midX + Math.cos(ang) * 10, midY + Math.sin(ang) * 10, 2.2, 0.85, "#ffd23f");
      pairIndex++;
    }
  }
  ctx.restore();
}

function playFx(fxList) {
  for (const fx of fxList) {
    if (fx.type === "shoot") {
      blip(320, 70, 0.09, 0.25, "triangle");
      blip(2400, 900, 0.03, 0.12, "square");
    } else if (fx.type === "ballhit") {
      const s = clamp(fx.strength / 900, 0.1, 1);
      blip(1900 + s * 900, 700, 0.035, 0.05 + s * 0.22, "square");
      if (fx.x != null && fx.strength > 260) {
        spawnBurst(fx.x, fx.y, ["#ffffff", "#ffd23f"], Math.min(10, Math.round(fx.strength / 120)), 170, 0.4, 2.2);
      }
    } else if (fx.type === "rail") {
      blip(210, 90, 0.07, clamp(fx.strength / 2500, 0.03, 0.15), "triangle");
    } else if (fx.type === "pocket") {
      blip(520, 130, 0.18, 0.22, "sine");
      blip(1318, 1568, 0.12, 0.07, "sine", 0.09);
      const p = POCKETS.find((pk) => pk.name === fx.pocket);
      if (p) {
        spawnBurst(p.x, p.y, ["#ffd23f", "#ffffff"], 14, 210, 0.6);
        spawnRing(p.x, p.y, "#ffd23f", 52);
      }
    } else if (fx.type === "place") {
      blip(880, 660, 0.06, 0.12, "sine");
    } else if (fx.type === "miscue") {
      blip(170, 55, 0.14, 0.22, "square");
      blip(900, 300, 0.05, 0.1, "square", 0.02);
    } else if (fx.type === "pair") {
      blip(1200, 1900, 0.12, 0.14, "sine");
      blip(600, 950, 0.16, 0.1, "sine", 0.05);
      spawnBurst(fx.x, fx.y, ["#35c4e8", "#ff5d8f", "#ffffff"], 24, 270, 0.65);
      spawnRing(fx.x, fx.y, "#9be7ff", 72);
    } else if (fx.type === "annihilation") {
      blip(1400, 80, 0.25, 0.22, "sawtooth");
      blip(2000, 400, 0.18, 0.12, "square", 0.03);
      spawnBurst(fx.x, fx.y, ["#ffffff", "#ffd23f", "#b79bff"], 32, 360, 0.75, 3);
      spawnRing(fx.x, fx.y, "#ffffff", 95);
    } else if (fx.type === "decay") {
      blip(700, 180, 0.18, 0.14, "triangle");
      spawnBurst(fx.x, fx.y, ["#b79bff", "#ffffff"], 14, 200, 0.55);
      spawnRing(fx.x, fx.y, "#b79bff", 48);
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
let remoteAim = null; // {slot, angle, power, spinX, spinY, at}
// Spin is never chosen by the player: autoSpin is the strike point the
// auto-spin scorer picked for this aim (the server recomputes the same
// choice authoritatively at shoot time).
const autoSpin = { x: 0, y: 0 };
let manualPower = 0.5; // preview power when not charging (↑/↓ adjusts)
let autoSpinTimer = null;
let touchChargeTimer = null;
let downPos = null;
let lastClientX = null;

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
}

function sendAim(force = false) {
  if (!isMyTurnAiming() || roomState.ballInHand) return;
  const now = performance.now();
  const power = charging ? chargePower : origPower();
  if (!force && now - lastAimSent < 45) return;
  if (!force && lastAimAngleSent !== null && Math.abs(aimAngle - lastAimAngleSent) < 0.002 && !charging) return;
  lastAimSent = now;
  lastAimAngleSent = aimAngle;
  send({ type: "aim", angle: aimAngle, power, spinX: autoSpin.x, spinY: autoSpin.y });
}

function origPower() {
  return manualPower;
}

function doShoot(power) {
  const p = clamp(power, 0.03, 1);
  // spinX/spinY are advisory only — the server recomputes the auto-spin
  // strike point from the table state, angle and power.
  send({ type: "shoot", angle: aimAngle, power: p, spinX: autoSpin.x, spinY: autoSpin.y });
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
  const prevX = lastClientX;
  lastClientX = ev.clientX;
  if (!roomState || !isMyTurnAiming() || roomState.ballInHand) return;

  // Moving far enough on a touch press cancels the pending charge: that
  // gesture is aiming, not loading up.
  if (touchChargeTimer && downPos && Math.hypot(pos.x - downPos.x, pos.y - downPos.y) > 14) {
    clearTimeout(touchChargeTimer);
    touchChargeTimer = null;
  }

  if (charging) {
    // While holding to charge, sideways drag rotates the aim in proportion
    // to pixels moved. Holding Shift makes every movement smaller.
    const sens = ev.shiftKey ? 0.00012 : 0.00085;
    const dx = prevX !== null ? ev.clientX - prevX : 0;
    aimAngle += dx * sens;
    updateCharge();
    sendAim();
    return;
  }

  // Free move: aim follows the pointer direction, smoothed and with a
  // deadzone around the cue ball so tiny wobbles don't swing the cue.
  // Holding Shift shrinks how far the aim moves per cursor movement.
  const cue = currentCue();
  if (!cue?.active) return;
  const raw = aimFromPointer(cue, pos);
  if (raw !== null) {
    aimAngle = lerpAngle(aimAngle, raw, ev.shiftKey ? 0.05 : 0.45);
    sendAim();
    scheduleAutoSpin();
  }
});

// Mouse wheel: proportional aim trim (trackpad deltas count fractionally;
// Shift makes each movement smaller).
canvas.addEventListener("wheel", (ev) => {
  if (!isMyTurnAiming() || roomState.ballInHand) return;
  ev.preventDefault();
  const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 120 : 1;
  aimAngle += ev.deltaY * unit * (ev.shiftKey ? 0.25 : 1) * 0.00003;
  sendAim();
  scheduleAutoSpin();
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
  lastClientX = ev.clientX;
  downPos = pos;
  if (cue && isMyTurnAiming() && !roomState.ballInHand) {
    const raw = aimFromPointer(cue, pos);
    if (raw !== null) aimAngle = raw;
    if (raw !== null && ev.pointerType === "touch") {
      // Touch: press-and-hold (without dragging) loads the shot up, just
      // like holding the mouse button. A quick tap or drag just aims.
      clearTimeout(touchChargeTimer);
      touchChargeTimer = setTimeout(() => {
        touchChargeTimer = null;
        if (isMyTurnAiming() && !roomState.ballInHand) {
          charging = true;
          chargeStart = performance.now();
          chargePower = 0;
          lastClientX = null;
        }
      }, 200);
    } else if (raw !== null) {
      charging = true;
      chargeStart = performance.now();
      chargePower = 0;
      try { canvas.setPointerCapture(ev.pointerId); } catch { /* synthetic pointers */ }
      sendAim(true);
    }
  }
});

canvas.addEventListener("pointerup", (ev) => {
  clearTimeout(touchChargeTimer);
  touchChargeTimer = null;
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
canvas.addEventListener("pointercancel", () => {
  clearTimeout(touchChargeTimer);
  touchChargeTimer = null;
  charging = false;
  chargePower = 0;
});

function nudgeAim(delta) {
  aimAngle += delta;
  sendAim();
  scheduleAutoSpin();
}

// The player never picks spin: once the aim settles, score candidate strike
// points by rollout and use the best (the server recomputes the identical
// choice when the shot is taken).
function scheduleAutoSpin() {
  if (!isMyTurnAiming() || roomState.ballInHand) return;
  clearTimeout(autoSpinTimer);
  autoSpinTimer = setTimeout(refreshAutoSpin, 160);
}

function refreshAutoSpin() {
  if (!isMyTurnAiming() || roomState.ballInHand) return;
  const targets = legalTargets(roomState, roomState.balls).map((b) => b.id);
  const res = chooseAutoSpin(roomState.balls, aimAngle, charging ? chargePower : manualPower, targets);
  autoSpin.x = res.spinX;
  autoSpin.y = res.spinY;
  sendAim(true);
}

document.addEventListener("keydown", (ev) => {
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT") return;
  if (!roomState) return;
  if (ev.code === "ArrowLeft") { nudgeAim(ev.shiftKey ? -0.00008 : -0.0007); ev.preventDefault(); }
  else if (ev.code === "ArrowRight") { nudgeAim(ev.shiftKey ? 0.00008 : 0.0007); ev.preventDefault(); }
  else if (ev.code === "ArrowUp") { manualPower = clamp(manualPower + 0.05, 0.03, 1); scheduleAutoSpin(); ev.preventDefault(); }
  else if (ev.code === "ArrowDown") { manualPower = clamp(manualPower - 0.05, 0.03, 1); scheduleAutoSpin(); ev.preventDefault(); }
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
  send({ type: "create", name: storeName(), style: selectedStyle });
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
          <div class="room-meta">${r.players.join(" vs ") || "—"} · 👀 ${r.spectatorCount} · ${phaseText} · ${styleLabel(r.style)}</div>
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
    state.winnerSlot, state.players.map((p) => p?.name), state.spectators, state.lastResult, state.openTable, state.scores, state.style,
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

  $("rematchBtn").disabled = myRole !== "player";
  $("styleBtn").disabled = myRole !== "player";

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
    const score = state.scores?.[slot] ? ` · ★${state.scores[slot]}` : "";
    chip.textContent = `P${slot + 1} ${p.name}${p.connId === connId ? " (you)" : ""} · ${group}${score}`;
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
      const wasBallInHand = roomState?.ballInHand;
      roomState = msg.state;
      pushSnapshot(msg.state);
      if (msg.fx?.length) playFx(msg.fx);
      // default aim at the nearest legal-ish target when a fresh turn begins
      if (msg.state.phase === "aiming" && (lastPhase !== "aiming" || wasBallInHand)) {
        remoteAim = null; // stale aim from a previous turn must not linger
        autoSpin.x = 0;
        autoSpin.y = 0;
        const cue = cueBallFrom(msg.state.balls);
        const target = msg.state.balls.find((b) => b.active && b.id !== 0 && b.id !== 8) || msg.state.balls.find((b) => b.active && b.id === 8);
        if (cue && cue.active && target) aimAngle = Math.atan2(target.y - cue.y, target.x - cue.x);
        lastAimAngleSent = null;
        scheduleAutoSpin();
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
$("styleBtn").addEventListener("click", () => {
  const cur = STYLE_ORDER.indexOf(roomState?.style);
  const next = STYLE_ORDER[(cur + 1) % STYLE_ORDER.length] || "classic";
  send({ type: "setStyle", style: next });
});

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

// Per-room table styles: colours only (physics is identical for fairness).
const TABLE_STYLE_DEFS = {
  classic: { frame: ["#ff8fb5", "#ff5d8f", "#8f7bff"], cushion: ["#ff7ba9", "#e63e73"], cloth: ["#3fd8c2", "#159a92"], sparkle: "#ffffff", sparkleAlpha: 1, pocketTrim: "#ffd23f" },
  sakura: { frame: ["#ffb7d5", "#ff8fab", "#ff6b9d"], cushion: ["#ffa4c8", "#ff5d8f"], cloth: ["#ffd9ec", "#ff9fc6"], sparkle: "#ffffff", sparkleAlpha: 1.3, pocketTrim: "#ffffff" },
  galaxy: { frame: ["#5b4bc4", "#8f7bff", "#3f7de0"], cushion: ["#6d5df0", "#4834b8"], cloth: ["#454b8f", "#171a3d"], sparkle: "#cfe8ff", sparkleAlpha: 1.8, pocketTrim: "#9be7ff" },
  matcha: { frame: ["#b5dd9d", "#6fbf73", "#2e933c"], cushion: ["#8fd08a", "#3f9d4e"], cloth: ["#cdeeb4", "#5cae6e"], sparkle: "#ffffff", sparkleAlpha: 0.9, pocketTrim: "#fff3b0" },
  soda: { frame: ["#7be0ff", "#5ec8e6", "#8f7bff"], cushion: ["#6fc3ff", "#3f7de0"], cloth: ["#a8ecff", "#35a7d9"], sparkle: "#ffffff", sparkleAlpha: 1.1, pocketTrim: "#ffffff" },
};
const STYLE_ORDER = TABLE_STYLES.map((s) => s.id);
function styleDef() {
  return TABLE_STYLE_DEFS[roomState?.style] || TABLE_STYLE_DEFS.classic;
}
function styleLabel(id) {
  return TABLE_STYLES.find((s) => s.id === id)?.label || "Classic Teal";
}

// ---------- table style picker (lobby; built after the style defs) ----------
let selectedStyle = localStorage.getItem("sparkleStyle") || "classic";
if (!TABLE_STYLE_DEFS[selectedStyle]) selectedStyle = "classic";
{
  const wrap = $("styleSwatches");
  for (const id of STYLE_ORDER) {
    const def = TABLE_STYLE_DEFS[id];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "style-swatch" + (id === selectedStyle ? " selected" : "");
    btn.dataset.style = id;
    btn.title = styleLabel(id);
    btn.setAttribute("aria-label", `Table style: ${styleLabel(id)}`);
    btn.style.background = `linear-gradient(135deg, ${def.cushion[1]} 0%, ${def.cushion[1]} 48%, ${def.cloth[0]} 52%, ${def.cloth[1]} 100%)`;
    btn.addEventListener("click", () => {
      selectedStyle = id;
      localStorage.setItem("sparkleStyle", id);
      wrap.querySelectorAll(".style-swatch").forEach((el) => el.classList.toggle("selected", el.dataset.style === id));
    });
    wrap.appendChild(btn);
  }
}

function drawTable() {
  const def = styleDef();
  ctx.clearRect(0, 0, TABLE.width, TABLE.height);

  // Outer pink/purple rail frame
  const frameGrad = ctx.createLinearGradient(0, 0, TABLE.width, TABLE.height);
  frameGrad.addColorStop(0, def.frame[0]);
  frameGrad.addColorStop(0.5, def.frame[1]);
  frameGrad.addColorStop(1, def.frame[2]);
  roundRect(2, 2, TABLE.width - 4, TABLE.height - 4, 30);
  ctx.fillStyle = frameGrad;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#2b2440";
  ctx.stroke();

  // Cushion band
  roundRect(TABLE.left - 26, TABLE.top - 26, (TABLE.right - TABLE.left) + 52, (TABLE.bottom - TABLE.top) + 52, 22);
  const cushionGrad = ctx.createLinearGradient(0, TABLE.top - 26, 0, TABLE.bottom + 26);
  cushionGrad.addColorStop(0, def.cushion[0]);
  cushionGrad.addColorStop(1, def.cushion[1]);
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
  clothGrad.addColorStop(0, def.cloth[0]);
  clothGrad.addColorStop(1, def.cloth[1]);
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
  for (const s of SPARKLES) drawSparkle(s.x, s.y, s.s, Math.min(1, s.o * def.sparkleAlpha), def.sparkle);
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
    ctx.fillStyle = def.pocketTrim;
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
  const part = b.particle || PARTICLE_INFO[b.id] || null;
  const color = b.id >= 100 ? (part?.charge > 0 ? "#ff8c42" : "#9b5de5") : BALL_COLORS[b.id];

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
    // The cue ball is a photon: γ glyph with a soft violet glow of dots.
    ctx.fillStyle = "#7c5cff";
    for (const [dx, dy] of [[-5, 4], [5, 5], [1, -6]]) {
      ctx.beginPath();
      ctx.arc(x + dx, y + dy, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.font = `800 ${r * 0.95}px "Baloo 2", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#5b3df0";
    ctx.fillText("γ", x, y + 0.5);
  } else if (b.id > 8 && b.id < 100) {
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
    const sym = part?.symbol || String(b.id);
    ctx.font = `800 ${sym.length <= 1 ? r * 0.85 : r * 0.62}px "Baloo 2", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(sym, x, y + 0.5);
    if (b.id === 8) {
      // tiny sparkle on the 8-ball's shoulder
      drawSparkle(x + r * 0.55, y - r * 0.6, 2.4, 0.9, "#ffd23f");
    }
  }
  ctx.restore();

  // Charge ring + gloss: cyan = positive charge, magenta = negative,
  // dashed grey = neutral; bonus mesons get a thick gold ring (big points).
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  if (b.id >= 100) {
    ctx.strokeStyle = "#ffd23f";
    ctx.lineWidth = 3;
  } else if (b.id === 8) {
    ctx.strokeStyle = "#ffd23f";
    ctx.lineWidth = 2.5;
  } else if (part && part.charge > 0) {
    ctx.strokeStyle = "#35c4e8";
    ctx.lineWidth = 2;
  } else if (part && part.charge < 0) {
    ctx.strokeStyle = "#ff5d8f";
    ctx.lineWidth = 2;
  } else {
    ctx.strokeStyle = "rgba(43,36,64,.65)";
    ctx.lineWidth = 1.8;
    ctx.setLineDash([4, 3]);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.ellipse(x - r * 0.38, y - r * 0.48, r * 0.26, r * 0.15, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,.65)";
  ctx.fill();
}

/**
 * Shot prediction by rollout, using the shared simulateShot from the
 * physics module — literally the server's simulation, so the guide
 * accounts for sliding/grip, draw & follow, cushions and auto-spin.
 * Cached per (positions, angle, power, spin) so a steady aim is free.
 */
let rolloutCache = { key: null, result: null };

function predictShot(angle, power, spinX, spinY, balls) {
  const key = [
    angle.toFixed(4), power.toFixed(3), spinX, spinY,
    balls.filter((b) => b.active).map((b) => `${b.id}:${b.x.toFixed(0)},${b.y.toFixed(0)}`).join(";"),
  ].join("|");
  if (rolloutCache.key === key) return rolloutCache.result;
  const result = simulateShot(balls, angle, power, spinX, spinY);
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
  return r;
}

/** Load-up feedback drawn on the cloth (there is no power bar any more):
 *  an arc around the cue ball that fills as charge builds, warming in colour. */
function drawChargeArc(cue) {
  if (!charging) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cue.x, cue.y, BALL_R + 9, -Math.PI / 2, -Math.PI / 2 + chargePower * Math.PI * 2);
  ctx.strokeStyle = chargePower > 0.66 ? "#ff5d8f" : chargePower > 0.33 ? "#ffb020" : "#2ee6a8";
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();
}

/** Tiny on-cloth cue-ball icon showing the auto-chosen strike point. */
function drawAutoSpinIndicator(spinX, spinY) {
  const cx = TABLE.left + 50;
  const cy = TABLE.bottom - 50;
  const r = 17;
  ctx.save();
  ctx.globalAlpha = 0.92;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,.9)";
  ctx.fill();
  ctx.strokeStyle = "#2b2440";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.8, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(231,62,115,.45)";
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(cx + spinX * r * 0.8, cy - spinY * r * 0.8, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#e63e73";
  ctx.fill();
  ctx.font = `800 8px "Baloo 2", sans-serif`;
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(43,36,64,.8)";
  ctx.fillText("AUTO", cx, cy - r - 5);
  ctx.restore();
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

function draw(now = performance.now()) {
  requestAnimationFrame(draw);
  const dt = fxLastT ? clamp((now - fxLastT) / 1000, 0, 0.05) : 0;
  fxLastT = now;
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

  // Strike point in play: ours is auto-chosen locally (server recomputes
  // the identical choice); the opponent's arrives with their aim broadcast.
  const guideSpin = myAim
    ? autoSpin
    : remote ? { x: remoteAim.spinX || 0, y: remoteAim.spinY || 0 } : { x: 0, y: 0 };

  if (showAngle !== null && cue) {
    aimGuide(cue, showAngle, balls, showPower, guideSpin.x, guideSpin.y);
  }

  for (const b of balls) {
    if (b.active) drawBall(b);
  }
  drawHadronBonds(balls);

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
    if (myAim) drawChargeArc(cue);
    drawAutoSpinIndicator(guideSpin.x, guideSpin.y);
    drawCue(cue, showAngle, showPower, guideSpin.x * BALL_R * 0.78);
  }

  updateFx(dt);
  emitTrails(balls);
  drawFxParticles();

  canvas.classList.toggle("placing", Boolean(isMyTurnAiming() && state.ballInHand));
}

// On small screens chat starts collapsed (bottom sheet via the 💬 button);
// on desktop it is docked open on the right.
if (window.matchMedia("(max-width: 1023px)").matches) $("chatDrawer").hidden = true;
syncChatLayout();

connect();
requestAnimationFrame(draw);
