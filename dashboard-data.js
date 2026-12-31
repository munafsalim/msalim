import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDatabase } from "./dashboard-db.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_FILE = path.join(here, "data", "dashboard.sample.json");
const UNITS = ["currency", "count", "percent"];

/**
 * Where the figures come from: a JSON file, or a database when
 * DASHBOARD_SOURCE=database. Every source returns the same shape (see
 * data/README.md), and is validated below before it reaches the dashboard.
 */
async function readSource() {
  const source = process.env.DASHBOARD_SOURCE || "file";
  if (source === "database") return readDatabase();
  if (source !== "file") throw new Error(`DASHBOARD_SOURCE must be file or database, not "${source}"`);
  // Read on every request, so replacing the file needs no restart.
  const file = process.env.DASHBOARD_DATA_FILE || SAMPLE_FILE;
  // Excel and Notepad on Windows may save a byte order mark, which JSON rejects.
  return JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
}

export async function loadDashboard() {
  const data = await readSource();
  const problems = findProblems(data);
  if (problems.length) throw new Error(`invalid dashboard data: ${problems.join("; ")}`);
  return data;
}

/** List everything wrong with the data, so a bad file can be fixed in one pass. */
export function findProblems(data) {
  if (!isObject(data)) return ["the top level must be an object"];
  const problems = [];
  const check = (ok, message) => ok || problems.push(message);

  check(data.schemaVersion === 1, "schemaVersion must be 1");
  // Must be stated, so sample figures can never pass for real ones by omission.
  check(typeof data.sample === "boolean", "sample must be true or false");
  check(isText(data.title), "title must be text");
  check(/^\d{4}-\d{2}-\d{2}$/.test(data.asOf), "asOf must be YYYY-MM-DD");
  check(isText(data.currency), "currency must be text");

  const checkList = (list, name, checkEntry) => {
    if (!Array.isArray(list)) return check(false, `${name} must be a list`);
    const ids = new Set();
    list.forEach((entry, i) => {
      const where = `${name}[${i}]`;
      if (!isObject(entry)) return check(false, `${where} must be an object`);
      check(isText(entry.id) && !ids.has(entry.id), `${where}.id must be unique text`);
      ids.add(entry.id);
      checkEntry(entry, where);
    });
  };
  const checkUnit = (unit, where) => check(UNITS.includes(unit), `${where}.unit must be one of ${UNITS.join(", ")}`);

  checkList(data.kpis, "kpis", (kpi, where) => {
    check(isText(kpi.label), `${where}.label must be text`);
    checkUnit(kpi.unit, where);
    check(["up", "down"].includes(kpi.goodDirection), `${where}.goodDirection must be up or down`);
    for (const key of ["value", "previous", "target"]) {
      check(isNumberOrNull(kpi[key]), `${where}.${key} must be a number or null`);
    }
  });

  checkList(data.charts, "charts", (chart, where) => {
    check(isText(chart.title), `${where}.title must be text`);
    checkUnit(chart.unit, where);
    check(["trend", "breakdown"].includes(chart.kind), `${where}.kind must be trend or breakdown`);

    const labels = Array.isArray(chart.labels) ? chart.labels : [];
    check(labels.length > 0 && labels.every(isText), `${where}.labels must be a non-empty list of text`);
    if (chart.kind === "trend") {
      check(labels.every((l) => /^\d{4}-(0[1-9]|1[0-2])$/.test(l)), `${where}.labels must be YYYY-MM`);
      check(labels.every((l, i) => i === 0 || labels[i - 1] < l), `${where}.labels must be oldest first, without repeats`);
    }
    checkList(chart.series, `${where}.series`, (series, at) => {
      check(isText(series.label), `${at}.label must be text`);
      check(
        Array.isArray(series.values) && series.values.length === labels.length && series.values.every(isNumberOrNull),
        `${at}.values must hold ${labels.length} numbers or nulls, one per label`,
      );
    });
  });
  return problems;
}

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.trim() !== "";
const isNumberOrNull = (v) => v === null || Number.isFinite(v);
