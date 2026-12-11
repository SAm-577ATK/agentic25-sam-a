import { describe, expect, test } from "bun:test";
import {
  massMatrix,
  massPositions,
  pendulumDerivatives,
} from "../public/physics.js";
import { createAdvanceController } from "../public/adaptive.js";
import { createHand } from "../public/hand.js";

// These tests exercise the hand the way app.js uses it: the torque is
// computed from the *stage* state inside the derivative function handed to
// the adaptive controller, with the pointer interpolated to the stage time.

const SCALE = 200; // px per metre (matches the bench harness)
const P3 = {
  lengths: [1.6 / 3, 1.6 / 3, 1.6 / 3],
  masses: [1, 1, 1],
  gravity: 9.81,
  damping: 0,
};
const START = { thetas: [0.9, 1.35, -0.75], omegas: [0, 0, 0] };

function prevJointPx(state, idx, params = P3) {
  if (idx === 0) return { x: 0, y: 0 };
  const pos = massPositions(state, params);
  return { x: pos[idx - 1].x * SCALE, y: pos[idx - 1].y * SCALE };
}

function prevJointVelPx(state, idx, params = P3) {
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < idx; i++) {
    vx += params.lengths[i] * state.omegas[i] * Math.cos(state.thetas[i]);
    vy -= params.lengths[i] * state.omegas[i] * Math.sin(state.thetas[i]);
  }
  return { x: vx * SCALE, y: vy * SCALE };
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function stateErr(a, b) {
  let m = 0;
  for (let i = 0; i < a.thetas.length; i++) {
    m = Math.max(
      m,
      Math.abs(wrap(a.thetas[i] - b.thetas[i])),
      Math.abs(a.omegas[i] - b.omegas[i]),
    );
  }
  return m;
}

describe("createHand torque law", () => {
  const P1 = { lengths: [1], masses: [1], gravity: 9.81, damping: 0 };
  const ctxFor = (state, pointer) => ({
    state,
    params: P1,
    prevJoint: { x: 0, y: 0 },
    pointer,
    pointerVel: { x: 0, y: 0 },
    prevJointVel: { x: 0, y: 0 },
  });
  const atAngle = (a, r = 100) => ({ x: r * Math.sin(a), y: r * Math.cos(a) });

  test("no torque when not dragging", () => {
    const hand = createHand();
    expect(hand.torque(ctxFor({ thetas: [0], omegas: [0] }, atAngle(0.5)))).toBeNull();
  });

  test("torque pulls toward the pointer side, and away from the wrong side", () => {
    const hand = createHand();
    hand.begin(0, atAngle(0.5));
    const s = { thetas: [0], omegas: [0] };
    expect(hand.torque(ctxFor(s, atAngle(0.5)))[0]).toBeGreaterThan(0);
    expect(hand.torque(ctxFor(s, atAngle(-0.5)))[0]).toBeLessThan(0);
  });

  test("applied angular acceleration is clamped at maxAlpha", () => {
    const hand = createHand();
    hand.begin(0, atAngle(Math.PI)); // pointer diametrically opposite: huge error
    const s = { thetas: [0], omegas: [0] };
    const tau = hand.torque(ctxFor(s, atAngle(Math.PI)));
    const m00 = massMatrix([0], P1)[0][0];
    expect(Math.abs(tau[0])).toBeCloseTo(m00 * 320, 6); // default maxAlpha
  });

  test("torque is a function of the current state (stage-evaluated, not frozen)", () => {
    const hand = createHand();
    hand.begin(0, atAngle(0.1));
    const a = hand.torque(ctxFor({ thetas: [0], omegas: [0] }, atAngle(0.1)))[0];
    const b = hand.torque(ctxFor({ thetas: [0.05], omegas: [0] }, atAngle(0.1)))[0];
    // err 0.10 -> alpha ~144.4 vs err 0.05 -> alpha ~72.2 (M00 = 1 here).
    expect(a - b).toBeGreaterThan(50);
  });
});

describe("hand + adaptive controller (scripted pointer paths)", () => {
  test("held still: grabbed link settles on the pointer angle", () => {
    const pointer = { x: 50 * Math.sin(0.8), y: 50 * Math.cos(0.8) };
    const hand = createHand();
    hand.begin(0, pointer);
    const deriv = (s) =>
      pendulumDerivatives(
        s,
        P3,
        null,
        hand.torque({
          state: s,
          params: P3,
          prevJoint: { x: 0, y: 0 },
          pointer,
          pointerVel: { x: 0, y: 0 },
          prevJointVel: { x: 0, y: 0 },
        }),
      );
    const c = createAdvanceController({
      deriv,
      state: { thetas: [0, 0, 0], omegas: [0, 0, 0] },
    });
    const r = c.advance(2);
    expect(Math.abs(r.state.thetas[0] - 0.8)).toBeLessThan(0.02);
    expect(Math.abs(r.state.omegas[0])).toBeLessThan(0.2);
  });

  // Pointer sweeps a circular arc, sampled at 60 Hz like real pointer
  // events. "Continuous" is the truth; "interp" linearly interpolates
  // between samples (what app.js does); "zoh" sample-and-holds (the old
  // frozen-per-step behaviour). Over a chaotic drag the interp scheme must
  // track the continuous-input trajectory far closer than zoh.
  const pointerAt = (t) => {
    const a = -1.2 + 2.4 * Math.min(1, t / 3);
    const w = t < 3 ? 0.8 : 0;
    return {
      p: { x: 90 * Math.sin(a), y: 90 * Math.cos(a) },
      v: { x: 90 * w * Math.cos(a), y: -90 * w * Math.sin(a) },
    };
  };
  const SAMPLE_DT = 1 / 60;

  function sampledPointer(t, mode) {
    if (mode === "continuous") return pointerAt(t);
    const k = Math.floor(t / SAMPLE_DT);
    const t0 = k * SAMPLE_DT;
    if (mode === "zoh") return pointerAt(t0);
    const a = pointerAt(t0).p;
    const b = pointerAt(t0 + SAMPLE_DT).p;
    const f = (t - t0) / SAMPLE_DT;
    return {
      p: { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f },
      v: { x: (b.x - a.x) / SAMPLE_DT, y: (b.y - a.y) / SAMPLE_DT },
    };
  }

  function runDrag(mode, T, opts = {}) {
    const hand = createHand();
    hand.begin(2, pointerAt(0).p);
    const deriv = (s, t) => {
      const { p, v } = sampledPointer(t ?? 0, mode);
      return pendulumDerivatives(
        s,
        P3,
        null,
        hand.torque({
          state: s,
          params: P3,
          prevJoint: prevJointPx(s, 2),
          pointer: p,
          pointerVel: v,
          prevJointVel: prevJointVelPx(s, 2),
        }),
      );
    };
    const c = createAdvanceController({
      deriv,
      state: structuredClone(START),
      ...opts,
    });
    let trackSum = 0;
    let trackN = 0;
    for (let t = 0; t < T - 1e-12; t += SAMPLE_DT) {
      c.advance(Math.min(SAMPLE_DT, T - t));
      const tt = c.getSimTime();
      if (tt > 0.5) {
        const s = c.getState();
        const pj = prevJointPx(s, 2);
        const { p } = pointerAt(tt);
        const desired = Math.atan2(p.x - pj.x, p.y - pj.y);
        trackSum += Math.abs(wrap(desired - s.thetas[2]));
        trackN++;
      }
    }
    return { state: c.getState(), meanTrack: trackSum / trackN };
  }

  test("circular drag: bob tracks pointer, trajectory matches continuous-input reference", () => {
    const T = 2;
    const ref = runDrag("continuous", T, { rtol: 1e-12, atol: 1e-14, maxDt: 1 / 240 });
    const interp = runDrag("interp", T);
    const zoh = runDrag("zoh", T);

    expect(interp.state.thetas.every(Number.isFinite)).toBe(true);
    expect(interp.meanTrack).toBeLessThan(0.05);

    const errInterp = stateErr(interp.state, ref.state);
    const errZoh = stateErr(zoh.state, ref.state);
    expect(errInterp).toBeLessThan(0.05);
    expect(errInterp).toBeLessThan(errZoh / 5);
  });
});
