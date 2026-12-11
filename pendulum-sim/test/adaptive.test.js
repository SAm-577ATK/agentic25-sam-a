import { describe, expect, test } from "bun:test";
import {
  hamiltonianState,
  pendulumDerivatives,
  rk4Step,
  wrapAngle,
} from "../public/physics.js";
import {
  createAdvanceController,
  dp54Step,
  wrapAngles,
} from "../public/adaptive.js";

const P1 = { length: 1.4, gravity: 9.81, damping: 0 };
const P3 = {
  lengths: [1.6 / 3, 1.6 / 3, 1.6 / 3],
  masses: [1, 1, 1],
  gravity: 9.81,
  damping: 0,
};

describe("dp54Step", () => {
  test("one step matches a fine RK4 reference", () => {
    const deriv = (s) => pendulumDerivatives(s, P1);
    const y = { thetas: [0.9], omegas: [0.2] };
    const one = dp54Step(deriv, y, 0.05).state;
    let ref = { theta: 0.9, omega: 0.2 };
    for (let i = 0; i < 5000; i++) ref = rk4Step(ref, 0.05 / 5000, P1);
    expect(Math.abs(one.thetas[0] - ref.theta)).toBeLessThan(1e-8);
    expect(Math.abs(one.omegas[0] - ref.omega)).toBeLessThan(1e-8);
  });

  test("derivative is evaluated at each stage's own time", () => {
    const times = [];
    const deriv = (s, t) => {
      times.push(t);
      return { dThetas: [s.omegas[0]], dOmegas: [-Math.sin(s.thetas[0])] };
    };
    dp54Step(deriv, { thetas: [0.5], omegas: [0] }, 0.1, undefined, 2);
    const expected = [2, 2.02, 2.03, 2.08, 2 + (8 / 9) * 0.1, 2.1, 2.1];
    expect(times.length).toBe(expected.length);
    expected.forEach((t, i) => expect(times[i]).toBeCloseTo(t, 12));
  });

  test("does not mutate its input and rejects negative dt", () => {
    const y = { thetas: [0.3], omegas: [-0.1] };
    const deriv = (s) => pendulumDerivatives(s, P1);
    dp54Step(deriv, y, 0.01);
    expect(y).toEqual({ thetas: [0.3], omegas: [-0.1] });
    expect(() => dp54Step(deriv, y, -0.01)).toThrow(RangeError);
  });
});

describe("advance controller", () => {
  test("consumes frame time exactly (no dropped time)", () => {
    const c = createAdvanceController({
      deriv: (s) => pendulumDerivatives(s, P3),
      state: { thetas: [0.9, 1.35, -0.75], omegas: [0, 0, 0] },
    });
    const r = c.advance(1.234567);
    expect(Math.abs(r.simTime - 1.234567)).toBeLessThan(1e-12);
    const sumDt = r.steps.reduce((a, s) => a + s.dt, 0);
    expect(Math.abs(sumDt - 1.234567)).toBeLessThan(1e-12);
    for (const s of r.steps) {
      expect(s.dt).toBeGreaterThan(0);
      expect(s.maxAngleChange).toBeLessThanOrEqual(0.01 + 1e-12);
    }
  });

  test("undoes steps that violate the error estimate instead of failing", () => {
    // Absurd tolerance forces the shrink-and-retry path on most steps.
    const c = createAdvanceController({
      deriv: (s) => pendulumDerivatives(s, P3),
      state: { thetas: [0.9, 1.35, -0.75], omegas: [0, 0, 0] },
      rtol: 1e-13,
      atol: 1e-15,
      maxDt: 1 / 60,
    });
    const r = c.advance(1.5);
    expect(Math.abs(r.simTime - 1.5)).toBeLessThan(1e-12);
    expect(r.state.thetas.every(Number.isFinite)).toBe(true);
  });

  test("angles stay wrapped while a link loops over the top in zero-g", () => {
    const p = { lengths: [1], masses: [1], gravity: 0, damping: 0 };
    const c = createAdvanceController({
      deriv: (s) => pendulumDerivatives(s, p),
      state: { thetas: [0], omegas: [20] },
    });
    const r = c.advance(3.7); // 74 rad of rotation
    expect(Math.abs(r.state.thetas[0])).toBeLessThanOrEqual(Math.PI);
    // Wrapped state is the same physical angle as the unwrapped 20·3.7 rad.
    expect(Math.abs(wrapAngle(r.state.thetas[0] - 74))).toBeLessThan(1e-6);
    expect(r.state.omegas[0]).toBeCloseTo(20, 9);
  });

  test("chaotic n = 3: energy drift <1e-8 relative over 10 s", () => {
    const start = { thetas: [0.9, 1.35, -0.75], omegas: [0, 0, 0] };
    const h0 = hamiltonianState(start, P3);
    const c = createAdvanceController({
      deriv: (s) => pendulumDerivatives(s, P3),
      state: start,
    });
    const r = c.advance(10);
    const drift = Math.abs(hamiltonianState(r.state, P3) - h0) / Math.abs(h0);
    expect(drift).toBeLessThan(1e-8);
  });

  test("violent high-g whip: time still consumed exactly, energy bounded", () => {
    const p = { lengths: [0.4 / 3, 0.4 / 3, 0.4 / 3], masses: [1, 1, 1], gravity: 25, damping: 0 };
    const start = { thetas: [2.5, -2.0, 1.0], omegas: [3, 0, -4] };
    const h0 = hamiltonianState(start, p);
    const c = createAdvanceController({
      deriv: (s) => pendulumDerivatives(s, p),
      state: start,
    });
    const r = c.advance(2);
    expect(Math.abs(r.simTime - 2)).toBeLessThan(1e-12);
    expect(r.state.thetas.every(Number.isFinite)).toBe(true);
    expect(Math.abs(hamiltonianState(r.state, p) - h0) / Math.abs(h0)).toBeLessThan(1e-8);
  });

  test("reset re-zeroes sim-time and wraps the new state", () => {
    const c = createAdvanceController({
      deriv: (s) => pendulumDerivatives(s, P1),
      state: { thetas: [0.2], omegas: [0] },
    });
    c.advance(1);
    c.reset({ thetas: [7.0], omegas: [1] });
    expect(c.getSimTime()).toBe(0);
    expect(Math.abs(c.getState().thetas[0])).toBeLessThanOrEqual(Math.PI);
    expect(c.getState().omegas[0]).toBe(1);
  });
});

describe("wrapAngles", () => {
  test("folds angles into (-PI, PI] without touching omegas", () => {
    const w = wrapAngles({ thetas: [7.0, -7.0, 0.3], omegas: [1, 2, 3] });
    expect(w.thetas[0]).toBeCloseTo(7 - 2 * Math.PI, 12);
    expect(w.thetas[1]).toBeCloseTo(-7 + 2 * Math.PI, 12);
    expect(w.thetas[2]).toBeCloseTo(0.3, 12);
    expect(w.omegas).toEqual([1, 2, 3]);
  });
});
