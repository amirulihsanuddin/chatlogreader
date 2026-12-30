const $ = (id) => document.getElementById(id);
const n = (value) => Number(value).toLocaleString("en-US");
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const date = (t) => new Date(t + 28800000).toISOString().slice(0, 19);
const ms = (value) => Date.parse(value + "+08:00");
const day = (t) =>
  new Date(t + 28800000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const time = (t) => date(t).slice(11, 19);
const stamp = (t) => date(t).replace("T", " ");
const icon = (name) => '<i data-lucide="' + name + '"></i>';
const icons = () => lucide.createIcons();
const empty = '<p class="empty">No matches in this range.</p>';
const titles = {
  overview: "Log overview",
  explorer: "Log explorer",
  metrics: "Metrics",
  sources: "Data sources",
};
let catalog,
  view = "overview",
  page = 0,
  generation = 0,
  chartDrawers = [];
let from, to;

function updateTheme() {
  applyTheme();
  const dark = document.documentElement.dataset.theme === "dark";
  $("theme").setAttribute("aria-pressed", String(dark));
  $("theme").title = dark ? "Switch to light mode" : "Switch to dark mode";
  $("theme").innerHTML = icon(dark ? "sun" : "moon");
  icons();
  chartDrawers.forEach((draw) => draw());
}
$("theme").onclick = () => {
  preferredTheme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  updateTheme();
  try {
    localStorage.setItem("theme", preferredTheme);
  } catch {
    // Keep the current selection for this tab.
  }
};
systemTheme.addEventListener("change", () => {
  if (!preferredTheme) updateTheme();
});
const filter = () => ({
  scope: $("scope").value,
  service: $("service").value,
  from,
  to,
});
const options = (values) =>
  values.map((value) => "<option>" + esc(value) + "</option>").join("");
const pill = (level) =>
  '<span class="pill ' + esc(level) + '">' + esc(level) + "</span>";

async function api(route, body) {
  const response = await fetch(
    "/api/" + route,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (!response.ok)
    throw Error((await response.json()).message || "Request failed");
  return response.json();
}
function notice(message = "") {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}
function table(headers, rows, action) {
  if (!rows.length) return empty;
  const head = headers.map((t) => "<th>" + t + "</th>").join("");
  const body = rows
    .map(
      (row, i) =>
        "<tr" +
        (action ? ' data-row="' + i + '" tabindex="0"' : "") +
        ">" +
        row.map((col) => "<td>" + col + "</td>").join("") +
        "</tr>",
    )
    .join("");
  return (
    "<table><thead><tr>" +
    head +
    "</tr></thead><tbody>" +
    body +
    "</tbody></table>"
  );
}
function sourceRows() {
  return catalog.options.filter((r) => r.scope === $("scope").value);
}
function setTimes(all) {
  const rows = sourceRows();
  const last = Math.max(...rows.map((r) => r.last));
  from =
    date(all ? Math.min(...rows.map((r) => r.first)) : last).slice(0, 10) +
    "T00:00:00";
  to = date(last + 86400000).slice(0, 10) + "T00:00:00";
}
function changeSource() {
  $("service").innerHTML =
    '<option value="">All services</option>' +
    options(sourceRows().map((r) => r.service));
  setTimes(false);
  $("term").value = "";
  $("level").value = "";
  show();
}
async function init() {
  catalog = await api("catalog");
  $("scope").innerHTML = options([
    ...new Set(catalog.options.map((r) => r.scope)),
  ]);
  $("engine").textContent = catalog.ai
    ? "Qwen3 4B · Local"
    : "Local query mode";
  changeSource();
}
async function show(next = view, requestedPage = 0) {
  const request = ++generation;
  page = requestedPage;
  view = next;
  notice();
  chartDrawers = [];
  for (const name in titles) $(name).hidden = view !== name;
  document
    .querySelectorAll("nav button")
    .forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  $("title").textContent = titles[view];
  $("filters").hidden = ["metrics", "sources"].includes(view);
  $("refresh").hidden = view !== "sources";
  const start = ms(from),
    end = ms(to);
  if (view === "overview") $("overview").setAttribute("aria-busy", "true");
  const single = date(start).slice(0, 10) === date(end - 1).slice(0, 10);
  $("range").textContent = single
    ? day(start)
    : day(start) + " – " + day(end - 1);
  $("meta").textContent =
    (single
      ? time(start) +
        " – " +
        (time(end) === "00:00:00" ? "24:00:00" : time(end))
      : stamp(start) + " – " + stamp(end)) + " MYT · Imported events";
  try {
    const params = new URLSearchParams(filter());
    if (view === "overview") {
      const data = await api("summary?" + params);
      if (request === generation) {
        renderOverview(data);
        $("overview").removeAttribute("aria-busy");
      }
    } else if (view === "explorer") {
      params.set("page", page);
      params.set("level", $("level").value);
      params.set("search", $("term").value);
      const data = await api("events?" + params);
      if (request === generation) renderEvents(data);
    } else if (view === "sources") renderFiles();
    else {
      const data = await api("metrics");
      if (request === generation) renderMetrics(data);
    }
    icons();
  } catch (error) {
    if (request === generation) notice(error.message);
  }
}
function plot(canvas, series, labels, small = false) {
  const draw = () => {
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      scale = devicePixelRatio || 1;
    if (!w || !h) return;
    canvas.width = w * scale;
    canvas.height = h * scale;
    const style = getComputedStyle(canvas);
    const color = (name) => style.getPropertyValue(name).trim();
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    const left = small ? 0 : 49,
      right = w - (small ? 0 : 10),
      bottom = h - (small ? 1 : 28);
    const max = Math.max(1e-6, ...series.map((s) => Math.max(...s.values)));
    const ceiling = max >= 4 ? Math.ceil(max / 4) * 4 : max === 1e-6 ? 1 : max;
    const x = (i) =>
      left + ((right - left) * i) / Math.max(1, labels.length - 1);
    const y = (v) => bottom - ((bottom - 7) * v) / ceiling;
    if (!small) {
      ctx.font = "12px Inter, sans-serif";
      ctx.fillStyle = color("--dim");
      for (let i = 0; i <= 4; i++) {
        const v = (ceiling * i) / 4;
        ctx.textAlign = "right";
        ctx.fillText(
          v >= 10000 ? (v / 1000).toFixed(1) + "k" : String(+v.toPrecision(3)),
          left - 9,
          y(v) + 4,
        );
        ctx.strokeStyle = color("--line");
        ctx.beginPath();
        ctx.moveTo(left, y(v));
        ctx.lineTo(right, y(v));
        ctx.stroke();
      }
      const count = Math.min(
        labels.length,
        Math.max(2, Math.floor((w - left) / 93)),
      );
      for (let i = 0; i < count; i++) {
        const k = Math.round(
          ((labels.length - 1) * i) / Math.max(1, count - 1),
        );
        ctx.textAlign = i === 0 ? "left" : i === count - 1 ? "right" : "center";
        ctx.fillText(labels[k], x(k), h - 4);
      }
    }
    for (const s of series) {
      const stroke = color(s.color);
      const gradient = ctx.createLinearGradient(0, 0, 0, bottom);
      gradient.addColorStop(0, stroke + "45");
      gradient.addColorStop(1, stroke + "04");
      ctx.beginPath();
      s.values.forEach((v, i) =>
        i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)),
      );
      if (s.values.length === 1) ctx.lineTo(right, y(s.values[0]));
      ctx.strokeStyle = stroke;
      ctx.lineWidth = small ? 1.7 : 2;
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.lineTo(right, bottom);
      ctx.lineTo(left, bottom);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
    }
    if (small) return;
    const tip = canvas.nextElementSibling;
    canvas.onmousemove = (e) => {
      const i = Math.min(
        labels.length - 1,
        Math.max(
          0,
          Math.round(
            ((e.offsetX - left) / (right - left)) * (labels.length - 1),
          ),
        ),
      );
      tip.hidden = false;
      tip.textContent =
        labels[i] +
        " MYT\n" +
        series
          .map(
            (s) =>
              s.name +
              "  " +
              s.values[i].toLocaleString("en-US", { maximumFractionDigits: 6 }),
          )
          .join("\n");
      tip.style.left =
        Math.max(0, Math.min(w - tip.offsetWidth, x(i) + 10)) + "px";
    };
    canvas.onmouseleave = () => (tip.hidden = true);
  };
  chartDrawers.push(draw);
  draw();
}
function renderOverview(data) {
  const slots = Math.ceil((data.end - data.start) / data.width);
  const points = Array.from({ length: slots }, () => ({
    n: 0,
    errors: 0,
    warnings: 0,
    active: 0,
  }));
  data.activity.forEach((row) => (points[row.bucket] = row));
  const last = data.activity.at(-1)?.bucket;
  if (last !== undefined) {
    points.splice(last + 1);
    $("meta").textContent +=
      " · Last event " + stamp(Math.max(...data.services.map((s) => s.last)));
  }
  const labels = points.map((_, i) => {
    const t = data.start + i * data.width;
    if (data.width >= 86400000) return date(t).slice(5, 10);
    if (data.end - data.start > 86400000)
      return date(t).slice(5, 10) + " " + time(t).slice(0, 5);
    return time(t).slice(0, data.width < 60000 ? 8 : 5);
  });
  const sum = (key) => data.services.reduce((total, s) => total + s[key], 0);
  const cards = [
    ["Log events", sum("n"), "scroll-text", "--blue", "n"],
    ["Errors", sum("errors"), "circle-alert", "--red", "errors"],
    ["Warnings", sum("warnings"), "triangle-alert", "--gold", "warnings"],
    ["Active services", data.services.length, "boxes", "--green", "services"],
  ];
  $("stats").innerHTML = cards
    .map(
      ([name, value, symbol, color]) =>
        '<article><div class="kpi" style="--accent:var(' +
        color +
        ')">' +
        icon(symbol) +
        name +
        '</div><div class="kpiValue"><span class="number">' +
        n(value) +
        '</span><canvas class="spark" aria-hidden="true"></canvas></div></article>',
    )
    .join("");
  document.querySelectorAll(".spark").forEach((el, i) => {
    const key = cards[i][4];
    const values =
      key === "services"
        ? points.map((r) => r.active)
        : points.map((r) => r[key]);
    if (values.length) plot(el, [{ values, color: cards[i][3] }], values, true);
  });
  plot(
    $("chart"),
    [
      {
        name: "Warnings",
        values: points.map((r) => r.warnings),
        color: "--gold",
      },
      { name: "Errors", values: points.map((r) => r.errors), color: "--red" },
    ],
    labels,
  );
  const top = data.services.filter((s) => s.errors > 0).slice(0, 5);
  $("rankLabel").textContent = top.length ? "Top " + top.length : "";
  $("rank").innerHTML =
    top
      .map(
        (s) =>
          '<button class="rankRow"><div><span>' +
          esc(s.service) +
          "</span><b>" +
          n(s.errors) +
          '</b></div><div class="track"><i style="width:' +
          (s.errors / top[0].errors) * 100 +
          '%"></i></div></button>',
      )
      .join("") || empty;
  document
    .querySelectorAll(".rankRow")
    .forEach(
      (button, i) =>
        (button.onclick = () => drill(top[i].service, "Error", "")),
    );
  $("patterns").innerHTML = table(
    ["Pattern", "Service", "Level", "Events", "Last seen · MYT"],
    data.issues.map((r) => [
      esc(r.issue) + "<small>" + esc(r.component) + "</small>",
      esc(r.service),
      pill(r.level),
      "<b>" + n(r.n) + "</b>",
      esc(stamp(r.last)),
    ]),
    true,
  );
  $("patterns")
    .querySelectorAll("tr[data-row]")
    .forEach((row, i) => {
      const issue = data.issues[i];
      row.onclick = () => drill(issue.service, issue.level, issue.issue);
      row.onkeydown = (e) => {
        if (e.key === "Enter") row.click();
      };
    });
}
function drill(service, level, term) {
  $("service").value = service;
  $("term").value = term;
  $("level").value = level;
  show("explorer");
  window.scrollTo(0, 0);
}
function renderEvents({ rows, more }) {
  $("events").innerHTML = table(
    ["Time · MYT", "Level", "Service", "Indexed event", "Source file / row"],
    rows.map((r) => [
      esc(stamp(r.t)),
      pill(r.level),
      esc(r.service) + "<small>" + esc(r.pod) + "</small>",
      esc(r.issue || r.component) +
        (r.issue ? "<small>" + esc(r.component) + "</small>" : ""),
      esc(r.source) + "<small>Row " + n(r.line) + "</small>",
    ]),
  );
  $("page").textContent = "Page " + (page + 1);
  $("prev").disabled = !page;
  $("next").disabled = !more;
}
function renderFiles() {
  $("meta").textContent =
    catalog.files.length +
    " local files · Server timestamps interpreted as UTC, displayed in MYT";
  $("totalSize").textContent =
    (catalog.files.reduce((total, f) => total + f.size, 0) / 1048576).toFixed(
      1,
    ) + " MB";
  $("files").innerHTML = table(
    ["Filename", "Folder", "Size", "Records", "Skipped"],
    catalog.files.map((f) => [
      esc(f.name),
      esc(f.origin),
      (f.size / 1048576).toFixed(2) + " MB",
      n(f.records),
      n(f.skipped),
    ]),
  );
}
function renderMetrics(rows) {
  $("meta").textContent =
    "Grafana CSV exports · Each chart shows its available range in MYT";
  const groups = Object.values(
    Object.groupBy(rows, (r) => r.service + " " + r.measure),
  );
  $("metrics").innerHTML =
    groups
      .map((series) => {
        const first = series[0],
          last = series.at(-1);
        return (
          '<article><div class="subhead"><h2>' +
          esc(first.service) +
          "</h2><b>" +
          esc(first.measure) +
          "</b></div><p>" +
          stamp(first.t) +
          " – " +
          stamp(last.t) +
          '</p><div class="plot"><canvas></canvas><div class="tooltip" hidden></div></div><p>Latest ' +
          n(last.value) +
          " " +
          esc(last.unit) +
          "</p></article>"
        );
      })
      .join("") || empty;
  document.querySelectorAll("#metrics canvas").forEach((canvas, i) => {
    const series = groups[i];
    plot(
      canvas,
      [
        {
          name: series[0].unit,
          color: "--green",
          values: series.map((r) => r.value),
        },
      ],
      series.map((r) => stamp(r.t).slice(5, 16)),
    );
  });
}
function openChat() {
  $("context").textContent = [
    filter().scope,
    filter().service || "All services",
    from.replace("T", " ") + " – " + to.replace("T", " ") + " MYT",
  ].join(" · ");
  $("chat").showModal();
  $("question").focus();
}
function message(text, user = false) {
  const box = document.createElement("div");
  box.className = "message" + (user ? " user" : "");
  box.textContent = text;
  $("messages").append(box);
  box.scrollIntoView({ block: "end" });
  return box;
}
async function ask(question) {
  if (!question.trim() || $("send").disabled) return;
  $("question").value = "";
  $("send").disabled = true;
  document.querySelector(".intro").hidden = true;
  message(question, true);
  const answer = message("Querying stored events…");
  try {
    const result = await api("chat", { question, filter: filter() });
    answer.textContent = result.answer;
    const info = document.createElement("small");
    info.textContent = [result.engine, result.scope]
      .filter(Boolean)
      .join(" · ");
    answer.append(info);
    if (result.filter) {
      const link = document.createElement("button");
      link.className = "link";
      link.textContent = "Explore matching events";
      link.onclick = () => {
        $("chat").close();
        const f = result.filter;
        $("scope").value = f.scope;
        $("service").innerHTML =
          '<option value="">All services</option>' +
          options(sourceRows().map((r) => r.service));
        from = f.from;
        to = f.to;
        drill(f.service || "", f.level || "", f.search || "");
      };
      answer.append(link);
    }
  } catch (error) {
    answer.textContent = error.message;
  } finally {
    $("send").disabled = false;
    answer.scrollIntoView({ block: "end" });
    $("question").focus();
  }
}
for (const q of [
  "What issues keep recurring?",
  "Which services have the most errors?",
  "When did errors peak?",
  "Show the latest warnings",
]) {
  const b = document.createElement("button");
  b.textContent = q;
  b.onclick = () => ask(q);
  $("suggestions").append(b);
}
$("openChat").onclick = openChat;
$("closeChat").onclick = () => $("chat").close();
$("askRecurring").onclick = () => {
  openChat();
  ask("What issues keep recurring?");
};
$("askForm").onsubmit = (e) => {
  e.preventDefault();
  ask($("question").value);
};
$("question").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("askForm").requestSubmit();
  }
};
$("scope").onchange = changeSource;
$("service").onchange = () => show();
$("dates").onclick = () => {
  $("from").value = from;
  $("to").value = to;
  $("picker").showModal();
};
$("closeDates").onclick = () => $("picker").close();
for (const id of ["latest", "allTime"])
  $(id).onclick = () => {
    setTimes(id === "allTime");
    $("picker").close();
    show();
  };
$("pickForm").onsubmit = (e) => {
  e.preventDefault();
  if (ms($("from").value) >= ms($("to").value))
    return alert("End time must follow start time.");
  from = $("from").value;
  to = $("to").value;
  $("picker").close();
  show();
};
$("searchForm").onsubmit = (e) => {
  e.preventDefault();
  show();
};
$("prev").onclick = () => show(view, page - 1);
$("next").onclick = () => show(view, page + 1);
$("refresh").onclick = async () => {
  $("refresh").disabled = true;
  notice("Indexing local files…");
  try {
    let result = await api("refresh", {});
    while (result.busy) {
      await new Promise((resolve) => setTimeout(resolve, 1400));
      result = await api("status");
    }
    if (result.failure) throw Error(result.failure);
    await init();
    notice("Index refreshed.");
  } catch (error) {
    notice(error.message);
  } finally {
    $("refresh").disabled = false;
  }
};
document
  .querySelectorAll("nav button")
  .forEach((btn) => (btn.onclick = () => show(btn.dataset.view)));
window.addEventListener("resize", () => chartDrawers.forEach((draw) => draw()));
document.fonts.ready.then(() => chartDrawers.forEach((draw) => draw()));
updateTheme();
init().catch((error) => notice(error.message));
