import { describe, expect, test } from "bun:test";
import {
  angleFromOffset,
  bobOffset,
  pendulumDerivatives,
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
