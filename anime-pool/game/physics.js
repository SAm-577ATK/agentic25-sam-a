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

/** Per-room table styles (visual only — physics is identical for fairness).
 *  Ids/labels are shared so the server can validate a room's choice. */
export const TABLE_STYLES = [
  { id: "classic", label: "Classic Teal" },
  { id: "sakura", label: "Sakura" },
  { id: "galaxy", label: "Galaxy" },
  { id: "matcha", label: "Matcha" },
  { id: "soda", label: "Bubble Soda" },
];

export const HEAD_SPOT = { x: TABLE.left + (TABLE.right - TABLE.left) * 0.25, y: (TABLE.top + TABLE.bottom) / 2 };
export const FOOT_SPOT = { x: TABLE.left + (TABLE.right - TABLE.left) * 0.72, y: (TABLE.top + TABLE.bottom) / 2 };

export function ballGroup(id) {
  if (id === 0) return "cue";
  if (id === 8) return "eight";
  if (id >= 100) return "bonus"; // pair-produced particles (π⁺/π⁻)
  return id < 8 ? "solid" : "stripe";
}

/**
 * Every ball is a Standard Model particle. symbol/charge drive the visuals
 * and the inter-particle forces; points are awarded when pocketed. The
 * cue ball is a photon (γ, neutral); the 8 is the Higgs boson (H); ids
 * 101/102 are charged pions created by pair production.
 */
export const PARTICLE_INFO = {
  0: { symbol: "γ", charge: 0, points: 0, kind: "boson" },
  1: { symbol: "u", charge: 2 / 3, points: 2, kind: "quark" },
  2: { symbol: "d", charge: -1 / 3, points: 2, kind: "quark" },
  3: { symbol: "c", charge: 2 / 3, points: 2, kind: "quark" },
  4: { symbol: "s", charge: -1 / 3, points: 2, kind: "quark" },
  5: { symbol: "t", charge: 2 / 3, points: 3, kind: "quark" },
  6: { symbol: "b", charge: -1 / 3, points: 3, kind: "quark" },
  7: { symbol: "e⁻", charge: -1, points: 1, kind: "lepton" },
  8: { symbol: "H", charge: 0, points: 0, kind: "boson" },
  9: { symbol: "ū", charge: -2 / 3, points: 2, kind: "antiquark" },
  10: { symbol: "d̄", charge: 1 / 3, points: 2, kind: "antiquark" },
  11: { symbol: "μ⁻", charge: -1, points: 2, kind: "lepton" },
  12: { symbol: "νₑ", charge: 0, points: 1, kind: "neutrino" },
  13: { symbol: "νμ", charge: 0, points: 1, kind: "neutrino" },
  14: { symbol: "τ⁻", charge: -1, points: 3, kind: "lepton" },
  15: { symbol: "ντ", charge: 0, points: 1, kind: "neutrino" },
  101: { symbol: "π⁺", charge: 1, points: 5, kind: "meson" },
  102: { symbol: "π⁻", charge: -1, points: 5, kind: "meson" },
};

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
    particle: PARTICLE_INFO[id] ? { ...PARTICLE_INFO[id] } : null,
    decayed: false,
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
  const rowDx = BALL_R * 2 * 0.866 + 0.1;
  const colDy = BALL_R * 2 + 0.1;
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
const EM_STRENGTH = 150000; // electromagnetic coupling between charges
const EM_MAX_ACCEL = 350; // cap so close approaches stay controllable
const STRONG_RANGE = BALL_R * 4; // residual strong force reach (quarks only)
const STRONG_FORCE = 40; // short-range quark attraction at contact
const PAIR_PRODUCTION_MIN_APPROACH = 1020; // collision pace that can create particles
// Particle + antiparticle pairs annihilate above these approach paces
// (pions are loosely bound, so they annihilate far more readily).
const ANNIHILATION_THRESHOLDS = { "1,9": 1180, "2,10": 1180, "101,102": 420 };
const DECAY_MIN_APPROACH = 700; // heavy quarks decay on hits this violent
const DECAY_DAUGHTERS = { 5: 6, 6: 4 }; // t → b → s (same solid group)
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
  let slipX = b.vx - b.topX;
  let slipY = b.vy - b.topY;
  let slipMag = Math.hypot(slipX, slipY);

  // Truly at rest: no pace and no stored spin to restart it. (A ball whose
  // centre velocity has just crossed zero after a draw collision still has
  // large slip — friction is about to pull it backwards, so it is NOT at
  // rest and must not be zeroed here.)
  if (speed <= STOP_SPEED && slipMag <= 25) {
    b.vx = 0;
    b.vy = 0;
    b.topX = 0;
    b.topY = 0;
    b.english = 0;
    return;
  }

  if (speed > 0) {
    // Rolling resistance (always acting); spin surface scales with it so a
    // rolling ball stays rolling.
    const next = Math.max(0, speed - (ROLL_DECEL + ROLL_DRAG * speed) * h);
    const scale = speed > 0 ? next / speed : 0;
    b.vx *= scale;
    b.vy *= scale;
    b.topX *= scale;
    b.topY *= scale;
  }

  // Sliding friction. The contact point's ground velocity is slip = v − top:
  // friction opposes slip, accelerating the centre, while its torque spins
  // the surface velocity toward rolling (5/2× the friction accel for a
  // solid sphere). This grip phase is what turns draw into backward pull
  // and follow into forward chase after the cue ball hits an object ball,
  // and why spin applied over a long distance has mostly converted to
  // plain rolling by the time it arrives. It also acts at zero centre
  // velocity when spin remains — that is the draw-back itself.
  slipX = b.vx - b.topX;
  slipY = b.vy - b.topY;
  slipMag = Math.hypot(slipX, slipY);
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

/**
 * Velocity impulse for one pair (no positional change here — that's
 * separatePair, run once per substep after the impulse iterations).
 * iteration 0 applies restitution, tangential friction, spin effects and
 * records the event; later iterations only remove residual approach
 * velocity (inelastic), which is what makes dense clusters — above all a
 * breaking rack — distribute energy consistently instead of pumping or
 * draining it depending on pair resolution order. Slow contacts are
 * near-inelastic so resting clusters don't micro-bounce.
 */
function collidePair(a, b, events, iteration) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const minDist = BALL_R * 2;
  const distSq = dx * dx + dy * dy;
  if (distSq >= minDist * minDist || distSq === 0) return;

  const dist = Math.sqrt(distSq);
  const nx = dx / dist;
  const ny = dy / dist;

  const rvx = a.vx - b.vx;
  const rvy = a.vy - b.vy;
  const approach = rvx * nx + rvy * ny;
  if (approach <= 0) return;

  const cue = a.id === 0 ? a : b.id === 0 ? b : null;
  const cuePreVx = cue ? cue.vx : 0;
  const cuePreVy = cue ? cue.vy : 0;

  // Annihilation: a particle meeting its antiparticle head-on at enough
  // energy converts entirely into a flash of energy — both vanish. The
  // server scores them as pocketed (plus an annihilation bonus).
  if (iteration === 0) {
    const pairKey = a.id < b.id ? `${a.id},${b.id}` : `${b.id},${a.id}`;
    const annThreshold = ANNIHILATION_THRESHOLDS[pairKey];
    if (annThreshold && approach >= annThreshold) {
      events.push({ type: "ballhit", a: a.id, b: b.id, strength: approach });
      events.push({
        type: "annihilation", a: a.id, b: b.id,
        x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, approach,
      });
      for (const ball of [a, b]) {
        ball.active = false;
        ball.vx = 0; ball.vy = 0;
        ball.topX = 0; ball.topY = 0; ball.english = 0;
      }
      return;
    }
  }

  const restitution = iteration === 0 ? (approach > 18 ? BALL_RESTITUTION : 0.1) : 0;
  const j = ((1 + restitution) * approach) / 2;
  a.vx -= j * nx;
  a.vy -= j * ny;
  b.vx += j * nx;
  b.vy += j * ny;

  if (iteration === 0) {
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
    if (cue && approach > 25) {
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

    // Pair production: a sufficiently violent collision has the energy to
    // materialise a particle/antiparticle pair. The physics layer only
    // reports the event (position, tangent, pace) — the server decides
    // spawn caps/probability and adds the new balls between ticks.
    if (approach >= PAIR_PRODUCTION_MIN_APPROACH) {
      events.push({
        type: "pairProduction",
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        nx, ny, tx: -ny, ty: nx,
        approach,
      });
    }

    // Heavy-quark decay: a violent hit knocks a top (or bottom) quark into
    // its lighter daughter. Identity (and group) changes, pace continues.
    if (approach >= DECAY_MIN_APPROACH) {
      for (const ball of [a, b]) {
        const daughterId = DECAY_DAUGHTERS[ball.id];
        if (daughterId && !ball.decayed) {
          const from = ball.particle?.symbol;
          ball.particle = { ...PARTICLE_INFO[daughterId] };
          ball.decayed = true;
          events.push({ type: "decay", id: ball.id, x: ball.x, y: ball.y, from, to: ball.particle.symbol });
        }
      }
    }
  }
}

const isQuarkish = (b) =>
  b.particle && (b.particle.kind === "quark" || b.particle.kind === "antiquark" || b.particle.kind === "meson");

/**
 * Inter-particle forces, applied once per substep before collisions:
 *  - Electromagnetic: opposite charges attract, like charges repel
 *    (F ∝ q₁q₂/d², capped). Neutrinos, the photon and the Higgs are neutral.
 *  - Residual strong force: quarks/antiquarks/mesons attract at short
 *    range (< 4R), like the nuclear force between hadrons — strongest at
 *    contact, vanishing beyond range and stronger inside a meson.
 * Forces only act while at least one particle is moving briskly, so a
 * resting rack/cluster is never destabilised by them.
 */
function applyInterParticleForces(balls, h) {
  const accX = new Array(balls.length).fill(0);
  const accY = new Array(balls.length).fill(0);
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (!a.active) continue;
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      if (!b.active) continue;
      if (Math.max(Math.hypot(a.vx, a.vy), Math.hypot(b.vx, b.vy)) < 40) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      const qa = a.particle?.charge ?? 0;
      const qb = b.particle?.charge ?? 0;
      const charged = qa !== 0 && qb !== 0;
      const strong = isQuarkish(a) && isQuarkish(b) && dist < STRONG_RANGE;
      if ((!charged && !strong) || dist > 240) continue;
      const ux = dx / dist;
      const uy = dy / dist;
      // Signed accel on a along +u (a→b): EM repulsion is −u·(C·q₁q₂/d²),
      // strong attraction is +u·s.
      let f = 0;
      if (charged) {
        const clampedDist = Math.max(dist, 18);
        f -= Math.min(EM_MAX_ACCEL, Math.max(-EM_MAX_ACCEL, (EM_STRENGTH * qa * qb) / (clampedDist * clampedDist)));
      }
      if (strong) {
        const mesonBoost = a.particle.kind === "meson" || b.particle.kind === "meson" ? 1.4 : 1;
        f += (1 - dist / STRONG_RANGE) * STRONG_FORCE * mesonBoost;
      }
      accX[i] += ux * f;
      accY[i] += uy * f;
      accX[j] -= ux * f;
      accY[j] -= uy * f;
    }
  }
  for (let i = 0; i < balls.length; i++) {
    balls[i].vx += accX[i] * h;
    balls[i].vy += accY[i] * h;
  }
}

// Positional correction with a small slop allowance: overlaps under the
// slop are tolerated (balls in a freezing rack sit that close), deeper
// overlaps are corrected at 80% so clusters settle instead of popping.
const PENETRATION_SLOP = 0.5;
function separatePair(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const minDist = BALL_R * 2;
  const distSq = dx * dx + dy * dy;
  if (distSq >= minDist * minDist || distSq === 0) return;
  const dist = Math.sqrt(distSq);
  const overlap = minDist - dist - PENETRATION_SLOP;
  if (overlap <= 0) return;
  const nx = dx / dist;
  const ny = dy / dist;
  const corr = (overlap * 0.8) / 2;
  a.x -= nx * corr;
  a.y -= ny * corr;
  b.x += nx * corr;
  b.y += ny * corr;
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
    applyInterParticleForces(balls, h);
    // Iterative velocity solver (3 passes), then one separation pass.
    for (let iter = 0; iter < 3; iter++) {
      for (let i = 0; i < balls.length; i++) {
        if (!balls[i].active) continue;
        for (let j = i + 1; j < balls.length; j++) {
          if (balls[j].active) collidePair(balls[i], balls[j], events, iter);
        }
      }
    }
    for (let i = 0; i < balls.length; i++) {
      if (!balls[i].active) continue;
      for (let j = i + 1; j < balls.length; j++) {
        if (balls[j].active) separatePair(balls[i], balls[j]);
      }
    }
  }
  return events;
}

/**
 * Rollout simulation of one shot from a stationary layout: clone the balls,
 * strike the cue ball exactly as the server does, and step the real physics.
 * Returns the cue-ball path before/after first contact, the first hit made
 * (ghost-ball point, object-ball direction and pace), pocketed balls, and
 * end positions — everything prediction and auto-spin scoring need.
 * With untilStopped, runs until all balls stop (or the cue ball drops).
 */
export function simulateShot(balls, angle, power, spinX = 0, spinY = 0, opts = {}) {
  const dt = opts.dt ?? 1 / 120;
  const maxSteps = opts.maxSteps ?? 220;
  const postSteps = opts.postSteps ?? 70;
  const untilStopped = opts.untilStopped ?? false;

  const sim = balls.filter((b) => b.active).map((b) => makeBall(b.id, b.x, b.y));
  const simCue = sim.find((b) => b.id === 0);
  if (!simCue) {
    return { prePath: [], postPath: null, firstHit: null, pocketedIds: [], cuePocketed: false, cueEnd: null, endBalls: [] };
  }
  strikeCueBall(simCue, angle, shotSpeedForPower(power), spinX, spinY);

  const prePath = [{ x: simCue.x, y: simCue.y }];
  let postPath = null;
  let firstHit = null;
  let hitStep = -1;
  const pocketedIds = [];
  let cuePocketed = false;

  for (let step = 0; step < maxSteps; step++) {
    const events = [];
    stepBalls(sim, dt, events);

    for (const ev of events) {
      if (ev.type === "pocket") {
        if (ev.id === 0) cuePocketed = true;
        else pocketedIds.push(ev.id);
      }
    }

    if (!firstHit) {
      const hitEvent = events.find((e) => e.type === "ballhit" && (e.a === 0 || e.b === 0));
      if (hitEvent) {
        const oid = hitEvent.a === 0 ? hitEvent.b : hitEvent.a;
        const ob = sim.find((b) => b.id === oid);
        const osp = Math.hypot(ob.vx, ob.vy);
        firstHit = {
          id: oid,
          ghost: { x: simCue.x, y: simCue.y },
          objDir: osp > 0 ? { x: ob.vx / osp, y: ob.vy / osp } : { x: Math.cos(angle), y: Math.sin(angle) },
          objSpeed: osp,
        };
        hitStep = step;
        postPath = [{ x: simCue.x, y: simCue.y }];
        prePath.push({ x: simCue.x, y: simCue.y });
      }
    }

    (firstHit ? postPath : prePath).push({ x: simCue.x, y: simCue.y });

    if (cuePocketed) break;
    if (!untilStopped && firstHit) {
      // A meaningful second contact ends the drawn path; mere residual
      // nudges (balls still touching after impact) must not truncate it.
      const secondContact = step > hitStep
        && events.some((e) => e.type === "ballhit" && (e.a === 0 || e.b === 0) && e.strength > 25);
      if (secondContact) break;
      if (events.some((e) => e.type === "rail" && e.id === 0)) break;
      if (step - hitStep > postSteps) break;
    }
    if (allStopped(sim)) break;
  }

  return {
    prePath,
    postPath,
    firstHit,
    pocketedIds,
    cuePocketed,
    cueEnd: { x: simCue.x, y: simCue.y },
    endBalls: sim.map((b) => ({ id: b.id, x: b.x, y: b.y, active: b.active })),
  };
}

const AUTO_SPIN_CANDIDATES = [
  [0, 0], [0, 0.85], [0, -0.85],
  [0.6, 0.6], [-0.6, 0.6], [0.6, -0.6], [-0.6, -0.6],
  [0.85, 0], [-0.85, 0],
];

/**
 * Decide the strike point automatically — the player never picks spin.
 * Each candidate strike point is rolled out to a full stop and scored by
 * where the cue ball ends up: pocketing the target is best, then ending a
 * comfortable distance from the next target ball, near the middle of the
 * table, away from rails and pockets (scratch danger), with a small
 * preference for plainer strikes. Deterministic: client prediction and the
 * authoritative server run the identical calculation on identical input.
 */
export function chooseAutoSpin(balls, angle, power, targetIds = []) {
  const cueStart = balls.find((b) => b.id === 0);
  const center = { x: (TABLE.left + TABLE.right) / 2, y: (TABLE.top + TABLE.bottom) / 2 };
  let best = { spinX: 0, spinY: 0, score: -Infinity };

  for (const [sx, sy] of AUTO_SPIN_CANDIDATES) {
    const r = simulateShot(balls, angle, power, sx, sy, { untilStopped: true, maxSteps: 600 });
    let score = 0;
    const hitId = r.firstHit?.id ?? null;
    if (r.cuePocketed) score -= 100000;
    if (hitId !== null && r.pocketedIds.includes(hitId)) score += 300;

    const endById = new Map(r.endBalls.map((b) => [b.id, b]));
    let ideal = 260;
    if (hitId !== null && cueStart) {
      const hb = balls.find((b) => b.id === hitId);
      if (hb) ideal = Math.min(380, Math.max(180, Math.hypot(hb.x - cueStart.x, hb.y - cueStart.y) * 0.85));
    }
    const nextEnd = targetIds
      .filter((id) => id !== hitId && endById.get(id)?.active)
      .map((id) => endById.get(id))
      .sort((a, b) => Math.hypot(a.x - r.cueEnd.x, a.y - r.cueEnd.y) - Math.hypot(b.x - r.cueEnd.x, b.y - r.cueEnd.y))[0];
    if (nextEnd) {
      score -= Math.abs(Math.hypot(nextEnd.x - r.cueEnd.x, nextEnd.y - r.cueEnd.y) - ideal) * 1.15;
    } else {
      score -= 150;
    }

    score -= Math.hypot(r.cueEnd.x - center.x, r.cueEnd.y - center.y) * 0.12;

    const railDist = Math.min(
      r.cueEnd.x - (TABLE.left + BALL_R),
      TABLE.right - BALL_R - r.cueEnd.x,
      r.cueEnd.y - (TABLE.top + BALL_R),
      TABLE.bottom - BALL_R - r.cueEnd.y,
    );
    if (railDist < 38) score -= (38 - railDist) * 2.2;

    for (const p of POCKETS) {
      const d = Math.hypot(r.cueEnd.x - p.x, r.cueEnd.y - p.y);
      if (d < 64) score -= (64 - d) * 1.6;
    }

    score -= 16 * Math.hypot(sx, sy); // prefer the plainer strike on ties

    if (score > best.score) best = { spinX: sx, spinY: sy, score };
  }
  return best;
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
