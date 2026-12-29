// aboddy.com Worker: serves the static site and handles the contact form.
// The form is the only way to reach Aaron from the site; the address below is never sent to the browser.
import { EmailMessage } from "cloudflare:email";

const TO = "aarondboddy@gmail.com";
const FROM = "contact@aboddy.com";
const TOPICS = {
  role: "Full-time role",
  contract: "Contract or project work",
  fix: "Technical fix or audit",
  other: "Something else",
};
const ORIGINS = ["https://aboddy.com", "https://www.aboddy.com"];

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const clean = (v, max) => String(v ?? "").replace(/\r/g, "").trim().slice(0, max);
const oneLine = (v, max) => clean(v, max).replace(/[\n\t]+/g, " ");
const b64 = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const wrap76 = (s) => s.replace(/.{1,76}/g, "$&\r\n");

async function verifyTurnstile(token, ip, secret) {
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  const d = await r.json().catch(() => ({}));
  return d.success === true;
}

async function handleContact(request, env) {
  const origin = request.headers.get("origin") || "";
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (!ORIGINS.includes(origin) && !local) return json({ ok: false, error: "Send the form from aboddy.com." }, 403);

  const ip = request.headers.get("cf-connecting-ip") || "";
  if (env.FORM_LIMIT) {
    const { success } = await env.FORM_LIMIT.limit({ key: ip || "unknown" });
    if (!success) return json({ ok: false, error: "Too many messages from your connection. Try again in a minute." }, 429);
  }

  let d;
  try {
    d = await request.json();
  } catch {
    return json({ ok: false, error: "That didn't come through. Try again." }, 400);
  }

  // Bots: the hidden field gets filled, or the form is sent faster than a person can type.
  if (clean(d.website, 200) !== "" || Number(d.elapsed) < 3000) return json({ ok: true });

  const name = oneLine(d.name, 100);
  const email = oneLine(d.email, 200);
  const company = oneLine(d.company, 120);
  const topic = TOPICS[d.topic] ? d.topic : "other";
  const message = clean(d.message, 5000);

  if (!name) return json({ ok: false, field: "name", error: "Add your name." }, 400);
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) return json({ ok: false, field: "email", error: "Add an email address I can reply to." }, 400);
  if (message.length < 20) return json({ ok: false, field: "message", error: "Tell me a little more (at least 20 characters)." }, 400);
  if ((message.match(/https?:\/\//g) || []).length > 3) return json({ ok: false, field: "message", error: "Please keep it to three links or fewer." }, 400);

  if (env.TURNSTILE_SECRET) {
    const ok = await verifyTurnstile(clean(d.turnstile, 2048), ip, env.TURNSTILE_SECRET);
    if (!ok) return json({ ok: false, error: "The spam check didn't pass. Reload the page and try again." }, 400);
  }

  const country = request.cf?.country || "unknown";
  const body = [
    `Name: ${name}`,
    `Email: ${email}`,
    `Company: ${company || "(not given)"}`,
    `About: ${TOPICS[topic]}`,
    `Country: ${country}`,
    "",
    message,
    "",
    "Reply to this email to answer them directly.",
  ].join("\n");

  const subject = `aboddy.com: ${TOPICS[topic]} from ${name}`;
  const raw =
    [
      `From: "aboddy.com contact form" <${FROM}>`,
      `To: <${TO}>`,
      `Reply-To: <${email}>`,
      `Subject: =?UTF-8?B?${b64(subject)}?=`,
      `Message-ID: <${crypto.randomUUID()}@aboddy.com>`,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      wrap76(b64(body)),
    ].join("\r\n");

  try {
    await env.EMAIL.send(new EmailMessage(FROM, TO, raw));
  } catch (e) {
    console.error("contact send failed", e && e.code, e && e.message);
    return json({ ok: false, error: "The message didn't send. Try again in a few minutes, or message me on Indeed or GitHub.", detail: String((e && e.message) || e).slice(0, 200) }, 502);
  }
  return json({ ok: true });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/contact") {
      if (request.method !== "POST") return json({ ok: false, error: "Use the form." }, 405);
      return handleContact(request, env);
    }
    if (pathname === "/api/contact-config") return json({ turnstile: env.TURNSTILE_SITEKEY || "" });
    if (pathname.startsWith("/api/")) return json({ ok: false, error: "Not found" }, 404);
    return env.ASSETS.fetch(request);
  },
};
