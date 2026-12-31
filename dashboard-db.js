import { readFile } from "node:fs/promises";
import { connectOracle } from "./dashboard-db-oracle.js";

// Database types the dashboard can connect to. Each entry is a function
//   connect({ host, port, database, user, password, timeoutMs })
// that opens a read-only session and returns { query(sql) → rows, close() }.
// The driver must also stop waiting for the database after timeoutMs.
const DRIVERS = { oracle: connectOracle };

const TIMEOUT_MS = 30_000;
// The figures are monthly, so the database is asked at most once in this time,
// however many people have the dashboard open.
const CACHE_MS = 5 * 60_000;

const FORBIDDEN =
  /\b(insert|update|delete|merge|replace|into|create|alter|drop|truncate|rename|grant|revoke|exec|execute|call|begin|declare|commit|rollback|set|lock|shutdown)\b/i;

/**
 * Second line of defence only: a SELECT can still call a function that writes.
 * What truly guarantees read-only access is a database account without write rights.
 * Checked on the raw text, so a forbidden word is refused even inside quotes.
 */
export function assertReadOnly(sql) {
  if (typeof sql !== "string" || !/^\s*(select|with)\b/i.test(sql)) throw new Error("only SELECT queries are allowed");
  if (/;|--|\/\*/.test(sql)) throw new Error("a query must be one statement, without ; or comments");
  const word = sql.match(FORBIDDEN)?.[0];
  if (word) throw new Error(`"${word}" is not allowed in a query`);
}

/** Run the queries in a definition (see data/README.md) and build the dashboard data. */
export async function buildFromQueries(definition, connect) {
  const { asOfSql, kpis = [], charts = [], title, currency } = definition;
  // Check everything before connecting, so one bad query means none are run.
  for (const [name, sql] of [["asOf", asOfSql], ...[...kpis, ...charts].map((e) => [e.id, e.sql])]) {
    try {
      assertReadOnly(sql);
    } catch (err) {
      throw new Error(`query "${name}": ${err.message}`);
    }
  }

  const db = await connect();
  try {
    // One at a time, to stay light on the database.
    const run = async (name, sql) => {
      const rows = await db.query(sql).catch((err) => {
        throw new Error(`query "${name}" failed: ${err?.message ?? err}`);
      });
      if (!rows.length) throw new Error(`query "${name}" returned no rows`);
      return rows.map(lowerKeys);
    };
    const data = { schemaVersion: 1, sample: false, title, asOf: null, currency, kpis: [], charts: [] };
    data.asOf = (await run("asOf", asOfSql))[0].as_of;
    for (const { sql, ...kpi } of kpis) {
      const [row] = await run(kpi.id, sql);
      data.kpis.push({ ...kpi, value: number(row.value), previous: number(row.previous), target: number(row.target) });
    }
    for (const { sql, series, ...chart } of charts) {
      const rows = await run(chart.id, sql);
      data.charts.push({
        ...chart,
        labels: rows.map((row) => row.label),
        series: series.map(({ column, ...entry }) => {
          const key = column.toLowerCase();
          if (!(key in rows[0])) throw new Error(`query "${chart.id}" has no column "${column}"`);
          return { ...entry, values: rows.map((row) => number(row[key])) };
        }),
      });
    }
    return data;
  } finally {
    await db.close();
  }
}

/** Share one load between simultaneous requests and keep its result for a while. */
export function cached(load, ms = CACHE_MS) {
  let current;
  let expires = 0;
  return () => {
    if (!current || Date.now() >= expires) {
      expires = Infinity; // until this load finishes
      const mine = (current = load());
      mine.then(() => (expires = Date.now() + ms), () => (current = undefined));
    }
    return current;
  };
}

export const readDatabase = cached(async () => {
  const env = process.env;
  const type = env.DASHBOARD_DB_TYPE;
  if (!Object.hasOwn(DRIVERS, type ?? "")) throw new Error(`database type "${type ?? ""}" is not supported`);
  for (const key of ["HOST", "NAME", "USER", "PASSWORD", "QUERIES_FILE"]) {
    if (!env[`DASHBOARD_DB_${key}`]) throw new Error(`DASHBOARD_DB_${key} is not set`);
  }
  const text = await readFile(env.DASHBOARD_DB_QUERIES_FILE, "utf8");
  return buildFromQueries(JSON.parse(text.replace(/^\uFEFF/, "")), () =>
    DRIVERS[type]({
      host: env.DASHBOARD_DB_HOST,
      port: env.DASHBOARD_DB_PORT ? Number(env.DASHBOARD_DB_PORT) : undefined,
      database: env.DASHBOARD_DB_NAME,
      user: env.DASHBOARD_DB_USER,
      password: env.DASHBOARD_DB_PASSWORD,
      timeoutMs: TIMEOUT_MS,
    }),
  );
});

// Databases differ in the case of column names, and some return large numbers as text.
const lowerKeys = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v]));
const number = (v) => (v == null ? null : typeof v === "string" && v.trim() === "" ? NaN : Number(v));
