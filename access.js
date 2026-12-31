import crypto from "node:crypto";
import express from "express";

// One shared access code guards every page, file and API route. Entering it once
// sets a signed cookie, so page loads and fetch() calls are both covered.
const ACCESS_CODE = (process.env.ACCESS_CODE || "").trim();
const HOSTED = Boolean(process.env.SPACE_ID || process.env.RENDER);
const COOKIE = "access";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const NO_CODE = "التطبيق مرفوع بدون رمز دخول. ضيف ACCESS_CODE بإعدادات الاستضافة.";
const WRONG_CODE = "رمز الدخول غلط.";
const NEED_CODE = "لازم تدخل رمز الدخول.";

/** Without a code, only this computer may connect (undefined = all interfaces). */
export const listenHost = ACCESS_CODE || HOSTED ? undefined : "127.0.0.1";

const sha256 = (value) => crypto.createHash("sha256").update(value).digest();
const sameText = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));

// Signed with the code itself: changing ACCESS_CODE signs everyone out.
const sign = (expires) => crypto.createHmac("sha256", ACCESS_CODE).update(expires).digest("hex");

function hasValidCookie(req) {
  const pair = (req.get("cookie") ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  const [expires, signature] = (pair?.slice(COOKIE.length + 1) ?? "").split(".");
  return Boolean(signature) && sameText(signature, sign(expires)) && Number(expires) > Date.now();
}

/** Keep the post-login redirect on this site. */
function localPath(next) {
  try {
    const url = new URL(String(next ?? "/"), "http://local");
    if (url.origin === "http://local") return url.pathname.replace(/^\/+/, "/") + url.search;
  } catch { /* fall through */ }
  return "/";
}

function loginPage(next, error = "") {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>رمز الدخول</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 18px; background: #0b0f1e; color: #eef1fb; font-family: "Segoe UI", Tahoma, "Noto Sans Arabic", system-ui, sans-serif; }
    form { width: 100%; max-width: 340px; display: grid; gap: 14px; padding: 24px; background: #151b33; border: 1px solid #2a335c; border-radius: 16px; }
    label { font-weight: 700; }
    input, button { width: 100%; padding: 12px; border-radius: 10px; font: inherit; }
    input { background: #0b0f1e; color: inherit; border: 1px solid #2a335c; }
    button { background: #6f86d6; color: #0b0f1e; border: 0; font-weight: 700; cursor: pointer; }
    p { margin: 0; color: #ff8a93; }
  </style>
</head>
<body>
  <form method="post" action="/login?next=${encodeURIComponent(next)}">
    <label for="code">اكتب رمز الدخول</label>
    <input id="code" name="code" type="password" autocomplete="current-password" required autofocus>
    ${error && `<p role="alert">${error}</p>`}
    <button type="submit">دخول</button>
  </form>
</body>
</html>`;
}

/** Mount before anything else: routes added after it are protected automatically. */
export const requireAccess = express.Router();

requireAccess.use((req, res, next) => {
  // Protected responses must not be reused by a shared cache or CDN.
  res.set("Cache-Control", "private, no-cache");
  if (!ACCESS_CODE && HOSTED) return res.status(503).json({ error: NO_CODE });
  next();
});

if (ACCESS_CODE) {
  requireAccess.post("/login", express.urlencoded({ extended: false, limit: "2kb" }), (req, res) => {
    const next = localPath(req.query.next);
    if (!sameText(String(req.body?.code ?? "").trim(), ACCESS_CODE)) {
      return res.status(401).send(loginPage(next, WRONG_CODE));
    }
    const expires = String(Date.now() + MAX_AGE_MS);
    res.cookie(COOKIE, `${expires}.${sign(expires)}`, {
      httpOnly: true,
      maxAge: MAX_AGE_MS,
      secure: HOSTED,
      // Hugging Face shows the app inside a frame on another site, where a
      // "lax" cookie would never be sent back.
      ...(process.env.SPACE_ID ? { sameSite: "none", partitioned: true } : { sameSite: "lax" }),
    });
    res.redirect(303, next);
  });

  requireAccess.use((req, res, next) => {
    if (hasValidCookie(req)) return req.path === "/login" ? res.redirect(303, "/") : next();
    if (req.method === "GET" && req.get("accept")?.includes("text/html")) {
      return res.status(401).send(loginPage(localPath(req.originalUrl)));
    }
    res.status(401).json({ error: NEED_CODE, needCode: true });
  });
}
