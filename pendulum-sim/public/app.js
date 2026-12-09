import {
  DEFAULT_GRAVITY,
  angleFromOffset,
  bobOffset,
  rk4Step,
  smallAnglePeriod,
  specificEnergy,
  unwrapNear,
  wrapAngle,
} from "./physics.js";

// --- Configuration -----------------------------------------------------------

const MAX_LENGTH = 2.5; // m — matches the length slider's maximum
const FIXED_DT = 1 / 480; // s — RK4 sub-step; small enough that undamped energy is conserved
const MAX_FRAME_DT = 0.05; // s — clamp long frames (tab switch) to avoid a spiral of death
const BOB_RADIUS = 26; // px
const GRAB_SLACK = 18; // px of extra tolerance around the bob when grabbing
const THROW_WINDOW_MS = 120; // ms of drag history used to estimate release velocity
const MAX_THROW_OMEGA = 20; // rad/s — sanity clamp on throws
const START_THETA = 0.9; // rad (~52°)

// --- DOM ---------------------------------------------------------------------

const stageWrap = document.getElementById("stageWrap");
const canvas = document.getElementById("stage");
const ctx = canvas.getContext("2d");

const lengthRange = document.getElementById("lengthRange");
const lengthValue = document.getElementById("lengthValue");
const gravityRange = document.getElementById("gravityRange");
const gravityValue = document.getElementById("gravityValue");
const dampingRange = document.getElementById("dampingRange");
const dampingValue = document.getElementById("dampingValue");
const trailToggle = document.getElementById("trailToggle");
const pauseBtn = document.getElementById("pauseBtn");
const resetBtn = document.getElementById("resetBtn");

const statusDot = document.getElementById("statusDot");
const statusText = document.getElementById("statusText");
const stageOverlay = document.getElementById("stageOverlay");
const dragHint = document.getElementById("dragHint");

const thetaValue = document.getElementById("thetaValue");
const omegaValue = document.getElementById("omegaValue");
const periodValue = document.getElementById("periodValue");
const energyValue = document.getElementById("energyValue");
const simTimeValue = document.getElementById("simTime");

// --- Simulation state --------------------------------------------------------

let length = Number(lengthRange.value);
let gravity = Number(gravityRange.value) || DEFAULT_GRAVITY;
let damping = Number(dampingRange.value) || 0;

let state = { theta: START_THETA, omega: 0 };
let running = true;
let simTime = 0;
let accumulator = 0;

let cssWidth = 0;
let cssHeight = 0;
const trail = [];

function params() {
  return { length, gravity, damping };
}

// --- Geometry ----------------------------------------------------------------

function pivotPoint() {
  return { x: cssWidth / 2, y: 62 };
}

// Fixed scale based on the maximum rod length, so changing the slider visibly
// lengthens/shortens the rod instead of the bob staying put while the view zooms.
function pixelsPerMeter() {
  const { y: pivotY } = pivotPoint();
  const availH = cssHeight - pivotY - BOB_RADIUS - 34;
  const availW = cssWidth / 2 - 34;
  return Math.max(40, Math.min(availH / MAX_LENGTH, availW / MAX_LENGTH));
}

function bobPosition() {
  const pivot = pivotPoint();
  const scale = pixelsPerMeter();
  const offset = bobOffset(state.theta, length);
  return { x: pivot.x + offset.x * scale, y: pivot.y + offset.y * scale };
}

// --- Readouts ----------------------------------------------------------------

function updateParamLabels() {
  lengthValue.textContent = `${length.toFixed(2)} m`;
  gravityValue.textContent = `${gravity.toFixed(2)} m/s²`;
  dampingValue.textContent = `${damping.toFixed(3)} s⁻¹`;
  periodValue.textContent = `${smallAnglePeriod(length, gravity).toFixed(2)} s`;
}

function updateStatus() {
  if (dragging) {
    statusDot.className = "dot held";
    statusText.textContent = "Held by you";
  } else if (running) {
    statusDot.className = "dot running";
    statusText.textContent = "Running";
  } else {
    statusDot.className = "dot paused";
    statusText.textContent = "Paused";
  }
  pauseBtn.textContent = running ? "Pause" : "Resume";
}

// --- Dragging ----------------------------------------------------------------
// While dragging, the bob is projected onto the rod's circle (its distance from
// the pivot always equals the slider length) at the pointer's angle. We track
// the recent angle history so that releasing mid-flick throws the pendulum
// with the hand's angular velocity; holding still first lets go with ω ≈ 0.

let dragging = false;
let dragPointerId = null;
let dragPrevRawAngle = 0;
let dragSamples = []; // [{ t: ms, theta }] — theta is unwrapped for continuity

function pointerPosition(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function isNearBob(point) {
  const bob = bobPosition();
  return Math.hypot(point.x - bob.x, point.y - bob.y) <= BOB_RADIUS + GRAB_SLACK;
}

/** Angular velocity (rad/s) implied by the recent drag motion. */
function estimateOmega(now = performance.now()) {
  while (dragSamples.length > 1 && now - dragSamples[0].t > THROW_WINDOW_MS) {
    dragSamples.shift();
  }
  if (dragSamples.length < 2) return 0;
  const first = dragSamples[0];
  const last = dragSamples[dragSamples.length - 1];
  const elapsed = (last.t - first.t) / 1000;
  if (elapsed < 0.03) return 0; // too little history to trust a slope
  const slope = (last.theta - first.theta) / elapsed;
  return Math.max(-MAX_THROW_OMEGA, Math.min(MAX_THROW_OMEGA, slope));
}

function setHeldUI(held) {
  stageOverlay.textContent = held
    ? "Release to throw it · hold still to let go gently"
    : "Drag the bob · flick and release to throw it";
  stageOverlay.classList.toggle("held", held);
  dragHint.textContent = held
    ? "Swing your hand and let go mid-motion to throw the bob."
    : "Grab the bob and pull it around. Flick and release to throw it.";
}

canvas.addEventListener("pointerdown", (event) => {
  if (dragging) return;
  if (event.pointerType === "mouse" && event.button !== 0) return;
  const point = pointerPosition(event);
  if (!isNearBob(point)) return;

  event.preventDefault();
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // Pointer may already be released; dragging still works via hover tracking.
  }

  const pivot = pivotPoint();
  dragPrevRawAngle = angleFromOffset(point.x - pivot.x, point.y - pivot.y);
  // Snap to the pointer's angle, choosing the equivalent angle nearest the
  // current state so a spun-up pendulum (>360°) doesn't jump across the seam.
  state.theta = unwrapNear(dragPrevRawAngle, state.theta);
  state.omega = 0;

  dragging = true;
  dragPointerId = event.pointerId;
  dragSamples = [{ t: performance.now(), theta: state.theta }];
  trail.length = 0;
  canvas.style.cursor = "grabbing";
  setHeldUI(true);
  updateStatus();
});

canvas.addEventListener("pointermove", (event) => {
  const point = pointerPosition(event);

  if (!dragging || event.pointerId !== dragPointerId) {
    if (!dragging && event.pointerType === "mouse") {
      canvas.style.cursor = isNearBob(point) ? "grab" : "default";
    }
    return;
  }

  const pivot = pivotPoint();
  const dx = point.x - pivot.x;
  const dy = point.y - pivot.y;
  if (Math.hypot(dx, dy) < 4) return; // angle is meaningless at the pivot itself

  const raw = angleFromOffset(dx, dy);
  state.theta += wrapAngle(raw - dragPrevRawAngle); // unwrap step-by-step
  dragPrevRawAngle = raw;

  const now = performance.now();
  dragSamples.push({ t: now, theta: state.theta });
  while (dragSamples.length > 1 && now - dragSamples[0].t > THROW_WINDOW_MS) {
    dragSamples.shift();
  }
});

function endDrag(event, applyThrowVelocity) {
  if (!dragging || event.pointerId !== dragPointerId) return;
  state.omega = applyThrowVelocity ? estimateOmega() : 0;
  dragging = false;
  dragPointerId = null;
  dragSamples = [];
  canvas.style.cursor = "default";
  setHeldUI(false);
  updateStatus();
}

canvas.addEventListener("pointerup", (event) => endDrag(event, true));
canvas.addEventListener("pointercancel", (event) => endDrag(event, false));

// --- Controls ----------------------------------------------------------------

lengthRange.addEventListener("input", () => {
  length = Number(lengthRange.value);
  trail.length = 0; // old trail was drawn at the previous rod length
  updateParamLabels();
});

gravityRange.addEventListener("input", () => {
  gravity = Number(gravityRange.value);
  updateParamLabels();
});

dampingRange.addEventListener("input", () => {
  damping = Number(dampingRange.value);
  updateParamLabels();
});

trailToggle.addEventListener("change", () => {
  if (!trailToggle.checked) trail.length = 0;
});

pauseBtn.addEventListener("click", () => {
  running = !running;
  updateStatus();
});

resetBtn.addEventListener("click", () => {
  state = { theta: START_THETA, omega: 0 };
  simTime = 0;
  accumulator = 0;
  trail.length = 0;
});

// --- Drawing -----------------------------------------------------------------

function draw() {
  if (cssWidth === 0 || cssHeight === 0) return;
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const pivot = pivotPoint();
  const scale = pixelsPerMeter();
  const rodPx = length * scale;
  const bob = bobPosition();
  const wrapped = wrapAngle(state.theta);

  // Bob's circular path
  ctx.save();
  ctx.strokeStyle = "rgba(91, 122, 160, 0.25)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 7]);
  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, rodPx, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Trail
  if (trailToggle.checked && trail.length > 1) {
    for (let i = 1; i < trail.length; i++) {
      const a = i / trail.length;
      ctx.strokeStyle = `rgba(47, 125, 241, ${0.05 + 0.3 * a})`;
      ctx.lineWidth = 1 + 2.5 * a;
      ctx.beginPath();
      ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
      ctx.lineTo(trail[i].x, trail[i].y);
      ctx.stroke();
    }
  }

  // Downward vertical reference
  ctx.save();
  ctx.strokeStyle = "rgba(91, 122, 160, 0.4)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 7]);
  ctx.beginPath();
  ctx.moveTo(pivot.x, pivot.y);
  ctx.lineTo(pivot.x, pivot.y + rodPx);
  ctx.stroke();
  ctx.restore();

  // Angle arc between the vertical and the rod
  if (Math.abs(wrapped) > 0.02) {
    const downAngle = Math.PI / 2; // canvas angle pointing straight down
    ctx.save();
    ctx.strokeStyle = "rgba(21, 92, 197, 0.75)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(pivot.x, pivot.y, 58, downAngle - wrapped, downAngle, wrapped < 0);
    ctx.stroke();
    const labelAngle = downAngle - wrapped / 2;
    const lx = pivot.x + Math.cos(labelAngle) * 80;
    const ly = pivot.y + Math.sin(labelAngle) * 80;
    ctx.fillStyle = "#155cc5";
    ctx.font = "600 13px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`θ ${Math.abs(Math.round((wrapped * 180) / Math.PI))}°`, lx, ly);
    ctx.restore();
  }

  // Support beam + mount
  const beamW = Math.min(380, cssWidth * 0.62);
  ctx.fillStyle = "#8fa5bd";
  ctx.fillRect(pivot.x - beamW / 2, 14, beamW, 12);
  ctx.fillStyle = "#64758a";
  for (const bx of [pivot.x - beamW / 2 + 10, pivot.x + beamW / 2 - 10]) {
    ctx.beginPath();
    ctx.arc(bx, 20, 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = "#33465f";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(pivot.x, 26);
  ctx.lineTo(pivot.x, pivot.y);
  ctx.stroke();

  // Rod
  ctx.strokeStyle = dragging ? "#1f6feb" : "#33465f";
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(pivot.x, pivot.y);
  ctx.lineTo(bob.x, bob.y);
  ctx.stroke();

  // Bob
  if (dragging) {
    ctx.strokeStyle = "rgba(31, 111, 235, 0.45)";
    ctx.lineWidth = 3;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(bob.x, bob.y, BOB_RADIUS + 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const gradient = ctx.createRadialGradient(
    bob.x - BOB_RADIUS * 0.35,
    bob.y - BOB_RADIUS * 0.4,
    BOB_RADIUS * 0.15,
    bob.x,
    bob.y,
    BOB_RADIUS * 1.05,
  );
  gradient.addColorStop(0, "#8fc0ff");
  gradient.addColorStop(0.45, "#2f7df1");
  gradient.addColorStop(1, "#1656b8");
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(bob.x, bob.y, BOB_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#11407f";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Pivot pin on top
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#33465f";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fillStyle = "#33465f";
  ctx.beginPath();
  ctx.arc(pivot.x, pivot.y, 2.5, 0, Math.PI * 2);
  ctx.fill();
}

// --- Readouts ----------------------------------------------------------------

function updateReadouts() {
  const displayOmega = dragging ? estimateOmega() : state.omega;
  const wrappedDeg = (wrapAngle(state.theta) * 180) / Math.PI;
  thetaValue.textContent = `${wrappedDeg.toFixed(1)}°`;
  omegaValue.textContent = `${displayOmega.toFixed(2)} rad/s`;
  energyValue.textContent = `${specificEnergy(state.theta, displayOmega, params()).toFixed(2)} J/kg`;
  simTimeValue.textContent = `${simTime.toFixed(1)} s`;
}

// --- Sizing ------------------------------------------------------------------

function resizeCanvas() {
  const rect = stageWrap.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  cssWidth = rect.width;
  cssHeight = rect.height;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  trail.length = 0; // pixel trail is invalid after a resize
}

new ResizeObserver(resizeCanvas).observe(stageWrap);
resizeCanvas();

// --- Main loop ---------------------------------------------------------------

function pushTrailPoint() {
  if (!trailToggle.checked) return;
  const bob = bobPosition();
  const last = trail[trail.length - 1];
  if (!last || Math.hypot(bob.x - last.x, bob.y - last.y) > 2.5) {
    trail.push(bob);
    if (trail.length > 110) trail.shift();
  }
}

let lastTimestamp = performance.now();

function frame(now) {
  const frameDt = Math.min((now - lastTimestamp) / 1000, MAX_FRAME_DT);
  lastTimestamp = now;

  if (running && !dragging) {
    accumulator += frameDt;
    while (accumulator >= FIXED_DT) {
      state = rk4Step(state, FIXED_DT, params());
      simTime += FIXED_DT;
      accumulator -= FIXED_DT;
    }
    pushTrailPoint();
  } else if (dragging) {
    pushTrailPoint();
  }

  draw();
  updateReadouts();
  requestAnimationFrame(frame);
}

updateParamLabels();
updateStatus();
requestAnimationFrame(frame);
