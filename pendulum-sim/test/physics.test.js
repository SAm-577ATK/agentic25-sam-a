import { describe, expect, test } from "bun:test";
import {
  accelerations,
  angleFromOffset,
  bobOffset,
  hamiltonian,
  hamiltonianState,
  kineticEnergy,
  kineticEnergyState,
  lagrangian,
  lagrangianState,
  massMatrix,
  massPositions,
  pendulumDerivatives,
  potentialEnergy,
  potentialEnergyState,
  rk4Step,
  smallAnglePeriod,
  specificEnergy,
  unwrapNear,
  wrapAngle,
} from "../public/physics.js";

const EARTH = { length: 1.4, gravity: 9.81, damping: 0 };

function simulate(state, seconds, dt, params) {
  let s = { ...state };
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) s = rk4Step(s, dt, params);
  return s;
}

describe("pendulumDerivatives", () => {
  test("at rest at the bottom, nothing accelerates", () => {
    const d = pendulumDerivatives({ theta: 0, omega: 0 }, EARTH);
    expect(d.dTheta).toBe(0);
    expect(d.dOmega).toBeCloseTo(0, 12);
  });

  test("gravity pulls a displaced bob back toward the bottom", () => {
    const d = pendulumDerivatives({ theta: 0.5, omega: 0 }, EARTH);
    expect(d.dOmega).toBeCloseTo(-(9.81 / 1.4) * Math.sin(0.5), 12);
    expect(d.dOmega).toBeLessThan(0);
  });

  test("damping opposes the motion", () => {
    const damped = pendulumDerivatives({ theta: 0, omega: 2 }, { ...EARTH, damping: 0.1 });
    expect(damped.dOmega).toBeCloseTo(-0.2, 12);
  });

  test("rejects a non-positive length", () => {
    expect(() => pendulumDerivatives({ theta: 0, omega: 0 }, { length: 0 })).toThrow(RangeError);
    expect(() => pendulumDerivatives({ theta: 0, omega: 0 }, { length: -1 })).toThrow(RangeError);
  });
});

describe("rk4Step", () => {
  test("does not mutate its input", () => {
    const state = { theta: 1, omega: 0 };
    rk4Step(state, 1 / 480, EARTH);
    expect(state).toEqual({ theta: 1, omega: 0 });
  });

  test("released from rest, the bob accelerates toward the bottom", () => {
    const next = rk4Step({ theta: 1, omega: 0 }, 1 / 480, EARTH);
    expect(next.theta).toBeLessThan(1);
    expect(next.omega).toBeLessThan(0);
  });

  test("rejects a negative time step", () => {
    expect(() => rk4Step({ theta: 0, omega: 0 }, -0.01, EARTH)).toThrow(RangeError);
  });

  test("a full small-angle oscillation returns near the start", () => {
    const T = smallAnglePeriod(EARTH.length, EARTH.gravity);
    const after = simulate({ theta: 0.05, omega: 0 }, T, 1 / 480, EARTH);
    expect(after.theta).toBeCloseTo(0.05, 2);
    expect(after.omega).toBeCloseTo(0, 2);
  });
});

describe("energy conservation (the RK4 sanity check)", () => {
  test("undamped energy is conserved over 20 s at 480 Hz", () => {
    const start = { theta: 1.2, omega: 0 };
    const e0 = specificEnergy(start.theta, start.omega, EARTH);
    const end = simulate(start, 20, 1 / 480, EARTH);
    const e1 = specificEnergy(end.theta, end.omega, EARTH);
    expect(Math.abs(e1 - e0) / e0).toBeLessThan(1e-6);
  });

  test("energy is conserved even for a full loop-the-loop swing", () => {
    const start = { theta: 0, omega: 6 }; // fast enough to go over the top
    const e0 = specificEnergy(start.theta, start.omega, EARTH);
    const end = simulate(start, 5, 1 / 480, EARTH);
    const e1 = specificEnergy(end.theta, end.omega, EARTH);
    expect(Math.abs(e1 - e0) / e0).toBeLessThan(1e-5);
  });

  test("damping steadily drains energy", () => {
    const start = { theta: 1, omega: 0 };
    const e0 = specificEnergy(start.theta, start.omega, EARTH);
    const end = simulate(start, 10, 1 / 480, { ...EARTH, damping: 0.1 });
    const e1 = specificEnergy(end.theta, end.omega, EARTH);
    expect(e1).toBeLessThan(e0 * 0.5);
  });
});

describe("period", () => {
  // Measure the true period from successive downward zero crossings (ω > 0).
  function measuredPeriod(theta0, params) {
    const dt = 1 / 480;
    let s = { theta: theta0, omega: 0 };
    let prev = { ...s };
    const crossings = [];
    for (let t = 0; t < 30 && crossings.length < 2; t += dt) {
      prev = s;
      s = rk4Step(s, dt, params);
      if (prev.theta < 0 && s.theta >= 0 && s.omega > 0) {
        const frac = -prev.theta / (s.theta - prev.theta);
        crossings.push(t + frac * dt);
      }
    }
    return crossings[1] - crossings[0];
  }

  test("small swings match 2π√(L/g)", () => {
    const expected = smallAnglePeriod(1.4, 9.81);
    const measured = measuredPeriod(0.05, EARTH);
    expect(Math.abs(measured - expected) / expected).toBeLessThan(0.01);
  });

  test("large swings are slower than the small-angle period", () => {
    const expected = smallAnglePeriod(1.4, 9.81);
    const measured = measuredPeriod(2.4, EARTH); // ~137°
    expect(measured).toBeGreaterThan(expected * 1.3);
  });

  test("doubling the length multiplies the period by √2", () => {
    const t1 = smallAnglePeriod(1, 9.81);
    const t2 = smallAnglePeriod(2, 9.81);
    expect(t2 / t1).toBeCloseTo(Math.sqrt(2), 12);
  });
});

describe("geometry helpers (used for dragging)", () => {
  test("bobOffset hangs straight down at θ = 0", () => {
    expect(bobOffset(0, 2)).toEqual({ x: 0, y: 2 });
  });

  test("angleFromOffset inverts bobOffset", () => {
    for (const theta of [-2.9, -1, -0.1, 0, 0.3, 1.5, 3.0]) {
      const { x, y } = bobOffset(theta, 1.7);
      expect(angleFromOffset(x, y)).toBeCloseTo(theta, 10);
    }
  });

  test("wrapAngle folds angles into (−π, π]", () => {
    expect(wrapAngle(0.5)).toBeCloseTo(0.5, 12);
    expect(wrapAngle(Math.PI * 3)).toBeCloseTo(Math.PI, 10);
    expect(wrapAngle(-Math.PI * 1.5)).toBeCloseTo(Math.PI / 2, 10);
  });

  test("unwrapNear keeps a drag continuous across the ±π seam", () => {
    // Reference just below +π, new raw angle just above −π: same neighbourhood.
    const unwrapped = unwrapNear(-Math.PI + 0.05, Math.PI - 0.05);
    expect(unwrapped).toBeCloseTo(Math.PI + 0.05, 10);
  });
});

describe("kinetic / potential energy", () => {
  const P = { length: 1.6, gravity: 9.81 };

  test("at rest at the bottom both energies are zero", () => {
    expect(kineticEnergy(0, P)).toBe(0);
    expect(potentialEnergy(0, P)).toBe(0);
  });

  test("T = ½m(Lω)² and V = mgL(1 − cosθ)", () => {
    expect(kineticEnergy(2, P, 3)).toBeCloseTo(0.5 * 3 * (1.6 * 2) ** 2, 10);
    expect(potentialEnergy(1, P, 3)).toBeCloseTo(3 * 9.81 * 1.6 * (1 - Math.cos(1)), 10);
  });

  test("highest point (θ = π) has V = 2mgL", () => {
    expect(potentialEnergy(Math.PI, P, 2)).toBeCloseTo(2 * 2 * 9.81 * 1.6, 10);
  });

  test("rejects a non-positive mass", () => {
    expect(() => kineticEnergy(1, P, 0)).toThrow(RangeError);
    expect(() => potentialEnergy(0, P, -2)).toThrow(RangeError);
  });
});

describe("Lagrangian ℒ = T − V and Hamiltonian ℋ = T + V", () => {
  const P = { length: 1.6, gravity: 9.81 };

  test("identities: ℋ − ℒ = 2V and ℋ + ℒ = 2T", () => {
    const theta = 0.8;
    const omega = -1.7;
    const T = kineticEnergy(omega, P, 2);
    const V = potentialEnergy(theta, P, 2);
    expect(hamiltonian(theta, omega, P, 2) - lagrangian(theta, omega, P, 2)).toBeCloseTo(2 * V, 10);
    expect(hamiltonian(theta, omega, P, 2) + lagrangian(theta, omega, P, 2)).toBeCloseTo(2 * T, 10);
  });

  test("at a turning point (ω = 0): ℋ = V and ℒ = −V", () => {
    const V = potentialEnergy(1.2, P);
    expect(hamiltonian(1.2, 0, P)).toBeCloseTo(V, 12);
    expect(lagrangian(1.2, 0, P)).toBeCloseTo(-V, 12);
  });

  test("at the bottom (θ = 0): ℋ = ℒ = T", () => {
    const T = kineticEnergy(3, P);
    expect(hamiltonian(0, 3, P)).toBeCloseTo(T, 12);
    expect(lagrangian(0, 3, P)).toBeCloseTo(T, 12);
  });

  test("mass scales both ℒ and ℋ linearly (default m = 1 kg)", () => {
    expect(lagrangian(0.8, 1.2, P)).toBeCloseTo(lagrangian(0.8, 1.2, P, 1), 12);
    expect(hamiltonian(0.8, 1.2, P, 5)).toBeCloseTo(5 * hamiltonian(0.8, 1.2, P, 1), 10);
  });

  test("ℋ = m × specificEnergy", () => {
    const e = specificEnergy(0.8, 1.2, P);
    expect(hamiltonian(0.8, 1.2, P, 2.5)).toBeCloseTo(2.5 * e, 10);
  });

  test("undamped: ℋ is conserved while ℒ swings between −ℋ and +ℋ", () => {
    const start = { theta: 1, omega: 0 };
    const h0 = hamiltonian(start.theta, start.omega, P);
    const values = [];
    let s = { ...start };
    const dt = 1 / 480;
    for (let t = 0; t < smallAnglePeriod(P.length, P.gravity); t += dt) {
      s = rk4Step(s, dt, { ...P, damping: 0 });
      values.push(lagrangian(s.theta, s.omega, P));
      expect(hamiltonian(s.theta, s.omega, P)).toBeCloseTo(h0, 5);
    }
    expect(Math.max(...values)).toBeCloseTo(h0, 3); // bottom, max speed: ℒ = +ℋ
    expect(Math.min(...values)).toBeCloseTo(-h0, 3); // turning points: ℒ = −ℋ
  });

  test("damping makes ℋ decay, shrinking the ℒ swing with it", () => {
    const start = { theta: 1, omega: 0 };
    const h0 = hamiltonian(start.theta, start.omega, P);
    const end = simulate(start, 10, 1 / 480, { ...P, damping: 0.1 });
    expect(hamiltonian(end.theta, end.omega, P)).toBeLessThan(h0 * 0.5);
  });
});

describe("n-link pendulum", () => {
  const P3 = {
    lengths: [0.6, 0.5, 0.4],
    masses: [1, 0.7, 1.3],
    gravity: 9.81,
    damping: 0,
  };

  test("n = 1 array form matches the legacy single-link step", () => {
    const legacy = { theta: 0.7, omega: -0.4 };
    const params = { length: 1.3, gravity: 9.81, damping: 0.05 };
    let a = { ...legacy };
    let b = { thetas: [0.7], omegas: [-0.4] };
    for (let i = 0; i < 200; i++) {
      a = rk4Step(a, 1 / 480, params);
      b = rk4Step(b, 1 / 480, { lengths: [1.3], masses: [2], gravity: 9.81, damping: 0.05 });
    }
    expect(b.thetas[0]).toBeCloseTo(a.theta, 10);
    expect(b.omegas[0]).toBeCloseTo(a.omega, 10);
  });

  test("with no gravity and no motion, every acceleration is zero", () => {
    const a = accelerations([0.3, -2.0, 1.1], [0, 0, 0], { ...P3, gravity: 0 });
    for (const v of a) expect(v).toBeCloseTo(0, 12);
  });

  // The textbook double-pendulum equations (e.g. Wikipedia, "Double pendulum").
  function standardDouble(t1, t2, w1, w2, m1, m2, l1, l2, g) {
    const den = 2 * m1 + m2 - m2 * Math.cos(2 * t1 - 2 * t2);
    const a1 =
      (-g * (2 * m1 + m2) * Math.sin(t1) -
        m2 * g * Math.sin(t1 - 2 * t2) -
        2 * Math.sin(t1 - t2) * m2 * (w2 ** 2 * l2 + w1 ** 2 * l1 * Math.cos(t1 - t2))) /
      (l1 * den);
    const a2 =
      (2 *
        Math.sin(t1 - t2) *
        (w1 ** 2 * l1 * (m1 + m2) + g * (m1 + m2) * Math.cos(t1) + w2 ** 2 * l2 * m2 * Math.cos(t1 - t2))) /
      (l2 * den);
    return [a1, a2];
  }

  test("n = 2 accelerations match the standard double-pendulum equations", () => {
    const cases = [
      [0.7, -1.1, 0.4, -0.9, 1.3, 0.7, 0.8, 0.5, 9.81],
      [2.2, 0.3, -1.4, 2.0, 2.0, 1.0, 1.2, 0.9, 9.81],
      [-0.4, 2.8, 1.1, 0.2, 0.5, 2.5, 0.6, 1.4, 3.71],
      [0.01, -0.02, 0.3, -0.2, 1.7, 0.3, 0.45, 0.65, 1.62],
    ];
    for (const [t1, t2, w1, w2, m1, m2, l1, l2, g] of cases) {
      const mine = accelerations([t1, t2], [w1, w2], { lengths: [l1, l2], masses: [m1, m2], gravity: g });
      const std = standardDouble(t1, t2, w1, w2, m1, m2, l1, l2, g);
      expect(mine[0]).toBeCloseTo(std[0], 9);
      expect(mine[1]).toBeCloseTo(std[1], 9);
    }
  });

  test("massPositions accumulates link offsets (y down)", () => {
    const pos = massPositions(
      { thetas: [0, Math.PI / 2], omegas: [0, 0] },
      { lengths: [2, 3] },
    );
    expect(pos[0]).toEqual({ x: 0, y: 2 });
    expect(pos[1].x).toBeCloseTo(3, 12);
    expect(pos[1].y).toBeCloseTo(2, 12);
  });

  test("kinetic energy equals ½·ωᵀ·M·ω", () => {
    const s = { thetas: [0.9, -1.4, 2.1], omegas: [0.6, -1.1, 0.3] };
    const M = massMatrix(s.thetas, P3);
    let quad = 0;
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) quad += s.omegas[i] * M[i][j] * s.omegas[j];
    expect(kineticEnergyState(s, P3)).toBeCloseTo(0.5 * quad, 10);
  });

  test("energies vanish in the hanging-at-rest state", () => {
    const s = { thetas: [0, 0, 0], omegas: [0, 0, 0] };
    expect(kineticEnergyState(s, P3)).toBe(0);
    expect(potentialEnergyState(s, P3)).toBe(0);
    expect(lagrangianState(s, P3)).toBe(0);
    expect(hamiltonianState(s, P3)).toBe(0);
  });

  test("chaotic n = 3: ℋ is conserved to <1e-5 relative over 8 s", () => {
    const start = { thetas: [1.0, 2.0, -1.2], omegas: [0, 0.3, -0.2] };
    const h0 = hamiltonianState(start, P3);
    let s = start;
    let lagMin = Infinity;
    let lagMax = -Infinity;
    for (let t = 0; t < 8; t += 1 / 480) {
      s = rk4Step(s, 1 / 480, P3);
      const l = lagrangianState(s, P3);
      lagMin = Math.min(lagMin, l);
      lagMax = Math.max(lagMax, l);
    }
    expect(Math.abs(hamiltonianState(s, P3) - h0) / Math.abs(h0)).toBeLessThan(1e-5);
    // …while ℒ explores a wide range (chaos does not conserve ℒ).
    expect(lagMax - lagMin).toBeGreaterThan(Math.abs(h0));
  });

  test("damping drains ℋ for n = 3 as well", () => {
    const start = { thetas: [1.0, 2.0, -1.2], omegas: [0, 0.3, -0.2] };
    const h0 = hamiltonianState(start, P3);
    const end = simulate(start, 8, 1 / 480, { ...P3, damping: 0.15 });
    expect(hamiltonianState(end, P3)).toBeLessThan(h0 * 0.5);
  });

  test("a driven link takes the prescribed acceleration; the rest still solve coupled", () => {
    const thetas = [0.8, -1.3, 0.4];
    const omegas = [0.5, -0.2, 0.9];
    const free = accelerations(thetas, omegas, P3);
    // Constraining link 3 to its natural acceleration must not disturb the rest.
    const driven = accelerations(thetas, omegas, P3, { index: 2, alpha: free[2], omega: omegas[2] });
    expect(driven[2]).toBe(free[2]);
    expect(driven[0]).toBeCloseTo(free[0], 9);
    expect(driven[1]).toBeCloseTo(free[1], 9);
    // Constraining it to rest (α = 0) gives a different, coupled response upstream.
    const held = accelerations(thetas, omegas, P3, { index: 2, alpha: 0, omega: omegas[2] });
    expect(held[2]).toBe(0);
    expect(held[0]).not.toBeCloseTo(free[0], 3);
  });

  test("rk4Step with a constraint keeps the driven link on its prescribed motion", () => {
    // Hold link 2 (index 1) rotating at constant ω = 0.5, α = 0 from rest angles.
    let s = { thetas: [0.5, 0.9], omegas: [0.1, 0.5] };
    const p = { lengths: [0.7, 0.6], masses: [1, 1], gravity: 9.81, damping: 0 };
    for (let i = 0; i < 480; i++) {
      s = rk4Step(s, 1 / 480, p, { index: 1, alpha: 0, omega: 0.5 });
    }
    expect(s.thetas[1]).toBeCloseTo(0.9 + 0.5, 6); // 1 s at ω = 0.5
    expect(s.omegas[1]).toBeCloseTo(0.5, 12);
  });

  test("external torques enter through the mass matrix (M·Δα = τ)", () => {
    const thetas = [0.7, -1.2, 2.0];
    const omegas = [0.4, -0.8, 1.1];
    const tau = [0, 5, -3];
    const a0 = accelerations(thetas, omegas, P3);
    const a1 = accelerations(thetas, omegas, P3, null, tau);
    const M = massMatrix(thetas, P3);
    for (let i = 0; i < 3; i++) {
      let s = 0;
      for (let j = 0; j < 3; j++) s += M[i][j] * (a1[j] - a0[j]);
      expect(s).toBeCloseTo(tau[i], 9);
    }
  });

  test("a constant torque on a free single link gives α = τ/(mL²) (zero-g spin-up)", () => {
    let s = { thetas: [0], omegas: [0] };
    const p = { lengths: [1], masses: [2], gravity: 0, damping: 0 };
    for (let i = 0; i < 480; i++) s = rk4Step(s, 1 / 480, p, null, [4]);
    expect(s.omegas[0]).toBeCloseTo(2, 9); // α = 4/(2·1²) = 2 rad/s² for 1 s
    expect(s.thetas[0]).toBeCloseTo(1, 9);
  });

  test("rejects mismatched state/params sizes and bad links", () => {
    expect(() =>
      accelerations([0, 0], [0, 0], { lengths: [1, 1, 1], masses: [1, 1, 1] }),
    ).toThrow(RangeError);
    expect(() => massMatrix([0], { lengths: [1, -1], masses: [1, 1] })).toThrow(RangeError);
    expect(() => massMatrix([0, 0], { lengths: [1, 1], masses: [1] })).toThrow(RangeError);
    expect(() => accelerations([0], [0], { lengths: [1] }, { index: 5, alpha: 0 })).toThrow(RangeError);
  });
});
