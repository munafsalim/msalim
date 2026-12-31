import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { findProblems } from "../dashboard-data.js";
import { assertReadOnly, buildFromQueries, cached } from "../dashboard-db.js";

// SQLite, built into Node.js, stands in for the real database.
function standIn(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE months (m TEXT, revenue INTEGER, expenses INTEGER);
    INSERT INTO months VALUES ('2026-10', 100, 70), ('2026-11', 120, NULL)`);
  const calls = { queries: 0, closed: 0 };
  const connect = async () => ({
    query: async (sql) => (calls.queries++, db.prepare(sql).all()),
    close: async () => calls.closed++,
  });
  return { connect, calls };
}

const definition = () => ({
  title: "t",
  currency: "IQD",
  asOfSql: "SELECT '2026-11-30' AS AS_OF",
  kpis: [{ id: "r", label: "r", unit: "currency", goodDirection: "up", sql: "SELECT '120' AS VALUE, 100 AS previous, NULL AS target" }],
  charts: [{
    id: "c", title: "c", kind: "trend", unit: "currency",
    sql: "SELECT m AS LABEL, revenue, expenses FROM months ORDER BY m",
    series: [{ id: "r", label: "r", column: "REVENUE" }, { id: "e", label: "e", column: "expenses" }],
  }],
});

test("builds valid, non-sample data from queries and closes the connection", async (t) => {
  const { connect, calls } = standIn(t);
  const data = await buildFromQueries(definition(), connect);
  assert.deepEqual(findProblems(data), []);
  assert.equal(data.sample, false);
  assert.deepEqual([data.kpis[0].value, data.kpis[0].previous, data.kpis[0].target], [120, 100, null]);
  assert.deepEqual(data.charts[0].labels, ["2026-10", "2026-11"]);
  assert.deepEqual(data.charts[0].series.map((s) => s.values), [[100, 120], [70, null]]);
  assert.ok(!JSON.stringify(data).includes("SELECT"));
  assert.equal(calls.closed, 1);
});

test("runs nothing when any query could write", async (t) => {
  const { connect, calls } = standIn(t);
  const bad = definition();
  bad.charts[0].sql = "DELETE FROM months";
  await assert.rejects(buildFromQueries(bad, connect), /query "c": only SELECT/);
  assert.equal(calls.queries, 0);
});

test("allows only single SELECT statements", () => {
  for (const sql of ["SELECT 1", "\n with x as (select 1 a) select a from x", "select updated_at from created_items"]) {
    assert.doesNotThrow(() => assertReadOnly(sql), sql);
  }
  for (const sql of [
    undefined, "", "UPDATE t SET a = 1", "SELECT 1; DROP TABLE t", "SELECT * INTO copy FROM t",
    "WITH x AS (SELECT 1) DELETE FROM t", "SELECT a FROM t FOR UPDATE", "SELECT 1 -- x", "SELECT 1 /* x */", "EXEC p",
  ]) {
    assert.throws(() => assertReadOnly(sql), undefined, String(sql));
  }
});

test("closes the connection and names the query when one fails", async (t) => {
  const { connect, calls } = standIn(t);
  const bad = definition();
  bad.kpis[0].sql = "SELECT value FROM missing_table";
  await assert.rejects(buildFromQueries(bad, connect), /query "r" failed/);
  bad.kpis[0].sql = "SELECT 1 AS value WHERE 1 = 0";
  await assert.rejects(buildFromQueries(bad, connect), /query "r" returned no rows/);
  const typo = definition();
  typo.charts[0].series[0].column = "revenu";
  await assert.rejects(buildFromQueries(typo, connect), /no column "revenu"/);
  assert.equal(calls.closed, 3);
});

test("shares one load between requests, and retries after a failure", async () => {
  let loads = 0;
  const get = cached(async () => {
    if (++loads === 1) throw new Error("down");
    return loads;
  }, 60_000);
  await assert.rejects(get());
  assert.deepEqual(await Promise.all([get(), get()]), [2, 2]);
  assert.equal(await get(), 2);
});
