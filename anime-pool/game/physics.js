// Shared pool physics. This exact module runs on the server (authoritative)
// and is served to the browser at /physics.js for aim prediction / placement.

export const TABLE = {
  width: 1000,
  height: 540,
  left: 62,
  top: 62,
  right: 938,
  bottom: 478,
};

export const BALL_R = 11.5;

const midX = (TABLE.left + TABLE.right) / 2;
export const POCKETS = [
  { x: TABLE.left, y: TABLE.top, r: 23, capture: 19.5, name: "top-left" },
  { x: midX, y: TABLE.top - 4, r: 21, capture: 18, name: "top-middle" },
  { x: TABLE.right, y: TABLE.top, r: 23, capture: 19.5, name: "top-right" },
  { x: TABLE.left, y: TABLE.bottom, r: 23, capture: 19.5, name: "bottom-left" },
  { x: midX, y: TABLE.bottom + 4, r: 21, capture: 18, name: "bottom-middle" },
  { x: TABLE.right, y: TABLE.bottom, r: 23, capture: 19.5, name: "bottom-right" },
];

export const BALL_COLORS = {
  0: "#ffffff",
  1: "#ffd23f",
  2: "#3f7de0",
  3: "#ef476f",
  4: "#9b5de5",
  5: "#ff8c42",
  6: "#2ec46b",
  7: "#b23a48",
  8: "#23202a",
  9: "#ffd23f",
  10: "#3f7de0",
  11: "#ef476f",
  12: "#9b5de5",
  13: "#ff8c42",
  14: "#2ec46b",
  15: "#b23a48",
};

export const HEAD_SPOT = { x: TABLE.left + (TABLE.right - TABLE.left) * 0.25, y: (TABLE.top + TABLE.bottom) / 2 };
export const FOOT_SPOT = { x: TABLE.left + (TABLE.right - TABLE.left) * 0.72, y: (TABLE.top + TABLE.bottom) / 2 };

export function ballGroup(id) {
  if (id === 0) return "cue";
  if (id === 8) return "eight";
  return id < 8 ? "solid" : "stripe";
}

export function makeBall(id, x, y) {
  return {
    id,
    x,
    y,
    vx: 0,
    vy: 0,
    active: true,
    // Cue-ball spin ("english"): spinX = side spin (-1..1),
    // spinY = top/follow (+) / draw/back-spin (-).
    spinX: 0,
    spinY: 0,
    spinApplied: false,
  };
}

/** A fresh rack: 15 object balls in a triangle, 8-ball in the middle. */
export function createBalls() {
  const balls = [makeBall(0, HEAD_SPOT.x, HEAD_SPOT.y)];
  // Rows from the apex (foot spot) toward the far cushion.
  const rows = [
    [1],
    [9, 2],
    [10, 8, 3],
    [11, 4, 14, 5],
    [6, 13, 15, 7, 12],
  ];
  const rowDx = BALL_R * 2 * 0.866 + 0.4;
  const colDy = BALL_R * 2 + 0.4;
  rows.forEach((row, r) => {
    row.forEach((id, i) => {
      const x = FOOT_SPOT.x + r * rowDx;
      const y = FOOT_SPOT.y + (i - r / 2) * colDy;
      balls.push(makeBall(id, x, y));
    });
  });
  return balls;
}

// Tuneables (table units / second), chosen to feel like fast tournament cloth
// with balls that keep travelling well after each collision.
const ROLL_DECEL = 92; // constant rolling resistance
const ROLL_DRAG = 0.055; // small velocity-proportional drag
const STOP_SPEED = 3.5;
const BALL_RESTITUTION = 0.96;
const RAIL_RESTITUTION = 0.78;
const MIN_SHOT_SPEED = 320;
const MAX_SHOT_SPEED = 1750;

export function shotSpeedForPower(power) {
  const p = Math.min(1, Math.max(0, power));
  return MIN_SHOT_SPEED + p * (MAX_SHOT_SPEED - MIN_SHOT_SPEED);
}

export function allStopped(balls) {
  return balls.every((b) => !b.active || (b.vx === 0 && b.vy === 0));
}

function speedOf(b) {
  return Math.hypot(b.vx, b.vy);
}

function stepBall(b, h, events) {
  if (!b.active) return;
  let speed = speedOf(b);
  if (speed > 0) {
    const next = speed - (ROLL_DECEL + ROLL_DRAG * speed) * h;
    if (next <= STOP_SPEED) {
      b.vx = 0;
      b.vy = 0;
      speed = 0;
    } else {
      const scale = next / speed;
      b.vx *= scale;
      b.vy *= scale;
    }
    // Spin bleeds off gradually while the ball rolls.
    const decay = Math.exp(-0.7 * h);
    b.spinX *= decay;
    b.spinY *= decay;
  }
  if (speed === 0) return;

  b.x += b.vx * h;
  b.y += b.vy * h;

  // Pockets capture before rails so a ball dropping in is never bounced out.
  for (const p of POCKETS) {
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    if (dx * dx + dy * dy < p.capture * p.capture) {
      b.active = false;
      b.vx = 0;
      b.vy = 0;
      b.spinX = 0;
      b.spinY = 0;
      events.push({ type: "pocket", id: b.id, pocket: p.name });
      return;
    }
  }

  const railHit = (normalSpeed) => {
    if (normalSpeed > 25) events.push({ type: "rail", id: b.id, strength: normalSpeed });
  };

  if (b.x < TABLE.left + BALL_R) {
    b.x = TABLE.left + BALL_R;
    railHit(Math.abs(b.vx));
    b.vx = -b.vx * RAIL_RESTITUTION;
    b.vy *= 0.94;
    if (b.id === 0) { b.vy += b.spinX * 40; b.spinX *= 0.55; }
  } else if (b.x > TABLE.right - BALL_R) {
    b.x = TABLE.right - BALL_R;
    railHit(Math.abs(b.vx));
    b.vx = -b.vx * RAIL_RESTITUTION;
    b.vy *= 0.94;
    if (b.id === 0) { b.vy += b.spinX * 40; b.spinX *= 0.55; }
  }
  if (b.y < TABLE.top + BALL_R) {
    b.y = TABLE.top + BALL_R;
    railHit(Math.abs(b.vy));
    b.vy = -b.vy * RAIL_RESTITUTION;
    b.vx *= 0.94;
    if (b.id === 0) { b.vx += b.spinX * 40; b.spinX *= 0.55; }
  } else if (b.y > TABLE.bottom - BALL_R) {
    b.y = TABLE.bottom - BALL_R;
    railHit(Math.abs(b.vy));
    b.vy = -b.vy * RAIL_RESTITUTION;
    b.vx *= 0.94;
    if (b.id === 0) { b.vx += b.spinX * 40; b.spinX *= 0.55; }
  }
}

function collidePair(a, b, events) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const minDist = BALL_R * 2;
  const distSq = dx * dx + dy * dy;
  if (distSq >= minDist * minDist || distSq === 0) return;

  const dist = Math.sqrt(distSq);
  const nx = dx / dist;
  const ny = dy / dist;

  // Separate overlapping balls so they never stick together.
  const overlap = (minDist - dist) / 2;
  a.x -= nx * overlap;
  a.y -= ny * overlap;
  b.x += nx * overlap;
  b.y += ny * overlap;

  const rvx = a.vx - b.vx;
  const rvy = a.vy - b.vy;
  const approach = rvx * nx + rvy * ny;
  if (approach <= 0) return;

  // Remember cue-ball velocity before impact: follow/draw act along it.
  const cue = a.id === 0 ? a : b.id === 0 ? b : null;
  const cuePreVx = cue ? cue.vx : 0;
  const cuePreVy = cue ? cue.vy : 0;

  // Equal-mass elastic collision with restitution.
  const j = ((1 + BALL_RESTITUTION) * approach) / 2;
  a.vx -= j * nx;
  a.vy -= j * ny;
  b.vx += j * nx;
  b.vy += j * ny;

  // A whisper of tangential friction between the balls.
  const tx = -ny;
  const ty = nx;
  const vt = rvx * tx + rvy * ty;
  a.vx -= tx * vt * 0.012;
  a.vy -= ty * vt * 0.012;
  b.vx += tx * vt * 0.012;
  b.vy += ty * vt * 0.012;

  // Striking with english: top spin follows through the object ball,
  // back-spin draws the cue ball back, side spin kicks it sideways.
  if (cue && !cue.spinApplied && (cue.spinX !== 0 || cue.spinY !== 0)) {
    const preSpeed = Math.hypot(cuePreVx, cuePreVy);
    if (preSpeed > 0) {
      const ux = cuePreVx / preSpeed;
      const uy = cuePreVy / preSpeed;
      cue.vx += ux * cue.spinY * approach * 0.42 + -uy * cue.spinX * approach * 0.17;
      cue.vy += uy * cue.spinY * approach * 0.42 + ux * cue.spinX * approach * 0.17;
    }
    cue.spinApplied = true;
    cue.spinY = 0;
    cue.spinX *= 0.35;
  } else if (cue) {
    cue.spinApplied = true;
  }

  events.push({ type: "ballhit", a: a.id, b: b.id, strength: approach });
}

/**
 * Advance the world by dt seconds. Internally sub-stepped at ~480 Hz so a
 * full-power break cannot tunnel through another ball or a pocket.
 * `events` collects {type:'pocket'|'rail'|'ballhit'} records for the caller.
 */
export function stepBalls(balls, dt, events = []) {
  const substeps = Math.min(24, Math.max(1, Math.ceil(dt / (1 / 480))));
  const h = dt / substeps;
  for (let s = 0; s < substeps; s++) {
    for (const b of balls) stepBall(b, h, events);
    for (let i = 0; i < balls.length; i++) {
      if (!balls[i].active) continue;
      for (let j = i + 1; j < balls.length; j++) {
        if (balls[j].active) collidePair(balls[i], balls[j], events);
      }
    }
  }
  return events;
}

/** Is this spot legal for placing the cue ball (ball-in-hand)? */
export function canPlaceCue(balls, x, y) {
  if (x < TABLE.left + BALL_R || x > TABLE.right - BALL_R) return false;
  if (y < TABLE.top + BALL_R || y > TABLE.bottom - BALL_R) return false;
  for (const p of POCKETS) {
    if (Math.hypot(x - p.x, y - p.y) < p.capture + 4) return false;
  }
  for (const b of balls) {
    if (!b.active || b.id === 0) continue;
    if (Math.hypot(x - b.x, y - b.y) < BALL_R * 2 + 1) return false;
  }
  return true;
}

/** Find a free spot near a target (used to re-spot the 8 on a break). */
export function findFreeSpot(balls, tx, ty) {
  for (let ring = 0; ring < 12; ring++) {
    const steps = ring === 0 ? 1 : ring * 8;
    for (let i = 0; i < steps; i++) {
      const ang = (i / steps) * Math.PI * 2;
      const x = tx + Math.cos(ang) * ring * (BALL_R * 2 + 2);
      const y = ty + Math.sin(ang) * ring * (BALL_R * 2 + 2);
      if (canPlaceCue(balls, x, y)) return { x, y };
    }
  }
  return { x: tx, y: ty };
}
