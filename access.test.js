import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { after, before, test } from "node:test";

const CODE = "رمز-test-123";
const HTML = { accept: "text/html" };
const children = [];
let claude;
let base;

async function start(env) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const { ACCESS_CODE, RENDER, SPACE_ID, ...clean } = process.env;
  const child = spawn(process.execPath, ["server.js"], {
    cwd: import.meta.dirname,
    env: { ...clean, ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${claude.address().port}`, PORT: port, ...env },
  });
  children.push(child);
  await new Promise((resolve, reject) => {
    child.stdout.once("data", resolve);
    child.once("exit", () => reject(new Error("server did not start")));
  });
  return `http://127.0.0.1:${port}`;
}

const login = (url, code, next = "/") =>
  fetch(`${url}/login?next=${encodeURIComponent(next)}`, {
    method: "POST", redirect: "manual", body: new URLSearchParams({ code }),
  });
const cookieOf = (res) => res.headers.get("set-cookie").split(";")[0];
const chat = (url, headers = {}) =>
  fetch(`${url}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ messages: [{ role: "user", text: "hi" }] }),
  });

before(async () => {
  // Stands in for the Claude API and streams one short reply.
  claude = http.createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "text/event-stream");
    for (const event of [
      { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello there" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
      { type: "message_stop" },
    ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  await new Promise((resolve) => claude.listen(0, "127.0.0.1", resolve));
  base = await start({ ACCESS_CODE: CODE });
});

after(() => {
  children.forEach((c) => c.kill());
  claude.close();
});

test("pages, files, unknown paths and the API are refused without the code", async () => {
  for (const path of ["/", "/index.html", "/app.js", "/style.css", "/nope", "/%61pp.js", "//app.js", "/LOGIN"]) {
    for (const headers of [HTML, {}]) {
      const res = await fetch(base + path, { headers });
      assert.equal(res.status, 401, path);
      assert.doesNotMatch(await res.text(), /callBtn|SpeechRecognition|--panel/, path);
    }
  }
  const res = await chat(base, { "x-access-code": "wrong" });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).needCode, true);
});

test("a wrong code or a forged or expired cookie is refused", async () => {
  const wrong = await login(base, "nope");
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("set-cookie"), null);

  const [expires, signature] = cookieOf(await login(base, CODE)).slice("access=".length).split(".");
  for (const value of ["", "x", ".", `${expires}.`, `${Number(expires) + 1}.${signature}`, `1.${signature}`]) {
    assert.equal((await fetch(base, { headers: { cookie: `access=${value}` } })).status, 401, value);
  }
});

test("the right code opens pages and the assistant still answers", async () => {
  const res = await login(base, ` ${CODE} `, "/index.html?a=1");
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/index.html?a=1");
  assert.match(res.headers.get("set-cookie"), /HttpOnly/);

  const cookie = cookieOf(res);
  for (const path of ["/", "/app.js", "/style.css"]) {
    const page = await fetch(base + path, { headers: { cookie } });
    assert.equal(page.status, 200, path);
    assert.equal(page.headers.get("cache-control"), "private, no-cache");
  }
  const reply = await chat(base, { cookie });
  assert.equal(reply.status, 200);
  assert.equal(await reply.text(), "hello there");
});

test("the redirect after login never leaves the site", async () => {
  for (const next of ["https://evil.example/", "//evil.example", "/\\evil.example", "/.//evil.example"]) {
    const { headers } = await login(base, CODE, next);
    assert.match(headers.get("location"), /^\/(?![/\\])/, next);
  }
});

test("a hosted app with no code serves nothing", async () => {
  const url = await start({ RENDER: "true" });
  assert.equal((await fetch(url, { headers: HTML })).status, 503);
  assert.equal((await chat(url)).status, 503);
});

test("hosted cookies are secure, and work inside the Hugging Face frame", async () => {
  const render = await login(await start({ RENDER: "true", ACCESS_CODE: CODE }), CODE);
  assert.match(render.headers.get("set-cookie"), /Secure; SameSite=Lax/);
  const space = await login(await start({ SPACE_ID: "a/b", ACCESS_CODE: CODE }), CODE);
  assert.match(space.headers.get("set-cookie"), /Partitioned/);
  assert.match(space.headers.get("set-cookie"), /Secure; .*SameSite=None/);
});

test("a local run with no code stays open on this computer", async () => {
  assert.equal((await fetch(await start({}))).status, 200);
});
