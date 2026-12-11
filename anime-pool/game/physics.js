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
    // Angular state. topX/topY = surface velocity at the top of the ball due
    // to spin; the ball rolls without slipping when (topX, topY) == (vx, vy),
    // and slides (with kinetic friction) otherwise. english = yaw spin about
    // the vertical axis (side spin from striking off-centre), in rad/s.
    topX: 0,
    topY: 0,
    english: 0,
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
const SLIDE_DECEL = 1150; // kinetic friction while a ball is sliding (before it grips)
const SLIDE_GRIP = 2.5; // solid sphere: spin surface velocity closes slip at 5/2 × friction accel
const SPIN_DECAY = 0.55; // per-second bleed of yaw (english) spin
const MIN_SHOT_SPEED = 320;
const MAX_SHOT_SPEED = 1750;

export function shotSpeedForPower(power) {
  const p = Math.min(1, Math.max(0, power));
  return MIN_SHOT_SPEED + p * (MAX_SHOT_SPEED - MIN_SHOT_SPEED);
}

/**
 * Strike the cue ball at a chosen point on its surface — the way spin is
 * really calculated. spinX/spinY (-1..1) are the tip contact point relative
 * to centre (spinY + = struck above centre = follow, − = draw); the real
 * contact point can only reach ~0.78R before the tip slips off.
 *
 * The cue impulse J acts at that offset point, so:
 *  - centre velocity comes from J (minus a small efficiency loss that grows
 *    with offset, as a glancing hit transfers less pace), and
 *  - torque τ = r × J spins the ball: with moment of inertia I = ⅖mR² the
 *    top-spin surface speed is v · (offset / ⅖R) — up to ~1.95×v at full
 *    follow/draw — and side offset becomes vertical-axis (yaw) english.
 * Cloth friction then converts that spin into translation during the brief
 * sliding phase (see stepBall), which is why draw/follow depend on how far
 * the cue ball travels before contact.
 *
 * The pad rim maps to 0.78R — about the furthest a tip can strike before
 * it starts catching an edge. Beyond ~0.74R the strike is "strained": pace
 * leaks away and the ball squirts increasingly sideways (deterministic, so
 * client prediction matches the server exactly). A truly extreme strike
 * (offset beyond the ball's safe face) is flagged as a miscue.
 */
export function strikeCueBall(ball, angle, speed, spinX = 0, spinY = 0) {
  const sx = Math.min(1, Math.max(-1, spinX));
  const sy = Math.min(1, Math.max(-1, spinY));
  const padMag = Math.hypot(sx, sy);
  const sideOffset = sx * 0.78; // in ball radii
  const vertOffset = sy * 0.78;
  const offMag = Math.hypot(sideOffset, vertOffset);

  const excess = Math.max(0, offMag - 0.74);
  const miscue = excess > 0.045;
  const unitX = padMag > 1e-6 ? sx / padMag : 0;
  const unitY = padMag > 1e-6 ? sy / padMag : 0;
  const deflect = excess * (unitX * 0.9 + unitY * 0.35);
  const efficiency = (1 - 0.25 * offMag * offMag) * (excess > 0 ? Math.max(0.35, 1 - excess * 1.8) : 1);

  const dirAngle = angle + deflect;
  const ux = Math.cos(dirAngle);
  const uy = Math.sin(dirAngle);
  const v = speed * efficiency;
  ball.vx = ux * v;
  ball.vy = uy * v;

  const topAlong = v * (vertOffset / 0.4);
  ball.topX = ux * topAlong;
  ball.topY = uy * topAlong;
  ball.english = (sideOffset / 0.4) * (v / BALL_R);

  return { miscue, deflect, efficiency, speed: v };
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
    // Rolling resistance (always acting).
    const next = speed - (ROLL_DECEL + ROLL_DRAG * speed) * h;
    if (next <= STOP_SPEED) {
      b.vx = 0;
      b.vy = 0;
      b.topX = 0;
      b.topY = 0;
      b.english = 0;
      speed = 0;
    } else {
      const scale = next / speed;
      b.vx *= scale;
      b.vy *= scale;
    }
  }
  if (speed > 0) {
    // Sliding friction. The contact point's ground velocity is slip = v − top:
    // friction opposes slip, accelerating the centre, while its torque spins
    // the surface velocity toward rolling (5/2× the friction accel for a
    // solid sphere). This grip phase is what turns draw into backward pull
    // and follow into forward chase after the cue ball hits an object ball,
    // and why spin applied over a long distance has mostly converted to
    // plain rolling by the time it arrives.
    const slipX = b.vx - b.topX;
    const slipY = b.vy - b.topY;
    const slipMag = Math.hypot(slipX, slipY);
    if (slipMag > 2) {
      const ax = (-SLIDE_DECEL * slipX) / slipMag;
      const ay = (-SLIDE_DECEL * slipY) / slipMag;
      b.vx += ax * h;
      b.vy += ay * h;
      b.topX += -SLIDE_GRIP * ax * h;
      b.topY += -SLIDE_GRIP * ay * h;
    } else {
      b.topX = b.vx;
      b.topY = b.vy;
    }
    b.english *= Math.exp(-SPIN_DECAY * h);
    speed = speedOf(b);
    if (speed <= STOP_SPEED) {
      b.vx = 0;
      b.vy = 0;
      b.topX = 0;
      b.topY = 0;
      b.english = 0;
      speed = 0;
    }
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
      b.topX = 0;
      b.topY = 0;
      b.english = 0;
      events.push({ type: "pocket", id: b.id, pocket: p.name });
      return;
    }
  }

  const railHit = (normalSpeed) => {
    if (normalSpeed > 25) events.push({ type: "rail", id: b.id, strength: normalSpeed });
  };

  // Cushion rebound: reflect velocity and spin, bleed tangential speed to
  // cushion friction, and let yaw (english) grip the cushion and kick the
  // ball sideways — the classic running/reverse english off a rail.
  const englishKick = () => {
    const kick = b.english * BALL_R * 0.045;
    b.english *= 0.55;
    return kick;
  };
  if (b.x < TABLE.left + BALL_R) {
    b.x = TABLE.left + BALL_R;
    railHit(Math.abs(b.vx));
    b.vx = -b.vx * RAIL_RESTITUTION;
    b.vy *= 0.94;
    b.topX = -b.topX;
    b.topY *= 0.94;
    b.vy += englishKick();
  } else if (b.x > TABLE.right - BALL_R) {
    b.x = TABLE.right - BALL_R;
    railHit(Math.abs(b.vx));
    b.vx = -b.vx * RAIL_RESTITUTION;
    b.vy *= 0.94;
    b.topX = -b.topX;
    b.topY *= 0.94;
    b.vy += englishKick();
  }
  if (b.y < TABLE.top + BALL_R) {
    b.y = TABLE.top + BALL_R;
    railHit(Math.abs(b.vy));
    b.vy = -b.vy * RAIL_RESTITUTION;
    b.vx *= 0.94;
    b.topY = -b.topY;
    b.topX *= 0.94;
    b.vx += englishKick();
  } else if (b.y > TABLE.bottom - BALL_R) {
    b.y = TABLE.bottom - BALL_R;
    railHit(Math.abs(b.vy));
    b.vy = -b.vy * RAIL_RESTITUTION;
    b.vx *= 0.94;
    b.topY = -b.topY;
    b.topX *= 0.94;
    b.vx += englishKick();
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

  // Spin at contact: angular momentum is (mostly) untouched by the normal
  // impulse, so top/back-spin survives proportionally and cloth friction
  // converts it over the following inches — follow chases through, draw
  // pulls back. Yaw (english) adds a small sideways throw right at contact
  // and is largely spent there.
  if (cue) {
    const preSpeed = Math.hypot(cuePreVx, cuePreVy);
    if (preSpeed > 0 && cue.english !== 0) {
      const rx = -cuePreVy / preSpeed;
      const ry = cuePreVx / preSpeed;
      cue.vx += rx * cue.english * BALL_R * 0.01;
      cue.vy += ry * cue.english * BALL_R * 0.01;
      cue.english *= 0.4;
    }
    cue.topX *= 0.85;
    cue.topY *= 0.85;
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
