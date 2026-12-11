// Simplified 8-ball rules, evaluated purely from the events of one shot.
// The server owns the shot context; this module owns the decisions so the
// logic can be unit-tested without a network.

import { ballGroup } from "./physics.js";

/**
 * @param {object} ctx
 * @param {number} ctx.slot            Player who shot (0 or 1)
 * @param {boolean} ctx.isBreak        Was this the opening break shot?
 * @param {boolean} ctx.openTable      No groups assigned yet
 * @param {Array<null|string>} ctx.groups  ["solid", "stripe"] per slot
 * @param {number|null} ctx.firstHitId First object ball the cue ball touched
 * @param {number[]} ctx.pocketedIds   Object balls pocketed during the shot, in order
 * @param {boolean} ctx.cuePocketed    Cue ball scratched
 * @param {boolean} ctx.railAfterHit   A rail was hit after cue-ball contact
 * @param {number} ctx.remainingBefore Shooter's group balls on table before the shot
 *                                     (Infinity-ish sentinel not needed: pass 99 when open)
 * @returns decision object for the server to apply
 */
export function evaluateShot(ctx) {
  const other = 1 - ctx.slot;
  const reasons = [];
  const myGroup = ctx.groups[ctx.slot];
  const clearedBefore = myGroup !== null && ctx.remainingBefore === 0;

  if (ctx.cuePocketed) reasons.push("scratch");
  if (ctx.firstHitId === null) {
    reasons.push("no-contact");
  } else if (ctx.firstHitId >= 100) {
    // Bonus pair-produced particles are neutral: always legal to hit first.
  } else if (ctx.openTable) {
    if (!ctx.isBreak && ctx.firstHitId === 8) reasons.push("eight-first");
  } else if (clearedBefore) {
    if (ctx.firstHitId !== 8) reasons.push("must-hit-eight");
  } else if (ballGroup(ctx.firstHitId) !== myGroup) {
    reasons.push("wrong-group-first");
  }

  const pocketedAny = ctx.pocketedIds.length > 0;
  if (ctx.firstHitId !== null && !ctx.railAfterHit && !pocketedAny && !ctx.isBreak) {
    reasons.push("no-rail");
  }

  const foul = reasons.length > 0;
  const pocketedEight = ctx.pocketedIds.includes(8);

  // 8-ball on the break: re-spot it and play on (common house rule).
  const respotEight = pocketedEight && ctx.isBreak;

  let winnerSlot = null;
  let winReason = null;
  if (pocketedEight && !respotEight) {
    if (!foul && clearedBefore) {
      winnerSlot = ctx.slot;
      winReason = "legal-eight";
    } else {
      winnerSlot = other;
      winReason = foul ? "foul-eight" : "early-eight";
    }
  }

  // Group assignment: first non-8 *standard* ball pocketed on an open
  // table, no foul. Bonus particles (id >= 100) never assign groups.
  let assignment = null;
  const firstCountable = ctx.pocketedIds.find((id) => id !== 8 && id < 100);
  if (ctx.openTable && !foul && firstCountable !== undefined) {
    const g = ballGroup(firstCountable);
    assignment = { [ctx.slot]: g, [other]: g === "solid" ? "stripe" : "solid" };
  }

  // Did the shooter pocket one of "their" balls (continuation)?
  let legalPocket = false;
  const pocketedBonus = ctx.pocketedIds.some((id) => id >= 100);
  if (!foul && !respotEight) {
    if (ctx.openTable) {
      legalPocket = firstCountable !== undefined || pocketedBonus;
    } else if (myGroup) {
      legalPocket = pocketedBonus || ctx.pocketedIds.some((id) => ballGroup(id) === myGroup);
    }
  } else if (!foul && respotEight) {
    legalPocket = ctx.pocketedIds.some((id) => id !== 8);
  }

  const nextSlot = winnerSlot !== null || foul || !legalPocket ? other : ctx.slot;
  if (winnerSlot !== null) return {
    foul, reasons, winnerSlot, winReason, respotEight: false,
    assignment, nextSlot: ctx.slot, ballInHand: false, legalPocket,
  };

  return {
    foul,
    reasons,
    winnerSlot: null,
    winReason: null,
    respotEight,
    assignment,
    nextSlot,
    // A scratch hands the next player ball-in-hand anywhere on the table.
    ballInHand: foul && ctx.cuePocketed,
    legalPocket,
  };
}

export const FOUL_TEXT = {
  scratch: "Scratch! Cue ball pocketed",
  "no-contact": "No ball contacted",
  "eight-first": "8-ball hit first on an open table",
  "must-hit-eight": "Must hit the 8-ball first",
  "wrong-group-first": "Wrong group hit first",
  "no-rail": "No rail after contact",
};

export const WIN_TEXT = {
  "legal-eight": "pocketed the 8-ball to win",
  "early-eight": "pocketed the 8-ball too early",
  "foul-eight": "fouled while pocketing the 8-ball",
};
