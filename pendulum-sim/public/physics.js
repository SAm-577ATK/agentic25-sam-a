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
// These are integrated with the classic 4th-order Runge–Kutta (RK4) method.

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

/** Time derivatives of the state for the given parameters. */
export function pendulumDerivatives(state, params = {}) {
  validateState(state);
  const { length, gravity, damping } = resolveParams(params);
  return {
    dTheta: state.omega,
    dOmega: -(gravity / length) * Math.sin(state.theta) - damping * state.omega,
  };
}

/**
 * Advance the state by dt seconds using one RK4 step.
 * Returns a new state object; the input is not mutated.
 */
export function rk4Step(state, dt, params = {}) {
  validateState(state);
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError(`dt must be a non-negative number, got ${dt}`);
  }
  const p = resolveParams(params);
  const deriv = (s) => pendulumDerivatives(s, p);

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
