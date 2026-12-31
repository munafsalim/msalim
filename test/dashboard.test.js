import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { findProblems } from "../dashboard-data.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const readSample = async () => JSON.parse(await readFile(path.join(root, "data/dashboard.sample.json"), "utf8"));

async function freePort() {
  const probe = createServer().listen(0);
  await new Promise((resolve) => probe.once("listening", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Start the real server and return a function that requests the endpoint. */
async function start(t, env = {}) {
  const port = await freePort();
  const clean = { ...process.env };
  for (const key of ["ACCESS_CODE", "DASHBOARD_DATA_FILE", "DASHBOARD_SOURCE", "RENDER", "SPACE_ID"]) delete clean[key];
  const server = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: { ...clean, ...env, PORT: String(port) },
    stdio: ["ignore", "pipe", "ignore"],
  });
  t.after(() => server.kill());
  await new Promise((resolve, reject) => {
    server.stdout.once("data", resolve);
    server.once("exit", (code) => reject(new Error(`server exited with ${code}`)));
  });
  return (headers) => fetch(`http://localhost:${port}/api/dashboard`, { headers });
}

test("serves the sample figures, marked as samples", async (t) => {
  const get = await start(t);
  const res = await get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.sample, true);
  assert.deepEqual(body, await readSample());
});

test("requires the access code when one is set", async (t) => {
  const get = await start(t, { ACCESS_CODE: "right" });
  const denied = await get();
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).needCode, true);
  const login = await fetch(new URL("/login", denied.url), {
    method: "POST",
    body: new URLSearchParams({ code: "right" }),
    redirect: "manual",
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await get({ cookie })).status, 200);
});

test("refuses to serve figures when hosted without an access code", async (t) => {
  const get = await start(t, { RENDER: "true" });
  assert.equal((await get()).status, 503);
});

test("reads a replacement file on each request, and never falls back to samples", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dashboard-"));
  t.after(() => rm(dir, { recursive: true }));
  const file = path.join(dir, "dashboard.json");
  const get = await start(t, { DASHBOARD_DATA_FILE: file });

  assert.equal((await get()).status, 500); // missing
  await writeFile(file, "\uFEFF" + JSON.stringify({ ...(await readSample()), sample: false }));
  assert.equal((await (await get()).json()).sample, false);
  await writeFile(file, "{ broken");
  const broken = await get();
  assert.equal(broken.status, 500);
  assert.deepEqual(Object.keys(await broken.json()), ["error"]);
});

test("a database that is not set up gives an error, not samples", async (t) => {
  const get = await start(t, { DASHBOARD_SOURCE: "database" });
  const res = await get();
  assert.equal(res.status, 500);
  assert.deepEqual(Object.keys(await res.json()), ["error"]);
});

test("reports each problem in a bad file", async () => {
  const data = await readSample();
  assert.deepEqual(findProblems(data), []);
  delete data.sample;
  data.kpis[0].value = "1,000";
  data.kpis[1].id = "revenue";
  delete data.kpis[2].target;
  data.charts[0].series[0].values.pop();
  data.charts[1].labels.reverse();
  const problems = findProblems(data).join("\n");
  const expected = ["sample", "kpis[0].value", "kpis[1].id", "kpis[2].target", "charts[0].series[0].values", "charts[1].labels"];
  for (const part of expected) {
    assert.ok(problems.includes(part), part);
  }
  assert.equal(findProblems(null).length, 1);
  assert.ok(findProblems({}).length > 1);
});
