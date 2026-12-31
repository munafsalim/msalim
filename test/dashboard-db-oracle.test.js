import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { connectOracle } from "../dashboard-db-oracle.js";

const settings = { host: "db.example", database: "SERVICE", user: "u", password: "p", timeoutMs: 1234 };

/** Records what the driver is asked to do; `answer` replies to each statement. */
function fakeDriver(answer) {
  const log = [];
  const connection = {
    set callTimeout(ms) { log.push(["timeout", ms]); },
    execute: async (sql) => (log.push(["execute", sql]), answer(sql)),
    close: async () => log.push(["close"]),
  };
  return { log, OUT_FORMAT_OBJECT: 1, getConnection: async (options) => (log.push(["connect", options.connectString]), connection) };
}

test("sets the time limit and a read-only transaction before any query", async () => {
  const driver = fakeDriver(() => ({ rows: [{ VALUE: 1 }] }));
  const db = await connectOracle(settings, driver);
  assert.deepEqual(await db.query("SELECT 1 AS value FROM dual"), [{ VALUE: 1 }]);
  await db.close();
  assert.deepEqual(driver.log, [
    ["connect", "db.example:1521/SERVICE"],
    ["timeout", 1234],
    ["execute", "SET TRANSACTION READ ONLY"],
    ["execute", "SELECT 1 AS value FROM dual"],
    ["close"],
  ]);
});

test("closes the connection when it cannot be made read-only", async () => {
  const driver = fakeDriver(() => { throw new Error("refused"); });
  await assert.rejects(connectOracle(settings, driver), /refused/);
  assert.deepEqual(driver.log.at(-1), ["close"]);
});

test("refuses a result too large for a chart", async () => {
  const driver = fakeDriver((sql) => ({ rows: sql.startsWith("SET") ? undefined : Array(1001).fill({}) }));
  const db = await connectOracle(settings, driver);
  await assert.rejects(db.query("SELECT a FROM t"), /more than 1000 rows/);
});

test("the real driver loads and reports an unreachable database", async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  await assert.rejects(connectOracle({ ...settings, host: "127.0.0.1", port }), /ECONNREFUSED|NJS-503/);
});
