# Pocket ☆ Sparkle Pool

A network multiplayer anime-style 8-ball pool game. Two players per room,
unlimited spectators, and a chatty pink-and-lavender clubhouse vibe.

## Run it

```sh
bun install   # no dependencies — Bun does everything
bun run dev   # http://localhost:3000
```

Share the page + your 4-letter room code with a friend. They join as Player 2;
everyone else who opens the room spectates live.

## How it plays

- **Aim** with the mouse/finger; **hold** to charge power and release to shoot
  (or use the power slider + **Shoot!** button). While charging, dragging
  sideways rotates the aim in proportion to pixels moved — hold `Shift` for
  extra-fine control, or trim with the mouse wheel / `←` `→` (and hold the
  little ◀ ▶ buttons). `↑` `↓` adjusts power, holding `Space` charges a shot.
  The cue, guide and ghost ball are drawn from the server's exact ball
  positions while aiming, so what you see is where the shot goes.
- The little **spin dial** (bottom bar, double-click to reset) sets english
  on the cue ball: follow (top), draw (back-spin) and side spin all behave
  properly after contact and off the cushions. The table fills the whole
  screen; players, chat and announcements are just small floating pills.
- A dashed guide shows the predicted path, ghost-ball contact point, object
  ball direction (yellow) and cue-ball deflection (pink). Dashed rings mark
  the balls you may legally hit first.
- Simplified 8-ball rules: open table until a ball drops, groups assign then,
  pocket-and-continue, fouls for no contact / wrong group / no rail / scratch.
  A scratch gives **ball in hand** (click to place the cue ball). Pocketing
  the 8 early loses; the 8 on the break is re-spotted. **Rematch** re-racks
  with the break alternating.

## The physics

`game/physics.js` is the single source of truth — the same module runs on the
server and in the browser:

- Fixed-substep simulation (~480 Hz inside each 60 Hz tick) so a full-power
  break can't tunnel through balls or pockets.
- Equal-mass ball collisions with restitution (0.96) and a touch of tangential
  friction; cushion bounces at 0.78 restitution with cloth grab.
- Rolling resistance + light drag bring balls to a genuine stop — tuned so
  balls keep travelling for several seconds after contact (a medium shot
  rolls ~3–4 s); pockets capture by distance to six pocket centres.
- Cue-ball spin: follow pushes through contact, draw pulls back, side spin
  kicks off cushions and deflects after contact.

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
