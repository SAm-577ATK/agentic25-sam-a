import { describe, test, expect } from "bun:test";
import { evaluateShot } from "../game/rules.js";

const base = {
  slot: 0,
  isBreak: false,
  openTable: true,
  groups: [null, null],
  firstHitId: 1,
  pocketedIds: [],
  cuePocketed: false,
  railAfterHit: true,
  remainingBefore: 99,
};

describe("open table", () => {
  test("pocketing a solid assigns groups and the shooter continues", () => {
    const r = evaluateShot({ ...base, pocketedIds: [1] });
    expect(r.foul).toBe(false);
    expect(r.assignment).toEqual({ 0: "solid", 1: "stripe" });
    expect(r.nextSlot).toBe(0);
  });

  test("no pocket passes the turn", () => {
    const r = evaluateShot({ ...base });
    expect(r.nextSlot).toBe(1);
    expect(r.assignment).toBeNull();
  });

  test("hitting the 8 first on an open table is a foul", () => {
    const r = evaluateShot({ ...base, firstHitId: 8 });
    expect(r.reasons).toContain("eight-first");
    expect(r.nextSlot).toBe(1);
  });
});

describe("assigned groups", () => {
  const assigned = { ...base, openTable: false, groups: ["solid", "stripe"], remainingBefore: 5 };

  test("wrong group first is a foul", () => {
    const r = evaluateShot({ ...assigned, firstHitId: 10 });
    expect(r.reasons).toContain("wrong-group-first");
    expect(r.nextSlot).toBe(1);
  });

  test("pocketing own ball continues the turn", () => {
    const r = evaluateShot({ ...assigned, firstHitId: 1, pocketedIds: [1] });
    expect(r.foul).toBe(false);
    expect(r.nextSlot).toBe(0);
  });

  test("pocketing only an opponent ball passes the turn without a foul", () => {
    const r = evaluateShot({ ...assigned, firstHitId: 1, pocketedIds: [10] });
    expect(r.foul).toBe(false);
    expect(r.nextSlot).toBe(1);
  });

  test("early 8-ball loses the game", () => {
    const r = evaluateShot({ ...assigned, firstHitId: 1, pocketedIds: [1, 8] });
    expect(r.winnerSlot).toBe(1);
    expect(r.winReason).toBe("early-eight");
  });

  test("legal 8-ball after clearing the group wins", () => {
    const r = evaluateShot({ ...assigned, remainingBefore: 0, firstHitId: 8, pocketedIds: [8] });
    expect(r.winnerSlot).toBe(0);
    expect(r.winReason).toBe("legal-eight");
  });

  test("must hit the 8 first once cleared", () => {
    const r = evaluateShot({ ...assigned, remainingBefore: 0, firstHitId: 2 });
    expect(r.reasons).toContain("must-hit-eight");
  });
});

describe("fouls", () => {
  test("scratch passes the turn with ball in hand", () => {
    const r = evaluateShot({ ...base, cuePocketed: true, pocketedIds: [1] });
    expect(r.reasons).toContain("scratch");
    expect(r.nextSlot).toBe(1);
    expect(r.ballInHand).toBe(true);
  });

  test("no contact is a foul", () => {
    const r = evaluateShot({ ...base, firstHitId: null, railAfterHit: false });
    expect(r.reasons).toContain("no-contact");
    expect(r.nextSlot).toBe(1);
  });

  test("contact with no rail and no pocket is a foul", () => {
    const r = evaluateShot({ ...base, railAfterHit: false });
    expect(r.reasons).toContain("no-rail");
  });

  test("break shot is exempt from the no-rail rule", () => {
    const r = evaluateShot({ ...base, isBreak: true, railAfterHit: false, firstHitId: 1 });
    expect(r.foul).toBe(false);
  });
});

describe("bonus particles", () => {
  test("pocketing only a bonus particle continues the turn but assigns no groups", () => {
    const r = evaluateShot({ ...base, firstHitId: 101, pocketedIds: [101] });
    expect(r.foul).toBe(false);
    expect(r.assignment).toBeNull();
    expect(r.nextSlot).toBe(0);
  });

  test("hitting a bonus particle first is legal even on assigned groups", () => {
    const r = evaluateShot({
      ...base, openTable: false, groups: ["solid", "stripe"], remainingBefore: 5,
      firstHitId: 102,
    });
    expect(r.foul).toBe(false);
  });
});

describe("break", () => {
  test("8-ball on the break is re-spotted, not a loss", () => {
    const r = evaluateShot({ ...base, isBreak: true, firstHitId: 1, pocketedIds: [8, 9] });
    expect(r.respotEight).toBe(true);
    expect(r.winnerSlot).toBeNull();
  });
});
