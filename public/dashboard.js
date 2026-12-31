// Management dashboard. Draws whatever GET /api/dashboard returns: it loops over
// `kpis` and `charts`, so changing the figures or metrics needs no change here.
const API_URL = "/api/dashboard";
// Made-up figures, used only while the server has no data endpoint (404).
const SAMPLE_URL = "dashboard-sample.json";
const SERIES_COLORS = 8;

const $ = (id) => document.getElementById(id);
const tooltip = $("tooltip");

/* ---------- Small DOM helpers (text always goes in as text, never HTML) ---------- */
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}
function svg(tag, attrs = {}, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  if (text != null) node.textContent = text;
  return node;
}
const seriesColor = (i) => (i < SERIES_COLORS ? `var(--series-${i + 1})` : "var(--muted)");
function key(i, extra = "") {
  const node = el("span", `key ${extra}`);
  node.style.setProperty("--c", seriesColor(i));
  return node;
}

/* ---------- Numbers and dates ---------- */
const isNumber = (v) => typeof v === "number" && Number.isFinite(v);

function digits(value, decimals) {
  const text = new Intl.NumberFormat("en-US", { maximumFractionDigits: decimals }).format(value);
  // Keeps the minus sign in front of the number inside right-to-left text.
  return value < 0 ? `\u200e${text}` : text;
}
const currencyName = (code) => (code === "IQD" ? "د.ع" : code || "");

/** One scale for a whole chart, so its figures can be compared directly. */
function scaleFor(max, unit, currency) {
  if (unit === "percent") return { divide: 1, suffix: "%", name: "نسبة مئوية" };
  const [divide, word] = max >= 1e9 ? [1e9, "مليار"] : max >= 1e6 ? [1e6, "مليون"] : max >= 1e4 ? [1e3, "ألف"] : [1, ""];
  const name = [word, unit === "currency" ? currencyName(currency) : ""].filter(Boolean).join(" ");
  return { divide, suffix: "", name: name || "العدد" };
}
function inScale(value, scale, decimals = 2) {
  return isNumber(value) ? digits(value / scale.divide, decimals) + scale.suffix : "—";
}
/** A figure on its own, e.g. { number: "2.89", unit: "مليار د.ع" }. */
function standalone(value, unit, currency) {
  if (!isNumber(value)) return { number: "—", unit: "" };
  const scale = scaleFor(Math.abs(value), unit, currency);
  return { number: inScale(value, scale), unit: unit === "percent" || scale.name === "العدد" ? "" : scale.name };
}
function monthLabel(label, withYear) {
  const match = /^(\d{4})-(\d{2})$/.exec(label);
  if (!match) return label;
  const month = new Intl.DateTimeFormat("ar-IQ", { month: "long", timeZone: "UTC" }).format(Date.UTC(match[1], match[2] - 1));
  return withYear ? `${month} ${match[1]}` : month;
}
function dayLabel(iso) {
  const match = /^(\d{4}-\d{2})-(\d{2})$/.exec(iso ?? "");
  return match ? `${Number(match[2])} ${monthLabel(match[1], true)}` : iso ?? "";
}

/* ---------- Key figures ---------- */
const ICONS = {
  up: "M6 1 11 10H1z",
  down: "M6 11 1 2h10z",
  same: "M1 5h10v2H1z",
  met: "M4.5 10.5 0.8 6.8 2.2 5.4l2.3 2.3L10 2.2l1.4 1.4z",
  missed: "M5 1h2v6.5H5zM5 9h2v2H5z",
};
function note(shape, tone, ...children) {
  const icon = svg("svg", { viewBox: "0 0 12 12", class: `icon ${tone}`, "aria-hidden": "true" });
  icon.append(svg("path", { d: ICONS[shape] }));
  return el("p", "note", icon, ...children);
}

function changeNote(kpi) {
  const { value, previous, unit, goodDirection } = kpi;
  if (!isNumber(value) || !isNumber(previous)) return null;
  const change = value - previous;
  if (change === 0) return note("same", "", "بلا تغيير عن الفترة السابقة");
  let amount;
  if (unit === "percent") amount = `${digits(Math.abs(change), 1)} نقطة مئوية`;
  else if (previous > 0) amount = `${digits(Math.abs(change / previous) * 100, 1)}%`;
  else {
    const figure = standalone(Math.abs(change), unit, kpi.currency);
    amount = `${figure.number} ${figure.unit}`.trim();
  }
  const direction = change > 0 ? "up" : "down";
  return note(direction, direction === goodDirection ? "good" : "bad",
    el("b", "", `${change > 0 ? "ارتفاع" : "انخفاض"} ${amount}`), " عن الفترة السابقة");
}

function targetNote(kpi) {
  const { value, target, unit, goodDirection } = kpi;
  if (!isNumber(value) || !isNumber(target)) return null;
  const met = goodDirection === "down" ? value <= target : value >= target;
  const figure = standalone(target, unit, kpi.currency);
  return note(met ? "met" : "missed", met ? "good" : "bad",
    el("b", "", met ? "حقق الهدف" : "لم يحقق الهدف"), ` (${`${figure.number} ${figure.unit}`.trim()})`);
}

function renderKpi(kpi) {
  const figure = standalone(kpi.value, kpi.unit, kpi.currency);
  const value = el("p", "value", figure.number);
  if (figure.unit) value.append(" ", el("small", "", figure.unit));
  return el("article", "kpi", el("h2", "", kpi.label), value, ...[changeNote(kpi), targetNote(kpi)].filter(Boolean));
}

/* ---------- Charts ---------- */
function niceTicks(min, max) {
  const span = max - min || 1;
  const power = 10 ** Math.floor(Math.log10(span / 4));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => span / s <= 5);
  const ticks = [];
  for (let i = Math.floor(min / step); ; i++) {
    ticks.push(i * step);
    if (i * step >= max) return ticks;
  }
}

/** Time runs right to left, like the text: the newest month is on the left. */
function drawTrend(plot, chart, scale) {
  const { labels, series } = chart;
  const width = plot.clientWidth;
  const height = plot.clientHeight;
  if (!width || !labels.length) return;

  const all = series.flatMap((s) => s.values).filter(isNumber);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all));
  const low = ticks[0];
  const high = ticks.at(-1);
  const box = { left: 52, right: width - 48, top: 12, bottom: height - 28 };
  const slot = (box.right - box.left) / Math.max(1, labels.length - 1);
  const x = (i) => box.right - i * slot;
  const y = (v) => box.bottom - ((v - low) / (high - low)) * (box.bottom - box.top);

  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", tabindex: "0",
    "aria-label": `${chart.title}. استخدم السهمين الأيمن والأيسر لقراءة القيم، أو افتح الجدول أدناه.` });
  // In right-to-left text, "start" anchors the text's right edge.
  const text = (tx, ty, content, anchor, cls = "") =>
    root.append(svg("text", { x: tx, y: ty, direction: "rtl", "text-anchor": anchor, class: cls }, content));

  for (const tick of ticks) {
    root.append(svg("line", { x1: box.left, x2: box.right, y1: y(tick), y2: y(tick), class: tick === 0 ? "grid zero" : "grid" }));
    text(width, y(tick) + 4, inScale(tick, scale), "start");
  }

  // Count back from the newest month so that it always has a label.
  const every = Math.ceil(84 / slot);
  for (let i = labels.length - 1; i >= 0; i -= every) text(x(i), height - 6, monthLabel(labels[i]), "middle");

  const ends = [];
  series.forEach((s, si) => {
    let d = "";
    let pen = "M";
    let last = -1;
    s.values.forEach((v, i) => {
      if (!isNumber(v)) return void (pen = "M");
      d += `${pen}${x(i)} ${y(v)}`;
      pen = "L";
      last = i;
    });
    if (last < 0) return;
    const style = `--c:${seriesColor(si)}`;
    // A month with no neighbours has no line to show it, so give it a dot.
    s.values.forEach((v, i) => {
      if (isNumber(v) && i !== last && !isNumber(s.values[i - 1]) && !isNumber(s.values[i + 1])) {
        root.append(svg("circle", { cx: x(i), cy: y(v), r: 4, class: "dot", style }));
      }
    });
    root.append(svg("path", { d, class: "line", style }), svg("circle", { cx: x(last), cy: y(s.values[last]), r: 5, class: "dot", style }));
    if (last === labels.length - 1) ends.push({ y: y(s.values[last]), value: s.values[last] });
  });
  // Skip the end values when they would overlap; the tooltip and table have them.
  ends.sort((a, b) => a.y - b.y);
  if (ends.every((end, i) => i === 0 || end.y - ends[i - 1].y >= 16)) {
    for (const end of ends) text(box.left - 10, end.y + 4, inScale(end.value, scale), "start", "end");
  }

  const cross = svg("line", { y1: box.top, y2: box.bottom, class: "cross", visibility: "hidden" });
  root.append(cross);
  let current = labels.length - 1;
  const show = (i) => {
    current = Math.max(0, Math.min(labels.length - 1, i));
    cross.setAttribute("x1", x(current));
    cross.setAttribute("x2", x(current));
    cross.setAttribute("visibility", "visible");
    const rect = root.getBoundingClientRect();
    showTooltip(rect.left + x(current), rect.top + box.top, monthLabel(labels[current], true),
      series.map((s, si) => [si, inScale(s.values[current], scale), s.label]));
  };
  const hide = () => {
    cross.setAttribute("visibility", "hidden");
    tooltip.hidden = true;
  };
  const track = (e) => show(Math.round((box.right - (e.clientX - root.getBoundingClientRect().left)) / slot));
  root.addEventListener("pointermove", track);
  root.addEventListener("pointerdown", track);
  root.addEventListener("pointerleave", hide);
  root.addEventListener("focus", () => root.matches(":focus-visible") && show(current));
  root.addEventListener("blur", hide);
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return hide();
    const step = { ArrowLeft: 1, ArrowRight: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    show(current + step);
  });
  plot.replaceChildren(root);
}

function showTooltip(anchorX, top, when, rows) {
  tooltip.replaceChildren(el("div", "when", when),
    ...rows.map(([si, value, label]) => el("div", "row", key(si), el("b", "", value), el("span", "", label))));
  tooltip.hidden = false;
  const { width } = tooltip.getBoundingClientRect();
  const beside = anchorX - width - 12 >= 8 ? anchorX - width - 12 : anchorX + 12;
  const left = Math.max(8, Math.min(beside, document.documentElement.clientWidth - width - 8));
  tooltip.style.transform = `translate(${left}px, ${Math.max(8, top)}px)`;
}

/** Every bar carries its value, so bars need no tooltip. */
function renderBars(chart, scale) {
  const all = chart.series.flatMap((s) => s.values).filter(isNumber);
  const low = Math.min(0, ...all);
  const span = Math.max(0, ...all) - low || 1;
  return el("ul", "bars", ...chart.labels.map((label, i) => el("li", "", el("div", "name", label),
    ...chart.series.map((s, si) => {
      const value = s.values[i];
      const track = el("div", "track");
      if (isNumber(value) && value !== 0) {
        const fill = el("div", value < 0 ? "fill negative" : "fill");
        fill.style.setProperty("--c", seriesColor(si));
        fill.style.insetInlineStart = `${((Math.min(value, 0) - low) / span) * 100}%`;
        fill.style.width = `${(Math.abs(value) / span) * 100}%`;
        track.append(fill);
      }
      return el("div", "bar", track, el("span", "amount", inScale(value, scale)));
    }))));
}

function renderTable(chart, scale) {
  const trend = chart.kind === "trend";
  const heading = (text, scope) => {
    const th = el("th", "", text);
    th.scope = scope;
    return th;
  };
  const table = el("table", "",
    el("thead", "", el("tr", "", heading(trend ? "الشهر" : "البند", "col"), ...chart.series.map((s) => heading(s.label, "col")))),
    el("tbody", "", ...chart.labels.map((label, i) => el("tr", "",
      heading(trend ? monthLabel(label, true) : label, "row"),
      ...chart.series.map((s) => el("td", "", inScale(s.values[i], scale)))))));
  return el("details", "", el("summary", "", "عرض الأرقام في جدول"), el("div", "table-wrap", table));
}

const resizer = new ResizeObserver((entries) => {
  tooltip.hidden = true;
  for (const entry of entries) entry.target.redraw?.();
});

function renderChart(chart, currency) {
  const all = chart.series.flatMap((s) => s.values).filter(isNumber);
  const scale = scaleFor(Math.max(0, ...all.map(Math.abs)), chart.unit, currency);
  const trend = chart.kind === "trend";
  const card = el("article", "chart", el("h2", "", chart.title), el("p", "unit", scale.name));
  if (chart.series.length > 1) {
    card.append(el("ul", "legend", ...chart.series.map((s, i) => el("li", "", key(i, trend ? "" : "box"), s.label))));
  }
  if (!all.length) card.append(el("p", "message", "لا توجد بيانات لهذا الرسم."));
  else if (trend) {
    const plot = el("div", "plot");
    plot.redraw = () => drawTrend(plot, chart, scale);
    resizer.observe(plot); // also fires once at the start, which draws it
    card.append(plot);
  } else card.append(renderBars(chart, scale));
  if (all.length) card.append(renderTable(chart, scale));
  return card;
}

/* ---------- Loading ---------- */
async function fetchData() {
  let res = await fetch(API_URL, { cache: "no-store" });
  // Only a missing endpoint falls back. Any other failure must show as an error,
  // so sample figures never stand in for real ones.
  const fallback = res.status === 404;
  if (fallback) res = await fetch(SAMPLE_URL);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) {
    throw Object.assign(new Error(body?.error || "تعذّر تحميل بيانات اللوحة."), { needCode: Boolean(body?.needCode) });
  }
  return fallback ? { ...body, sample: true } : body;
}

function render(data) {
  if (data.title) $("title").textContent = document.title = data.title;
  $("asOf").textContent = data.asOf ? `البيانات لغاية ${dayLabel(data.asOf)}` : "";
  $("sampleNote").hidden = data.sample !== true;
  $("kpis").replaceChildren(...(data.kpis ?? []).map((kpi) => renderKpi({ ...kpi, currency: data.currency })));
  $("charts").replaceChildren(...(data.charts ?? []).map((chart) => renderChart(chart, data.currency)));
}

async function load() {
  const message = $("message");
  message.textContent = "جارٍ تحميل البيانات…";
  message.hidden = false;
  $("retry").hidden = true;
  try {
    render(await fetchData());
    message.hidden = true;
  } catch (err) {
    if (err.needCode) return void location.reload(); // sign-in expired: the server shows the code page
    console.error("dashboard:", err);
    $("kpis").replaceChildren();
    $("charts").replaceChildren();
    $("sampleNote").hidden = true;
    message.textContent = err instanceof TypeError ? "تعذّر عرض بيانات اللوحة. تأكد من الاتصال ثم أعد المحاولة." : err.message;
    $("retry").hidden = false;
  }
}

$("retry").addEventListener("click", load);
load();
