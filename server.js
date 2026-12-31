import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { loadDashboard } from "./dashboard-data.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
// Optional shared passcode. Required when hosted publicly (e.g. a Hugging Face
// Space) so strangers who find the link cannot spend the API key.
const ACCESS_CODE = process.env.ACCESS_CODE || "";
const HOSTED = Boolean(process.env.SPACE_ID || process.env.RENDER);
const MAX_TURNS = 30;
const MAX_TURN_CHARS = 4000;

const SYSTEM = `أنت مساعد ذكي يتحدث مع المستخدم في مكالمة صوت وصورة مباشرة.

كلامك يُحوَّل إلى صوت مسموع، لذلك:
- جاوب بنفس لغة ولهجة المستخدم. إذا حچى باللهجة العراقية جاوبه بالعراقي، وإذا حچى بالإنجليزي جاوبه بالإنجليزي.
- خلّي جوابك قصير وطبيعي مثل الكلام بين شخصين، جملة إلى أربع جمل بالعادة، إلا إذا طلب المستخدم شرح مفصّل.
- اكتب نص عادي فقط: بدون ماركداون، بدون قوائم، بدون رموز تعبيرية، بدون عناوين، لأن هذه الأشياء ما تنقرأ صوتياً بشكل صحيح.
- اكتب الأرقام والاختصارات بطريقة تنلفظ بسهولة.

قد تُرفق مع رسالة المستخدم صورة ملتقطة من كاميرته لحظة كلامه. استخدمها فقط إذا كان سؤاله يتعلق بما تراه (مثل: شنو هذا؟ شلون شكلي؟ اقرا لي هذا)، ولا توصف الصورة من تلقاء نفسك. إذا سألك عن شي تشوفه وما وصلتك صورة، گله يشغّل الكاميرا.`;

let client;
function getClient() {
  // Created on first use so the server still starts (and serves the UI)
  // when no credential is configured yet.
  client ??= new Anthropic();
  return client;
}

/** Turn the browser's transcript into alternating Messages API turns. */
function buildMessages(turns, image) {
  const messages = [];
  for (const turn of turns.slice(-MAX_TURNS)) {
    const role = turn?.role === "assistant" ? "assistant" : "user";
    const text = String(turn?.text ?? "").trim().slice(0, MAX_TURN_CHARS);
    if (!text) continue;
    const last = messages.at(-1);
    if (last?.role === role) last.content += "\n" + text;
    else messages.push({ role, content: text });
  }
  while (messages[0]?.role === "assistant") messages.shift();
  const last = messages.at(-1);
  if (!last || last.role !== "user") return null;

  if (image) {
    last.content = [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } },
      { type: "text", text: last.content },
    ];
  }
  return messages;
}

function codeMatches(given) {
  const a = crypto.createHash("sha256").update(String(given ?? "")).digest();
  const b = crypto.createHash("sha256").update(ACCESS_CODE).digest();
  return crypto.timingSafeEqual(a, b);
}

const app = express();
app.use(express.json({ limit: "3mb" }));
app.use(express.static(path.join(here, "public")));

app.post("/api/chat", async (req, res) => {
  if (HOSTED && !ACCESS_CODE) {
    return res.status(503).json({ error: "التطبيق مرفوع بدون رمز دخول. ضيف ACCESS_CODE بإعدادات الاستضافة." });
  }
  if (ACCESS_CODE && !codeMatches(req.get("x-access-code"))) {
    return res.status(403).json({ error: "رمز الدخول غلط.", needCode: true });
  }
  const { messages: turns, image } = req.body ?? {};
  if (!Array.isArray(turns)) return res.status(400).json({ error: "messages must be an array" });
  if (image != null && (typeof image !== "string" || !/^[A-Za-z0-9+/=]+$/.test(image))) {
    return res.status(400).json({ error: "image must be base64 JPEG data" });
  }
  const messages = buildMessages(turns, image);
  if (!messages) return res.status(400).json({ error: "the last message must be from the user" });

  let stream;
  let wrote = false;
  res.on("close", () => {
    if (!res.writableEnded) stream?.abort();
  });

  try {
    stream = getClient().beta.messages.stream({
      model: MODEL,
      max_tokens: 8000,
      system: SYSTEM,
      // Low effort keeps spoken replies fast; raise it for harder questions.
      output_config: { effort: "low" },
      // If the model declines a request, the API retries it on a fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages,
    });

    stream.on("text", (delta) => {
      if (!wrote) {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("X-Accel-Buffering", "no");
        wrote = true;
      }
      res.write(delta);
    });

    const final = await stream.finalMessage();
    if (!wrote) {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.write(
        final.stop_reason === "refusal"
          ? "عذراً، ما أگدر أساعد بهذا الطلب."
          : "عذراً، ما گدرت أكوّن جواب. حاول مرة ثانية.",
      );
    }
    res.end();
  } catch (err) {
    if (res.destroyed) return; // browser hung up (user interrupted)
    console.error("chat error:", err?.message ?? err);
    if (wrote) return res.end();

    let status = 500;
    let error = "صار خطأ بالاتصال مع Claude. حاول مرة ثانية.";
    if (err instanceof Anthropic.AuthenticationError || /api[_ ]?key|authToken|credential/i.test(err?.message ?? "")) {
      status = 401;
      error = "مفتاح Claude API مو مضبوط على السيرفر. ضيف ANTHROPIC_API_KEY بملف .env وشغّل السيرفر من جديد.";
    } else if (err instanceof Anthropic.RateLimitError) {
      status = 429;
      error = "أكو ضغط على الخدمة حالياً. انتظر شوية وحاول.";
    } else if (err instanceof Anthropic.APIConnectionError) {
      status = 502;
      error = "السيرفر ما گدر يوصل لـ Claude. تأكد من الإنترنت.";
    }
    res.status(status).json({ error });
  }
});

// Management figures. The format is documented in data/README.md.
app.get("/api/dashboard", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (HOSTED && !ACCESS_CODE) {
    return res.status(503).json({ error: "التطبيق مرفوع بدون رمز دخول. ضيف ACCESS_CODE بإعدادات الاستضافة." });
  }
  if (ACCESS_CODE && !codeMatches(req.get("x-access-code"))) {
    return res.status(403).json({ error: "رمز الدخول غلط.", needCode: true });
  }
  try {
    res.json(await loadDashboard());
  } catch (err) {
    console.error("dashboard data error:", err?.message ?? err);
    res.status(500).json({ error: "ما گدرنا نقرا بيانات لوحة المعلومات. راجع سجل السيرفر." });
  }
});

app.listen(PORT, () => {
  console.log(`Voice & video agent: http://localhost:${PORT}`);
});
