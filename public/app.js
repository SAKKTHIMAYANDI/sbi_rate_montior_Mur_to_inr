"use strict";
const $ = (id) => document.getElementById(id);
const TZ = "Indian/Mauritius";
const STALE_MINUTES = 90;
const RANGES = { "Day": 1, "Week": 7, "Month": 30, "3 months": 91, "6 months": 182, "1 year": 365 };
const SERIES = { "MUR→INR": "mur_to_inr", "BID": "bid", "OFFER": "offer" };
let data = null, range = "Month", series = "mur_to_inr";

const fmt = (n, d = 4) => Number(n).toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d });
const dayKey = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
const when = (t) => t ? new Date(t).toLocaleString("en-GB", { timeZone: TZ, dateStyle: "medium", timeStyle: "short" }) : "never";
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
// Only rates read from SBI's site drive the headline figures.
const official = () => data.rates.filter((r) => r.source === "sbi_website");
const latest = () => official().at(-1);
const pct = (from, to) => ((to - from) / from) * 100;
const signed = (n, d = 4) => (n > 0 ? "▲ +" : n < 0 ? "▼ " : "• ") + fmt(n, d);
const tone = (n) => (n > 0 ? "up" : n < 0 ? "down" : "");

async function load() {
  $("auto").textContent = "Refreshing…";
  try {
    const response = await fetch("/api/data", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    data = body;
    render();
    $("auto").textContent = "Screen refreshes every 60 s. Updated " + when(Date.now()) + ".";
  } catch (error) {
    warn("Cannot load data: " + error.message);
    $("auto").textContent = "Refresh failed; retrying in 60 s.";
  }
}

function warn(text) {
  $("warning").textContent = text;
  $("warning").hidden = !text;
}

// Daily closing rates, only for days on which the monitor actually saw them.
function dailyRows(rows) {
  const days = new Map();
  for (const r of rows) {
    const end = Date.parse(r.last_seen_at);
    for (let t = Date.parse(r.recorded_at); t < end; t += 6 * 3600e3) days.set(dayKey(t), r);
    days.set(dayKey(end), r);
  }
  return [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function render() {
  const now = Date.parse(data.now);
  const current = latest();
  const age = data.lastSuccess ? (now - Date.parse(data.lastSuccess)) / 60000 : Infinity;
  if (!current) warn("No verified SBI rate has been recorded yet. Run the monitor workflow on GitHub.");
  else if (data.lastRun?.status === "error") warn("The SBI rate could not be verified on the last check: " + data.lastRun.message + ". Showing the last verified rate.");
  else if (age > STALE_MINUTES) warn(`Stale data: no successful SBI check for ${Math.round(age / 60)} hour(s). Confirm the rate on SBI's site.`);
  else warn("");
  $("checked").textContent = when(data.lastSuccess);
  renderTargets(current);
  renderAlerts();
  if (!current) return;

  const rate = Number(current.mur_to_inr);
  $("rate").textContent = fmt(rate);
  $("bid").textContent = fmt(current.bid);
  $("offer").textContent = fmt(current.offer);
  $("formula").textContent = `1 ÷ ${Number(current.offer)} (OFFER) = ${fmt(rate)}`;
  renderStats(current, now);
  renderCalc();
  renderChart();
}

function renderStats(current, now) {
  const rows = official();
  const rate = Number(current.mur_to_inr);
  const days = dailyRows(rows);
  const today = dayKey(now);
  const closeOn = (daysAgo) => {
    const key = dayKey(now - daysAgo * 86400e3);
    const found = days.filter(([d]) => d <= key).at(-1);
    return found ? Number(found[1].mur_to_inr) : null;
  };
  const before = days.filter(([d]) => d < today).at(-1);
  const previousClose = before ? Number(before[1].mur_to_inr) : null;
  const move = previousClose === null ? null : rate - previousClose;
  $("today").textContent = move === null
    ? "Today's movement appears after a second day of data."
    : `Today: ${signed(move)} (${fmt(pct(previousClose, rate), 2)}%)`;
  $("today").className = "move " + tone(move);

  const all = rows.map((r) => Number(r.mur_to_inr));
  const recent = rows.filter((r) => Date.parse(r.last_seen_at) >= now - 30 * 86400e3).map((r) => Number(r.mur_to_inr));
  const best = rows.reduce((a, b) => (Number(b.mur_to_inr) > Number(a.mur_to_inr) ? b : a));
  const month = closeOn(30);
  const week = closeOn(7);
  const trend = week === null ? "Not enough data" : pct(week, rate) > 0.25 ? "Rising" : pct(week, rate) < -0.25 ? "Falling" : "Flat";
  const change = (old) => (old === null ? ["–"] : [`${fmt(old)} (${signed(pct(old, rate), 2)}%)`, tone(rate - old)]);
  const items = [
    ["Yesterday's closing rate", previousClose === null ? ["–"] : [fmt(previousClose)]],
    ["Trend (7 days)", [trend, trend === "Rising" ? "up" : trend === "Falling" ? "down" : ""]],
    ["1 week ago (change)", change(week)],
    ["2 weeks ago (change)", change(closeOn(14))],
    ["4 weeks ago (change)", change(closeOn(28))],
    ["30 days ago (change)", change(month)],
    ["30-day high", [fmt(Math.max(...recent))]],
    ["30-day low", [fmt(Math.min(...recent))]],
    ["Highest recorded", [fmt(Math.max(...all))]],
    ["Lowest recorded", [fmt(Math.min(...all))]],
    ["Best rate seen on", [when(best.recorded_at)]],
    ["Best vs now, per 10,000 MUR", ["INR " + fmt(10000 / best.offer - 10000 / current.offer, 2)]],
  ];
  $("stats").replaceChildren(...items.map(([label, [value, cls]]) => {
    const box = el("div");
    box.append(el("dt", label), el("dd", value, cls));
    return box;
  }));
}

function renderTargets(current) {
  const rate = current ? Number(current.mur_to_inr) : null;
  $("targetList").replaceChildren(...data.targets.map((t) => {
    const target = Number(t.rate);
    const reached = rate !== null && rate >= target;
    const box = el("div", undefined, "target" + (t.enabled ? "" : " off"));
    const bar = el("progress");
    bar.max = 100;
    bar.value = rate ? Math.min(100, (rate / target) * 100) : 0;
    const sent = data.alerts.find((a) => Number(a.target_rate) === target && a.status === "sent");
    box.append(el("strong", "₹" + fmt(target, 2)), bar,
      el("p", rate === null ? "No rate yet" : reached ? "Reached ✓" : `${fmt(target - rate)} to go (needs +${fmt(pct(rate, target), 2)}%)`, reached ? "up" : ""),
      el("p", sent ? "Last alert: " + when(sent.sent_at) : "No alert sent yet", "muted"));
    const toggle = el("button", t.enabled ? "Disable" : "Enable", "secondary");
    toggle.type = "button";
    toggle.onclick = () => admin({ action: "toggle", id: t.id, enabled: !t.enabled });
    const remove = el("button", "Delete", "secondary");
    remove.type = "button";
    remove.onclick = () => confirm(`Delete target ${target}?`) && admin({ action: "delete", id: t.id });
    box.append(toggle, " ", remove);
    return box;
  }));
}

function renderCalc() {
  const current = latest();
  const amount = Number($("amount").value);
  if (!current || !(amount >= 0)) return;
  const inr = amount / Number(current.offer);
  $("converted").textContent = "≈ INR " + fmt(inr, 2);
  const wanted = Number($("wait").value);
  const extra = amount * wanted - inr;
  $("gain").textContent = wanted > 0
    ? `At ${fmt(wanted)} you would get INR ${fmt(amount * wanted, 2)}: ${extra >= 0 ? "INR " + fmt(extra, 2) + " more" : "INR " + fmt(-extra, 2) + " less"} than today. The rate may never get there, and it can fall.`
    : "";
}

function renderChart() {
  const now = Date.parse(data.now);
  const from = now - RANGES[range] * 86400e3;
  // One flat segment per recorded rate; gaps in monitoring stay empty.
  const segments = official()
    .map((r) => ({ a: Math.max(Date.parse(r.recorded_at), from), b: Date.parse(r.last_seen_at), v: Number(r[series]) }))
    .filter((s) => s.b >= from);
  const svg = $("chart");
  const ns = "http://www.w3.org/2000/svg";
  const add = (tag, attrs, text) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text) node.textContent = text;
    svg.append(node);
    return node;
  };
  svg.replaceChildren();
  // draw at the real width so labels stay readable on phones
  const W = Math.max(svg.clientWidth, 260);
  svg.setAttribute("viewBox", `0 0 ${W} 260`);
  if (!segments.length) { add("text", { x: 20, y: 130 }, "No data in this period yet."); return; }
  const values = segments.map((s) => s.v);
  const low = Math.min(...values), high = Math.max(...values);
  const pad = (high - low) * 0.15 || low * 0.01;
  const x = (t) => 60 + ((t - from) / (now - from)) * (W - 70);
  const y = (v) => 225 - ((v - low + pad) / (high - low + 2 * pad)) * 210;
  for (const v of [low, (low + high) / 2, high]) {
    add("line", { x1: 60, x2: W - 10, y1: y(v), y2: y(v), stroke: "#dde3ed" });
    add("text", { x: 4, y: y(v) + 4 }, fmt(v));
  }
  const day = (t) => new Date(t).toLocaleDateString("en-GB", { timeZone: TZ, day: "numeric", month: "short" });
  add("text", { x: 60, y: 252 }, day(from));
  add("text", { x: W - 10, y: 252, "text-anchor": "end" }, day(now));
  let previous = null;
  for (const s of segments) {
    const color = !previous || s.v === previous.v ? "#0b2a5b" : s.v > previous.v ? "#137a3d" : "#b42318";
    if (previous && s.a - previous.b < 24 * 3600e3) {
      add("line", { x1: x(previous.b), y1: y(previous.v), x2: x(s.a), y2: y(s.v), stroke: color, "stroke-width": 2.5 });
    }
    add("line", { x1: x(s.a), y1: y(s.v), x2: Math.max(x(s.b), x(s.a) + 3), y2: y(s.v), stroke: color, "stroke-width": 2.5 });
    previous = s;
  }
  const show = (event) => {
    const box = svg.getBoundingClientRect();
    const t = from + (((event.clientX - box.left) / box.width) * W - 60) / (W - 70) * (now - from);
    const s = segments.filter((q) => q.a <= t).at(-1) ?? segments[0];
    $("point").textContent = `${fmt(s.v)}: seen from ${when(s.a)} to ${when(s.b)}`;
  };
  svg.onpointermove = show;
  svg.onpointerdown = show;

  $("daily").replaceChildren(...dailyRows(official()).filter(([d]) => d >= dayKey(from)).reverse().map(([d, r]) => {
    const tr = el("tr");
    tr.append(el("td", d), el("td", fmt(r.bid)), el("td", fmt(r.offer)), el("td", fmt(r.mur_to_inr)));
    return tr;
  }));
}

function renderAlerts() {
  const rows = data.alerts.map((a) => {
    const tr = el("tr");
    tr.append(el("td", fmt(a.target_rate)), el("td", fmt(a.triggered_rate)), el("td", when(a.sent_at ?? a.created_at)),
      el("td", a.status, a.status === "sent" ? "up" : a.status === "failed" ? "down" : ""));
    return tr;
  });
  if (!rows.length) {
    const tr = el("tr"), td = el("td", "No alerts yet.");
    td.colSpan = 4;
    tr.append(td);
    rows.push(tr);
  }
  $("alertRows").replaceChildren(...rows);
}

async function admin(body) {
  const password = sessionStorage.getItem("adminPassword") ?? prompt("Admin password");
  if (!password) return;
  const response = await fetch("/api/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-password": password },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) sessionStorage.removeItem("adminPassword");
    return alert(result.error ?? "Request failed");
  }
  sessionStorage.setItem("adminPassword", password);
  if (body.action === "check") alert("Check started. New data usually appears within a few minutes.");
  setTimeout(load, 1000);
}

function chips(container, options, selected, choose) {
  $(container).replaceChildren(...options.map(([label, value]) => {
    const button = el("button", label);
    button.type = "button";
    button.setAttribute("aria-pressed", value === selected());
    button.onclick = () => {
      choose(value);
      chips(container, options, selected, choose);
    };
    return button;
  }));
}

chips("ranges", Object.keys(RANGES).map((k) => [k, k]), () => range, (v) => { range = v; if (data && latest()) renderChart(); });
chips("series", Object.entries(SERIES), () => series, (v) => { series = v; if (data && latest()) renderChart(); });
chips("presets", [1000, 5000, 10000, 25000, 50000, 100000].map((n) => [n.toLocaleString("en-GB"), n]),
  () => Number($("amount").value), (v) => { $("amount").value = v; if (data) renderCalc(); });
$("amount").oninput = $("wait").oninput = () => data && renderCalc();
$("refresh").onclick = load;
$("checkNow").onclick = () => admin({ action: "check" });
$("print").onclick = () => window.print();
$("addTarget").onsubmit = (event) => {
  event.preventDefault();
  admin({ action: "add", rate: Number($("newTarget").value) });
};
load();
setInterval(() => document.hidden || load(), 60000); // idle tabs cost nothing
window.addEventListener("resize", () => data && latest() && renderChart());
