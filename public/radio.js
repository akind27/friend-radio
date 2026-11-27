const $ = (id) => document.getElementById(id);
const player = $("player"),
  dialog = $("dialog"),
  panel = $("panel");
let station,
  variant = "continuous",
  current = null,
  queue = [],
  messageTimer,
  recorder,
  stream,
  ticker,
  draftUrl,
  dialogVersion = 0;
const format = (n) =>
  Math.floor(n / 60) + ":" + String(Math.floor(n % 60)).padStart(2, "0");
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
function notice(text) {
  $("notice").textContent = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => ($("notice").textContent = ""), 5200);
}
async function api(path, data, raw = false) {
  const opts =
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "X-Radio-Request": "1",
            ...(!raw ? { "Content-Type": "application/json" } : {}),
          },
          body: raw ? data : JSON.stringify(data),
        };
  const res = await fetch("/api/" + path, opts);
  const out = await res.json();
  if (!res.ok) throw Error(out.error || "Station request failed.");
  return out;
}
function button(text, fn, cls = "minor") {
  const b = el("button", text, cls);
  b.type = "button";
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      panelError(e.message);
    } finally {
      b.disabled = false;
    }
  };
  return b;
}
function panelError(msg) {
  const area = panel.querySelector(".error");
  if (area) area.textContent = msg;
  else notice(msg);
}
function openPanel(title) {
  if (dialog.open) cleanup();
  dialogVersion++;
  panel.replaceChildren(el("h2", title));
  const error = el("p", "", "error");
  error.setAttribute("role", "alert");
  panel.append(error);
  if (!dialog.open) dialog.showModal();
}
function cleanup() {
  if (recorder?.state === "recording") {
    recorder.onstop = null;
    recorder.stop();
  }
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  recorder = null;
  clearInterval(ticker);
  if (draftUrl) URL.revokeObjectURL(draftUrl);
  draftUrl = null;
  panel.querySelector("audio")?.pause();
}
function closePanel() {
  cleanup();
  dialogVersion++;
  dialog.close();
}
$("close").onclick = closePanel;
dialog.addEventListener("cancel", (e) => {
  e.preventDefault();
  closePanel();
});
function input(label, defaultValue, max, tag = "input") {
  const node = el(tag);
  node.id = "form-" + panel.querySelectorAll("input,textarea").length;
  node.maxLength = max;
  node.value = defaultValue;
  const l = el("label", label);
  l.htmlFor = node.id;
  panel.append(l, node);
  return node;
}
function actions(...items) {
  const a = el("div", undefined, "actions");
  a.append(...items);
  panel.append(a);
}
function portrait(c, cls = "portrait") {
  if (!c.art)
    return el("span", c.name.slice(0, 1).toUpperCase(), cls + " initial");
  const i = el("img");
  i.src = c.art;
  i.alt = "";
  i.className = cls;
  return i;
}
function sortedMix() {
  const unheard = station.clips.filter((c) => !c.heard);
  const candidates = unheard.length ? unheard : station.clips;
  let seconds = 0;
  const result = [];
  for (const c of candidates) {
    if (seconds + c.duration > 300 && result.length) break;
    result.push(c);
    seconds += c.duration;
  }
  return result;
}
function renderPlayback() {
  const active = !!current && !player.paused;
  document.body.classList.toggle("playing", active);
  $("playLabel").textContent = active
    ? "Pause mix"
    : current
      ? "Resume mix"
      : variant === "choose"
        ? "Choose first clip"
        : "Play the mix";
  $("progress").hidden = !current;
  if (current) {
    $("playingName").textContent = current.name + " · " + current.title;
    $("clock").textContent = format(player.currentTime || 0);
  }
  for (const row of $("tracks").children) {
    const matches = row.dataset.id === current?.id;
    row.classList.toggle("active", matches);
    const b = row.querySelector(".rowplay");
    b.setAttribute(
      "aria-label",
      (matches && active ? "Pause " : "Play ") + row.dataset.title,
    );
    b.replaceChildren(
      el(
        "span",
        matches && active ? "Ⅱ" : undefined,
        matches && active ? "" : "tiny-play",
      ),
    );
  }
}
function render() {
  $("editionDate").textContent = new Date(station.day + "T12:00:00")
    .toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
    })
    .toUpperCase();
  const mix = sortedMix();
  $("mixMeta").textContent =
    mix.length +
    " " +
    (mix.length === 1 ? "clip" : "clips") +
    " / " +
    format(Math.round(mix.reduce((s, c) => s + c.duration, 0)));
  $("faces").replaceChildren(
    ...mix
      .filter((c) => c.art)
      .slice(0, 3)
      .map((c) => portrait(c)),
  );
  $("tracks").replaceChildren();
  $("lineMeta").textContent =
    station.clips.length +
    " " +
    (station.clips.length === 1 ? "CLIP" : "CLIPS") +
    " IN ROTATION";
  for (const [i, c] of station.clips.entries()) {
    const row = el("div", undefined, "row");
    row.dataset.id = c.id;
    row.dataset.title = c.title;
    const name = el("div", undefined, "tracktext");
    name.append(
      el("b", c.title),
      el("small", c.name + (c.heard ? " · Heard" : "")),
    );
    const play = el("button", undefined, "rowplay");
    play.onclick = () =>
      guard(async () => {
        if (current?.id === c.id) return toggle();
        await startAt(c);
      });
    row.append(
      el("span", String(i + 1).padStart(2, "0"), "trackno"),
      portrait(c),
      name,
    );
    if (!c.sample && !c.own) {
      const reply = el("button", "Reply", "replybtn");
      reply.onclick = () => replyTo(c);
      row.append(reply);
    }
    row.append(el("span", format(Math.round(c.duration)), "duration"), play);
    $("tracks").append(row);
  }
  $("sample").hidden = !station.clips.some((c) => c.sample);
  $("master").disabled = !mix.length;
  $("skip").disabled = !current || !queue.length;
  renderPlayback();
}
async function refresh() {
  station = await api("station");
  render();
}
async function guard(fn) {
  try {
    await fn();
  } catch (e) {
    notice(e.message);
  }
}
async function play(c) {
  current = c;
  player.src = c.audio;
  render();
  try {
    await player.play();
  } catch (e) {
    renderPlayback();
    throw Error("Playback could not start. Press play to retry.");
  }
}
async function startAt(c) {
  const pool = sortedMix().filter((v) => v.id !== c.id);
  queue = [];
  let t = c.duration;
  for (const v of pool) {
    if (t + v.duration > 300) break;
    queue.push(v);
    t += v.duration;
  }
  await play(c);
}
async function toggle() {
  if (!player.paused) {
    player.pause();
    return;
  }
  await player.play();
}
function chooser() {
  openPanel("Start with a voice");
  for (const c of sortedMix())
    actions(
      button(c.name + " — " + c.title, async () => {
        closePanel();
        await startAt(c);
      }),
    );
}
$("master").onclick = () =>
  guard(async () => {
    if (current) return toggle();
    if (variant === "choose") return chooser();
    await startAt(sortedMix()[0]);
  });
$("skip").onclick = () =>
  guard(async () => {
    if (queue.length) await play(queue.shift());
  });
player.onplay = player.onpause = renderPlayback;
player.ontimeupdate = () => {
  if (!current) return;
  $("clock").textContent = format(player.currentTime || 0);
  $("seek").value =
    Math.round(
      (1000 * player.currentTime) / (player.duration || current.duration),
    ) || 0;
};
$("seek").oninput = () => {
  if (Number.isFinite(player.duration))
    player.currentTime = (player.duration * Number($("seek").value)) / 1000;
};
player.onended = () =>
  guard(async () => {
    const ended = current;
    if (!ended) return;
    await api("heard", { clip: ended.id });
    const item = station.clips.find((c) => c.id === ended.id);
    if (item) item.heard = true;
    if (current !== ended) return;
    if (queue.length) {
      await play(queue.shift());
      return;
    }
    current = null;
    render();
    if (station.clips.every((c) => c.heard)) await api("finished", {});
    notice("You’re all caught up with this mix.");
  });
player.onerror = () => {
  if (current)
    notice("This clip could not be loaded. Reopen the station to try again.");
};
function replyTo(c) {
  openPanel("Reply to " + c.name);
  panel.append(
    el("p", "Only " + c.name + " can read your reply to “" + c.title + "”."),
  );
  const text = input("Your reply", "", 400, "textarea");
  actions(
    button(
      "Send reply",
      async () => {
        await api("reply", { clip: c.id, body: text.value });
        closePanel();
        notice("Private reply sent.");
      },
      "primary",
    ),
  );
}
async function circle() {
  await refresh();
  openPanel("My circle");
  panel.append(
    el(
      "p",
      station.members.length +
        " " +
        (station.members.length === 1 ? "member" : "members") +
        " · " +
        station.members.map((m) => m.name).join(", "),
    ),
  );
  const name = input("Your display name", station.name, 32);
  actions(
    button("Save name", async () => {
      await api("name", { name: name.value });
      await refresh();
      closePanel();
      notice("Display name saved.");
    }),
    button("Get invite link", async () => {
      const { code } = await api("invite", {});
      const dest = new URL("/", location.origin);
      dest.hash = "join=" + code;
      let link = panel.querySelector("[data-invite]");
      if (!link) {
        panel.append(
          el(
            "p",
            "Anyone with the link can join. This local preview works in another browser on this Mac.",
          ),
        );
        link = input("Circle invite", "", 256);
        link.dataset.invite = "1";
        link.readOnly = true;
      }
      link.value = dest.href;
      link.select();
      try {
        await navigator.clipboard.writeText(dest.href);
        notice("Invite link copied.");
      } catch {
        notice("Select and copy the invite link.");
      }
    }),
  );
  panel.append(el("h3", "Private replies"));
  if (!station.replies.length)
    panel.append(el("p", "Replies to your clips will appear here."));
  for (const r of station.replies) {
    const p = el("p", undefined, "inbox");
    p.append(
      el("b", r.name + " · " + r.title),
      el("br"),
      document.createTextNode(r.body),
    );
    panel.append(p);
  }
}
$("circle").onclick = () => guard(circle);
function invite(code) {
  openPanel("Join this circle");
  panel.append(el("p", "Your name will appear beside your clips."));
  const name = input(
    "Display name",
    station.name === "Listener" ? "" : station.name,
    32,
  );
  actions(
    button(
      "Join circle",
      async () => {
        await api("join", { code, name: name.value });
        history.replaceState(null, "", location.pathname);
        player.pause();
        current = null;
        queue = [];
        await refresh();
        closePanel();
        notice("You joined the circle.");
      },
      "primary",
    ),
  );
}
function recordPanel() {
  player.pause();
  openPanel("Record a clip");
  if (station.recorded) {
    panel.append(
      el(
        "p",
        "Your clip is in today’s mix. Come back tomorrow for the next edition.",
      ),
    );
    return;
  }
  panel.append(
    el(
      "p",
      "One update, up to 30 seconds. Listen back before adding it to your circle.",
    ),
  );
  const name = input(
      "Your name",
      station.name === "Listener" ? "" : station.name,
      32,
    ),
    title = input("Clip title", "", 70);
  const live = el("p", "Microphone is off.", "live");
  live.setAttribute("role", "status");
  panel.append(live);
  let draft;
  const version = dialogVersion;
  const start = button(
    "Start recording",
    async () => {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw Error(
          "This browser needs microphone recording support on localhost or HTTPS.",
        );
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!dialog.open || dialogVersion !== version) {
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = mic;
      try {
        recorder = new MediaRecorder(mic);
      } catch (e) {
        mic.getTracks().forEach((t) => t.stop());
        throw e;
      }
      const chunks = [];
      const active = recorder;
      active.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      active.onstop = () => {
        clearInterval(ticker);
        mic.getTracks().forEach((t) => t.stop());
        if (!dialog.open || dialogVersion !== version) return;
        draft = new Blob(chunks, { type: active.mimeType });
        if (draftUrl) URL.revokeObjectURL(draftUrl);
        draftUrl = URL.createObjectURL(draft);
        preview.src = draftUrl;
        preview.hidden = false;
        live.textContent = "Recording ready for review.";
        start.hidden = false;
        start.textContent = "Record again";
        stop.hidden = true;
        save.hidden = false;
      };
      preview.pause();
      preview.hidden = true;
      save.hidden = true;
      active.start();
      start.hidden = true;
      stop.hidden = false;
      live.textContent = "Recording · 0:00";
      const begin = performance.now();
      ticker = setInterval(() => {
        const s = Math.floor((performance.now() - begin) / 1000);
        live.textContent = "Recording · " + format(Math.min(30, s));
        if (s >= 30 && active.state === "recording") active.stop();
      }, 150);
    },
    "primary",
  );
  const stop = button(
    "Stop recording",
    () => {
      if (recorder?.state === "recording") recorder.stop();
    },
    "primary",
  );
  stop.hidden = true;
  const preview = el("audio");
  preview.controls = true;
  preview.hidden = true;
  panel.append(preview);
  const save = button(
    "Add to mix",
    async () => {
      if (!name.value.trim() || !title.value.trim())
        throw Error("Add your name and a clip title first.");
      await api(
        "clips?" +
          new URLSearchParams({ title: title.value, name: name.value }),
        draft,
        true,
      );
      current = null;
      queue = [];
      await refresh();
      closePanel();
      notice("Your clip is on the air.");
    },
    "primary",
  );
  save.hidden = true;
  actions(start, stop, save);
}
$("record").onclick = () =>
  guard(async () => {
    await refresh();
    recordPanel();
  });
async function init() {
  await refresh();
  variant = (await api("entry")).variant;
  renderPlayback();
  const join = new URLSearchParams(location.hash.slice(1)).get("join");
  if (join) invite(join);
}
guard(init);
window.addEventListener("focus", () => {
  if (station && !current && !dialog.open) guard(refresh);
});
