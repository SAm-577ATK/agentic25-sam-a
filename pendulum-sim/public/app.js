import {
  DEFAULT_GRAVITY,
  hamiltonianState,
  kineticEnergyState,
  lagrangianState,
  massPositions,
  pendulumDerivatives,
  potentialEnergyState,
  wrapAngle,
} from "./physics.js";
import { createAdvanceController } from "./adaptive.js";
import { createHand } from "./hand.js";

// --- Configuration -----------------------------------------------------------

const MAX_LENGTH = 2.0; // m — total rod length at the slider's maximum
const MASS = 1; // kg per bob — ℒ and ℋ are plotted in joules
// Integration is the adaptive Dormand–Prince 5(4) stepper in adaptive.js
// (rtol 1e-9, base step ≤1/960 s, ≤0.01 rad of rotation per step, angles
// wrapped to (−π, π] after every accepted step, frame time never dropped).
// The hand is the bounded spring-damper in hand.js (wn ≈ 38 rad/s,
// near-critically damped, acceleration clamped), never a hard pin.
const MAX_FRAME_DT = 0.05; // s — clamp long frames (tab switch) to avoid a spiral of death
const GRAB_SLACK = 18; // px of extra tolerance around a bob when grabbing
const CHART_WINDOW = 20; // s of ℒ/ℋ history shown in the plots view
const CHART_BUFFER = 25; // s of history kept in memory

// Deterministic starting pose per link (radians), so every n looks interesting.
const DEFAULT_POSE = [0.9, 1.35, -0.75, 1.85, -1.5, 0.6];
const defaultTheta = (i) => DEFAULT_POSE[i] ?? (i % 2 ? -1.2 : 1.2);

// Bob colour gradients, downstream masses get different hues for identification.
const PALETTE = [
  ["#8fc0ff", "#2f7df1", "#1656b8"],
  ["#ffc48f", "#f28c28", "#b35f14"],
  ["#c4b5fd", "#7c4dff", "#4c2bbd"],
  ["#8fe3c0", "#17a673", "#0d6e4f"],
  ["#ffb3c7", "#ef4d7b", "#b71f4e"],
  ["#ffe08a", "#e0a800", "#9a7200"],
];

// --- DOM ---------------------------------------------------------------------

const simView = document.getElementById("simView");
const plotsView = document.getElementById("plotsView");
const tabSim = document.getElementById("tabSim");
const tabPlots = document.getElementById("tabPlots");

const stageWrap = document.getElementById("stageWrap");
const canvas = document.getElementById("stage");
const ctx = canvas.getContext("2d");

const lengthRange = document.getElementById("lengthRange");
const lengthValue = document.getElementById("lengthValue");
const nRange = document.getElementById("nRange");
const nValue = document.getElementById("nValue");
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

const thetaValue = document.getElementById("thetaValue");
const omegaValue = document.getElementById("omegaValue");
const simTimeValue = document.getElementById("simTime");

const kineticValue = document.getElementById("kineticValue");
const potentialValue = document.getElementById("potentialValue");
const lagrangianValue = document.getElementById("lagrangianValue");
const hamiltonianValue = document.getElementById("hamiltonianValue");
const lagrangianNow = document.getElementById("lagrangianNow");
const hamiltonianNow = document.getElementById("hamiltonianNow");

const charts = {
  lag: {
    canvas: document.getElementById("lagrangianChart"),
    wrap: document.getElementById("lagrangianWrap"),
    key: "lag",
    color: "#1f6feb",
    size: { w: 0, h: 0 },
  },
  ham: {
    canvas: document.getElementById("hamiltonianChart"),
    wrap: document.getElementById("hamiltonianWrap"),
    key: "ham",
    color: "#e07b24",
    size: { w: 0, h: 0 },
  },
};
for (const chart of Object.values(charts)) chart.ctx = chart.canvas.getContext("2d");

// --- Simulation state --------------------------------------------------------

let length = Number(lengthRange.value); // total rod length, split equally over the links
let nLinks = Number(nRange.value) || 1;
let gravity = Number(gravityRange.value) || DEFAULT_GRAVITY;
let damping = Number(dampingRange.value) || 0;

function makeInitialState(n) {
  return {
    thetas: Array.from({ length: n }, (_, i) => defaultTheta(i)),
    omegas: Array(n).fill(0),
  };
}

let state = makeInitialState(nLinks);
let running = true;
// simTime lives in the adaptive controller (controller.getSimTime()).

let cssWidth = 0;
let cssHeight = 0;
const stageSize = { w: 0, h: 0 }; // last fitted stage size, synced to cssWidth/cssHeight
const trail = []; // per-frame arrays of per-mass pixel positions

function linkParams() {
  return {
    lengths: Array(nLinks).fill(length / nLinks),
    masses: Array(nLinks).fill(MASS),
    gravity,
    damping,
  };
}

function energiesForCurrentState() {
  const p = linkParams();
  return {
    kinetic: kineticEnergyState(state, p),
    potential: potentialEnergyState(state, p),
    lagrangian: lagrangianState(state, p),
    hamiltonian: hamiltonianState(state, p),
  };
}

// --- ℒ/ℋ history --------------------------------------------------------------
// Recorded on the chart timeline, which advances while the pendulum runs or
// is being dragged (so injecting energy by hand shows up in the plots), and
// freezes while paused.

let timeline = 0;
const samples = []; // { t, lag, ham }

function recordSample() {
  const e = energiesForCurrentState();
  samples.push({ t: timeline, lag: e.lagrangian, ham: e.hamiltonian });
  while (samples.length > 0 && samples[0].t < timeline - CHART_BUFFER) {
    samples.shift();
  }
}

// --- Geometry ----------------------------------------------------------------
// The pivot sits mid-stage on a stand, and the pixel scale fits the bob's whole
// reachable disc (diameter = 2 × total length) inside the stage at maximum
// length — so loops over the top stay in frame, while the rod still visibly
// grows/shrinks with the slider.

const CENTER_TOP = 54; // min bob-center y (px from stage top)
const centerBottom = () => cssHeight - 70; // max bob-center y

function pivotPoint() {
  return { x: cssWidth / 2, y: (CENTER_TOP + centerBottom()) / 2 };
}

function pixelsPerMeter() {
  const byHeight = (centerBottom() - CENTER_TOP) / (2 * MAX_LENGTH);
  const byWidth = (cssWidth - 96) / (2 * MAX_LENGTH);
  return Math.max(24, Math.min(byHeight, byWidth));
}

function massPixelPositions() {
  const pivot = pivotPoint();
  const scale = pixelsPerMeter();
  return massPositions(state, linkParams()).map((m) => ({
    x: pivot.x + m.x * scale,
    y: pivot.y + m.y * scale,
  }));
}

function bobRadius() {
  return Math.max(13, Math.round(30 - 3 * nLinks));
}

// --- Readouts ----------------------------------------------------------------

function updateParamLabels() {
  lengthValue.textContent = `${length.toFixed(2)} m`;
  nValue.textContent = String(nLinks);
  gravityValue.textContent = `${gravity.toFixed(2)} m/s²`;
  dampingValue.textContent = `${damping.toFixed(3)} s⁻¹`;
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

function fmtJ(v) {
  return `${v.toFixed(2)} J`;
}

function updateReadouts() {
  const e = energiesForCurrentState();
  thetaValue.textContent = `${((wrapAngle(state.thetas[0]) * 180) / Math.PI).toFixed(1)}°`;
  omegaValue.textContent = `${state.omegas[0].toFixed(2)} rad/s`;
  simTimeValue.textContent = `${controller.getSimTime().toFixed(1)} s`;
  kineticValue.textContent = fmtJ(e.kinetic);
  potentialValue.textContent = fmtJ(e.potential);
  lagrangianValue.textContent = fmtJ(e.lagrangian);
  hamiltonianValue.textContent = fmtJ(e.hamiltonian);
  lagrangianNow.textContent = fmtJ(e.lagrangian);
  hamiltonianNow.textContent = fmtJ(e.hamiltonian);
}

// --- Dragging (compliant hand) -------------------------------------------------
// Grabbing mass k applies a bounded spring-damper torque to that link pulling
// it toward the pointer (hand.js), like a real hand gripping loosely.
// There is deliberately NO hard kinematic pin and NO per-sub-step projection:
// pinning a link to a moving pointer with estimated accelerations forms a
// feedback loop through the upstream joints (their motion changes the desired
// angle, which changes the estimated hand acceleration, which whips the
// upstream links harder) and pumps energy in until the chain explodes into
// violent chaos. A clamped spring torque cannot do that: it is continuous,
// bounded, and the whole system remains an ordinary ODE that the adaptive
// DP5(4) stepper integrates stably. Every other link still simulates fully
// through the coupling, and on release the torque just stops — velocities
// are whatever the physics reached.
//
// Crucially, the hand torque is evaluated inside the derivative function at
// each RK stage state (and at the stage time, with the pointer position
// linearly interpolated between pointer events). Freezing the torque at the
// step-start state/time — the previous implementation — turns the forcing
// into a lagged sample-and-hold input; in scripted-drag benchmarks that cost
// ~two orders of magnitude of trajectory accuracy through the chaotic whip.

let dragging = false;
let dragIndex = -1;
let dragPointerId = null;
let dragPointer = { x: 0, y: 0 };
let dragPointerVel = { x: 0, y: 0 }; // smoothed pointer velocity, px/s (feedforward)
let lastPointerTime = 0; // event.timeStamp of the last drag pointermove
const hand = createHand();
const pointerSamples = []; // { t, x, y } recent drag samples (event.timeStamp clock, ms)

function pointerPosition(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

/** Index of the mass under the pointer (nearest centre within reach), or -1. */
function hitMass(point) {
  const positions = massPixelPositions();
  const reach = bobRadius() + GRAB_SLACK;
  let best = -1;
  let bestDist = Infinity;
  positions.forEach((pos, i) => {
    const d = Math.hypot(point.x - pos.x, point.y - pos.y);
    if (d <= reach && d < bestDist) {
      best = i;
      bestDist = d;
    }
  });
  return best;
}

function setHeldUI(held) {
  stageOverlay.textContent = held
    ? "Release to throw it · the rest keeps simulating"
    : "Drag any bob · flick and release to throw it";
  stageOverlay.classList.toggle("held", held);
}

/**
 * Velocity (px/s) of the joint before the dragged link (the pivot for link 0),
 * from the physics state: sum of l_i·ω_i·(cos θ_i, −sin θ_i) over upstream
 * links, converted to pixels. Used for analytic hand-velocity feedforward.
 */
function prevJointVelocityPx(s) {
  if (dragIndex <= 0) return { x: 0, y: 0 };
  const scale = pixelsPerMeter();
  const p = linkParams();
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < dragIndex; i++) {
    vx += p.lengths[i] * s.omegas[i] * Math.cos(s.thetas[i]);
    vy -= p.lengths[i] * s.omegas[i] * Math.sin(s.thetas[i]);
  }
  return { x: vx * scale, y: vy * scale };
}

/**
 * Pointer position at wall-clock time `wallT` (ms, event.timeStamp clock):
 * linear interpolation between bracketing drag samples, short linear
 * extrapolation past the newest sample (≤25 ms), hold before the first.
 */
function pointerAtWall(wallT) {
  const S = pointerSamples;
  if (S.length === 0) return dragPointer;
  if (wallT <= S[0].t) return S[0];
  const last = S[S.length - 1];
  if (wallT >= last.t) {
    if (S.length < 2) return last;
    const prev = S[S.length - 2];
    const span = Math.max(1, last.t - prev.t);
    const extra = Math.min(wallT - last.t, 25);
    return {
      x: last.x + ((last.x - prev.x) / span) * extra,
      y: last.y + ((last.y - prev.y) / span) * extra,
    };
  }
  for (let i = 1; i < S.length; i++) {
    if (wallT <= S[i].t) {
      const a = S[i - 1];
      const b = S[i];
      const f = (wallT - a.t) / Math.max(1e-9, b.t - a.t);
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
  }
  return last;
}

function pushPointerSample(point, timeStamp) {
  pointerSamples.push({ t: timeStamp, x: point.x, y: point.y });
  while (pointerSamples.length > 2 && pointerSamples[0].t < timeStamp - 500) {
    pointerSamples.shift();
  }
}

function endDragState() {
  // No velocity injection on release: the spring hand has been driving the
  // link through the physics all along, so its simulated velocity is correct.
  dragging = false;
  dragIndex = -1;
  dragPointerId = null;
  dragPointerVel = { x: 0, y: 0 };
  hand.end();
  pointerSamples.length = 0;
  canvas.style.cursor = "default";
  setHeldUI(false);
  updateStatus();
}

canvas.addEventListener("pointerdown", (event) => {
  if (dragging) return;
  if (event.pointerType === "mouse" && event.button !== 0) return;
  const point = pointerPosition(event);
  const idx = hitMass(point);
  if (idx < 0) return;

  event.preventDefault();
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // Pointer may already be released; dragging still works via hover tracking.
  }

  dragging = true;
  dragIndex = idx;
  dragPointerId = event.pointerId;
  dragPointer = point;
  dragPointerVel = { x: 0, y: 0 };
  lastPointerTime = event.timeStamp;
  hand.begin(idx, point);
  pointerSamples.length = 0;
  pushPointerSample(point, event.timeStamp);
  canvas.style.cursor = "grabbing";
  setHeldUI(true);
  updateStatus();
});

canvas.addEventListener("pointermove", (event) => {
  const point = pointerPosition(event);
  if (dragging && event.pointerId === dragPointerId) {
    // Track smoothed pointer velocity (px/s) for analytic feedforward.
    const dt = (event.timeStamp - lastPointerTime) / 1000;
    if (dt > 0.002 && dt < 0.25) {
      const instX = (point.x - dragPointer.x) / dt;
      const instY = (point.y - dragPointer.y) / dt;
      dragPointerVel.x += 0.45 * (instX - dragPointerVel.x);
      dragPointerVel.y += 0.45 * (instY - dragPointerVel.y);
      const speed = Math.hypot(dragPointerVel.x, dragPointerVel.y);
      if (speed > 5000) {
        dragPointerVel.x *= 5000 / speed;
        dragPointerVel.y *= 5000 / speed;
      }
    }
    lastPointerTime = event.timeStamp;
    dragPointer = point;
    hand.setPointer(point);
    pushPointerSample(point, event.timeStamp);
  } else if (!dragging && event.pointerType === "mouse") {
    canvas.style.cursor = hitMass(point) >= 0 ? "grab" : "default";
  }
});

function endDrag(event) {
  if (!dragging || event.pointerId !== dragPointerId) return;
  endDragState();
}

canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

// --- Adaptive integration ------------------------------------------------------
// `epochMs` maps controller sim-time to the pointer-event wall clock:
// wallTime(t) = epochMs + t·1000. It is re-anchored before every advance()
// so stage times land on the wall-clock interval the pointer samples cover
// (this also absorbs pauses, during which sim-time freezes but the wall
// clock keeps running).
let epochMs = 0;

/**
 * Right-hand side of the ODE at (stage state, stage sim-time): free n-link
 * dynamics plus, while dragging, the spring-hand torque computed from the
 * stage state (previous joint and its velocity follow the stage thetas /
 * omegas) and the pointer interpolated to the stage time. Evaluating the
 * hand inside the derivative — rather than freezing it per step — is what
 * makes the forced system a consistent ODE for the adaptive stepper.
 */
function simDerivatives(s, t) {
  const p = linkParams();
  let torques = null;
  if (hand.isDragging()) {
    const pivot = pivotPoint();
    const scale = pixelsPerMeter();
    const joints = massPositions(s, p);
    const idx = hand.dragIndex();
    const prevJoint =
      idx === 0
        ? pivot
        : { x: pivot.x + joints[idx - 1].x * scale, y: pivot.y + joints[idx - 1].y * scale };
    torques = hand.torque({
      state: s,
      params: p,
      prevJoint,
      pointer: pointerAtWall(epochMs + t * 1000),
      pointerVel: dragPointerVel,
      prevJointVel: prevJointVelocityPx(s),
    });
  }
  return pendulumDerivatives(s, p, null, torques);
}

const controller = createAdvanceController({ deriv: simDerivatives, state });
state = controller.getState();

/**
 * Advance the simulation by frameDt with the adaptive DP5(4) controller.
 * The controller consumes the frame time exactly (no dropped time, no
 * MAX_SUBSTEPS cap), so sim-time, the chart timeline and the wall clock
 * stay in lock-step. frameDt itself is clamped by the caller. A non-finite
 * state (should be impossible with bounded torques) resets the swing
 * instead of killing the animation loop.
 */
function advanceSimulation(frameDt) {
  epochMs = performance.now() - controller.getSimTime() * 1000;
  try {
    controller.advance(frameDt);
    state = controller.getState();
  } catch {
    state = makeInitialState(nLinks);
    controller.reset(state);
    state = controller.getState();
    trail.length = 0;
  }
  if (!state.thetas.every(Number.isFinite) || !state.omegas.every(Number.isFinite)) {
    state = makeInitialState(nLinks);
    controller.reset(state);
    state = controller.getState();
    trail.length = 0;
  }
}

// --- Controls ----------------------------------------------------------------

lengthRange.addEventListener("input", () => {
  length = Number(lengthRange.value);
  trail.length = 0; // old trail was drawn at the previous rod length
  updateParamLabels();
});

function rebuildForN(newN) {
  if (newN === nLinks) return;
  if (dragging) endDragState();
  const old = state;
  const lastOmega = old.omegas[old.omegas.length - 1] ?? 0;
  state = {
    thetas: Array.from({ length: newN }, (_, i) => old.thetas[i] ?? defaultTheta(i)),
    omegas: Array.from({ length: newN }, (_, i) => old.omegas[i] ?? lastOmega),
  };
  nLinks = newN;
  controller.reset(state);
  state = controller.getState();
  timeline = 0;
  samples.length = 0;
  trail.length = 0;
  updateParamLabels();
}

nRange.addEventListener("input", () => {
  rebuildForN(Number(nRange.value));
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
  if (dragging) endDragState();
  state = makeInitialState(nLinks);
  controller.reset(state);
  state = controller.getState();
  timeline = 0;
  samples.length = 0;
  trail.length = 0;
});

// --- View switching -----------------------------------------------------------

let activeView = "sim";

function fitStage() {
  if (fitCanvas(canvas, ctx, stageWrap, stageSize)) {
    cssWidth = stageSize.w;
    cssHeight = stageSize.h;
    trail.length = 0;
  }
}

function showView(view) {
  activeView = view;
  simView.hidden = view !== "sim";
  plotsView.hidden = view !== "plots";
  tabSim.classList.toggle("active", view === "sim");
  tabPlots.classList.toggle("active", view === "plots");
  tabSim.setAttribute("aria-selected", String(view === "sim"));
  tabPlots.setAttribute("aria-selected", String(view === "plots"));
  // Sizes change when a hidden view becomes visible; refit synchronously.
  if (view === "sim") fitStage();
  else for (const chart of Object.values(charts)) fitChart(chart);
}

tabSim.addEventListener("click", () => showView("sim"));
tabPlots.addEventListener("click", () => showView("plots"));

// --- Sizing --------------------------------------------------------------------

function fitCanvas(canvasEl, ctxEl, wrapEl, size) {
  const rect = wrapEl.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return false;
  if (size.w === rect.width && size.h === rect.height && canvasEl.width > 0) return false;
  size.w = rect.width;
  size.h = rect.height;
  const dpr = window.devicePixelRatio || 1;
  canvasEl.width = Math.round(rect.width * dpr);
  canvasEl.height = Math.round(rect.height * dpr);
  ctxEl.setTransform(dpr, 0, 0, dpr, 0, 0);
  return true;
}

function fitChart(chart) {
  fitCanvas(chart.canvas, chart.ctx, chart.wrap, chart.size);
}

const resizeObserver = new ResizeObserver((entries) => {
  for (const entry of entries) {
    if (entry.target === stageWrap) fitStage();
    else if (entry.target === charts.lag.wrap) fitChart(charts.lag);
    else if (entry.target === charts.ham.wrap) fitChart(charts.ham);
  }
});
resizeObserver.observe(stageWrap);
resizeObserver.observe(charts.lag.wrap);
resizeObserver.observe(charts.ham.wrap);
fitStage();

// --- Stage drawing -------------------------------------------------------------

function drawStand(pivot, rodMaxPx) {
  const floorY = cssHeight - 30;
  const postOffset = Math.min(rodMaxPx + 64, cssWidth / 2 - 28);
  const barY = pivot.y - 20;

  // Floor line
  ctx.strokeStyle = "rgba(91, 122, 160, 0.35)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(16, floorY);
  ctx.lineTo(cssWidth - 16, floorY);
  ctx.stroke();

  ctx.fillStyle = "#8fa5bd";
  for (const side of [-1, 1]) {
    const x = pivot.x + side * postOffset;
    ctx.fillRect(x - 5, barY, 10, floorY - barY); // post
    ctx.fillRect(x - 30, floorY - 8, 60, 8); // foot
  }
  // Crossbar the first link hangs from
  ctx.fillRect(pivot.x - postOffset, barY, postOffset * 2, 12);
  // Mount down to the pivot
  ctx.fillRect(pivot.x - 4, barY + 12, 8, pivot.y - barY - 12);
}

function draw() {
  if (cssWidth === 0 || cssHeight === 0) return;
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const pivot = pivotPoint();
  const scale = pixelsPerMeter();
  const positions = massPixelPositions();
  const radius = bobRadius();

  drawStand(pivot, MAX_LENGTH * scale);

  // Bob's circular path (single pendulum only — multi-link paths are clutter)
  if (nLinks === 1) {
    ctx.save();
    ctx.strokeStyle = "rgba(91, 122, 160, 0.25)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 7]);
    ctx.beginPath();
    ctx.arc(pivot.x, pivot.y, length * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Trails (one per mass)
  if (trailToggle.checked && trail.length > 1) {
    for (let m = 0; m < nLinks; m++) {
      const [hi] = PALETTE[m % PALETTE.length];
      for (let i = 1; i < trail.length; i++) {
        const a = i / trail.length;
        ctx.strokeStyle = hi;
        ctx.globalAlpha = 0.05 + 0.25 * a;
        ctx.lineWidth = 0.8 + 1.8 * a;
        ctx.beginPath();
        ctx.moveTo(trail[i - 1][m].x, trail[i - 1][m].y);
        ctx.lineTo(trail[i][m].x, trail[i][m].y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }

  // Downward vertical reference from the pivot
  ctx.save();
  ctx.strokeStyle = "rgba(91, 122, 160, 0.4)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 7]);
  ctx.beginPath();
  ctx.moveTo(pivot.x, pivot.y);
  ctx.lineTo(pivot.x, pivot.y + length * scale);
  ctx.stroke();
  ctx.restore();

  // Angle arc for the first link (single pendulum only)
  if (nLinks === 1) {
    const wrapped = wrapAngle(state.thetas[0]);
    if (Math.abs(wrapped) > 0.02) {
      const downAngle = Math.PI / 2;
      const rodPx = length * scale;
      const arcR = Math.max(18, Math.min(58, rodPx * 0.5));
      ctx.save();
      ctx.strokeStyle = "rgba(21, 92, 197, 0.75)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pivot.x, pivot.y, arcR, downAngle - wrapped, downAngle, wrapped < 0);
      ctx.stroke();
      const labelAngle = downAngle - wrapped / 2;
      const lx = pivot.x + Math.cos(labelAngle) * (arcR + 24);
      const ly = pivot.y + Math.sin(labelAngle) * (arcR + 24);
      ctx.fillStyle = "#155cc5";
      ctx.font = "600 13px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`θ ${Math.abs(Math.round((wrapped * 180) / Math.PI))}°`, lx, ly);
      ctx.restore();
    }
  }

  // Links (rods)
  const joints = [pivot, ...positions];
  ctx.lineCap = "round";
  for (let i = 0; i < nLinks; i++) {
    ctx.strokeStyle = dragging && i === dragIndex ? "#1f6feb" : "#33465f";
    ctx.lineWidth = Math.max(2.5, 4.5 - i * 0.3);
    ctx.beginPath();
    ctx.moveTo(joints[i].x, joints[i].y);
    ctx.lineTo(joints[i + 1].x, joints[i + 1].y);
    ctx.stroke();
  }

  // Masses
  positions.forEach((pos, i) => {
    const [light, mid, dark] = PALETTE[i % PALETTE.length];
    if (dragging && i === dragIndex) {
      ctx.strokeStyle = "rgba(31, 111, 235, 0.45)";
      ctx.lineWidth = 3;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, radius + 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const gradient = ctx.createRadialGradient(
      pos.x - radius * 0.35,
      pos.y - radius * 0.4,
      radius * 0.15,
      pos.x,
      pos.y,
      radius * 1.05,
    );
    gradient.addColorStop(0, light);
    gradient.addColorStop(0.45, mid);
    gradient.addColorStop(1, dark);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = dark;
    ctx.lineWidth = 2;
    ctx.stroke();

    if (nLinks > 1) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
      ctx.font = `700 ${Math.max(10, radius * 0.55)}px 'Segoe UI', sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(i + 1), pos.x, pos.y + 0.5);
    }
  });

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

// --- Chart drawing -------------------------------------------------------------

function drawChart(chart) {
  const { w, h } = chart.size;
  if (w === 0 || h === 0) return;
  const c = chart.ctx;
  c.clearRect(0, 0, w, h);

  const L = 56;
  const R = w - 14;
  const T = 10;
  const B = h - 24;
  const plotW = R - L;
  const plotH = B - T;
  if (plotW <= 0 || plotH <= 0) return;

  // Grow from the left edge for the first windowful, then scroll like a scope.
  const t1 = Math.max(CHART_WINDOW, timeline);
  const t0 = t1 - CHART_WINDOW;
  const x = (t) => L + ((t - t0) / CHART_WINDOW) * plotW;
  const visible = samples.filter((s) => s.t >= t0);

  // Auto-scale to what's in the window (with headroom for a flat line).
  let ymin = Infinity;
  let ymax = -Infinity;
  for (const s of visible) {
    ymin = Math.min(ymin, s[chart.key]);
    ymax = Math.max(ymax, s[chart.key]);
  }
  if (!Number.isFinite(ymin)) {
    ymin = -1;
    ymax = 1;
  }
  const range = ymax - ymin;
  // Pad by 15% of the range, but at least ~2% of the magnitude: a conserved
  // ℋ otherwise auto-scales to its own numerical noise (~1e-6 J) and looks
  // like a wandering signal with indistinguishable tick labels.
  let pad = Math.max(range * 0.15, Math.abs(ymax) * 0.02, Math.abs(ymin) * 0.02);
  if (pad === 0) pad = 0.5;
  ymin -= pad;
  ymax += pad;
  const yRange = ymax - ymin;
  const y = (v) => T + ((ymax - v) / yRange) * plotH;
  const decimals = yRange < 3 ? 2 : yRange < 30 ? 1 : 0;

  c.save();
  c.font = "11px 'Segoe UI', sans-serif";
  c.textBaseline = "middle";

  // Horizontal gridlines + y labels (joules)
  c.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const v = ymin + (yRange * i) / 4;
    const yy = y(v);
    c.strokeStyle = "rgba(91, 122, 160, 0.1)";
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(L, yy);
    c.lineTo(R, yy);
    c.stroke();
    c.fillStyle = "#7b8aa0";
    c.fillText(v.toFixed(decimals), L - 8, yy);
  }

  // Vertical gridlines every 5 s
  c.textAlign = "center";
  for (let t = Math.ceil(t0 / 5) * 5; t <= t1; t += 5) {
    const xx = x(t);
    c.strokeStyle = "rgba(91, 122, 160, 0.08)";
    c.beginPath();
    c.moveTo(xx, T);
    c.lineTo(xx, B);
    c.stroke();
    c.fillStyle = "#7b8aa0";
    c.fillText(`${t}s`, xx, h - 12);
  }

  // Zero line (where the range straddles it)
  if (ymin < 0 && ymax > 0) {
    c.strokeStyle = "rgba(51, 70, 95, 0.4)";
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(L, y(0));
    c.lineTo(R, y(0));
    c.stroke();
  }

  // Plot border
  c.strokeStyle = "rgba(91, 122, 160, 0.18)";
  c.lineWidth = 1;
  c.strokeRect(L, T, plotW, plotH);

  if (visible.length === 0) {
    c.fillStyle = "#7b8aa0";
    c.font = "600 13px 'Segoe UI', sans-serif";
    c.fillText("Waiting for data…", L + plotW / 2, T + plotH / 2);
  } else {
    c.strokeStyle = chart.color;
    c.lineWidth = 2;
    c.lineJoin = "round";
    c.lineCap = "round";
    c.beginPath();
    visible.forEach((s, i) => {
      const xx = x(s.t);
      const yy = y(s[chart.key]);
      if (i === 0) c.moveTo(xx, yy);
      else c.lineTo(xx, yy);
    });
    c.stroke();

    // Current-value dot at the newest sample
    const last = visible[visible.length - 1];
    c.fillStyle = chart.color;
    c.beginPath();
    c.arc(x(last.t), y(last[chart.key]), 3.5, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = "#ffffff";
    c.lineWidth = 1.5;
    c.stroke();
  }
  c.restore();
}

function drawCharts() {
  drawChart(charts.lag);
  drawChart(charts.ham);
}

// --- Main loop ---------------------------------------------------------------

function pushTrailPoint() {
  if (!trailToggle.checked) return;
  const positions = massPixelPositions();
  const last = trail[trail.length - 1];
  const lastMass = positions[positions.length - 1];
  const prevLast = last?.[last.length - 1];
  if (!last || Math.hypot(lastMass.x - prevLast.x, lastMass.y - prevLast.y) > 2.5) {
    trail.push(positions);
    if (trail.length > 110) trail.shift();
  }
}

let lastTimestamp = performance.now();

function frame(now) {
  const frameDt = Math.min((now - lastTimestamp) / 1000, MAX_FRAME_DT);
  lastTimestamp = now;

  if (dragging) {
    // Pointer velocity decays when no move events arrive (hand held still),
    // so the analytic feedforward doesn't chase a stale velocity.
    if (now - lastPointerTime > 50) {
      dragPointerVel.x *= 0.82;
      dragPointerVel.y *= 0.82;
    }
    advanceSimulation(frameDt);
    timeline += frameDt;
    recordSample();
    pushTrailPoint();
  } else if (running) {
    advanceSimulation(frameDt);
    timeline += frameDt;
    recordSample();
    pushTrailPoint();
  }

  if (activeView === "sim") draw();
  else drawCharts();
  updateReadouts();
  requestAnimationFrame(frame);
}

updateParamLabels();
updateStatus();
requestAnimationFrame(frame);
