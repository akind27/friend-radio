import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, mkdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { chromium } from "playwright";
import { localEntry } from "../experiment.mjs";
let server, base, dir;
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "friend-radio-test-"));
  server = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...process.env,
      PORT: "0",
      RADIO_DATA: dir,
      RADIO_SYNTHETIC_EXPERIMENT: "0",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [message] = await once(server.stdout, "data");
  base = message.toString().trim().split(" ").pop();
});
after(async () => {
  if (server) {
    const end = once(server, "exit");
    server.kill();
    await end;
  }
  if (dir) await rm(dir, { recursive: true });
});
async function visitor() {
  const res = await fetch(base + "/api/station");
  const cookie = res.headers.get("set-cookie").split(";")[0];
  return async (endpoint, payload) => {
    const options = { headers: { cookie, "X-Radio-Request": "1" } };
    if (payload !== undefined) {
      options.method = "POST";
      options.body = Buffer.isBuffer(payload)
        ? payload
        : JSON.stringify(payload);
    }
    return fetch(base + "/api/" + endpoint, options);
  };
}
test("Flagsmith assigns both real entry experiences consistently without a network connection", async () => {
  const ids = Array.from({ length: 40 }, (_, i) => "test-" + i);
  const a = await Promise.all(ids.map(localEntry));
  assert.deepEqual(new Set(a), new Set(["continuous", "choose"]));
  assert.deepEqual(a, await Promise.all(ids.map(localEntry)));
});
test("sharing, concurrent duplicate prevention, audio isolation, private replies and heard state", async () => {
  const [owner, friend, outsider] = await Promise.all([
    visitor(),
    visitor(),
    visitor(),
  ]);
  const invitation = await (await owner("invite", {})).json();
  assert.equal(
    (await friend("join", { code: invitation.code, name: "Jo" })).status,
    200,
  );
  assert.equal(
    (await owner("clips?title=Broken&name=Sam", Buffer.from("bad audio")))
      .status,
    422,
  );
  const audio = await readFile("public/media/mia.mp3");
  const two = await Promise.all([
    owner("clips?title=Good+news&name=Sam", audio),
    owner("clips?title=Another&name=Sam", audio),
  ]);
  assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
  const view = await (await friend("station")).json();
  assert.equal(view.clips.length, 1);
  const clip = view.clips[0];
  assert.equal(clip.name, "Sam");
  assert.equal(
    (await friend("audio/" + clip.id)).headers.get("content-type"),
    "audio/wav",
  );
  assert.equal((await outsider("audio/" + clip.id)).status, 404);
  assert.equal(
    (await friend("reply", { clip: clip.id, body: "Congratulations!" })).status,
    201,
  );
  assert.equal(
    (await (await owner("station")).json()).replies[0].body,
    "Congratulations!",
  );
  assert.equal((await (await friend("station")).json()).replies.length, 0);
  assert.equal(
    (await outsider("reply", { clip: clip.id, body: "hi" })).status,
    400,
  );
  assert.equal((await friend("heard", { clip: clip.id })).status, 200);
  assert.equal((await (await friend("station")).json()).clips[0].heard, true);
});
test(
  "desktop and mobile station, full mix and microphone preview/save",
  { timeout: 90000 },
  async () => {
    const b = await chromium.launch({
      channel: "chrome",
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    });
    try {
      const ctx = await b.newContext({
        viewport: { width: 1340, height: 900 },
        permissions: ["microphone"],
      });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(base);
      await page.locator(".row").nth(2).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await mkdir("test-results", { recursive: true });
      await page.screenshot({
        path: "test-results/station-desktop.jpg",
        quality: 77,
        fullPage: true,
      });
      await page.locator("#master").click();
      if (await page.locator("dialog").isVisible())
        await page.locator("#panel .actions button").first().click();
      await page.waitForFunction(
        () => document.querySelector("#player").currentTime > 0.1,
      );
      await page.locator("#master").click();
      assert.equal(
        await page.locator("#player").evaluate((a) => a.paused),
        true,
      );
      await page.locator("#master").click();
      for (let i = 0; i < 3; i++) {
        await page.waitForFunction(() => {
          const p = document.querySelector("#player");
          return !p.paused && Number.isFinite(p.duration);
        });
        await page
          .locator("#player")
          .evaluate((p) => (p.currentTime = p.duration - 0.12));
        await page.waitForFunction(
          (n) =>
            [...document.querySelectorAll(".tracktext small")].filter((s) =>
              s.textContent.includes("Heard"),
            ).length >= n,
          i + 1,
        );
      }
      await page.locator("#record").click();
      await page.getByLabel("Your name").fill("Tester");
      await page.getByLabel("Clip title").fill("A microphone check");
      await page.getByRole("button", { name: "Start recording" }).click();
      await page.waitForTimeout(900);
      await page.getByRole("button", { name: "Stop recording" }).click();
      await page.locator("#panel audio:not([hidden])").waitFor();
      await page.getByRole("button", { name: "Add to mix" }).click();
      await page
        .locator(".tracktext b", { hasText: "A microphone check" })
        .waitFor();
      await page.reload();
      await page
        .locator(".tracktext b", { hasText: "A microphone check" })
        .waitFor();
      await page.locator(".rowplay").click();
      await page.waitForFunction(
        () => document.querySelector("#player").currentTime > 0.1,
      );
      const mobile = await b.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        deviceScaleFactor: 1,
      });
      const m = await mobile.newPage();
      await m.goto(base);
      await m.locator(".row").nth(2).waitFor();
      await m.evaluate(() => document.fonts.ready);
      assert.equal(
        await m.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await m.screenshot({
        path: "test-results/station-mobile.jpg",
        quality: 76,
        fullPage: true,
      });
      await m.locator("#circle").click();
      await m.getByRole("button", { name: "Get invite link" }).click();
      const link = await m.getByLabel("Circle invite").inputValue();
      assert.match(link, /#join=/);
      const joined = await ctx.newPage();
      await joined.goto(link);
      await joined.getByLabel("Display name").fill("Second listener");
      await joined.getByRole("button", { name: "Join circle" }).click();
      await joined.waitForFunction(
        () => !document.querySelector("dialog").open,
      );
      await m.locator("#close").click();
      await m.locator("#circle").click();
      await m.getByText(/2 members/).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await b.close();
    }
  },
);

test("a cookie ending with a hyphen preserves the same listener", async () => {
  const initial = await fetch(base + "/api/station");
  const raw = initial.headers.get("set-cookie").split(";")[0].slice(6);
  const controlled = raw.slice(0, -1) + "-";
  const hashed = (value) => createHash("sha256").update(value).digest("hex");
  const database = new DatabaseSync(path.join(dir, "radio.sqlite"));
  database
    .prepare("UPDATE visitors SET token=? WHERE token=?")
    .run(hashed(controlled), hashed(raw));
  database.close();
  const res = await fetch(base + "/api/station", {
    headers: { Cookie: "radio=" + controlled + "; ui=regular" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.has("set-cookie"), false);
});
