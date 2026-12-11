// Pure pendulum physics — no DOM dependencies, so it is unit-testable.
//
// State is { theta, omega }:
//   theta — angle from the downward vertical, in radians (0 = hanging straight down)
//   omega — angular velocity d(theta)/dt, in rad/s
//
// Equations of motion for a simple pendulum of length L under gravity g,
// with optional linear damping c:
//
//   d(theta)/dt = omega
//   d(omega)/dt = -(g / L) * sin(theta) - c * omega
//
// Fixed-step integration uses the classic 4th-order Runge–Kutta (RK4)
// method (rk4Step); the simulator itself uses the adaptive Dormand-Prince
// 5(4) stepper in public/adaptive.js, which adapts dt from a local
// truncation-error estimate.
//
// The same module also integrates an n-link pendulum: n point masses on
// massless rigid links, hinged in a chain from a fixed pivot. Generalized
// coordinates are the link angles θ₁…θₙ (from the downward vertical), with
// parameters { lengths, masses, gravity, damping }. Its equations come from
// the Lagrangian ℒ = T − V and have the matrix form
//
//   M(θ)·θ̈ + bias(θ, ω) + damping·M(θ)·ω = 0
//
// where M is the (angle-dependent) mass matrix, bias collects the velocity
// (Coriolis/centrifugal) and gravity terms, and the damping term is
// mass-matrix-proportional viscous damping — for n = 1 it reduces exactly to
// the −c·ω term above. State is { thetas: [...], omegas: [...] }; the legacy
// single-link { theta, omega } + { length } shape is still accepted everywhere.

export const DEFAULT_GRAVITY = 9.81; // m/s²

function resolveParams(params = {}) {
  const length = params.length;
  const gravity = params.gravity ?? DEFAULT_GRAVITY;
  const damping = params.damping ?? 0;

  if (!Number.isFinite(length) || length <= 0) {
    throw new RangeError(`length must be a positive number, got ${length}`);
  }
  if (!Number.isFinite(gravity) || gravity < 0) {
    throw new RangeError(`gravity must be a non-negative number, got ${gravity}`);
  }
  if (!Number.isFinite(damping) || damping < 0) {
    throw new RangeError(`damping must be a non-negative number, got ${damping}`);
  }
  return { length, gravity, damping };
}

function validateState(state) {
  if (!state || !Number.isFinite(state.theta) || !Number.isFinite(state.omega)) {
    throw new RangeError("state must have finite numeric theta and omega");
  }
}

/**
 * Time derivatives of the state for the given parameters.
 * Legacy single-link states return { dTheta, dOmega }; n-link array states
 * ({ thetas, omegas }) return { dThetas, dOmegas }. An optional constraint
 * { index, alpha, omega? } drives one link kinematically (see accelerations).
 */
export function pendulumDerivatives(state, params = {}, constraint = null, torques = null) {
  if (state && (Array.isArray(state.thetas) || Array.isArray(state.omegas))) {
    const p = resolveLinkParams(params);
    const { thetas, omegas } = normalizeArrays(state, p);
    return derivativesArrays(thetas, omegas, p, constraint, torques);
  }
  validateState(state);
  const p = resolveLinkParams(params);
  if (p.lengths.length !== 1) {
    throw new RangeError(`state has 1 link but params describe ${p.lengths.length}`);
  }
  const c = resolveConstraint(constraint, 1);
  if (c) return { dTheta: c.omega ?? state.omega, dOmega: c.alpha };
  let dOmega = -(p.gravity / p.lengths[0]) * Math.sin(state.theta) - p.damping * state.omega;
  if (torques != null) {
    validateAngleArray(torques, 1, "torques");
    dOmega += torques[0] / (p.masses[0] * p.lengths[0] ** 2);
  }
  return { dTheta: state.omega, dOmega };
}

/**
 * Advance the state by dt seconds using one RK4 step.
 * Returns a new state object (same shape as the input); the input is not mutated.
 * An optional constraint { index, alpha, omega? } drives one link
 * kinematically for the duration of the step (see accelerations).
 */
export function rk4Step(state, dt, params = {}, constraint = null, torques = null) {
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError(`dt must be a non-negative number, got ${dt}`);
  }

  if (state && (Array.isArray(state.thetas) || Array.isArray(state.omegas))) {
    const p = resolveLinkParams(params);
    const start = normalizeArrays(state, p);
    const addScaled = (s, d, f) => ({
      thetas: s.thetas.map((v, i) => v + d.dThetas[i] * f),
      omegas: s.omegas.map((v, i) => v + d.dOmegas[i] * f),
    });
    const deriv = (s) => derivativesArrays(s.thetas, s.omegas, p, constraint, torques);
    const k1 = deriv(start);
    const k2 = deriv(addScaled(start, k1, dt / 2));
    const k3 = deriv(addScaled(start, k2, dt / 2));
    const k4 = deriv(addScaled(start, k3, dt));
    return {
      thetas: start.thetas.map(
        (v, i) => v + (dt / 6) * (k1.dThetas[i] + 2 * k2.dThetas[i] + 2 * k3.dThetas[i] + k4.dThetas[i]),
      ),
      omegas: start.omegas.map(
        (v, i) => v + (dt / 6) * (k1.dOmegas[i] + 2 * k2.dOmegas[i] + 2 * k3.dOmegas[i] + k4.dOmegas[i]),
      ),
    };
  }

  validateState(state);
  const p = resolveLinkParams(params);
  const deriv = (s) => pendulumDerivatives(s, p, constraint, torques);

  const k1 = deriv(state);
  const k2 = deriv({
    theta: state.theta + (k1.dTheta * dt) / 2,
    omega: state.omega + (k1.dOmega * dt) / 2,
  });
  const k3 = deriv({
    theta: state.theta + (k2.dTheta * dt) / 2,
    omega: state.omega + (k2.dOmega * dt) / 2,
  });
  const k4 = deriv({
    theta: state.theta + k3.dTheta * dt,
    omega: state.omega + k3.dOmega * dt,
  });

  return {
    theta:
      state.theta +
      (dt / 6) * (k1.dTheta + 2 * k2.dTheta + 2 * k3.dTheta + k4.dTheta),
    omega:
      state.omega +
      (dt / 6) * (k1.dOmega + 2 * k2.dOmega + 2 * k3.dOmega + k4.dOmega),
  };
}

/** Small-angle period T = 2π√(L/g), in seconds. Exact only for small swings. */
export function smallAnglePeriod(length, gravity = DEFAULT_GRAVITY) {
  const { length: L, gravity: g } = resolveParams({ length, gravity });
  if (g === 0) return Infinity;
  return 2 * Math.PI * Math.sqrt(L / g);
}

/**
 * Mechanical energy per unit mass (J/kg), zero referenced at the lowest point:
 *   E/m = ½(Lω)² + gL(1 − cosθ)
 */
export function specificEnergy(theta, omega, params = {}) {
  if (!Number.isFinite(theta) || !Number.isFinite(omega)) {
    throw new RangeError("theta and omega must be finite numbers");
  }
  const { length, gravity } = resolveParams(params);
  const kinetic = 0.5 * (length * omega) ** 2;
  const potential = gravity * length * (1 - Math.cos(theta));
  return kinetic + potential;
}

function resolveMass(mass) {
  if (!Number.isFinite(mass) || mass <= 0) {
    throw new RangeError(`mass must be a positive number, got ${mass}`);
  }
  return mass;
}

function validateOmega(omega) {
  if (!Number.isFinite(omega)) {
    throw new RangeError(`omega must be a finite number, got ${omega}`);
  }
}

/** Kinetic energy T = ½·m·(Lω)², in joules for mass in kg. */
export function kineticEnergy(omega, params = {}, mass = 1) {
  validateOmega(omega);
  const { length } = resolveParams(params);
  const m = resolveMass(mass);
  return 0.5 * m * (length * omega) ** 2;
}

/**
 * Potential energy V = m·g·L·(1 − cosθ), zero at the lowest point
 * (the highest point, θ = π, gives V = 2mgL).
 */
export function potentialEnergy(theta, params = {}, mass = 1) {
  if (!Number.isFinite(theta)) {
    throw new RangeError(`theta must be a finite number, got ${theta}`);
  }
  const { length, gravity } = resolveParams(params);
  const m = resolveMass(mass);
  return m * gravity * length * (1 - Math.cos(theta));
}

/** Lagrangian ℒ = T − V. Oscillates in sign as the bob swings. */
export function lagrangian(theta, omega, params = {}, mass = 1) {
  return (
    kineticEnergy(omega, params, mass) - potentialEnergy(theta, params, mass)
  );
}

/**
 * Hamiltonian ℋ = T + V — the total mechanical energy.
 * Constant for the undamped pendulum; changes only when something external
 * acts (dragging, changing L/g, or damping).
 */
export function hamiltonian(theta, omega, params = {}, mass = 1) {
  return (
    kineticEnergy(omega, params, mass) + potentialEnergy(theta, params, mass)
  );
}

// --- n-link pendulum ---------------------------------------------------------

function resolveLinkParams(params = {}) {
  const lengths = params.lengths ?? (params.length != null ? [params.length] : undefined);
  const gravity = params.gravity ?? DEFAULT_GRAVITY;
  const damping = params.damping ?? 0;

  if (!Array.isArray(lengths) || lengths.length === 0) {
    throw new RangeError("lengths must be a non-empty array");
  }
  for (const l of lengths) {
    if (!Number.isFinite(l) || l <= 0) {
      throw new RangeError(`each length must be a positive number, got ${l}`);
    }
  }
  const masses = params.masses ?? lengths.map(() => 1);
  if (!Array.isArray(masses) || masses.length !== lengths.length) {
    throw new RangeError("masses must be an array with the same length as lengths");
  }
  for (const m of masses) {
    if (!Number.isFinite(m) || m <= 0) {
      throw new RangeError(`each mass must be a positive number, got ${m}`);
    }
  }
  if (!Number.isFinite(gravity) || gravity < 0) {
    throw new RangeError(`gravity must be a non-negative number, got ${gravity}`);
  }
  if (!Number.isFinite(damping) || damping < 0) {
    throw new RangeError(`damping must be a non-negative number, got ${damping}`);
  }
  return { lengths: [...lengths], masses: [...masses], gravity, damping };
}

function suffixMasses(masses) {
  // suffix[i] = m_i + m_{i+1} + … + m_n (mass carried by link i and beyond)
  const suffix = new Array(masses.length).fill(0);
  let sum = 0;
  for (let i = masses.length - 1; i >= 0; i--) {
    sum += masses[i];
    suffix[i] = sum;
  }
  return suffix;
}

function validateAngleArray(values, n, label) {
  if (!Array.isArray(values) || values.length !== n) {
    throw new RangeError(`${label} must be an array of length ${n}`);
  }
  for (const v of values) {
    if (!Number.isFinite(v)) throw new RangeError(`${label} entries must be finite numbers`);
  }
}

function normalizeArrays(state, p) {
  if (state && (Array.isArray(state.thetas) || Array.isArray(state.omegas))) {
    validateAngleArray(state.thetas, p.lengths.length, "thetas");
    validateAngleArray(state.omegas, p.lengths.length, "omegas");
    return { thetas: [...state.thetas], omegas: [...state.omegas], legacy: false };
  }
  validateState(state);
  if (p.lengths.length !== 1) {
    throw new RangeError(`state has 1 link but params describe ${p.lengths.length}`);
  }
  return { thetas: [state.theta], omegas: [state.omega], legacy: true };
}

function resolveConstraint(constraint, n) {
  if (constraint == null) return null;
  const { index, alpha, omega } = constraint;
  if (!Number.isInteger(index) || index < 0 || index >= n) {
    throw new RangeError(`constraint index must be an integer in [0, ${n}), got ${index}`);
  }
  if (!Number.isFinite(alpha)) {
    throw new RangeError(`constraint alpha must be a finite number, got ${alpha}`);
  }
  if (omega !== undefined && !Number.isFinite(omega)) {
    throw new RangeError(`constraint omega must be a finite number, got ${omega}`);
  }
  return { index, alpha, omega };
}

/**
 * Mass matrix M(θ) for the n-link pendulum:
 *   M_ij = l_i·l_j·(m_max(i,j) + … + m_n)·cos(θ_i − θ_j)
 * This is the quadratic form of the kinetic energy: T = ½·ωᵀ·M·ω.
 */
export function massMatrix(thetas, params = {}) {
  const p = resolveLinkParams(params);
  validateAngleArray(thetas, p.lengths.length, "thetas");
  const suffix = suffixMasses(p.masses);
  const n = p.lengths.length;
  const M = [];
  for (let i = 0; i < n; i++) {
    const row = [];
    for (let j = 0; j < n; j++) {
      row.push(
        p.lengths[i] * p.lengths[j] * suffix[Math.max(i, j)] * Math.cos(thetas[i] - thetas[j]),
      );
    }
    M.push(row);
  }
  return M;
}

/** Velocity (Coriolis/centrifugal) + gravity bias terms of the equations. */
function biasVector(thetas, omegas, p) {
  const suffix = suffixMasses(p.masses);
  const n = p.lengths.length;
  const bias = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    let s = p.gravity * p.lengths[i] * suffix[i] * Math.sin(thetas[i]);
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      s +=
        p.lengths[i] *
        p.lengths[j] *
        suffix[Math.max(i, j)] *
        Math.sin(thetas[i] - thetas[j]) *
        omegas[j] ** 2;
    }
    bias[i] = s;
  }
  return bias;
}

function maxAbsEntry(matrix) {
  let m = 0;
  for (const row of matrix) {
    for (const v of row) {
      const a = Math.abs(v);
      if (a > m) m = a;
    }
  }
  return m;
}

/** Gaussian elimination with partial pivoting; returns null if (near-)singular. */
function gaussEliminate(matrix, vector, tol) {
  const n = vector.length;
  if (n === 0) return [];
  const A = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
    }
    if (!(Math.abs(A[pivot][col]) > tol)) return null;
    [A[col], A[pivot]] = [A[pivot], A[col]];
    for (let r = col + 1; r < n; r++) {
      const factor = A[r][col] / A[col][col];
      for (let c = col; c <= n; c++) A[r][c] -= factor * A[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = A[i][n];
    for (let j = i + 1; j < n; j++) s -= A[i][j] * x[j];
    x[i] = s / A[i][i];
  }
  return x;
}

/**
 * Solve A·x = b by Gaussian elimination with partial pivoting.
 * The pivot cutoff is relative to the matrix scale (scale * 1e-12).
 * Near-singular systems (for example the constraint-reduced systems) are
 * handled gracefully: the system is re-solved with a tiny ridge on the
 * diagonal instead of throwing.
 */
export function solveLinearSystem(matrix, vector) {
  const n = vector.length;
  if (n === 0) return [];
  const scale = maxAbsEntry(matrix);
  if (!(scale > 0)) return new Array(n).fill(0);
  const singularTol = scale * 1e-12;
  const x = gaussEliminate(matrix, vector, singularTol);
  if (x) return x;
  // Near-singular: ridge fallback.
  const ridge = singularTol;
  const A = matrix.map((row, i) => {
    const r = [...row];
    r[i] += ridge;
    return r;
  });
  return gaussEliminate(A, vector, 0) ?? new Array(n).fill(0);
}

/**
 * Angular accelerations θ̈ for the n-link pendulum.
 *
 * With `constraint = { index, alpha, omega? }`, link `index` is kinematically
 * driven at the prescribed angular acceleration (and, in the derivatives,
 * angular velocity), while every other link's acceleration is solved from
 * the full coupled equations with that constraint applied.
 *
 * Prefer `torques` (external generalized torques, N·m per link) for
 * interaction such as a hand gripping a mass: a bounded spring-damper torque
 * keeps the system an ordinary ODE and cannot form the feedback loop that a
 * hard kinematic pin to a moving pointer creates through upstream joints.
 */
export function accelerations(thetas, omegas, params = {}, constraint = null, torques = null) {
  const p = resolveLinkParams(params);
  const n = p.lengths.length;
  validateAngleArray(thetas, n, "thetas");
  validateAngleArray(omegas, n, "omegas");
  if (torques != null) validateAngleArray(torques, n, "torques");
  const c = resolveConstraint(constraint, n);

  const M = massMatrix(thetas, p);
  const bias = biasVector(thetas, omegas, p);
  // M·α = −bias − damping·M·ω + τ  (τ = external generalized torques, e.g. a hand)
  const rhs = bias.map((b, i) => {
    let mOmega = 0;
    for (let j = 0; j < n; j++) mOmega += M[i][j] * omegas[j];
    return -b - p.damping * mOmega + (torques ? torques[i] : 0);
  });

  if (!c) return solveLinearSystem(M, rhs);
  if (n === 1) return [c.alpha];

  const free = [];
  for (let i = 0; i < n; i++) if (i !== c.index) free.push(i);
  const reducedM = free.map((i) => free.map((j) => M[i][j]));
  const reducedRhs = free.map((i) => rhs[i] - M[i][c.index] * c.alpha);
  const solved = solveLinearSystem(reducedM, reducedRhs);
  const result = new Array(n).fill(0);
  result[c.index] = c.alpha;
  free.forEach((idx, k) => {
    result[idx] = solved[k];
  });
  return result;
}

function derivativesArrays(thetas, omegas, p, constraint, torques = null) {
  const c = resolveConstraint(constraint, thetas.length);
  const dOmegas = accelerations(thetas, omegas, p, c, torques);
  const dThetas = [...omegas];
  if (c) {
    dThetas[c.index] = c.omega ?? omegas[c.index];
    dOmegas[c.index] = c.alpha;
  }
  return { dThetas, dOmegas };
}

/**
 * Positions of the masses relative to the pivot, in metres.
 * x is to the right, y is DOWN (canvas coordinates): θ = 0 hangs straight down.
 */
export function massPositions(state, params = {}) {
  const p = resolveLinkParams(params);
  const { thetas } = normalizeArrays(state, p);
  const positions = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < thetas.length; i++) {
    x += p.lengths[i] * Math.sin(thetas[i]);
    y += p.lengths[i] * Math.cos(thetas[i]);
    positions.push({ x, y });
  }
  return positions;
}

/** Total kinetic energy T = Σ ½·m_k·|v_k|² for the n-link state. */
export function kineticEnergyState(state, params = {}) {
  const p = resolveLinkParams(params);
  const { thetas, omegas } = normalizeArrays(state, p);
  let vx = 0;
  let vyDown = 0;
  let total = 0;
  for (let k = 0; k < thetas.length; k++) {
    vx += p.lengths[k] * omegas[k] * Math.cos(thetas[k]);
    vyDown -= p.lengths[k] * omegas[k] * Math.sin(thetas[k]);
    total += 0.5 * p.masses[k] * (vx * vx + vyDown * vyDown);
  }
  return total;
}

/** Total potential energy V, zero when every link hangs straight down. */
export function potentialEnergyState(state, params = {}) {
  const p = resolveLinkParams(params);
  const { thetas } = normalizeArrays(state, p);
  let cumLen = 0;
  let cumDown = 0;
  let total = 0;
  for (let k = 0; k < thetas.length; k++) {
    cumLen += p.lengths[k];
    cumDown += p.lengths[k] * Math.cos(thetas[k]);
    total += p.masses[k] * p.gravity * (cumLen - cumDown);
  }
  return total;
}

/** ℒ = T − V for the n-link state. */
export function lagrangianState(state, params = {}) {
  return kineticEnergyState(state, params) - potentialEnergyState(state, params);
}

/** ℋ = T + V for the n-link state (conserved when undamped & unconstrained). */
export function hamiltonianState(state, params = {}) {
  return kineticEnergyState(state, params) + potentialEnergyState(state, params);
}

/**
 * Bob offset from the pivot, in the same units as `length`.
 * x is to the right, y is DOWN (canvas coordinates), so θ = 0 hangs below the pivot.
 */
export function bobOffset(theta, length) {
  return { x: length * Math.sin(theta), y: length * Math.cos(theta) };
}

/**
 * Inverse of bobOffset: the angle, in (−π, π], of a pivot→pointer offset.
 * Offsets use canvas coordinates (y down), matching bobOffset.
 */
export function angleFromOffset(dx, dy) {
  return Math.atan2(dx, dy);
}

/** Wrap an angle to (−π, π]. */
export function wrapAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/** The equivalent of `angle` nearest to `reference` (for continuous dragging). */
export function unwrapNear(angle, reference) {
  return reference + wrapAngle(angle - reference);
}
