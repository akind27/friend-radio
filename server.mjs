import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  statSync,
  createReadStream,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { localEntry, connectedExperiment } from "./experiment.mjs";

const root = fileURLToPath(new URL("./", import.meta.url));
const data = process.env.RADIO_DATA || path.join(root, ".local");
mkdirSync(data, { recursive: true, mode: 0o700 });
const synthetic = process.env.RADIO_SYNTHETIC_EXPERIMENT === "1";
const marker = path.join(data, "mode");
const mode = synthetic ? "synthetic" : "private";
if (
  synthetic &&
  (!process.env.RADIO_DATA || path.resolve(data) === path.join(root, ".local"))
) {
  throw new Error(
    "Use a separate new RADIO_DATA directory for synthetic runs.",
  );
}
if (!existsSync(marker)) {
  if (synthetic && existsSync(path.join(data, "radio.sqlite")))
    throw new Error("Synthetic runs require a new database.");
  writeFileSync(marker, mode, { flag: "wx", mode: 0o600 });
}
if (readFileSync(marker, "utf8") !== mode)
  throw new Error("Select a data directory created for this station mode.");
const db = new DatabaseSync(path.join(data, "radio.sqlite"));
db.exec(`
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, invite TEXT UNIQUE NOT NULL);
 CREATE TABLE IF NOT EXISTS visitors(id TEXT PRIMARY KEY, token TEXT UNIQUE, room TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS members(room TEXT, person TEXT, name TEXT NOT NULL, PRIMARY KEY(room,person));
 CREATE TABLE IF NOT EXISTS clips(id TEXT PRIMARY KEY, room TEXT, person TEXT, day TEXT, title TEXT, duration REAL, audio BLOB, created INTEGER, UNIQUE(room,person,day));
 CREATE TABLE IF NOT EXISTS heard(person TEXT, room TEXT, clip TEXT, PRIMARY KEY(person,room,clip));
 CREATE TABLE IF NOT EXISTS replies(id TEXT PRIMARY KEY,room TEXT,sender TEXT,recipient TEXT,clip TEXT,body TEXT,created INTEGER);
`);
const samples = [
  {
    id: "mia",
    name: "Mia",
    title: "I got the call",
    duration: 13.97,
    art: "/media/mia.webp",
  },
  {
    id: "theo",
    name: "Theo",
    title: "A piano on the pavement",
    duration: 11.39,
    art: "/media/theo.webp",
  },
  {
    id: "june",
    name: "June",
    title: "The balcony harvest",
    duration: 11.94,
    art: "/media/june.webp",
  },
].map((c) => ({ ...c, sample: true, audio: "/media/" + c.id + ".mp3" }));
const id = () => randomBytes(18).toString("base64url");
const hash = (s) => createHash("sha256").update(s).digest("hex");
const sql = (q, ...a) => db.prepare(q).get(...a);
const rows = (q, ...a) => db.prepare(q).all(...a);
const run = (q, ...a) => db.prepare(q).run(...a);
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
function transact(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const x = fn();
    db.exec("COMMIT");
    return x;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
const day = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Athens" }).format(
    new Date(),
  );
const connected = synthetic
  ? connectedExperiment({
      environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
      apiUrl: process.env.FLAGSMITH_API_URL,
      eventsUrl: process.env.FLAGSMITH_EVENTS_URL,
    })
  : null;

function session(req, res, create) {
  const token = (req.headers.cookie || "").match(
    /(?:^|; *)radio=([\w-]{24})(?=;|$)/,
  )?.[1];
  const existing =
    token && sql("SELECT id,room FROM visitors WHERE token=?", hash(token));
  if (existing) return existing;
  if (!create) fail(401, "Open the station first.");
  const person = id(),
    secret = id(),
    room = id();
  transact(() => {
    run("INSERT INTO rooms VALUES(?,?)", room, id());
    run("INSERT INTO visitors VALUES(?,?,?)", person, hash(secret), room);
    run("INSERT INTO members VALUES(?,?,?)", room, person, "Listener");
  });
  res.setHeader(
    "Set-Cookie",
    "radio=" + secret + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000",
  );
  return { id: person, room };
}
function clipsFor(u) {
  const clips = rows(
    "SELECT c.id,c.title,c.duration,c.person,c.day,m.name FROM clips c JOIN members m ON m.person=c.person AND m.room=c.room WHERE c.room=? AND c.created>=? ORDER BY c.created DESC LIMIT 100",
    u.room,
    Date.now() - 7 * 86400000,
  );
  const heard = new Set(
    rows("SELECT clip FROM heard WHERE person=? AND room=?", u.id, u.room).map(
      (r) => r.clip,
    ),
  );
  return (
    clips.length
      ? clips.map((c) => ({
          ...c,
          audio: "/api/audio/" + c.id,
          own: c.person === u.id,
        }))
      : samples
  ).map((c) => ({ ...c, heard: heard.has(c.id) }));
}
async function body(req, max) {
  const parts = [];
  let count = 0;
  for await (const part of req) {
    count += part.length;
    if (count > max) fail(413, "This recording or message is too large.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
async function jsonBody(req) {
  try {
    const value = JSON.parse((await body(req, 12000)).toString());
    if (!value || typeof value !== "object" || Array.isArray(value))
      fail(400, "Expected an object.");
    return value;
  } catch (e) {
    if (e.status) throw e;
    fail(400, "Invalid request.");
  }
}
function field(value, limit, label) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit)
    fail(400, "Check the " + label + ".");
  return value.trim();
}
function decodeRecording(input) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", [
      "-v",
      "error",
      "-xerror",
      "-protocol_whitelist",
      "pipe",
      "-i",
      "pipe:0",
      "-vn",
      "-t",
      "32",
      "-ar",
      "16000",
      "-ac",
      "1",
      "-f",
      "s16le",
      "pipe:1",
    ]);
    const out = [];
    let size = 0;
    const timeout = setTimeout(() => p.kill(), 12000);
    p.stdout.on("data", (b) => {
      size += b.length;
      out.push(b);
    });
    p.stderr.resume();
    p.stdin.on("error", () => {});
    p.once("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    p.once("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0 || size < 6400 || size > 31 * 32000)
        return reject(
          Object.assign(
            new Error("Use a playable recording up to 30 seconds."),
            { status: 422 },
          ),
        );
      const pcm = Buffer.concat(out).subarray(0, 30 * 32000);
      const h = Buffer.alloc(44);
      h.write("RIFF");
      h.writeUInt32LE(36 + pcm.length, 4);
      h.write("WAVEfmt ", 8);
      h.writeUInt32LE(16, 16);
      h.writeUInt16LE(1, 20);
      h.writeUInt16LE(1, 22);
      h.writeUInt32LE(16000, 24);
      h.writeUInt32LE(32000, 28);
      h.writeUInt16LE(2, 32);
      h.writeUInt16LE(16, 34);
      h.write("data", 36);
      h.writeUInt32LE(pcm.length, 40);
      resolve({ audio: Buffer.concat([h, pcm]), duration: pcm.length / 32000 });
    });
    p.stdin.end(input);
  });
}
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
};
const server = http.createServer(async (req, res) => {
  const send = (status, obj) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  try {
    const url = new URL(req.url, "http://localhost"),
      p = url.pathname,
      method = req.method;
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || ""))
      fail(403, "Open the local station address.");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (!p.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD") fail(405, "Use GET.");
      const file = path.resolve(
        root,
        "public",
        "." + (p === "/" ? "/index.html" : decodeURIComponent(p)),
      );
      if (
        !file.startsWith(path.join(root, "public") + path.sep) ||
        !mime[path.extname(file)]
      )
        fail(404, "Missing file.");
      let length;
      try {
        length = statSync(file).size;
      } catch {
        fail(404, "Missing file.");
      }
      res.setHeader("Content-Type", mime[path.extname(file)]);
      res.setHeader("Content-Length", length);
      if (method === "HEAD") res.end();
      else
        createReadStream(file)
          .on("error", () => res.destroy())
          .pipe(res);
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    if (method === "POST" && req.headers["x-radio-request"] !== "1")
      fail(403, "Open this action inside Friend Radio.");
    if (method === "GET" && p === "/api/experiment-mode")
      return send(200, { synthetic });
    const u = session(req, res, p === "/api/station" && method === "GET");
    if (method === "GET" && p === "/api/station") {
      const mine = sql(
        "SELECT name FROM members WHERE room=? AND person=?",
        u.room,
        u.id,
      );
      return send(200, {
        name: mine.name,
        day: day(),
        clips: clipsFor(u),
        recorded: !!sql(
          "SELECT 1 AS ok FROM clips WHERE room=? AND person=? AND day=?",
          u.room,
          u.id,
          day(),
        ),
        members: rows(
          "SELECT name FROM members WHERE room=? ORDER BY name",
          u.room,
        ),
        replies: rows(
          "SELECT r.body,c.title,m.name FROM replies r JOIN members m ON m.person=r.sender AND m.room=r.room JOIN clips c ON c.id=r.clip WHERE r.room=? AND r.recipient=? ORDER BY r.created DESC LIMIT 50",
          u.room,
          u.id,
        ),
      });
    }
    if (method === "GET" && p === "/api/entry")
      return send(200, {
        variant: connected
          ? await connected.entry(u.id)
          : await localEntry(u.id),
      });
    if (method === "POST" && p === "/api/invite")
      return send(200, {
        code: sql("SELECT invite FROM rooms WHERE id=?", u.room).invite,
      });
    if (method === "POST" && p === "/api/join") {
      const { code, name } = await jsonBody(req);
      const room = sql(
        "SELECT id FROM rooms WHERE invite=?",
        field(code, 40, "invite"),
      );
      if (!room) fail(404, "This invite does not match a circle on this host.");
      const label = field(name, 32, "display name");
      transact(() => {
        run(
          "INSERT INTO members VALUES(?,?,?) ON CONFLICT(room,person) DO UPDATE SET name=excluded.name",
          room.id,
          u.id,
          label,
        );
        run("UPDATE visitors SET room=? WHERE id=?", room.id, u.id);
      });
      return send(200, { ok: true });
    }
    if (method === "POST" && p === "/api/name") {
      const { name } = await jsonBody(req);
      run(
        "UPDATE members SET name=? WHERE room=? AND person=?",
        field(name, 32, "display name"),
        u.room,
        u.id,
      );
      return send(200, { ok: true });
    }
    if (method === "POST" && p === "/api/clips") {
      if (synthetic) fail(403, "Synthetic mode uses sample audio only.");
      const title = field(url.searchParams.get("title"), 70, "clip title"),
        name = field(url.searchParams.get("name"), 32, "display name");
      const { audio, duration } = await decodeRecording(
        await body(req, 3 * 1024 * 1024),
      );
      const today = day();
      transact(() => {
        if (
          sql(
            "SELECT 1 AS ok FROM clips WHERE room=? AND person=? AND day=?",
            u.room,
            u.id,
            today,
          )
        )
          fail(409, "Your clip is already in today’s mix.");
        run(
          "INSERT INTO clips VALUES(?,?,?,?,?,?,?,?)",
          id(),
          u.room,
          u.id,
          today,
          title,
          duration,
          audio,
          Date.now(),
        );
        run(
          "UPDATE members SET name=? WHERE room=? AND person=?",
          name,
          u.room,
          u.id,
        );
      });
      return send(201, { ok: true });
    }
    if (method === "GET" && p.startsWith("/api/audio/")) {
      const c = sql(
        "SELECT audio FROM clips WHERE id=? AND room=?",
        p.slice(11),
        u.room,
      );
      if (!c) fail(404, "Clip unavailable.");
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": c.audio.length,
      });
      return res.end(Buffer.from(c.audio));
    }
    if (method === "POST" && p === "/api/heard") {
      const { clip } = await jsonBody(req);
      if (!clipsFor(u).some((c) => c.id === clip))
        fail(404, "Clip unavailable.");
      run("INSERT OR IGNORE INTO heard VALUES(?,?,?)", u.id, u.room, clip);
      return send(200, { ok: true });
    }
    if (method === "POST" && p === "/api/finished") {
      if (connected && clipsFor(u).every((c) => c.heard)) {
        connected.finished(u.id);
        await connected.flush();
      }
      return send(200, { ok: true });
    }
    if (method === "POST" && p === "/api/reply") {
      const { clip, body: text } = await jsonBody(req);
      const c = sql(
        "SELECT person FROM clips WHERE id=? AND room=?",
        field(clip, 40, "clip"),
        u.room,
      );
      if (!c || c.person === u.id)
        fail(400, "Choose a clip from another circle member.");
      run(
        "INSERT INTO replies VALUES(?,?,?,?,?,?,?)",
        id(),
        u.room,
        u.id,
        c.person,
        clip,
        field(text, 400, "reply"),
        Date.now(),
      );
      return send(201, { ok: true });
    }
    fail(404, "Unknown station action.");
  } catch (e) {
    if (!e.status) console.error(e);
    if (!res.headersSent)
      send(e.status || 500, {
        error: e.status
          ? e.message
          : "The station could not complete that action.",
      });
    else res.destroy();
  }
});
server.listen(Number(process.env.PORT || 4187), "127.0.0.1", () =>
  console.log(
    "Friend Radio listening at http://127.0.0.1:" + server.address().port,
  ),
);
