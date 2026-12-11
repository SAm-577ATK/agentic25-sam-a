// Adaptive stepping for the n-link pendulum.
//
// Pure module - no DOM. The caller supplies the derivative function
// `deriv(state, t) -> { dThetas, dOmegas }` (e.g. built on top of
// pendulumDerivatives from physics.js) and an initial state
// { thetas: [...], omegas: [...] }. The derivative is called with the
// *stage* state and *stage* time of each Runge-Kutta stage, so a
// time/state-dependent forcing (such as the spring hand in hand.js) is a
// proper ODE right-hand side instead of a per-step frozen input.
//
// Integration uses the embedded Dormand-Prince 5(4) pair (DOPRI5): each step
// produces a 5th-order solution and a 4th-order solution, and the difference
// between them is the local truncation-error estimate used to adapt the
// step size. Step-size selection is additionally clamped so that no link
// rotates more than MAX_ANGLE_STEP per step, and so that the step never
// undershoots MIN_DT (the base dt range is [MIN_DT, MAX_DT]).
//
// Accepted states have their angles wrapped to (-PI, PI]: the dynamics are
// 2PI-periodic in every theta, and wrapping keeps the error-control scale
// (rtol * |theta|) and the trig arguments bounded no matter how many times
// a link loops over the top.
//
// The adaptive loop (advanceSimulation / createAdvanceController) consumes
// the frame time exactly: no frame time is dropped, even when a frame needs
// many sub-steps.

export const MAX_DT = 1 / 960; // s - base (most permissive) step
export const MIN_DT = 1 / 15360; // s - step size floor
export const MAX_ANGLE_STEP = 0.01; // rad - max rotation of any link per step
export const DEFAULT_RTOL = 1e-9;
export const DEFAULT_ATOL = 1e-11;

const TWO_PI = 2 * Math.PI;

const EPS = 1e-12; // accumulator "nothing left" threshold
const MAX_ERROR_TRIES = 100; // shrink/retry loop for the error estimate

// Dormand-Prince 5(4) tableau. A[s] holds the coefficients for stage s
// (stages are 1-based; A[1] is unused). STAGE_C[s] is the stage time as a
// fraction of the step (C[1] = 0, C[7] = 1 for the FSAL evaluation at y5).
const STAGE_C = [0, 0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1, 1];
const A = [
  [],
  [],
  [1 / 5],
  [3 / 40, 9 / 40],
  [44 / 45, -56 / 15, 32 / 9],
  [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
  [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
];
const B5 = [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84, 0];
const B4 = [5179 / 57600, 0, 7571 / 16695, 393 / 640, -92097 / 339200, 187 / 2100, 1 / 40];

// Tolerance object: { rtol, atol }.
const DEFAULT_TOL = { rtol: DEFAULT_RTOL, atol: DEFAULT_ATOL };

function cloneState(state) {
  return { thetas: [...state.thetas], omegas: [...state.omegas] };
}

function stateSize(state) {
  return state.thetas.length;
}

/** y + dt * sum_j coeffs[j] * k_j, applied componentwise. */
function combine(y, ks, coeffs, dt) {
  const n = stateSize(y);
  const thetas = new Array(n);
  const omegas = new Array(n);
  for (let i = 0; i < n; i++) {
    let sT = 0;
    let sO = 0;
    for (let j = 0; j < coeffs.length && j < ks.length; j++) {
      const w = coeffs[j];
      if (w !== 0) {
        sT += w * ks[j].dThetas[i];
        sO += w * ks[j].dOmegas[i];
      }
    }
    thetas[i] = y.thetas[i] + dt * sT;
    omegas[i] = y.omegas[i] + dt * sO;
  }
  return { thetas, omegas };
}

/** Wrap every angle to (-PI, PI] (angles are 2PI-periodic in the dynamics). */
export function wrapAngles(state) {
  return {
    thetas: state.thetas.map((th) => th - TWO_PI * Math.round(th / TWO_PI)),
    omegas: [...state.omegas],
  };
}

/**
 * One Dormand-Prince 5(4) step: returns { state, err, errNorm }.
 * `state` is the 5th-order solution; `err` holds the difference between the
 * 5th- and 4th-order solutions (the local error estimate), scaled so that
 * errNorm <= 1 means "accept". The input state is not mutated. `t` is the
 * time at the start of the step; `deriv` is evaluated at each stage's own
 * state and time (y, t), (stage_s, t + C[s]*dt), ..., (y5, t + dt).
 */
export function dp54Step(deriv, y, dt, tol = DEFAULT_TOL, t = 0) {
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError(`dt must be a non-negative number, got ${dt}`);
  }
  const ks = [deriv(y, t)];
  for (let s = 2; s <= 6; s++) {
    const stage = combine(y, ks, A[s], dt);
    ks.push(deriv(stage, t + STAGE_C[s] * dt));
  }
  // 5th-order solution (b5 = a7 row; the 7th stage is not needed for it).
  const y5 = combine(y, ks, B5, dt);
  // 7th stage: derivative at the 5th-order solution (FSAL property).
  ks.push(deriv(y5, t + dt));
  // 4th-order solution (bhat).
  const y4 = combine(y, ks, B4, dt);

  const n = stateSize(y);
  const errThetas = new Array(n);
  const errOmegas = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const sT = tol.atol + tol.rtol * Math.max(Math.abs(y.thetas[i]), Math.abs(y5.thetas[i]));
    const sO = tol.atol + tol.rtol * Math.max(Math.abs(y.omegas[i]), Math.abs(y5.omegas[i]));
    const eT = y5.thetas[i] - y4.thetas[i];
    const eO = y5.omegas[i] - y4.omegas[i];
    errThetas[i] = eT;
    errOmegas[i] = eO;
    sum += (eT / sT) ** 2 + (eO / sO) ** 2;
  }
  const errNorm = Math.sqrt(sum / (2 * n));
  return { state: y5, err: { thetas: errThetas, omegas: errOmegas }, errNorm };
}

function maxAbsOmega(state) {
  let m = 0;
  for (const w of state.omegas) {
    const a = Math.abs(w);
    if (a > m) m = a;
  }
  return m;
}

function maxAngleChange(from, to) {
  let m = 0;
  for (let i = 0; i < from.thetas.length; i++) {
    // Wrap-aware difference: states are kept in (-PI, PI], so a step that
    // crosses the seam must not look like a ~2PI jump.
    let d = to.thetas[i] - from.thetas[i];
    d -= TWO_PI * Math.round(d / TWO_PI);
    const a = Math.abs(d);
    if (a > m) m = a;
  }
  return m;
}

/**
 * Advance the simulation by frameDt using the adaptive DP5(4) loop.
 * The state, step-size bounds and the derivative function are fixed.
 * Returns { state, simTime, steps } where `steps` records every accepted
 * sub-step: { t, dt, maxAngleChange }.
 */
export function advanceSimulation(config) {
  const controller = createAdvanceController(config);
  return controller.advance(config.frameDt ?? 0);
}

/**
 * Create an adaptive-loop controller. `advance(frameDt)` advances the
 * simulation by frameDt seconds (frame time is never dropped: the internal
 * accumulator carries leftover time across calls).
 */
export function createAdvanceController(config = {}) {
  const cfg = {
    maxDt: config.maxDt ?? MAX_DT,
    minDt: config.minDt ?? MIN_DT,
    maxAngleStep: config.maxAngleStep ?? MAX_ANGLE_STEP,
    rtol: config.rtol ?? DEFAULT_RTOL,
    atol: config.atol ?? DEFAULT_ATOL,
  };
  if (!config.deriv) throw new RangeError("createAdvanceController needs a deriv function");
  if (!config.state || !Array.isArray(config.state.thetas)) {
    throw new RangeError("createAdvanceController needs an initial state { thetas, omegas }");
  }

  let state = wrapAngles(cloneState(config.state));
  let accumulator = 0;
  let simTime = 0;
  let dtHint = cfg.maxDt;

  function angleStepBound() {
    const w = maxAbsOmega(state);
    if (w <= 0) return cfg.maxDt;
    return Math.min(cfg.maxDt, cfg.maxAngleStep / w);
  }

  /** One step with error control; returns the accepted step. */
  function takeStep(dt, t0) {
    let d = dt;
    for (let i = 0; i < MAX_ERROR_TRIES; i++) {
      const r = dp54Step(config.deriv, state, d, { rtol: cfg.rtol, atol: cfg.atol }, t0);
      if (r.errNorm <= 1 || d <= cfg.minDt) {
        let nextDt;
        if (r.errNorm <= 1) {
          nextDt = d * Math.min(5, Math.max(1.1, 0.9 * Math.pow(r.errNorm, -0.2)));
        } else {
          nextDt = d * Math.max(0.2, Math.min(0.9, 0.9 * Math.pow(1 / r.errNorm, 0.2)));
        }
        return { state: r.state, dt: d, errNorm: r.errNorm, nextDt };
      }
      d = d * Math.max(0.2, Math.min(0.9, 0.9 * Math.pow(1 / r.errNorm, 0.2)));
    }
    // Should not happen (d would have hit minDt); take the last attempt.
    const r = dp54Step(config.deriv, state, d, { rtol: cfg.rtol, atol: cfg.atol }, t0);
    return { state: r.state, dt: d, errNorm: r.errNorm, nextDt: d };
  }

  function advance(frameDt) {
    if (!Number.isFinite(frameDt) || frameDt < 0) {
      throw new RangeError(`frameDt must be a non-negative number, got ${frameDt}`);
    }
    accumulator += frameDt;
    const steps = [];
    while (accumulator > EPS) {
      let dt = Math.min(dtHint, angleStepBound());
      dt = Math.min(dt, accumulator);
      if (dt < cfg.minDt) dt = Math.min(cfg.minDt, accumulator);
      // Take a step, enforcing the per-step angle rule.
      let res;
      for (let attempt = 0; attempt < 24; attempt++) {
        res = takeStep(dt, simTime);
        const change = maxAngleChange(state, res.state);
        if (change <= cfg.maxAngleStep || dt <= cfg.minDt) break;
        dt = Math.max(cfg.minDt, dt * (cfg.maxAngleStep / change));
      }
      const prev = state;
      state = wrapAngles(res.state);
      simTime += res.dt;
      accumulator -= res.dt;
      dtHint = res.nextDt;
      steps.push({ t: simTime - res.dt, dt: res.dt, maxAngleChange: maxAngleChange(prev, state) });
    }
    return { state, simTime, steps };
  }

  return {
    advance,
    getState: () => state,
    getSimTime: () => simTime,
    reset(newState) {
      state = wrapAngles(cloneState(newState ?? config.state));
      accumulator = 0;
      simTime = 0;
      dtHint = cfg.maxDt;
    },
  };
}
