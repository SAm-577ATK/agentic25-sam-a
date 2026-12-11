# Quark☆Pool — Particle Pocket

A network multiplayer 8-ball pool game where every ball is a Standard
Model particle. Two players per room, unlimited spectators, docked chat
with emotes, and a violet/cyan clubhouse vibe.

## Run it

```sh
bun install   # no dependencies — Bun does everything
bun run dev   # http://localhost:3000
```

Share the page + your 4-letter room code with a friend. They join as Player 2;
everyone else who opens the room spectates live.

## How it plays

- **Aim** with the mouse/finger; **hold** to charge power and release to shoot.
  While charging, dragging
  sideways rotates the aim in proportion to pixels moved. Holding `Shift`
  simply makes every input move the aim less: free-move tracking slows,
  charge-drag sensitivity drops ~7×, the wheel step quarters, and arrow
  keys step by thousandths of a degree. `↑` `↓` adjusts preview power,
  holding `Space` charges a shot. The cue, guide
  and ghost ball are drawn from the server's exact ball positions while
  aiming, so what you see is where the shot goes.
- **You never choose spin.** Once your aim settles, an auto-spin scorer
  tries nine candidate strike points, rolls each one out to a full stop,
  and picks the strike whose cue-ball finishing position is best for the
  next shot (pocket secured, comfortable distance from the next target,
  central, away from rails/pockets). The server recomputes the identical
  choice at shoot time, so the prediction you see is the shot you get. A
  tiny "AUTO" cue-ball icon on the cloth shows the chosen strike point;
  the cue stick shifts sideways for side-spin strikes. Pick the room's
  **table style** with the lobby swatches (Classic Teal, Sakura, Galaxy,
  Matcha, Bubble Soda) when creating a room — seated players can restyle
  anytime with the 🎨 button; styles are cosmetic (cloth/rail/pocket
  colours), physics is identical for fairness. There is no bottom
  control bar: holding loads the shot (cue pulls back, a charge arc fills
  around the cue ball), `↑`/`↓` trims preview power. Chat is docked on
  the right (with an emote row — emotes float over the table by the
  sender's corner).
- Prediction is a **rollout**: the client clones the table, strikes the cue
  ball exactly as the server will, and steps the real physics forward. The
  dashed guide shows the true cue path (cushions included), the ghost-ball
  contact point, the object-ball direction (yellow, length ∝ pace) and the
  cue ball's actual follow-through curve after contact (pink — it bends
  back on a draw shot). Dashed rings mark legally-hit-first balls.
- Simplified 8-ball rules: open table until a ball drops, groups assign then,
  pocket-and-continue, fouls for no contact / wrong group / no rail / scratch.
  A scratch gives **ball in hand** (click to place the cue ball). Pocketing
  the 8 early loses; the 8 on the break is re-spotted. **Rematch** re-racks
  with the break alternating. Pocketing particles scores points (shown as
  ★ in the player chips): quarks/leptons by type, and pair-produced
  π⁺/π⁻ mesons — created by high-energy collisions, worth 5 each — are
  neutral bonus targets that continue your turn.

## The physics

`game/physics.js` is the single source of truth — the same module runs on the
server and in the browser:

- Fixed-substep simulation (~480 Hz inside each 60 Hz tick) so a full-power
  break can't tunnel through balls or pockets.
- Equal-mass ball collisions solved **iteratively** (3 impulse passes per
  substep, restitution only on the first, penetration slop + 80%
  correction, near-inelastic micro-contacts) so dense clusters like a
  breaking rack neither gain nor drain energy depending on pair order —
  verified by a break test asserting bounded speed, rack spread, and no
  residual overlaps. Cushion bounces at 0.78 restitution with cloth grab.
- Rolling resistance + light drag bring balls to a genuine stop — tuned so
  balls keep travelling for several seconds after contact (a medium shot
  rolls ~3–4 s); pockets capture by distance to six pocket centres.
- **Inter-particle forces.** Balls are particles with charges (u,c,t +⅔;
  d,s −⅓; e⁻ μ⁻ τ⁻ −1; antiquarks opposite; neutrinos/photon/Higgs
  neutral — the cyan/magenta/grey-dashed ball rings show charge). Opposite
  charges attract, like charges repel (inverse-square, capped), and
  quarks/antiquarks/mesons feel a short-range strong attraction inside
  4 ball radii. Forces act only while particles are actually moving, so
  resting clusters stay stable. Prediction rollouts include them.
- **Annihilation.** A particle meeting its antiparticle hard enough
  (u+ū, d+d̄ above ~1180 pace; the loosely-bound π⁺π⁻ above ~420) converts
  entirely into energy: both vanish in a flash, count as pocketed for the
  shooter, and earn a +4 bonus. Heavy quarks **decay** on violent hits
  (t→b→s, same group, new symbol/points) with a violet burst. Slow
  neighbouring quarks in mid-roll visibly **bond** (pulsing gold link with
  an orbiting sparkle), and fast particles shed charge-coloured trails.
  Collision sparks, pocket bursts and expanding rings are drawn by a small
  additive canvas particle system fed by server fx events.
- **Pair production.** A collision violent enough (approach pace ≥ ~1020
  units/s) can materialise a π⁺π⁻ pair ejecting sideways from the impact
  (server-side probability rising with energy, capped at one pair per
  shot and four bonus particles alive). Pocket them for bonus points.
- **Spin from strike-point torque + sliding friction.** The cue impulse
  acts at the strike point the auto-spin scorer chose, so torque
  (I = ⅖mR² for a solid sphere) sets the ball's surface spin directly.
  The ball then slides before it grips: kinetic friction decelerates the
  centre while its torque spins the surface toward rolling at 5/2× the
  friction acceleration — the real solid-sphere grip factor. Follow/draw
  after contact is that stored spin converting back to translation, so a
  long draw shot has already gripped to plain rolling by arrival (just
  like a real long draw). Side strike becomes yaw "english" that kicks
  off cushions and throws sideways at contact. A ball is only "stopped"
  when it has neither pace nor stored spin — otherwise friction from the
  remaining spin correctly pulls a drawn cue ball backwards through zero
  velocity instead of freezing it.

Rules decisions live in `game/rules.js` as a pure function of one shot's
events (first contact, pocketed balls, rail-after-contact, scratch), which
keeps them independently testable.

## Netcode (why it feels instant)

- **Server-authoritative**: clients never simulate outcomes — they send an
  angle/power/spin and the server resolves the entire shot. Cheating the
  physics is impossible; the server also validates turn order, placement
  legality and room roles.
- **Turn-based = latency-proof**: you only ever act while every ball is
  still, so aim is never fighting the network. While balls roll, the server
  streams compact 60 Hz snapshots (rounded coordinates) only for rooms that
  are actually moving; aiming traffic is a tiny angle/power message.
- Clients interpolate between the last two snapshots and render the
  opponent's live aim (cue stick + guide), so spectating feels like being
  at the table.
- Zero npm dependencies: Bun serves HTTP + WebSockets from one process.

## Layout

```
server.js          Bun.serve: rooms over WebSocket, statics, /api/rooms
game/physics.js    shared simulation (served to the browser at /physics.js)
game/rules.js      pure 8-ball shot evaluation
public/            lobby + canvas table renderer + anime UI (HTML/CSS/JS)
test/              physics, rules, and a full multiplayer integration test
```

## Tests

```sh
bun test
```

Physics unit tests (collisions, draw/follow spin, rails, pockets, friction),
rules tests (fouls, group assignment, early/legal 8), and an end-to-end test
that boots the server and plays a break with two clients plus a spectator.

Port configuration: `PORT=4000 bun run dev` (default 3000).
