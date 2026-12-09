import {
  DEFAULT_GRAVITY,
  angleFromOffset,
  bobOffset,
  hamiltonian,
  kineticEnergy,
  lagrangian,
  potentialEnergy,
  rk4Step,
  unwrapNear,
  wrapAngle,
} from "./physics.js";

// --- Configuration -----------------------------------------------------------

const MAX_LENGTH = 2.0; // m — matches the length slider's maximum
const MASS = 1; // kg — fixed; ℒ and ℋ are plotted in joules for a 1 kg bob
const FIXED_DT = 1 / 480; // s — RK4 sub-step; small enough that undamped energy is conserved
const MAX_FRAME_DT = 0.05; // s — clamp long frames (tab switch) to avoid a spiral of death
const BOB_RADIUS = 26; // px
const GRAB_SLACK = 18; // px of extra tolerance around the bob when grabbing
const THROW_WINDOW_MS = 120; // ms of drag history used to estimate release velocity
const MAX_THROW_OMEGA = 20; // rad/s — sanity clamp on throws
const START_THETA = 0.9; // rad (~52°)
const CHART_WINDOW = 20; // s of ℒ/ℋ history shown in the plots view
const CHART_BUFFER = 25; // s of history kept in memory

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

let length = Number(lengthRange.value);
let gravity = Number(gravityRange.value) || DEFAULT_GRAVITY;
let damping = Number(dampingRange.value) || 0;

let state = { theta: START_THETA, omega: 0 };
let running = true;
let simTime = 0;
let accumulator = 0;

let cssWidth = 0;
let cssHeight = 0;
const stageSize = { w: 0, h: 0 }; // last fitted stage size, synced to cssWidth/cssHeight
const trail = [];

function params() {
  return { length, gravity, damping };
}

function energiesFor(omega) {
  const p = params();
  return {
    kinetic: kineticEnergy(omega, p, MASS),
    potential: potentialEnergy(state.theta, p, MASS),
    lagrangian: lagrangian(state.theta, omega, p, MASS),
    hamiltonian: hamiltonian(state.theta, omega, p, MASS),
  };
}

// --- ℒ/ℋ history --------------------------------------------------------------
// Recorded on the chart timeline, which advances while the pendulum runs or
// is being dragged (so injecting energy by hand shows up in the plots), and
// freezes while paused.

let timeline = 0;
const samples = []; // { t, lag, ham }

function recordSample(omega) {
  const e = energiesFor(omega);
  samples.push({ t: timeline, lag: e.lagrangian, ham: e.hamiltonian });
  while (samples.length > 0 && samples[0].t < timeline - CHART_BUFFER) {
    samples.shift();
  }
}

// --- Geometry ----------------------------------------------------------------
// The pivot sits mid-stage on a stand, and the pixel scale fits the bob's whole
// circular path (diameter) inside the stage at maximum length — so loops over
// the top stay in frame, while the rod still visibly grows/shrinks with the slider.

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
  const displayOmega = dragging ? estimateOmega() : state.omega;
  const e = energiesFor(displayOmega);
  thetaValue.textContent = `${((wrapAngle(state.theta) * 180) / Math.PI).toFixed(1)}°`;
  omegaValue.textContent = `${displayOmega.toFixed(2)} rad/s`;
  simTimeValue.textContent = `${simTime.toFixed(1)} s`;
  kineticValue.textContent = fmtJ(e.kinetic);
  potentialValue.textContent = fmtJ(e.potential);
  lagrangianValue.textContent = fmtJ(e.lagrangian);
  hamiltonianValue.textContent = fmtJ(e.hamiltonian);
  lagrangianNow.textContent = fmtJ(e.lagrangian);
  hamiltonianNow.textContent = fmtJ(e.hamiltonian);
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
  // Crossbar the pivot hangs from
  ctx.fillRect(pivot.x - postOffset, barY, postOffset * 2, 12);
  // Mount down to the pivot
  ctx.fillRect(pivot.x - 4, barY + 12, 8, pivot.y - barY - 12);
}

function draw() {
  if (cssWidth === 0 || cssHeight === 0) return;
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const pivot = pivotPoint();
  const scale = pixelsPerMeter();
  const rodPx = length * scale;
  const bob = bobPosition();
  const wrapped = wrapAngle(state.theta);

  drawStand(pivot, MAX_LENGTH * scale);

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
  const pad = range < 1e-9 ? Math.max(Math.abs(ymax) * 0.1, 0.5) : range * 0.15;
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

  if (dragging) {
    timeline += frameDt;
    recordSample(estimateOmega());
    pushTrailPoint();
  } else if (running) {
    accumulator += frameDt;
    while (accumulator >= FIXED_DT) {
      state = rk4Step(state, FIXED_DT, params());
      simTime += FIXED_DT;
      accumulator -= FIXED_DT;
    }
    timeline += frameDt;
    recordSample(state.omega);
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
