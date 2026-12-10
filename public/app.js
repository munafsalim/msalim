"use strict";

const $ = (id) => document.getElementById(id);
const els = {
  lang: $("lang"), avatar: $("avatar"), mouth: $("mouth"), status: $("status"),
  userLine: $("userLine"), agentLine: $("agentLine"), pip: $("pip"), cam: $("cam"),
  flip: $("flip"), camBtn: $("camBtn"), callBtn: $("callBtn"), stopBtn: $("stopBtn"),
  textForm: $("textForm"), textInput: $("textInput"), hint: $("hint"),
};

const STATUS = {
  idle: "اضغط زر الاتصال وابدأ احچي",
  listening: "دا أسمعك…",
  thinking: "دا أفكر…",
  speaking: "دا أحچي — اضغط عليّ حتى تقاطعني",
};

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const synth = window.speechSynthesis;

const history = []; // [{ role: "user" | "assistant", text }]
let state = "idle";
let inCall = false; // hands-free loop: listen -> think -> speak -> listen
let turn = 0; // bumped on every new turn/interrupt so stale callbacks are ignored
let recognition = null;
let abortCtl = null;
let camStream = null;
let facingMode = "user";

function setState(next) {
  state = next;
  document.body.dataset.state = next;
  els.status.textContent = STATUS[next];
}

function showHint(text) {
  els.hint.textContent = text || "";
  els.hint.hidden = !text;
}

/* ---------------- Speech to text ---------------- */

function startListening() {
  if (!SpeechRecognition) {
    setState("idle");
    inCall = false;
    showHint("متصفحك ما يدعم تحويل الصوت إلى نص. استخدم Chrome أو Edge أو Safari، أو اكتب رسالتك.");
    return;
  }
  stopListening();
  const rec = new SpeechRecognition();
  recognition = rec;
  rec.lang = els.lang.value;
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = "";
  let denied = false;

  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    els.userLine.textContent = finalText + interim;
  };
  rec.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      denied = true;
      showHint("لازم تسمح للموقع باستخدام المايكروفون (ويشتغل بس على https أو localhost).");
    } else if (e.error === "network") {
      showHint("خدمة التعرف على الصوت تحتاج اتصال إنترنت.");
    }
  };
  rec.onend = () => {
    if (recognition !== rec) return; // replaced or stopped on purpose
    recognition = null;
    const text = finalText.trim();
    if (text) return void send(text);
    if (inCall && !denied) return startListening(); // silence: keep listening
    inCall = false;
    setState("idle");
  };

  try {
    rec.start();
    setState("listening");
  } catch {
    recognition = null;
    inCall = false;
    setState("idle");
  }
}

function stopListening() {
  const rec = recognition;
  recognition = null;
  if (rec) {
    rec.onend = rec.onresult = rec.onerror = null;
    try { rec.abort(); } catch { /* already stopped */ }
  }
}

/* ---------------- Text to speech ---------------- */

let voices = [];
function loadVoices() { voices = synth ? synth.getVoices() : []; }
if (synth) {
  loadVoices();
  synth.addEventListener?.("voiceschanged", loadVoices);
}

function pickVoice(lang) {
  const base = lang.split("-")[0];
  return voices.find((v) => v.lang.replace("_", "-") === lang)
    || voices.find((v) => v.lang.toLowerCase().startsWith(base))
    || null;
}

/** Speaks sentences as they arrive; calls onIdle when the queue drains after end(). */
function createSpeaker(myTurn, onIdle) {
  let pending = 0;
  let ended = false;
  let done = false;
  const finish = () => {
    if (done || !ended || pending > 0) return;
    done = true;
    onIdle();
  };
  return {
    say(text) {
      const clean = text.replace(/[*_#`~>|]/g, "").trim();
      if (!clean || !synth) return;
      const lang = /[؀-ۿ]/.test(clean) ? (els.lang.value.startsWith("ar") ? els.lang.value : "ar-SA") : "en-US";
      const u = new SpeechSynthesisUtterance(clean);
      const voice = pickVoice(lang);
      if (voice) u.voice = voice;
      u.lang = voice ? voice.lang : lang;
      if (!voice && lang.startsWith("ar")) {
        showHint("جهازك ما بيه صوت عربي مثبّت، فالنطق ممكن يطلع مو مضبوط. ثبّت صوت عربي من إعدادات النظام.");
      }
      pending++;
      const settle = () => { pending--; if (turn === myTurn) finish(); };
      u.onstart = () => { if (turn === myTurn) setState("speaking"); };
      u.onend = settle;
      u.onerror = settle;
      synth.speak(u);
    },
    end() { ended = true; finish(); },
  };
}

// Mouth animation while the agent is speaking.
(function animateMouth() {
  const t = performance.now() / 1000;
  const open = state === "speaking"
    ? 5 + 9 * Math.abs(Math.sin(t * 9) * Math.sin(t * 3.3 + 1))
    : 3;
  els.mouth.setAttribute("ry", open.toFixed(1));
  els.mouth.setAttribute("rx", state === "speaking" ? "17" : "20");
  requestAnimationFrame(animateMouth);
})();

/* ---------------- Camera ---------------- */

async function startCamera() {
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: false });
  } catch {
    showHint("ما گدرت أفتح الكاميرا. تأكد من السماح للموقع باستخدامها.");
    return;
  }
  els.cam.srcObject = camStream;
  els.cam.classList.toggle("mirror", facingMode === "user");
  els.pip.hidden = false;
  els.camBtn.setAttribute("aria-pressed", "true");
}

function stopCamera() {
  camStream?.getTracks().forEach((t) => t.stop());
  camStream = null;
  els.cam.srcObject = null;
  els.pip.hidden = true;
  els.camBtn.setAttribute("aria-pressed", "false");
}

function captureFrame() {
  const v = els.cam;
  if (!camStream || !v.videoWidth) return null;
  const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(v.videoWidth * scale);
  canvas.height = Math.round(v.videoHeight * scale);
  canvas.getContext("2d").drawImage(v, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.7).split(",")[1];
}

/* ---------------- Conversation ---------------- */

function interrupt() {
  turn++;
  abortCtl?.abort();
  abortCtl = null;
  synth?.cancel();
  stopListening();
}

async function send(text) {
  interrupt();
  const myTurn = turn;
  showHint("");
  els.userLine.textContent = text;
  els.agentLine.textContent = "";
  setState("thinking");

  history.push({ role: "user", text });
  const speaker = createSpeaker(myTurn, () => {
    if (turn !== myTurn) return;
    if (inCall) startListening();
    else setState("idle");
  });

  let reply = "";
  let failed = null;
  abortCtl = new AbortController();
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Access-Code": localStorage.getItem("accessCode") || "" },
      body: JSON.stringify({ messages: history, image: captureFrame() }),
      signal: abortCtl.signal,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (body.needCode) {
        const code = prompt("اكتب رمز الدخول:");
        if (code) {
          localStorage.setItem("accessCode", code.trim());
          history.pop();
          return void send(text);
        }
      }
      throw new Error(body.error || "صار خطأ بالسيرفر.");
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      reply += chunk;
      buffer += chunk;
      if (turn !== myTurn) return;
      els.agentLine.textContent = reply;
      // Hand complete sentences to the speaker as soon as they are ready.
      const sentences = buffer.match(/[^.!?؟…\n]+[.!?؟…\n]+/g);
      if (sentences) {
        buffer = buffer.slice(sentences.join("").length);
        sentences.forEach((s) => speaker.say(s));
      }
    }
    speaker.say(buffer);
  } catch (err) {
    if (err.name === "AbortError" || turn !== myTurn) {
      if (reply) history.push({ role: "assistant", text: reply });
      else history.pop();
      return;
    }
    failed = err.message || "صار خطأ.";
  }

  if (turn !== myTurn) return;
  if (reply) history.push({ role: "assistant", text: reply });
  else history.pop();

  if (failed) {
    inCall = false;
    showHint(failed);
    if (!reply) return setState("idle");
  }
  speaker.end();
}

/* ---------------- Controls ---------------- */

els.callBtn.addEventListener("click", () => {
  if (state === "idle") {
    inCall = true;
    showHint("");
    // Unlocks speech synthesis on iOS, which needs a user gesture first.
    synth?.speak(new SpeechSynthesisUtterance(""));
    startListening();
  } else {
    inCall = false;
    interrupt();
    setState("idle");
  }
});

function bargeIn() {
  if (state !== "speaking" && state !== "thinking") return;
  interrupt();
  if (inCall) startListening();
  else setState("idle");
}
els.avatar.addEventListener("click", bargeIn);
els.stopBtn.addEventListener("click", bargeIn);

els.camBtn.addEventListener("click", () => (camStream ? stopCamera() : startCamera()));
els.flip.addEventListener("click", async () => {
  facingMode = facingMode === "user" ? "environment" : "user";
  stopCamera();
  await startCamera();
});

els.textForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = els.textInput.value.trim();
  if (!text) return;
  els.textInput.value = "";
  send(text);
});

els.lang.addEventListener("change", () => {
  if (state === "listening") startListening();
});

if (!SpeechRecognition) {
  showHint("متصفحك ما يدعم التعرف على الصوت — استخدم Chrome أو Edge أو Safari، أو اكتب رسالتك بالأسفل.");
}
