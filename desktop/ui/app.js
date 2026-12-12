// farmclip desktop UI. Talks to the Rust backend through Tauri's invoke(); when that
// isn't present (a plain browser, for design preview) it falls back to in-memory sample data,
// so every screen renders without the engine.

const tauri = window.__TAURI__;
const invoke = tauri?.core?.invoke;

/* ------------------------------------------------------------------ icons */
const ICONS = {
  clip: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  review: '<path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  kept: '<path d="M20 6 9 17l-5-5"/>',
  videos: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m10 9 5 3-5 3z"/>',
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l2-1.6-2-3.4-2.4 1a7 7 0 0 0-1.7-1L14.5 2h-5l-.3 2.9a7 7 0 0 0-1.7 1l-2.4-1-2 3.4L3 11a7 7 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 1.7 1l.3 2.9h5l.3-2.9a7 7 0 0 0 1.7-1l2.4 1 2-3.4-2-1.6a7 7 0 0 0 .1-1Z"/>',
  external: '<path d="M7 17 17 7M8 7h9v9"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
};
const icon = (name, cls = "ico") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

/* ------------------------------------------------------------------ helpers */
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clock = (s) => {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${x(m)}:${x(s % 60)}` : `${m}:${x(s % 60)}`;
};
const money = (u) => (!u ? "$0" : u < 0.01 ? `$${u.toFixed(4)}` : `$${u.toFixed(2)}`);
const planUsage = (plan) => {
  const used = plan.videosUsed ?? 0;
  return plan.videosPerMonth == null
    ? `${used} videos this month · Unlimited`
    : `${used} of ${plan.videosPerMonth} videos this month`;
};
const ACTIVE = new Set(["fetching", "transcribing", "picking", "rendering"]);
const STATUS_LABEL = { queued: "Queued", fetching: "Fetching", transcribing: "Captions", picking: "Finding clips", rendering: "Rendering", done: "Done", error: "Failed" };

// A clip's score as the UI shows it: the 0-100 virality total with its breakdown on hover, or the
// legacy 1-10 score when an older clip has no breakdown.
function scoreBadge(clip, cls = "score") {
  const v = clip.virality;
  if (v) {
    const tip = `Hook ${v.hook}/25 · Flow ${v.flow}/25 · Value ${v.value}/25 · Trend ${v.trend}/25`;
    return `<span class="${cls}" title="${esc(tip)}">${v.total}<span class="score-max">/100</span></span>`;
  }
  return `<span class="${cls}">${clip.score}<span class="score-max">/10</span></span>`;
}
function scoreNum(clip) {
  return clip.virality ? clip.virality.total : clip.score;
}
// A ready-to-post caption: the description plus hashtags.
function captionText(clip) {
  const tags = (clip.hashtags || []).map((h) => "#" + h).join(" ");
  return [clip.description || clip.title, tags].filter(Boolean).join("\n\n");
}
async function copyCaption(clip) {
  try { await navigator.clipboard.writeText(captionText(clip)); toast("Caption copied."); }
  catch { toast("Couldn't copy to clipboard."); }
}

// Caption styles offered in Settings. Ids must match src/caption-templates.ts in the engine.
const CAPTION_TEMPLATES = [
  { id: "classic", name: "Classic" },
  { id: "lime", name: "Lime pop" },
  { id: "mint", name: "Mint" },
  { id: "sky", name: "Sky" },
  { id: "pink", name: "Hot pink" },
  { id: "impact", name: "Impact" },
  { id: "impact-lime", name: "Impact lime" },
  { id: "box", name: "Dark box" },
  { id: "clean", name: "Clean" },
  { id: "elegant", name: "Elegant" },
  { id: "center", name: "Centre stage" },
  { id: "plain", name: "No highlight" },
];

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3000);
}

function confirmModal(title, msg, okLabel = "Confirm") {
  const backdrop = $("#confirm-modal");
  if (!backdrop) return Promise.resolve(window.confirm(msg));
  $("#confirm-title").textContent = title;
  $("#confirm-msg").textContent = msg;
  const okBtn = $("#confirm-ok");
  const cancelBtn = $("#confirm-cancel");
  okBtn.textContent = okLabel;
  backdrop.hidden = false;
  return new Promise((resolve) => {
    const close = (result) => {
      backdrop.hidden = true;
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      backdrop.onclick = null;
      document.removeEventListener("keydown", onKey);
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === "Escape") close(false);
    };
    okBtn.onclick = () => close(true);
    cancelBtn.onclick = () => close(false);
    backdrop.onclick = (e) => { if (e.target === backdrop) close(false); };
    document.addEventListener("keydown", onKey);
  });
}

async function openExternal(url) {
  if (invoke) return invoke("open_external", { url });
  window.open(url, "_blank");
}

/* ------------------------------------------------------------------ api with sample fallback */
async function api(cmd, args) {
  if (invoke) {
    try { return await invoke(cmd, args); }
    catch (e) { throw new Error(typeof e === "string" ? e : e?.message || "Backend error"); }
  }
  return SAMPLE_API[cmd]?.(args);
}

// --- sample data (preview only) ---
const SAMPLE = {
  account: { signedIn: true, user: { name: "Meron Tesfaye", email: "meron@tesfaye.studio" }, plan: { name: "Free", videosPerMonth: 10, videosUsed: 2 } },
  settings: { geminiApiKey: "", outputHeight: 1280, clipsPerVideo: 5, minClipSeconds: 20, maxClipSeconds: 75, reframe: "auto", burnCaptions: true, encoder: "auto", outputDir: "C:\\Users\\you\\Videos\\farmclip" },
  health: { ytDlp: "2026.10.26", ffmpeg: "9.0.2", faces: true, gemini: false, model: "gemini-flash-latest", encoder: "libx264" },
  usage: { today: { calls: 2, costUsd: 0.0264 }, last7: { costUsd: 0.18 } },
  jobs: [
    { id: "a1", url: "https://youtu.be/hLcD5wqY56g", title: "How Long is GTA 6?", channel: "IGN", duration: 485, status: "done", message: "5 clips ready",
      clips: [
        { id: "1", title: "The map is genuinely massive", reason: "A bold size claim in the first 2 seconds.", score: 9, start: 42, end: 73, status: "ready", review: "unreviewed", file: null, framing: "track" },
        { id: "2", title: "Why the budget hit $2 billion", reason: "A surprising number with a clear payoff.", score: 8, start: 120, end: 152, status: "ready", review: "kept", file: null, framing: "track" },
        { id: "3", title: "This feature changes everything", reason: "Strong hook, complete thought.", score: 7, start: 210, end: 236, status: "ready", review: "unreviewed", file: null, framing: "fit" },
      ] },
    { id: "b2", url: "https://youtu.be/TcRXjJ4vH1Q", title: "Grand Theft Auto VI is Rockstar's BEST Game", channel: "Game Informer", duration: 429, status: "rendering", message: "Clip 2 of 5: rendering",
      clips: [
        { id: "1", title: "The detail is unreal", reason: "Opens on a vivid example.", score: 8, start: 15, end: 44, status: "ready", review: "unreviewed", file: null, framing: "center" },
        { id: "2", title: "Nobody expected this", reason: "A twist worth clipping.", score: 7, start: 90, end: 118, status: "rendering", review: "unreviewed" },
      ] },
  ],
};
const SAMPLE_API = {
  account_state: () => SAMPLE.account,
  get_settings: () => SAMPLE.settings,
  save_settings: (a) => (Object.assign(SAMPLE.settings, a.settings), SAMPLE.settings),
  health: () => SAMPLE.health,
  usage_summary: () => SAMPLE.usage,
  list_jobs: () => SAMPLE.jobs,
  add_jobs: ({ urls }) => {
    const added = urls.split(/\s+/).filter(Boolean).map((url, i) => ({ id: "n" + Date.now() + i, url, title: url, channel: "", duration: 0, status: "queued", message: "Waiting", clips: [] }));
    SAMPLE.jobs.push(...added); return added;
  },
  delete_job: ({ jobId }) => { SAMPLE.jobs = SAMPLE.jobs.filter((j) => j.id !== jobId); return { ok: true }; },
  retry_job: ({ jobId }) => { const j = SAMPLE.jobs.find((x) => x.id === jobId); if (j) { j.status = "queued"; j.message = "Waiting"; } return { ok: true }; },
  review_clip: ({ jobId, clipId, review }) => {
    const c = SAMPLE.jobs.find((j) => j.id === jobId)?.clips.find((x) => x.id === clipId);
    if (c) c.review = review; return c;
  },
  link_start: () => ({ userCode: "H343-EE4G", verifyUrl: "https://farmclip.app/link?code=H343-EE4G" }),
  link_poll: () => ({ status: "pending" }),
  sign_out: () => { SAMPLE.account = { signedIn: false }; return { ok: true }; },
  sync_videos: () => ({ ok: true, synced: SAMPLE.jobs.filter((j) => j.status === "done").length }),
  notify: () => {},
  pick_output_folder: () => SAMPLE.settings.outputDir,
  open_output_folder: () => {},
};

/* ------------------------------------------------------------------ nav + routing */
const NAV = [
  { id: "clip", label: "Clip", icon: "clip" },
  { id: "review", label: "Review", icon: "review" },
  { id: "kept", label: "Kept", icon: "kept" },
  { id: "videos", label: "Videos", icon: "videos" },
  { group: "Account" },
  { id: "account", label: "Account", icon: "account" },
  { id: "settings", label: "Settings", icon: "settings" },
];

let state = { jobs: [], account: null, route: "clip" };

function counts() {
  const clips = state.jobs.flatMap((j) => j.clips || []);
  return {
    clip: state.jobs.filter((j) => j.status !== "done" && j.status !== "error").length,
    review: clips.filter((c) => c.status === "ready" && c.review === "unreviewed").length,
    kept: clips.filter((c) => c.review === "kept").length,
  };
}

function renderNav() {
  const c = counts();
  $("#nav").innerHTML = NAV.map((item) => {
    if (item.group) return `<div class="nav-group">${item.group}</div>`;
    const badge = c[item.id] ? `<span class="count num">${c[item.id]}</span>` : "";
    return `<a href="#${item.id}" data-route="${item.id}" class="${state.route === item.id ? "active" : ""}">${icon(item.icon)}<span>${item.label}</span>${badge}</a>`;
  }).join("");
  const a = state.account;
  const initial = (a?.user?.name || "?").trim().charAt(0).toUpperCase();
  $("#me").innerHTML = a?.signedIn
    ? `<span class="avatar">${esc(initial)}</span><span class="who"><b>${esc(a.user.name)}</b><small>${esc(a.plan?.name || "Free")} plan</small></span>`
    : `<span class="who"><small>Not signed in</small></span>`;
  $("#crumb-page").textContent = NAV.find((n) => n.id === state.route)?.label || "";
  const u = state._usage;
  $("#topstat").innerHTML = a?.plan ? esc(planUsage(a.plan)) : "";
}

const SCREENS = {};
async function navigate(route) {
  if (!NAV.some((n) => n.id === route)) route = "clip";
  state.route = route;
  state._onJobsUpdate = null;
  renderNav();
  const screen = $("#screen");
  screen.innerHTML = `<div class="empty">Loading…</div>`;
  try { await SCREENS[route](screen); }
  catch (e) { screen.innerHTML = `<div class="empty">${esc(e.message || "Something went wrong.")}</div>`; }
}

/* ------------------------------------------------------------------ shared bits */
const pageHead = (title, desc, actions = "") =>
  `<div class="page-head"><div><h1>${esc(title)}</h1>${desc ? `<p>${desc}</p>` : ""}</div>${actions ? `<div class="actions">${actions}</div>` : ""}</div>`;

const marks = (clips) => {
  const m = clips.map((c) => (c.review === "kept" ? "kept" : c.review === "rejected" ? "rejected" : c.status === "ready" ? "waiting" : "waiting"));
  return `<span class="marks">${m.map((k) => `<span class="mark ${k}"></span>`).join("")}</span>`;
};

function jobRow(j) {
  const cls = ACTIVE.has(j.status) ? "active" : j.status;
  const ready = (j.clips || []).filter((c) => c.status === "ready").length;
  const sub = [j.channel, j.duration ? clock(j.duration) : "", j.message].filter(Boolean).join(" · ");
  return `<div class="job" data-job="${j.id}">
    <div class="job-top">
      <span class="status ${cls}">${esc(STATUS_LABEL[j.status] || j.status)}</span>
      <div class="job-title"><b>${esc(j.title || j.url)}</b><div class="job-sub">${esc(sub)}${j.clips?.length ? " · " + ready + "/" + j.clips.length + " clips" : ""}</div></div>
      <div class="job-actions">
        ${j.status === "done" || j.status === "error" ? `<button class="linkbtn" data-act="retry">Redo</button>` : ""}
        <button class="linkbtn" data-act="delete">Remove</button>
      </div>
    </div>
    ${j.error ? `<div class="job-sub" style="color:var(--danger);margin-top:8px">${esc(j.error)}</div>` : ""}
  </div>`;
}

/* ------------------------------------------------------------------ Clip screen */
SCREENS.clip = async (root) => {
  state.jobs = (await api("list_jobs")) || [];
  const signedIn = state.account?.signedIn;
  root.innerHTML = `
    ${pageHead("Clip", "Paste YouTube links. farmclip finds the best moments and renders vertical clips on this computer.")}
    ${!signedIn ? `<div class="banner">${icon("account", "ico")}<p>Sign in to activate farmclip on this computer.</p><a class="btn btn-ghost" href="#account">Sign in</a></div>` : ""}
    <div class="panel">
      <form id="add">
        <textarea class="input" id="urls" rows="3" spellcheck="false" placeholder="Paste YouTube links — one per line, as many as you like"></textarea>
        <input class="input" id="prompt" style="margin-top:12px" spellcheck="false" placeholder="Optional: what to look for — e.g. funny moments, clips about pricing" />
        <div style="display:flex;align-items:center;gap:12px;margin-top:12px">
          <span class="help" id="add-note"></span>
          <span style="flex:1"></span>
          <button class="btn btn-primary" type="submit">Add to queue</button>
        </div>
      </form>
    </div>
    <div class="panel">
      <div class="panel-head"><h2>Queue</h2><span class="aside" id="q-count"></span></div>
      <div id="queue"></div>
    </div>`;

  const health = await api("health").catch(() => null);
  const s = state._settings || (state._settings = await api("get_settings").catch(() => ({})));
  if (health) {
    const aiNote = health.cloudAi ? " · Cloud AI" : health.gemini ? "" : " · sign in or add your Gemini key in Settings";
    $("#add-note").textContent = `${s.clipsPerVideo ?? 5} clips per video · ${s.minClipSeconds ?? 20}–${s.maxClipSeconds ?? 75}s · ${s.aspect || "9:16"} · ${(s.outputHeight ?? 1280) === 1920 ? "1080p" : "720p"}${aiNote}`;
  }

  const paint = () => {
    const queueEl = $("#queue");
    if (!queueEl) return;
    const active = state.jobs.filter((j) => j.status !== "done" || (j.clips || []).some((c) => c.status === "ready" && c.review === "unreviewed"));
    queueEl.innerHTML = active.length ? active.map(jobRow).join("") : `<div class="empty">Nothing in the queue. Paste links above to start.</div>`;
    $("#q-count").textContent = `${state.jobs.length} video${state.jobs.length === 1 ? "" : "s"}`;
    renderNav();
  };
  state._onJobsUpdate = paint;
  paint();

  $("#add").addEventListener("submit", async (e) => {
    e.preventDefault();
    const ta = $("#urls");
    const promptEl = $("#prompt");
    if (!ta.value.trim()) return;
    try { await api("add_jobs", { urls: ta.value, prompt: promptEl?.value || "" }); ta.value = ""; if (promptEl) promptEl.value = ""; state.jobs = await api("list_jobs"); paint(); toast("Added to the queue."); }
    catch (err) { toast(err.message); }
  });
  $("#queue").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const jobId = btn.closest("[data-job]").dataset.job;
    try {
      if (btn.dataset.act === "delete") {
        if (!(await confirmModal("Remove video", "Remove this video and its clips? Kept clips already saved stay.", "Remove"))) return;
        await api("delete_job", { jobId });
      } else {
        await api("retry_job", { jobId });
      }
      state.jobs = await api("list_jobs"); paint();
    } catch (err) { toast(err.message); }
  });
};

/* ------------------------------------------------------------------ Review screen (keyboard-first) */
SCREENS.review = async (root) => {
  state.jobs = (await api("list_jobs")) || [];
  const queue = state.jobs.flatMap((j) => (j.clips || []).filter((c) => c.status === "ready" && c.review === "unreviewed").map((c) => ({ job: j, clip: c })));
  if (!queue.length) {
    root.innerHTML = pageHead("Review", "Keep or reject each clip. Kept clips are copied to your output folder.") +
      `<div class="empty">No clips waiting for review. New clips show up here as videos finish.</div>`;
    return;
  }
  let i = 0;
  const startTotal = queue.length;
  let done = 0;
  const history = []; // { it, index } for undo
  const mediaSrc = (it) => (it.clip.file ? convertMedia(it.job.id, it.clip.file) : null);
  // Sensible default threshold: 70 on the 0-100 virality scale, 7 on the old 1-10.
  let threshold = queue[0] && queue[0].clip.virality ? 70 : 7;

  const draw = () => {
    const it = queue[i];
    const src = mediaSrc(it);
    root.innerHTML = pageHead(
      "Review",
      `${done} of ${startTotal} done · ${queue.length} left — <span class="kbd">J</span>/<span class="kbd">K</span> move · <span class="kbd">S</span> keep · <span class="kbd">X</span> reject · <span class="kbd">U</span> undo · <span class="kbd">Space</span> play · <span class="kbd">A</span> keep all ≥ ${threshold}`,
    ) +
      `<div class="review">
        <div class="review-stage">
          ${src ? `<video id="rev-vid" src="${esc(src)}" controls autoplay loop></video>` : `<div class="clip-media" style="width:320px;border-radius:12px">Preview unavailable</div>`}
          <div class="review-meta"><div class="t">${esc(it.clip.title)}</div><div class="r">${scoreBadge(it.clip, "score")} · ${clock(it.clip.start)}–${clock(it.clip.end)} · ${Math.round(it.clip.end - it.clip.start)}s — ${esc(it.clip.reason)}</div>
            ${it.clip.virality && it.clip.virality.hook < 13 ? `<div class="r" style="margin-top:6px;color:var(--warn,#e0a93a)">Weak hook (${it.clip.virality.hook}/25) — the first 3 seconds may not grab attention. Consider a tighter start.</div>` : ""}
            ${it.clip.description ? `<div class="r" style="margin-top:8px;color:var(--text)">${esc(it.clip.description)}</div>` : ""}
            ${(it.clip.hashtags && it.clip.hashtags.length) ? `<div class="r" style="margin-top:4px;color:var(--signal)">${esc(it.clip.hashtags.map((h) => "#" + h).join(" "))}</div>` : ""}
            ${(it.clip.description || (it.clip.hashtags && it.clip.hashtags.length)) ? `<button class="btn btn-ghost" id="rev-copy" style="margin-top:8px">Copy caption</button>` : ""}
          </div>
          <div class="review-controls">
            <button class="btn btn-ghost" id="rev-undo" ${history.length ? "" : "disabled"}>Undo <span class="kbd">U</span></button>
            <span style="flex:1"></span>
            <span class="help" style="display:flex;align-items:center;gap:6px">Keep all ≥ <input class="input num" id="rev-th" type="number" min="0" max="100" value="${threshold}" style="width:64px">
            <button class="btn btn-ghost" id="rev-bulk">Apply <span class="kbd">A</span></button></span>
            <button class="btn btn-ghost" id="rev-reject">Reject <span class="kbd">X</span></button>
            <button class="btn btn-primary" id="rev-keep">Keep <span class="kbd">S</span></button>
          </div>
        </div>
        <div class="panel review-side">
          <div class="panel-head"><h2>In this batch</h2></div>
          ${queue.map((q, n) => `<div class="row ${n === i ? "cur" : ""}"><span class="dot ${q.clip.review}"></span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(q.clip.title)}</span><span class="num" style="color:var(--faint)">${scoreNum(q.clip)}</span></div>`).join("")}
        </div>
      </div>`;
    $("#rev-keep").onclick = () => decide("kept");
    $("#rev-reject").onclick = () => decide("rejected");
    const copyBtn = $("#rev-copy"); if (copyBtn) copyBtn.onclick = () => copyCaption(it.clip);
    $("#rev-undo").onclick = undo;
    $("#rev-bulk").onclick = () => { const v = Number($("#rev-th").value); if (Number.isFinite(v)) threshold = v; bulkKeep(threshold); };
    const th = $("#rev-th"); if (th) th.onchange = () => { const v = Number(th.value); if (Number.isFinite(v)) threshold = v; };
  };
  const send = async (it, review) => { await api("review_clip", { jobId: it.job.id, clipId: it.clip.id, review }); it.clip.review = review; if (state.account?.signedIn) api("sync_videos").catch(() => {}); };
  const finish = () => { renderNav(); navigate("review"); };
  const decide = async (review) => {
    const it = queue[i];
    try { await send(it, review); } catch (e) { toast(e.message); return; }
    history.push({ it, index: i });
    done++;
    queue.splice(i, 1);
    if (!queue.length) return finish();
    if (i >= queue.length) i = queue.length - 1;
    draw(); renderNav();
  };
  const undo = async () => {
    const last = history.pop();
    if (!last) return;
    try { await send(last.it, "unreviewed"); } catch (e) { toast(e.message); history.push(last); return; }
    done = Math.max(0, done - 1);
    const at = Math.min(last.index, queue.length);
    queue.splice(at, 0, last.it);
    i = at;
    draw(); renderNav();
  };
  const bulkKeep = async (n) => {
    const targets = queue.filter((q) => scoreNum(q.clip) >= n);
    if (!targets.length) return toast(`No clips scoring ${n} or more.`);
    let kept = 0;
    for (const it of targets) {
      try { await send(it, "kept"); history.push({ it, index: queue.indexOf(it) }); kept++; done++; } catch (e) { toast(e.message); break; }
    }
    for (const it of targets) { const at = queue.indexOf(it); if (at >= 0) queue.splice(at, 1); }
    toast(`Kept ${kept} clip${kept === 1 ? "" : "s"} scoring ${n}+.`);
    if (!queue.length) return finish();
    if (i >= queue.length) i = queue.length - 1;
    draw(); renderNav();
  };
  const onKey = (e) => {
    if (state.route !== "review") return document.removeEventListener("keydown", onKey);
    if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return; // don't hijack the threshold field
    if (e.key === "j" || e.key === "ArrowRight") { i = Math.min(queue.length - 1, i + 1); draw(); }
    else if (e.key === "k" || e.key === "ArrowLeft") { i = Math.max(0, i - 1); draw(); }
    else if (e.key === "s") decide("kept");
    else if (e.key === "x") decide("rejected");
    else if (e.key === "u") undo();
    else if (e.key === "a") bulkKeep(threshold);
    else if (e.key === " ") { e.preventDefault(); const v = $("#rev-vid"); if (v) v.paused ? v.play() : v.pause(); }
  };
  document.addEventListener("keydown", onKey);
  draw();
};

/* ------------------------------------------------------------------ Kept screen */
SCREENS.kept = async (root) => {
  state.jobs = (await api("list_jobs")) || [];
  const kept = state.jobs.flatMap((j) => (j.clips || []).filter((c) => c.review === "kept").map((c) => ({ job: j, clip: c })));
  root.innerHTML = pageHead("Kept clips", `${kept.length} clip${kept.length === 1 ? "" : "s"} kept and copied to your output folder.`,
    `<button class="btn btn-ghost" id="open-folder">${icon("folder")} Open folder</button>`) +
    (kept.length
      ? `<div class="clip-grid">${kept.map(({ job, clip }) => clipCard(job, clip)).join("")}</div>`
      : `<div class="empty">No kept clips yet. Keep clips in Review and they appear here.</div>`);
  const f = $("#open-folder"); if (f) f.onclick = () => api("open_output_folder").catch(() => {});
};

const clipCard = (job, clip) => {
  const src = clip.file ? convertMedia(job.id, clip.file) : null;
  return `<div class="clip-card ${clip.review}">
    <div class="clip-media">${src ? `<video src="${esc(src)}" controls preload="metadata"></video>` : "Preview"}</div>
    <div class="clip-body"><div class="t">${esc(clip.title)}</div><div class="m">${scoreBadge(clip, "score")} · ${clock(clip.start)}–${clock(clip.end)} · ${Math.round(clip.end - clip.start)}s</div></div>
  </div>`;
};

/* ------------------------------------------------------------------ Videos screen */
SCREENS.videos = async (root) => {
  state.jobs = (await api("list_jobs")) || [];
  const rows = [...state.jobs].reverse();
  root.innerHTML = pageHead("Videos", `${state.jobs.length} video${state.jobs.length === 1 ? "" : "s"} clipped on this computer.`) +
    `<div class="panel"><div class="panel-head"><h2>All videos</h2><span class="legend"><span><span class="mark kept"></span>Kept</span><span><span class="mark rejected"></span>Rejected</span><span><span class="mark waiting"></span>Waiting</span></span></div>
    ${rows.length ? `<table class="data"><thead><tr><th>Video</th><th class="r">Length</th><th>Clips</th><th class="r">Kept</th></tr></thead><tbody>${rows.map(videoRow).join("")}</tbody></table>` : `<div class="empty">No videos yet.</div>`}</div>`;
};
function videoRow(j) {
  const clips = j.clips || [];
  const kept = clips.filter((c) => c.review === "kept").length;
  const reviewed = clips.filter((c) => c.review !== "unreviewed").length;
  return `<tr>
    <td><a href="${esc(j.url)}" data-ext="1"><b>${esc(j.title || j.url)}</b></a><div class="job-sub">${esc(j.channel || "")}</div></td>
    <td class="r num" style="color:var(--muted)">${j.duration ? clock(j.duration) : "—"}</td>
    <td>${clips.length ? marks(clips) : '<span style="color:var(--faint)">—</span>'}</td>
    <td class="r num">${reviewed ? `${kept} <span style="color:var(--faint)">/${clips.length}</span>` : '<span style="color:var(--faint)">—</span>'}</td>
  </tr>`;
}

/* ------------------------------------------------------------------ Account screen (sign-in / linking) */
SCREENS.account = async (root) => {
  const a = (state.account = await api("account_state"));
  if (a?.signedIn) {
    root.innerHTML = pageHead("Account", "This computer is linked to your farmclip account.") +
      `<div class="grid cols-2">
        <div class="panel"><div class="panel-head"><h2>Signed in</h2></div>
          <div class="me" style="margin-bottom:16px"><span class="avatar">${esc((a.user.name||"?")[0].toUpperCase())}</span><span class="who"><b>${esc(a.user.name)}</b><small>${esc(a.user.email)}</small></span></div>
          <button class="btn btn-ghost" id="signout">${icon("logout")} Sign out this computer</button>
        </div>
        <div class="panel"><div class="panel-head"><h2>Plan</h2></div>
          <p style="font-size:24px;font-weight:500">${esc(a.plan?.name || "Free")}</p>
          <p class="help" style="margin-top:4px">${a.plan ? esc(planUsage(a.plan)) : ""}</p>
          <button class="btn btn-ghost btn-sm" style="margin-top:16px" data-ext="1" data-url="https://farmclip.app/billing">Manage plan ${icon("external")}</button>
        </div>
      </div>`;
    $("#signout").onclick = async () => { if (!(await confirmModal("Sign out", "Sign this computer out? It will need to link again to clip.", "Sign out"))) return; await api("sign_out"); state.account = await api("account_state"); navigate("account"); };
    return;
  }
  // signed out: device-link flow
  root.innerHTML = pageHead("Sign in", "Link this computer to your farmclip account to activate the app.") +
    `<div class="panel" style="max-width:520px">
      <div id="link-step">
        <p style="color:var(--muted);margin-bottom:16px">You'll get a short code here, then approve it in your browser.</p>
        <button class="btn btn-primary" id="link-start">Sign in with browser</button>
        <p class="help" style="margin-top:12px">No account yet? Approving the code will prompt you to create one.</p>
      </div>
    </div>`;
  $("#link-start").onclick = startLink;
};

async function startLink() {
  const box = $("#link-step");
  box.innerHTML = `<div class="empty">Requesting a code…</div>`;
  let res;
  try { res = await api("link_start"); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  openExternal(res.verifyUrl);
  box.innerHTML = `
    <p style="color:var(--muted)">In the browser that opened, confirm this code:</p>
    <p class="num" style="font-size:34px;font-weight:600;letter-spacing:.12em;margin:14px 0">${esc(res.userCode)}</p>
    <p class="help">Waiting for you to approve it…</p>
    <button class="btn btn-ghost btn-sm" id="link-open" style="margin-top:14px">Open the page again ${icon("external")}</button>`;
  $("#link-open").onclick = () => openExternal(res.verifyUrl);
  // poll
  const started = Date.now();
  const tick = async () => {
    if (state.route !== "account") return;
    let poll;
    try { poll = await api("link_poll", { deviceCode: res.deviceCode }); } catch { poll = { status: "pending" }; }
    if (poll.status === "approved") { state.account = await api("account_state"); api("sync_videos").catch(() => {}); toast("Signed in."); return navigate("account"); }
    if (poll.status === "denied" || poll.status === "expired") { box.innerHTML = `<div class="empty">That request ${poll.status}. <button class="btn btn-ghost btn-sm" id="retry">Try again</button></div>`; $("#retry").onclick = startLink; return; }
    if (Date.now() - started < 10 * 60000) setTimeout(tick, 3000);
  };
  setTimeout(tick, 3000);
}

/* ------------------------------------------------------------------ Settings screen */
SCREENS.settings = async (root) => {
  const s = (state._settings = await api("get_settings"));
  const health = await api("health").catch(() => ({}));
  const aiStatus = health.cloudAi
    ? "✓ Using farmclip Cloud AI (signed in). Optional own key below overrides it."
    : health.gemini
      ? "✓ Own Gemini API key is set."
      : "No key set yet — sign in on Account or add a Gemini key below.";
  root.innerHTML = pageHead("Settings", "All of this stays on this computer.") +
    `<div class="panel" style="max-width:720px">
      <div class="panel-head"><h2>Gemini</h2></div>
      <label class="field"><span>Your Gemini API key</span>
        <input class="input" id="s-key" type="password" placeholder="${s.geminiApiKey ? "•••••••• (saved)" : "AIza…"}" autocomplete="off" />
        <div class="help">Optional if signed in. Get a key at aistudio.google.com/apikey.</div>
      </label>
      <label class="field"><span>Model</span>
        <input class="input" id="s-model" spellcheck="false" placeholder="gemini-flash-latest" value="${esc(s.geminiModel||"")}" />
      </label>
      <div class="help">${esc(aiStatus)}</div>
    </div>
    <div class="panel" style="max-width:720px">
      <div class="panel-head"><h2>Output</h2></div>
      <label class="field"><span>Folder for kept clips</span>
        <div style="display:flex;gap:8px"><input class="input" id="s-dir" value="${esc(s.outputDir || "")}" readonly /><button class="btn btn-ghost" id="s-pick">${icon("folder")} Change</button></div>
      </label>
      <label class="field"><span>Resolution</span>
        <select class="input" id="s-res">
          <option value="1280"${(s.outputHeight||1280)==1280?" selected":""}>720 × 1280 — faster</option>
          <option value="1920"${s.outputHeight==1920?" selected":""}>1080 × 1920 — slower</option>
        </select>
      </label>
      <label class="field"><span>Aspect ratio</span>
        <select class="input" id="s-aspect">
          <option value="9:16"${(s.aspect||"9:16")==="9:16"?" selected":""}>9:16 — vertical (TikTok, Reels, Shorts)</option>
          <option value="1:1"${(s.aspect||"9:16")==="1:1"?" selected":""}>1:1 — square</option>
          <option value="16:9"${(s.aspect||"9:16")==="16:9"?" selected":""}>16:9 — wide</option>
        </select>
      </label>
      <label class="field"><span>Framing</span>
        <select class="input" id="s-reframe">
          <option value="auto"${s.reframe=="auto"?" selected":""}>Auto — follow the speaker</option>
          <option value="center"${s.reframe=="center"?" selected":""}>Centre crop</option>
          <option value="fit"${s.reframe=="fit"?" selected":""}>Fit — whole frame on blurred background</option>
        </select>
      </label>
      <label class="field"><span>Video encoder</span>
        <select class="input" id="s-enc">
          <option value="auto"${(s.encoder||"auto")==="auto"?" selected":""}>Auto (NVIDIA NVENC if available, else x264)</option>
          <option value="nvenc"${s.encoder==="nvenc"?" selected":""}>NVIDIA NVENC</option>
          <option value="qsv"${s.encoder==="qsv"?" selected":""}>Intel QuickSync (QSV)</option>
          <option value="amf"${s.encoder==="amf"?" selected":""}>AMD AMF</option>
          <option value="x264"${s.encoder==="x264"?" selected":""}>CPU (libx264)</option>
        </select>
      </label>
      <label class="field"><span><input type="checkbox" id="s-caps" ${s.burnCaptions?"checked":""} style="margin-right:8px">Burn in word-by-word captions</span></label>
      <label class="field"><span>Caption style</span>
        <select class="input" id="s-captpl">
          ${CAPTION_TEMPLATES.map((t) => `<option value="${t.id}"${(s.captionTemplate||"classic")===t.id?" selected":""}>${esc(t.name)}</option>`).join("")}
        </select>
      </label>
      <label class="field"><span>Translate captions to <span class="help">(optional)</span></span>
        <input class="input" id="s-captlang" spellcheck="false" placeholder="e.g. Spanish — leave blank to keep the original" value="${esc(s.captionTranslateTo||"")}" />
      </label>
    </div>
    <div class="panel" style="max-width:720px">
      <div class="panel-head"><h2>Clips per video</h2></div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px">
        <label class="field"><span>Count</span><input class="input num" id="s-count" type="number" min="1" max="20" value="${s.clipsPerVideo ?? 5}"></label>
        <label class="field"><span>Min seconds</span><input class="input num" id="s-min" type="number" min="5" max="120" value="${s.minClipSeconds ?? 20}"></label>
        <label class="field"><span>Max seconds</span><input class="input num" id="s-max" type="number" min="10" max="180" value="${s.maxClipSeconds ?? 75}"></label>
      </div>
    </div>
    <div style="margin-top:16px;display:flex;gap:10px;align-items:center">
      <button class="btn btn-primary" id="s-save">Save settings</button>
      <span class="help" id="s-saved"></span>
    </div>`;

  $("#s-pick").onclick = async () => { const d = await api("pick_output_folder").catch(() => null); if (d) $("#s-dir").value = d; };
  $("#s-save").onclick = async () => {
    const patch = {
      geminiModel: $("#s-model")?.value?.trim() || "",
      outputHeight: Number($("#s-res").value), reframe: $("#s-reframe").value, aspect: $("#s-aspect")?.value || "9:16", encoder: $("#s-enc")?.value || "auto",
      burnCaptions: $("#s-caps").checked,
      captionTemplate: $("#s-captpl")?.value || "classic", captionTranslateTo: $("#s-captlang")?.value?.trim() || "",
      clipsPerVideo: Number($("#s-count").value), minClipSeconds: Number($("#s-min").value), maxClipSeconds: Number($("#s-max").value),
      outputDir: $("#s-dir").value,
    };
    const key = $("#s-key").value.trim(); if (key) patch.geminiApiKey = key;
    try { state._settings = await api("save_settings", { settings: patch }); $("#s-saved").textContent = "Saved."; setTimeout(() => ($("#s-saved").textContent = ""), 2500); toast("Settings saved."); }
    catch (e) { toast(e.message); }
  };
};

/* ------------------------------------------------------------------ media url */
function convertMedia(jobId, file) {
  // The engine serves rendered clips over its own localhost port, with HTTP range support so the
  // <video> element can seek. state._engineBase is set at boot from the engine_port command.
  if (state._engineBase) return `${state._engineBase}/media/${jobId}/${file}`;
  return null;
}

/* ------------------------------------------------------------------ global events + boot */
document.addEventListener("click", (e) => {
  const ext = e.target.closest("[data-ext]");
  if (ext) { e.preventDefault(); openExternal(ext.dataset.url || ext.getAttribute("href")); }
});
window.addEventListener("hashchange", () => navigate(location.hash.slice(1)));

async function boot() {
  // Learn where the clip engine is listening, so clip videos load from it.
  try { state._engineBase = (await api("engine_port"))?.base; } catch { state._engineBase = null; }
  try { state.account = await api("account_state"); } catch { state.account = { signedIn: false }; }
  renderNav();
  await navigate(location.hash.slice(1) || "clip");
  if (state.account?.signedIn) api("sync_videos").catch(() => {});

  const prevStatus = new Map((state.jobs || []).map((j) => [j.id, j.status]));
  // light polling so the queue, notifications, and review counts stay live
  setInterval(async () => {
    try {
      const next = (await api("list_jobs")) || [];
      let completedNow = false;
      for (const j of next) {
        if (j.status === "done" && prevStatus.get(j.id) && prevStatus.get(j.id) !== "done") {
          completedNow = true;
          if (document.hidden) {
            api("notify", {
              title: "Clips ready",
              body: `${j.title || j.url} — ${(j.clips || []).filter((c) => c.status === "ready").length} clips ready for review.`,
            }).catch(() => {});
          }
        }
        prevStatus.set(j.id, j.status);
      }
      state.jobs = next;
      if (state._onJobsUpdate) state._onJobsUpdate();
      else renderNav();
      if (completedNow && state.account?.signedIn) api("sync_videos").catch(() => {});
    } catch {}
  }, 2500);
}
boot();
