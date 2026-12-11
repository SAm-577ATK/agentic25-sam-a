import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { fileURLToPath } from "node:url";

const PORT = 3461;
const URL_WS = `ws://127.0.0.1:${PORT}/ws`;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let serverProc;

beforeAll(async () => {
  serverProc = Bun.spawn(["bun", "server.js"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdout: "ignore",
    stderr: "ignore",
  });
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/rooms`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(150);
  }
  throw new Error("test server did not start");
});

afterAll(() => {
  try { serverProc?.kill(); } catch { /* already gone */ }
});

function connectClient() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL_WS);
    const c = { ws, states: [], chats: [], notices: [], emotes: [], welcome: null, aim: null };
    ws.onopen = () => resolve(c);
    ws.onerror = reject;
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === "state") c.states.push(m.state);
      else if (m.type === "chat") c.chats.push(m);
      else if (m.type === "notice") c.notices.push(m.text);
      else if (m.type === "welcome") c.welcome = m;
      else if (m.type === "aim") c.aim = m;
      else if (m.type === "emote") c.emotes.push(m);
    };
  });
}

const send = (c, obj) => c.ws.send(JSON.stringify(obj));
const lastState = (c) => c.states[c.states.length - 1];

async function waitFor(c, pred, label, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const s = lastState(c);
    if (s && pred(s)) return s;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("multiplayer server", () => {
  test("rooms, seating, spectating, validated shots and restart", async () => {
    const host = await connectClient();
    send(host, { type: "create", name: "Mika", style: "galaxy" });
    await sleep(300);
    expect(host.welcome?.role).toBe("player");
    expect(host.welcome?.slot).toBe(0);
    const code = host.welcome.code;
    expect(code).toMatch(/^[A-Z0-9]{4}$/);

    // The room shows up in the lobby list.
    const list = await (await fetch(`http://127.0.0.1:${PORT}/api/rooms`)).json();
    expect(list.rooms.some((r) => r.code === code && r.openSeats)).toBe(true);

    const guest = await connectClient();
    send(guest, { type: "join", code, name: "Ren", mode: "player" });
    await sleep(300);
    expect(guest.welcome?.slot).toBe(1);

    const spec = await connectClient();
    send(spec, { type: "join", code, name: "Sora", mode: "spectate" });
    await sleep(300);
    expect(spec.welcome?.role).toBe("spectator");

    const s0 = await waitFor(host, (s) => s.phase === "aiming", "game start");
    expect(s0.style).toBe("galaxy"); // room style chosen at creation
    expect(s0.scores).toEqual([0, 0]);
    expect(s0.balls.find((b) => b.id === 7)?.particle?.symbol).toBe("e⁻");
    expect(s0.players.map((p) => p?.name)).toEqual(["Mika", "Ren"]);
    expect(s0.spectators).toContain("Sora");

    // Spectators see live aim broadcasts.
    send(host, { type: "aim", angle: 0.02, power: 0.5 });
    await sleep(250);
    expect(spec.aim?.slot).toBe(0);

    // Spectator and wrong-player shots are rejected.
    send(spec, { type: "shoot", angle: 0, power: 0.9 });
    send(guest, { type: "shoot", angle: 0, power: 0.9 });
    await sleep(300);
    expect(spec.notices.join(" ")).toMatch(/spectator/i);
    expect(guest.notices.join(" ")).toMatch(/not your turn/i);

    // A bogus room code is rejected politely.
    const stray = await connectClient();
    send(stray, { type: "join", code: "ZZZZ", name: "Nope", mode: "player" });
    await sleep(250);
    expect(stray.notices.join(" ")).toMatch(/no room/i);
    stray.ws.close();

    // The break resolves to a fresh aiming state with one shot played.
    send(host, { type: "shoot", angle: 0, power: 0.8, spinX: 0, spinY: 0 });
    await waitFor(host, (s) => s.phase === "rolling", "rolling");
    const s1 = await waitFor(host, (s) => s.phase === "aiming" || s.phase === "over", "break resolved");
    expect(s1.shotCount).toBe(1);

    // Chat reaches everyone, spectator included.
    send(spec, { type: "chat", text: "gg so far!" });
    await sleep(300);
    expect(host.chats.some((m) => m.text === "gg so far!")).toBe(true);

    // Emotes broadcast to the room; anything off the allowlist is dropped.
    send(spec, { type: "emote", emote: "🔥" });
    send(spec, { type: "emote", emote: "🦄" });
    await sleep(350);
    expect(host.emotes).toHaveLength(1);
    expect(host.emotes[0].emote).toBe("🔥");
    expect(host.emotes[0].name).toBe("Sora");

    // Restart re-racks and alternates the break.
    send(guest, { type: "restart" });
    await sleep(300);
    const s2 = lastState(host);
    expect(s2.shotCount).toBe(0);
    expect(s2.phase).toBe("aiming");
    expect(s2.turnSlot).toBe(1);

    // Players can restyle the room mid-game; spectators and bad ids cannot.
    send(guest, { type: "setStyle", style: "sakura" });
    await sleep(300);
    expect(lastState(host).style).toBe("sakura");
    send(spec, { type: "setStyle", style: "matcha" });
    send(guest, { type: "setStyle", style: "neon" });
    await sleep(300);
    expect(lastState(host).style).toBe("sakura");
    expect(spec.notices.join(" ")).toMatch(/only players/i);

    // A player leaving mid-game forfeits.
    send(guest, { type: "leave" });
    const s3 = await waitFor(host, (s) => s.phase === "over", "forfeit");
    expect(s3.winnerSlot).toBe(0);
    expect(s3.lastResult).toMatch(/forfeit/i);

    for (const c of [host, guest, spec]) { try { c.ws.close(); } catch {} }
  }, 60000);
});
