import { describe, test, expect } from "bun:test";
import {
  TABLE, BALL_R, createBalls, stepBalls, allStopped, canPlaceCue, makeBall, strikeCueBall,
  simulateShot, chooseAutoSpin, TABLE_STYLES, PARTICLE_INFO, ballGroup,
} from "../game/physics.js";

const HEAD_SPOT_FREE = { x: 150, y: 140 };

const run = (balls, seconds) => {
  const events = [];
  const steps = Math.round(seconds * 60);
  for (let i = 0; i < steps && !allStopped(balls); i++) stepBalls(balls, 1 / 60, events);
  return events;
};

describe("rack", () => {
  test("has 16 unique balls inside the playfield with no overlaps", () => {
    const balls = createBalls();
    expect(balls.length).toBe(16);
    expect(new Set(balls.map((b) => b.id)).size).toBe(16);
    for (const b of balls) {
      expect(b.x).toBeGreaterThan(TABLE.left);
      expect(b.x).toBeLessThan(TABLE.right);
      expect(b.y).toBeGreaterThan(TABLE.top);
      expect(b.y).toBeLessThan(TABLE.bottom);
    }
    for (let i = 0; i < balls.length; i++) {
      for (let j = i + 1; j < balls.length; j++) {
        const d = Math.hypot(balls[i].x - balls[j].x, balls[i].y - balls[j].y);
        expect(d).toBeGreaterThanOrEqual(BALL_R * 2 - 0.01);
      }
    }
    expect(balls.find((b) => b.id === 8)).toBeTruthy();
  });
});

describe("collisions", () => {
  test("head-on hit transfers momentum to the object ball", () => {
    const cue = makeBall(0, 200, 270);
    cue.vx = 600;
    const obj = makeBall(1, 240, 270);
    const balls = [cue, obj];
    const events = run(balls, 0.2);
    expect(events.some((e) => e.type === "ballhit")).toBe(true);
    expect(obj.vx).toBeGreaterThan(300);
    expect(Math.abs(cue.vx)).toBeLessThan(250);
  });

  test("draw (back-spin) pulls the cue ball back after contact", () => {
    const cue = makeBall(0, 200, 270);
    strikeCueBall(cue, 0, 700, 0, -1); // struck low: back-spin
    const obj = makeBall(1, 245, 270);
    run([cue, obj], 0.25);
    // Object ball flies forward, cue ball comes back toward the shooter.
    expect(obj.vx).toBeGreaterThan(300);
    expect(cue.vx).toBeLessThan(-80);
  });

  test("follow (top-spin) pushes the cue ball through after contact", () => {
    const cue = makeBall(0, 200, 270);
    strikeCueBall(cue, 0, 700, 0, 1); // struck high: top-spin
    const obj = makeBall(1, 245, 270);
    run([cue, obj], 0.2);
    expect(obj.vx).toBeGreaterThan(300);
    expect(cue.vx).toBeGreaterThan(120);
  });
});

describe("strike point & spin conversion", () => {
  test("centre strike starts sliding, then grips into rolling", () => {
    const cue = makeBall(0, 200, 270);
    const info = strikeCueBall(cue, 0, 800, 0, 0);
    expect(info.miscue).toBe(false);
    expect(cue.topX).toBe(0); // no spin yet: pure slide until friction grips
    run([cue], 0.5);
    // After the slide phase the surface speed matches the centre speed.
    expect(Math.abs(cue.topX - cue.vx)).toBeLessThan(60);
    expect(cue.vx).toBeGreaterThan(300);
  });

  test("long draw shot grips to rolling before it arrives", () => {
    const cue = makeBall(0, 150, 270);
    strikeCueBall(cue, 0, 900, 0, -1);
    expect(cue.topX).toBeLessThan(-800); // strong back-spin at strike
    run([cue], 0.8);
    // Most back-spin has converted to rolling over the long travel.
    expect(Math.abs(cue.topX - cue.vx)).toBeLessThan(150);
  });

  test("extreme strike point miscues: squirts sideways and loses pace", () => {
    const cue = makeBall(0, 300, 270);
    const info = strikeCueBall(cue, 0, 900, 1, 1);
    expect(info.miscue).toBe(true);
    const speed = Math.hypot(cue.vx, cue.vy);
    expect(speed).toBeLessThan(320); // most pace lost
    expect(Math.atan2(cue.vy, cue.vx)).toBeGreaterThan(0.25); // squirted off line
  });

  test("side english kicks the cue ball off a cushion", () => {
    const plain = makeBall(0, TABLE.right - 40, 270);
    plain.vx = 600;
    plain.topX = 600;
    const english = makeBall(0, TABLE.right - 40, 270);
    strikeCueBall(english, 0, 600, 1, 0);
    run([plain], 0.25);
    run([english], 0.25);
    expect(english.vy).toBeGreaterThan(plain.vy + 15);
  });
});

describe("rails and pockets", () => {
  test("ball bounces off a cushion and loses speed", () => {
    const b = makeBall(3, TABLE.left + 30, 270);
    b.vx = -500;
    const events = run([b], 0.4);
    expect(events.some((e) => e.type === "rail")).toBe(true);
    expect(b.vx).toBeGreaterThan(0);
    expect(b.x).toBeGreaterThanOrEqual(TABLE.left + BALL_R - 0.01);
  });

  test("ball rolls into a corner pocket and is captured", () => {
    const b = makeBall(5, TABLE.left + 80, TABLE.top + 55);
    b.vx = -260;
    b.vy = -180;
    const events = run([b], 1.5);
    expect(b.active).toBe(false);
    expect(events.some((e) => e.type === "pocket" && e.id === 5)).toBe(true);
  });

  test("rolling friction brings every ball to a full stop", () => {
    const balls = createBalls();
    const cue = balls[0];
    cue.vx = 1100;
    cue.vy = 250;
    run(balls, 20);
    expect(allStopped(balls)).toBe(true);
    for (const b of balls) {
      expect(b.vx).toBe(0);
      expect(b.vy).toBe(0);
    }
  });
});

describe("break consistency", () => {
  test("a full-power break never gains energy, spreads the rack, and stays overlap-free", () => {
    const balls = createBalls();
    const start = new Map(balls.map((b) => [b.id, { x: b.x, y: b.y }]));
    const cue = balls[0];
    const info = strikeCueBall(cue, 0, 1600, 0, 0);
    let maxSpeedSeen = 0;
    for (let i = 0; i < 180; i++) {
      stepBalls(balls, 1 / 60, []);
      for (const b of balls) {
        if (b.active) maxSpeedSeen = Math.max(maxSpeedSeen, Math.hypot(b.vx, b.vy));
      }
    }
    // No energy injection: nothing ever exceeds the struck pace by >3%.
    expect(maxSpeedSeen).toBeLessThanOrEqual(info.speed * 1.03);
    // The rack actually explodes: most balls have travelled far from home.
    const displaced = balls.filter((b) => b.id !== 0 && b.active
      && Math.hypot(b.x - start.get(b.id).x, b.y - start.get(b.id).y) > 55).length;
    expect(displaced).toBeGreaterThanOrEqual(9);
    // Solver leaves no deep overlaps behind.
    const actives = balls.filter((b) => b.active);
    for (let i = 0; i < actives.length; i++) {
      for (let j = i + 1; j < actives.length; j++) {
        const d = Math.hypot(actives[i].x - actives[j].x, actives[i].y - actives[j].y);
        expect(d).toBeGreaterThanOrEqual(BALL_R * 2 - 1.1);
      }
    }
  });

  test("identical breaks are perfectly repeatable", () => {
    const runBreak = () => {
      const balls = createBalls();
      strikeCueBall(balls[0], 0.03, 1500, 0.2, -0.3);
      run(balls, 3);
      return balls.map((b) => `${b.id}:${b.x.toFixed(3)},${b.y.toFixed(3)},${b.active ? 1 : 0}`).join("|");
    };
    expect(runBreak()).toBe(runBreak());
  });
});

describe("rollout & auto-spin", () => {
  test("simulateShot finds the first hit and the draw-back path", () => {
    const balls = [makeBall(0, 200, 270), makeBall(1, 400, 270)];
    const r = simulateShot(balls, 0, 0.5, 0, -0.85);
    expect(r.firstHit?.id).toBe(1);
    expect(r.postPath.length).toBeGreaterThan(2);
    // Draw: cue ball ends up behind the ghost-ball contact point.
    expect(r.cueEnd.x).toBeLessThan(r.firstHit.ghost.x);
  });

  test("chooseAutoSpin is deterministic and returns a sane strike point", () => {
    const balls = [makeBall(0, 300, 270), makeBall(1, 520, 270), makeBall(2, 320, 110)];
    const a = chooseAutoSpin(balls, 0, 0.5, [1, 2]);
    const b = chooseAutoSpin(balls, 0, 0.5, [1, 2]);
    expect(a).toEqual(b);
    expect(Math.hypot(a.spinX, a.spinY)).toBeLessThanOrEqual(1);
    expect(Number.isFinite(a.score)).toBe(true);
  });
});

describe("particles & forces", () => {
  test("every ball is a Standard Model particle with charge and points", () => {
    const balls = createBalls();
    for (const b of balls) expect(b.particle?.symbol).toBeTruthy();
    expect(PARTICLE_INFO[0]).toMatchObject({ symbol: "γ", charge: 0 });
    expect(PARTICLE_INFO[1].charge).toBeGreaterThan(0);
    expect(PARTICLE_INFO[7].charge).toBe(-1);
    expect(PARTICLE_INFO[101].points).toBeGreaterThan(PARTICLE_INFO[1].points);
    expect(ballGroup(101)).toBe("bonus");
  });

  const approachSpeed = (otherId) => {
    const a = makeBall(7, 150, 270); // electron, charge −1
    a.vx = 500;
    const b = makeBall(otherId, 280, 270);
    run([a, b], 0.25);
    return a.vx;
  };

  test("opposite charges attract: electron speeds up toward an up quark", () => {
    expect(approachSpeed(1)).toBeGreaterThan(approachSpeed(12)); // νₑ neutral baseline
  });

  test("like charges repel: electron slows approaching a tau", () => {
    expect(approachSpeed(14)).toBeLessThan(approachSpeed(12));
  });

  test("a violent collision reports pair production", () => {
    const cue = makeBall(0, 200, 270);
    strikeCueBall(cue, 0, 1700, 0, 0);
    const obj = makeBall(1, 280, 270);
    const events = run([cue, obj], 0.3);
    const ev = events.find((e) => e.type === "pairProduction");
    expect(ev).toBeTruthy();
    expect(ev.approach).toBeGreaterThanOrEqual(1020);
  });

  test("pion pair annihilates at moderate energy and both vanish", () => {
    const p1 = makeBall(101, 200, 270);
    p1.vx = 600;
    const p2 = makeBall(102, 280, 270);
    const events = run([p1, p2], 0.3);
    const ev = events.find((e) => e.type === "annihilation");
    expect(ev).toBeTruthy();
    expect([ev.a, ev.b].sort()).toEqual([101, 102]);
    expect(p1.active).toBe(false);
    expect(p2.active).toBe(false);
  });

  test("quark–antiquark pairs survive gentle collisions", () => {
    const u = makeBall(1, 200, 270);
    u.vx = 400;
    const ubar = makeBall(9, 280, 270);
    const events = run([u, ubar], 0.3);
    expect(events.some((e) => e.type === "annihilation")).toBe(false);
    expect(u.active && ubar.active).toBe(true);
  });

  test("a violent hit decays a top quark into a bottom quark, once", () => {
    const cue = makeBall(0, 200, 270);
    strikeCueBall(cue, 0, 1400, 0, 0);
    const top = makeBall(5, 280, 270);
    expect(top.particle.symbol).toBe("t");
    const events = run([cue, top], 0.25);
    const decays = events.filter((e) => e.type === "decay");
    expect(decays.length).toBe(1);
    expect(decays[0]).toMatchObject({ from: "t", to: "b" });
    expect(top.particle.symbol).toBe("b");
    expect(top.id).toBe(5); // identity/group unchanged, only the particle decays
  });

  test("a gentle collision does not report pair production", () => {
    const cue = makeBall(0, 200, 270);
    cue.vx = 500;
    const obj = makeBall(1, 280, 270);
    const events = run([cue, obj], 0.3);
    expect(events.some((e) => e.type === "pairProduction")).toBe(false);
  });
});

describe("table styles", () => {
  test("style ids are unique and include the classic default", () => {
    const ids = TABLE_STYLES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe("classic");
    expect(ids.length).toBeGreaterThanOrEqual(4);
    for (const s of TABLE_STYLES) expect(s.label).toBeTruthy();
  });
});

describe("placement", () => {
  test("canPlaceCue rejects overlaps, pockets and off-table spots", () => {
    const balls = createBalls();
    const obj = balls.find((b) => b.id === 1);
    expect(canPlaceCue(balls, obj.x, obj.y)).toBe(false);
    expect(canPlaceCue(balls, TABLE.left + 2, TABLE.top + 2)).toBe(false);
    expect(canPlaceCue(balls, 10, 10)).toBe(false);
    expect(canPlaceCue(balls, HEAD_SPOT_FREE.x, HEAD_SPOT_FREE.y)).toBe(true);
  });
});
