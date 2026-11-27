// Run only against a separate synthetic station, with a fresh Flagsmith experiment.
import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";
const origin = process.env.RADIO_TEST_URL ?? "http://127.0.0.1:4188";
const target = new URL(origin);
if (target.hostname !== "127.0.0.1" || target.port === "4187")
  throw Error("Choose the separate loopback test station.");
const check = await fetch(new URL("/api/experiment-mode", target));
if (!check.ok || !(await check.json()).synthetic)
  throw Error("An explicitly synthetic station is required.");
// Ten copies of a 16-listener block. Both budgets are fixed before fetching flags.
const plans = Array.from({ length: 160 }, (_, i) => ({
  index: i,
  taps: i % 4 === 0 ? 1 : 2,
  clips: Math.floor(i / 4) % 4 === 0 ? 1 : 3,
}));
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--autoplay-policy=no-user-gesture-required"],
});
const results = Array(plans.length);
let next = 0;
async function visit(profile) {
  const ctx = await browser.newContext();
  try {
    const p = await ctx.newPage();
    await p.addInitScript(() => {
      document.addEventListener(
        "loadedmetadata",
        (e) => {
          if (e.target.id === "player") e.target.playbackRate = 12;
        },
        true,
      );
    });
    const flag = p.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/entry",
    );
    await p.goto(origin);
    const variant = (await (await flag).json()).variant;
    if (!["continuous", "choose"].includes(variant))
      throw Error("Unexpected flag value.");
    await p
      .getByRole("button", {
        name: variant === "choose" ? "Choose first clip" : "Play the mix",
        exact: true,
      })
      .waitFor();
    const completed = p
      .waitForResponse((r) => r.url().endsWith("/api/finished"), {
        timeout: 20000,
      })
      .then(
        (r) => r.ok(),
        () => false,
      );
    const firstHeard = p
      .waitForResponse((r) => r.url().endsWith("/api/heard"), {
        timeout: 20000,
      })
      .then(
        (r) => r.ok(),
        () => false,
      );
    await p.locator("#master").click();
    let allowed = profile.taps - 1;
    if (await p.locator("dialog[open]").count()) {
      if (!allowed) return { ...profile, variant, completed: false };
      await p.locator("#panel .actions button").first().click();
      allowed--;
    }
    if (profile.clips === 1) {
      if (!(await firstHeard)) throw Error("No clip ending recorded.");
      return { ...profile, variant, completed: false };
    }
    if (!(await completed))
      throw Error("Mix failed to finish within the browser timeout.");
    return { ...profile, variant, completed: true };
  } finally {
    await ctx.close();
  }
}
try {
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < plans.length) {
        const i = next++;
        results[i] = await visit(plans[i]);
        if ((i + 1) % 20 === 0) console.log("Processed listener", i + 1);
      }
    }),
  );
} finally {
  await browser.close();
}
const tally = {};
for (const r of results) {
  const t = (tally[r.variant] ??= { listeners: 0, finished: 0 });
  t.listeners++;
  if (r.completed) t.finished++;
}
await writeFile(
  process.env.RADIO_REPORT || "synthetic-run.json",
  JSON.stringify(
    {
      traffic: "synthetic",
      profiles: results.length,
      tally,
      observations: results,
    },
    null,
    2,
  ) + "\n",
);
console.log(tally);
