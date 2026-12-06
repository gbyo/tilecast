// The maintainer page. It is served only after Access authorization, loads
// its script and styles from the same protected paths, and renders every
// value with textContent. Styles use the shared Tilecast design tokens from
// packages/design-tokens, which the Worker serves alongside this sheet.

export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Mosaic maintainer</title>
<link rel="stylesheet" href="/maintainer/app.css">
<script type="module" src="/maintainer/app.js"></script>
</head>
<body>
<header class="top">
  <h1>Mosaic</h1>
  <p class="supporting">Aggregate project statistics. No installation-level records are shown.</p>
</header>
<main>
  <form id="filters" class="panel filters" aria-label="Filters">
    <label>From <input type="date" name="from"></label>
    <label>To <input type="date" name="to"></label>
    <label>Player family <select name="family"><option value="">All</option></select></label>
    <label>Version <select name="version"><option value="">All</option></select></label>
    <button type="submit">Apply</button>
  </form>
  <p id="status" role="status" class="supporting">Loading…</p>
  <div id="content"></div>
</main>
</body>
</html>`;

export const PAGE_CSS = `
* { box-sizing: border-box; }
body { margin: 0; font: var(--tc-text-body); background: var(--tc-bg-canvas); color: var(--tc-text-primary); }
.top { padding: 20px 24px 8px; }
h1 { font: var(--tc-text-page-title); margin: 0; }
h2 { font: var(--tc-text-section-title); margin: 0 0 4px; }
h3 { font: var(--tc-text-panel-title); margin: 16px 0 8px; }
main { padding: 8px 24px 48px; display: grid; gap: 16px; max-width: 1280px; }
main > *, #content { min-width: 0; }
#content { display: grid; gap: 16px; }
.panel { background: var(--tc-bg-surface); border: 1px solid var(--tc-border-default); border-radius: 12px; padding: 16px; overflow-x: auto; }
.supporting { font: var(--tc-text-supporting); color: var(--tc-text-secondary); margin: 4px 0 0; }
.filters { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
label { display: grid; gap: 4px; font: var(--tc-text-label); color: var(--tc-text-secondary); }
input, select { font: var(--tc-text-body); color: var(--tc-text-primary); background: var(--tc-bg-surface); border: 1px solid var(--tc-border-strong); border-radius: 8px; padding: 6px 8px; min-height: 36px; }
button { font: var(--tc-text-control-primary); border-radius: 8px; padding: 8px 14px; min-height: 36px; cursor: pointer; border: 1px solid var(--tc-action-primary); background: var(--tc-action-primary); color: #fff; }
button.secondary { background: transparent; color: var(--tc-text-primary); border-color: var(--tc-border-strong); }
button.danger { background: var(--tc-status-danger-solid); border-color: var(--tc-status-danger-solid); }
button:focus-visible, input:focus-visible, select:focus-visible { outline: 3px solid var(--tc-accent-focus-ring, rgb(62 111 224 / 25%)); outline-offset: 2px; }
table { border-collapse: collapse; width: 100%; font: var(--tc-text-body); }
th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--tc-border-subtle); white-space: nowrap; }
th { font: var(--tc-text-label); color: var(--tc-text-secondary); }
td.number, th.number { text-align: right; font-variant-numeric: tabular-nums; }
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
.metric { border: 1px solid var(--tc-border-default); border-radius: 10px; padding: 12px; }
.metric strong { display: block; font: var(--tc-text-metric-value); }
.metric span { font: var(--tc-text-metric-label); color: var(--tc-text-secondary); }
.state-ok { color: var(--tc-status-success); }
.state-bad { color: var(--tc-status-danger); }
.comparison-status { white-space: normal; min-width: 170px; }
.comparison-status strong { display: block; }
details { margin-top: 16px; }
summary { cursor: pointer; font: var(--tc-text-panel-title); }
.controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; }
.bar { height: 8px; border-radius: 4px; background: var(--tc-action-primary); min-width: 1px; }
.bar-cell { width: 40%; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;

export const PAGE_JS = `
const root = document.documentElement;
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const syncTheme = () => root.classList.toggle("dark", dark.matches);
syncTheme();
dark.addEventListener("change", syncTheme);

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child instanceof Node ? child : document.createTextNode(String(child ?? "")));
  return node;
};
const number = (value, digits = 0) => (value === null || value === undefined || Number.isNaN(value) ? "—" : Number(value).toLocaleString(undefined, { maximumFractionDigits: digits }));
const versionLabel = (value) => value === "other" ? "Unknown version" : value;
const percent = (value) => (value === null || value === undefined || !Number.isFinite(value) ? "—" : (value * 100).toFixed(2) + "%");

function table(headers, rows, numeric = []) {
  const head = el("tr", {}, ...headers.map((name, index) => el("th", { scope: "col", class: numeric.includes(index) ? "number" : "" }, name)));
  const body = rows.length
    ? rows.map((row) => el("tr", {}, ...row.map((cell, index) => el("td", { class: numeric.includes(index) ? "number" : "" }, cell))))
    : [el("tr", {}, el("td", { colspan: String(headers.length) }, "No observations in this range."))];
  return el("table", {}, el("thead", {}, head), el("tbody", {}, ...body));
}

function section(title, note, ...children) {
  return el("section", { class: "panel" }, el("h2", {}, title), note ? el("p", { class: "supporting" }, note) : "", ...children);
}

function rowsOf(aggregate, id) {
  const metric = aggregate && aggregate.metrics[id];
  return metric && metric.kind === "rows" ? Object.values(metric.rows) : [];
}

function countsTable(aggregate, id, label) {
  const metric = aggregate && aggregate.metrics[id];
  if (!metric) return el("p", { class: "supporting" }, "No observations.");
  if (metric.kind === "values") {
    const total = Object.values(metric.values).reduce((a, b) => a + b, 0);
    const rows = Object.entries(metric.values).sort((a, b) => b[1] - a[1]).map(([value, count]) => [value, number(count), percent(count / total)]);
    return el("div", {}, el("h3", {}, label), table(["Value", "Installations", "Share"], rows, [1, 2]));
  }
  if (metric.kind === "counts") {
    const rows = Object.entries(metric.keys).sort((a, b) => b[1].sum - a[1].sum).map(([key, entry]) => [key, number(entry.sum), number(entry.installations), percent(entry.installations / metric.installations)]);
    return el("div", {}, el("h3", {}, label), table(["Key", "Total", "Installations", "Adoption"], rows, [1, 2, 3]));
  }
  return el("p", { class: "supporting" }, "Unsupported metric.");
}

async function api(path, init) {
  const response = await fetch(path, { credentials: "same-origin", ...init });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ? body.error.message : "Request failed.");
  return body.data;
}

function renderControls(config, quota) {
  const interval = el("input", { type: "number", min: "24", max: "720", step: "24", value: String(config.intervalHours), name: "intervalHours" });
  const cap = el("input", { type: "number", min: "0", max: "1000000", value: String(config.maxDailyReports), name: "maxDailyReports" });
  const save = el("button", { type: "button", class: "secondary" }, "Save settings");
  const toggle = el("button", { type: "button", class: config.ingestionEnabled ? "danger" : "" }, config.ingestionEnabled ? "Pause ingestion" : "Resume ingestion");
  const post = async (body) => {
    $("status").textContent = "Saving…";
    try {
      await api("/maintainer/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      await load();
    } catch (error) {
      $("status").textContent = error.message;
    }
  };
  save.addEventListener("click", () => post({ intervalHours: Number(interval.value), maxDailyReports: Number(cap.value) }));
  toggle.addEventListener("click", () => {
    if (config.ingestionEnabled && !window.confirm("Pause ingestion? Servers keep their reports and retry later.")) return;
    post({ ingestionEnabled: !config.ingestionEnabled });
  });
  const quotaNode = !quota.configured
    ? el("p", { class: "supporting" }, "Account quota usage needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and D1_DATABASE_ID secrets.")
    : !quota.available
      ? el("p", { class: "supporting" }, "The Cloudflare analytics API did not answer.")
      : quotaTable(quota);
  return section(
    "Collector",
    "",
    el("p", {}, "Ingestion is ", el("strong", { class: config.ingestionEnabled ? "state-ok" : "state-bad" }, config.ingestionEnabled ? "on" : "paused"), "."),
    el("div", { class: "controls" }, el("label", {}, "Reporting interval (hours)", interval), el("label", {}, "Daily report cap", cap), save, toggle),
    el("h3", {}, "Cloudflare quota (last 7 days)"),
    quotaNode,
  );
}

function quotaTable(quota) {
  const usage = quota.usage || {};
  const d1 = (usage.d1 || []).map((row) => [row.dimensions.date, number(row.sum.rowsRead), percent(row.sum.rowsRead / quota.limits.d1RowsReadPerDay), number(row.sum.rowsWritten), percent(row.sum.rowsWritten / quota.limits.d1RowsWrittenPerDay)]);
  const workers = (usage.workers || []).map((row) => [row.dimensions.date, number(row.sum.requests), percent(row.sum.requests / quota.limits.workerRequestsPerDay), number(row.sum.errors)]);
  const storage = (usage.storage || [])[0];
  return el(
    "div",
    {},
    table(["Day", "D1 rows read", "of free", "D1 rows written", "of free"], d1, [1, 2, 3, 4]),
    el("h3", {}, "Worker requests"),
    table(["Day", "Requests", "of free", "Errors"], workers, [1, 2, 3]),
    el("p", { class: "supporting" }, storage ? "Database size " + number(storage.max.databaseSizeBytes / 1048576, 1) + " MiB of 500 MiB." : "Database size not reported."),
  );
}

function renderReleaseHealth(data) {
  const health = data.releaseHealth;
  const labels = { no_baseline: "No baseline", insufficient_data: "Insufficient data", potential_regression: "Potential regression", no_flagged_change: "No flagged change" };
  const compare = health.comparisons.map((c) => [c.family, c.version, c.baseline || "—",
    number(c.current.observedHours, 1), number(c.previous?.observedHours, 1),
    percent(c.current.healthyShare), percent(c.previous?.healthyShare),
    number(c.current.crashesPer1000Hours, 2), number(c.previous?.crashesPer1000Hours, 2),
    el("div", { class: "comparison-status" }, el("strong", { class: c.status === "potential_regression" ? "state-bad" : "" }, labels[c.status]), c.reasons.join("; "))]);
  const trend = health.trend.map((p) => [p.day, p.family, p.version, number(p.installations), number(p.observedHours, 1), percent(p.healthyShare), number(p.crashes), number(p.crashesPer1000Hours, 2)]);
  return section("Release health", "Compare playback health and crash rates with the previous release in the same channel. Extend the date range if there is too little data.",
    table(["Family", "Release", "Baseline", "Hours", "Baseline hours", "Healthy", "Baseline healthy", "Crashes / 1000 h", "Baseline crashes / 1000 h", "Status"], compare, [3, 4, 5, 6, 7, 8]),
    el("details", {}, el("summary", {}, "How release comparisons work"),
      el("p", { class: "supporting" }, "Reports aggregated " + health.from + " to " + health.to + " (UTC). Mosaic compares the latest (or selected) release with reported playback against its preceding release in the same Player family and channel."),
      el("p", { class: "supporting" }, "Both releases need at least " + health.minHours + " playback hours across " + health.minPlaybackBuckets + " aggregation days with playback, and at least " + health.minContributors + " contributors on one of those days. Contributor totals can include reports with events only. Investigate warnings using other evidence before concluding that a release has regressed.")),
    el("details", {}, el("summary", {}, "Daily release trends"), el("p", { class: "supporting" }, "Reports are grouped by their last UTC day, or by arrival date if late, so totals can include earlier playback. Crash-only days have no crash rate. Missing days have no data; adding daily contributors can count the same installation more than once."), table(["Aggregation date", "Family", "Release", "Contributors", "Observed hours", "Healthy", "Crashes", "Crashes / 1000 h"], trend, [3, 4, 5, 6, 7])));
}

function renderReliability(data) {
  const rel = data.reliability;
  const playback = rowsOf(rel, "reliability.playback").map((row) => {
    const m = row.measures;
    const hours = m.observed == null ? null : m.observed / 3600;
    return [row.dimensions[0], versionLabel(row.dimensions[1]), number(row.installations), number(hours, 1), percent(m.observed ? m.healthy / m.observed : null), percent(m.observed ? m.stalled / m.observed : null), percent(m.observed ? m.black / m.observed : null), number(hours ? ((m.rendererCrashes || 0) * 1000) / hours : null, 2), number(hours ? (m.jankFrames || 0) / hours : null, 1), number(m.events?.["renderer.failure"])];
  });
  const diagnostics = rowsOf(rel, "reliability.failureDiagnostics").map((row) => {
    const m = row.measures;
    const fmt = (counts) => Object.entries(counts || {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => k + " " + number(v)).join(", ") || "—";
    return [row.dimensions[0], versionLabel(row.dimensions[1]), number(row.installations), fmt(m.events), fmt(m.failureCodes), fmt(m.stallReasons)];
  });
  const updates = rowsOf(rel, "reliability.updates").map((row) => {
    const o = row.measures.outcomes || {};
    const f = row.measures.failedAt || {};
    const attempts = (o.succeeded || 0) + (o.failed || 0);
    return [row.dimensions[0], versionLabel(row.dimensions[1]), row.dimensions[2], number(row.installations), number(o.succeeded || 0), number(o.failed || 0), percent(attempts ? (o.succeeded || 0) / attempts : null), Object.entries(f).map(([stage, count]) => stage + " " + count).join(", ") || "—"];
  });
  const devices = rowsOf(rel, "reliability.devices").map((row) => {
    const m = row.measures;
    const fmt = (counts) => Object.entries(counts || {}).map(([k, v]) => k + " " + v).join(", ") || "—";
    return [row.dimensions[0], number(row.installations), number(m.screens), percent(m.rendererReporting ? (m.safeMode || 0) / m.rendererReporting : null), number(m.unexpectedReboots || 0), fmt(m.decoderPaths), fmt(m.networkLinks), fmt(m.refreshRates), fmt(m.shutdownReasons)];
  });
  const coverage = Object.entries(rel.metrics).map(([id, metric]) => [id, number(metric.kind === "rows" ? Object.values(metric.rows).reduce((a, r) => a + r.installations, 0) : metric.installations ?? Object.values(metric.values || {}).reduce((a, b) => a + b, 0))]);
  return [
    renderReleaseHealth(data),
    section(
      "Playback by release",
      "Playback time, stalls, black screens and crashes by Player version.",
      table(["Family", "Version", "Installation-days", "Observed hours", "Healthy", "Stalled", "Black", "Renderer crashes / 1000 h", "Jank frames / h", "Renderer failure events"], playback, [2, 3, 4, 5, 6, 7, 8, 9]),
      el("details", {}, el("summary", {}, "About these counts"),
        el("p", { class: "supporting" }, "Unknown version includes older reports without a recognized release and grouped releases. Rates use observed time. Each installation can contribute once per aggregation day to a row.")),
    ),
    section("Failure diagnostics", "Playback failures and recoveries by Player type and version.", table(["Family", "Version", "Installation-days", "Failure events", "Failure codes", "Stall reasons"], diagnostics, [2]),
      el("details", {}, el("summary", {}, "About these counts"),
        el("p", { class: "supporting" }, "Repeated failures count separately. Policy 2 reports contain Player types only; policy 3 reports can include versions. Events without a version and grouped releases appear under Unknown version."))),
    section("Update outcomes", "", table(["Family", "Target", "Channel", "Installation-days", "Succeeded", "Failed", "Success rate", "Failed at"], updates, [3, 4, 5, 6]),
      el("p", { class: "supporting" }, "Failed at shows the last recorded update stage.")),
    section("Hardware and renderer", "Latest diagnostics from each screen.", table(["Family", "Installation-days", "Screens", "Safe mode", "Unexpected reboots", "Decode path", "Network link", "Refresh rate", "Last shutdown"], devices, [1, 2, 3, 4])),
    section("Observation coverage", "Partial reports: " + number(rel.partialWindows) + " of " + number(rel.installations) + ".", table(["Metric", "Contributions"], coverage, [1]),
      el("details", {}, el("summary", {}, "About these counts"),
        el("p", { class: "supporting" }, "A report can contribute to several rows for different Player types or versions. A missing metric means no data."))),
  ];
}

function renderSnapshot(data) {
  if (!data.snapshot) return [section("Installations", "No aggregated day yet.")];
  const s = data.snapshot.aggregate;
  const sum = (id) => (s.metrics[id] ? s.metrics[id].sum : null);
  const metrics = el(
    "div",
    { class: "metrics" },
    ...[["Participating installations", s.installations], ["Registered screens", sum("installation.screens.registered")], ["Screens active (24 h)", sum("installation.screens.active1d")], ["Sharing reliability", s.categories.reliability || 0], ["Sharing feature usage", s.categories.features || 0]].map(([label, value]) => el("div", { class: "metric" }, el("strong", {}, number(value)), el("span", {}, label))),
  );
  return [
    section("Installations on " + data.snapshot.day, "Latest snapshot of installations active in the reporting window. Unsuppressed: do not copy into public material.", metrics,
      countsTable(s, "installation.server.version", "Server version"),
      countsTable(s, "installation.players.families", "Player families"),
      el("div", {}, el("h3", {}, "Player versions"),
        table(["Family", "Version", "Screens", "Installations"],
          rowsOf(s, "installation.players.versions").map((row) => [row.dimensions[0], versionLabel(row.dimensions[1]), number(row.measures.screens), number(row.installations)]), [2, 3])),
      countsTable(s, "installation.server.os", "Server OS"),
      countsTable(s, "installation.server.architecture", "Server architecture")),
    section("Feature adoption", "Percentage of installations sharing feature usage that use each feature.",
      countsTable(s, "features.widgets", "Widgets"),
      countsTable(s, "features.dataSources", "Data sources"),
      countsTable(s, "features.plugins.bundled", "Bundled plugins"),
      countsTable(s, "features.usage.commands", "Remote command categories")),
  ];
}

function renderUsage(data) {
  const rows = data.usage.map((row) => [row.day, number(row.accepted), number(row.registered), number(row.deleted)]);
  return section("Ingestion", "Accepted reports per UTC day. Rejected requests are not written to the database; see Worker analytics for them. Published statistics: " + (data.published ? data.published.day + " (generated " + data.published.generatedAt + ")" : "none yet") + ".", table(["Day", "Accepted", "New installations", "Deletions"], rows, [1, 2, 3]));
}

function fillSelect(select, values, current, label = (value) => value) {
  select.replaceChildren(el("option", { value: "" }, "All"), ...values.map((value) => el("option", { value }, label(value))));
  select.value = current;
}

async function load() {
  const form = $("filters");
  const params = new URLSearchParams(new FormData(form));
  for (const [key, value] of [...params]) if (!value) params.delete(key);
  $("status").textContent = "Loading…";
  try {
    const [data, quota] = await Promise.all([api("/maintainer/api/summary?" + params), api("/maintainer/api/quota")]);
    form.from.value = data.range.from;
    form.to.value = data.range.to;
    fillSelect(form.family, data.options.families, data.filters.family);
    fillSelect(form.version, data.options.versions, data.filters.version, versionLabel);
    $("content").replaceChildren(renderControls(data.config, quota), renderUsage(data), ...renderReliability(data), ...renderSnapshot(data));
    $("status").textContent = "Showing " + data.range.from + " to " + data.range.to + ". Minimum public contributors: " + data.minContributors + ".";
  } catch (error) {
    $("status").textContent = error.message;
  }
}

$("filters").addEventListener("submit", (event) => {
  event.preventDefault();
  load();
});
load();
`;
