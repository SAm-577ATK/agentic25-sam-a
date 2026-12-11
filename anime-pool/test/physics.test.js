import { describe, test, expect } from "bun:test";
import {
  TABLE, BALL_R, createBalls, stepBalls, allStopped, canPlaceCue, makeBall, strikeCueBall,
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
