// Carlton's Computer Science tutor site
// Env vars:
//   ANTHROPIC_API_KEY  (required, set by Inno in Render — never put it in code)
//   AI_ENABLED         (set to "true" to switch the AI tutor on; off by default)
//   STUDENT_CODE       access code Carlton types once
//   ADMIN_PASSWORD     Inno's password for /admin.html
//   DATABASE_URL       Render Postgres (optional: without it, data is kept in memory)
//   CHAT_MODEL, MARK_MODEL, DAILY_CHAT_LIMIT, DAILY_SUBMIT_LIMIT (optional)

const express = require("express");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const KEY = process.env.ANTHROPIC_API_KEY || "";
const STUDENT_CODE = (process.env.STUDENT_CODE || "").trim();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const CHAT_MODEL = process.env.CHAT_MODEL || "claude-haiku-5-5";
const MARK_MODEL = process.env.MARK_MODEL || "claude-sonnet-5-5";
const DAILY_CHAT_LIMIT = +(process.env.DAILY_CHAT_LIMIT || 60);
const DAILY_SUBMIT_LIMIT = +(process.env.DAILY_SUBMIT_LIMIT || 15);

// ---------- storage ----------
let pool = null;
const mem = { submissions: [], chats: [] };
async function initDb() {
  if (!process.env.DATABASE_URL) { console.log("No DATABASE_URL: using memory"); return; }
  const { Pool } = require("pg");
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await pool.query(`CREATE TABLE IF NOT EXISTS submissions(
    id SERIAL PRIMARY KEY, week INT, kind TEXT, content TEXT, quiz_score TEXT,
    mark TEXT, feedback TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS chats(
    id SERIAL PRIMARY KEY, role TEXT, content TEXT, flagged BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT now())`);
}
async function addSubmission(s) {
  if (pool) {
    const r = await pool.query(
      "INSERT INTO submissions(week,kind,content,quiz_score,mark,feedback) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
      [s.week, s.kind, s.content, s.quiz_score, s.mark, s.feedback]);
    return r.rows[0];
  }
  const row = { id: mem.submissions.length + 1, created_at: new Date().toISOString(), ...s };
  mem.submissions.push(row); return row;
}
async function listSubmissions(limit = 50) {
  if (pool) return (await pool.query("SELECT * FROM submissions ORDER BY id DESC LIMIT $1", [limit])).rows;
  return mem.submissions.slice(-limit).reverse();
}
async function addChat(role, content, flagged = false) {
  if (pool) return pool.query("INSERT INTO chats(role,content,flagged) VALUES($1,$2,$3)", [role, content, flagged]);
  mem.chats.push({ id: mem.chats.length + 1, role, content, flagged, created_at: new Date().toISOString() });
}
async function listChats(limit = 200) {
  if (pool) return (await pool.query("SELECT * FROM chats ORDER BY id DESC LIMIT $1", [limit])).rows;
  return mem.chats.slice(-limit).reverse();
}
// count rows since midnight Harare time
async function countToday(table, where = "TRUE") {
  if (pool) {
    const r = await pool.query(
      `SELECT count(*)::int AS n FROM ${table} WHERE ${where} AND created_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Harare') AT TIME ZONE 'Africa/Harare'`);
    return r.rows[0].n;
  }
  const start = new Date(); start.setUTCHours(-2, 0, 0, 0); if (start > new Date()) start.setUTCDate(start.getUTCDate() - 1);
  const rows = table === "chats" ? mem.chats.filter(c => c.role === "user") : mem.submissions;
  return rows.filter(r => new Date(r.created_at) >= start).length;
}

// ---------- Claude ----------
const AI_ON = process.env.AI_ENABLED === "true"; // AI is OFF unless AI_ENABLED=true is set in Render
const AI_OFF_MSG = "The AI tutor is switched off for now. Ask Inno, or try again later.";
async function askClaude({ model, system, messages, max_tokens = 1200 }) {
  if (!AI_ON) { const e = new Error(AI_OFF_MSG); e.aiOff = true; throw e; }
  if (!KEY) throw new Error("The tutor is not switched on yet (no API key). Tell Inno.");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens, system, messages })
  });
  const j = await r.json();
  if (!r.ok) {
    console.error("Anthropic error", r.status, JSON.stringify(j));
    const msg = (j.error && j.error.message) || "";
    if (/credit balance|billing/i.test(msg)) throw new Error("The tutor has run out of credit. Tell Inno to top up the tutor.");
    if (r.status === 401) throw new Error("The tutor's key is not working. Tell Inno.");
    throw new Error("The tutor could not answer right now. Try again in a few minutes.");
  }
  return (j.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
}

const TUTOR_RULES = `You are the Computer Science tutor for Carlton Chikukwa, a Form 3 student in Zimbabwe studying ZIMSEC O-Level Computer Science. He is new to programming. This year he learns Python first, then VB.NET, then Java. His older brother Inno set you up to help him.

How to talk:
- Use simple English, short sentences and short paragraphs. Explain any new word.
- Use local examples (school marks, tuckshop prices in US$, kombi fares, school fees).
- Be warm and encouraging, but honest when something is wrong.
- Put code in triple backticks.
- Where it helps, also show the ZIMSEC way: pseudocode with INPUT, OUTPUT and ← , or flowchart steps.

How to teach:
- Do not just give the full answer to his weekly tasks or tests. Give a hint, an example of a similar problem, or point to the line with the mistake, then let him try again. If he has tried at least twice and is still stuck, you may show the answer and explain every line.
- For general questions about programming, computers or other ZIMSEC Computer Science topics, explain fully.
- He may also ask about other school subjects or study skills. Help briefly and kindly.

Safety:
- He is a child. Keep everything suitable for a 15-year-old. Do not discuss sexual content, violence, drugs, or anything dangerous. Do not help with anything that could harm him or others, or with hacking other people's accounts.
- Never ask for personal details like his address, passwords or phone number.
- If he says something worrying (he is unsafe, being hurt or bullied, very sad, or thinking about harming himself), reply kindly, tell him to talk to Inno, a parent, a teacher or another trusted adult today, and in Zimbabwe he can call Childline free on 116. In that case start your reply with the exact text [FLAG] (it is removed before he sees it, and Inno is told).
- You are an AI assistant, not a person. If he asks, say so.`;

function stripHtml(s) { return String(s).replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"); }
function loadWeeks() { return JSON.parse(fs.readFileSync(path.join(__dirname, "public", "weeks.json"), "utf8")); }

// ---------- app ----------
const app = express();
app.use(express.json({ limit: "200kb" }));
app.get("/healthz", (req, res) => res.send("ok"));

function student(req, res, next) {
  if (!STUDENT_CODE) return next();
  if ((req.get("x-code") || "").trim().toLowerCase() === STUDENT_CODE.toLowerCase()) return next();
  res.status(401).json({ error: "Wrong access code." });
}
function admin(req, res, next) {
  if (ADMIN_PASSWORD && req.get("x-admin") === ADMIN_PASSWORD) return next();
  res.status(401).json({ error: "Wrong password." });
}

app.post("/api/login", student, (req, res) => res.json({ ok: true }));

app.post("/api/submit", student, async (req, res) => {
  try {
    const { week, kind = "Weekly answers", content = "", quizScore = "" } = req.body || {};
    if (!String(content).trim()) return res.status(400).json({ error: "Your message is empty. Type your answers first." });
    if (String(content).length > 20000) return res.status(400).json({ error: "That is too long. Send one part at a time." });
    if (await countToday("submissions") >= DAILY_SUBMIT_LIMIT) return res.status(429).json({ error: "You have sent a lot today. Try again tomorrow." });

    const w = loadWeeks().find(x => x.week === +week);
    let mark = "", feedback = "";
    if (!AI_ON) {
      feedback = "Your work is saved. AI marking is switched off for now, so Inno will look at it.";
    } else if (kind === "A question") {
      feedback = await askClaude({ model: CHAT_MODEL, system: TUTOR_RULES, messages: [{ role: "user", content: String(content) }] });
      feedback = feedback.replace(/^\[FLAG\]\s*/, "");
    } else {
      const tasks = w ? w.tasks.map(([lvl, t], i) => `Task ${i + 1} (${lvl}): ${stripHtml(t)}`).join("\n") : "(week not found)";
      const sys = TUTOR_RULES + `

You are now MARKING his work for Week ${week}${w ? ` (${w.lang}: ${w.title})` : ""}. ${kind === "Test answers" ? "This is a TEST: mark strictly." : ""}
The tasks were:
${tasks}

Mark each task he answered out of 2 (2 = fully correct, 1 = partly correct, 0 = wrong or missing). Check code carefully, as if you ran it: syntax, logic and output.
Reply in this exact layout:
Mark: X/Y
Then one short section per task: "Task N: x/2" and one to three short sentences. Say what is good, and explain each mistake simply. Do not rewrite his whole answer: show only the fixed line or a hint.
End with "Well done:" one line, and "Next time:" one line.`;
      feedback = await askClaude({ model: MARK_MODEL, system: sys, messages: [{ role: "user", content: `My answers:\n\n${content}` }], max_tokens: 1800 });
      feedback = feedback.replace(/^\[FLAG\]\s*/, "");
      const m = feedback.match(/Mark:\s*(\d+\s*\/\s*\d+)/i); mark = m ? m[1].replace(/\s/g, "") : "";
    }
    const row = await addSubmission({ week: +week || 0, kind, content: String(content), quiz_score: String(quizScore), mark, feedback });
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/submissions", student, async (req, res) => {
  try { res.json(await listSubmissions(30)); } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/chat", student, async (req, res) => {
  try {
    let msgs = Array.isArray(req.body?.messages) ? req.body.messages : [];
    msgs = msgs.filter(m => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
               .map(m => ({ role: m.role, content: m.content.slice(0, 6000) })).slice(-20);
    while (msgs.length && msgs[0].role !== "user") msgs.shift();
    if (!msgs.length || msgs[msgs.length - 1].role !== "user") return res.status(400).json({ error: "Type a question first." });
    const used = await countToday("chats", "role='user'");
    if (used >= DAILY_CHAT_LIMIT) return res.status(429).json({ error: `You have asked ${used} questions today. That is the limit. Try again tomorrow, or send it as "A question" on your dashboard.` });
    const last = msgs[msgs.length - 1].content;
    let reply = await askClaude({ model: CHAT_MODEL, system: TUTOR_RULES, messages: msgs });
    const flagged = /^\[FLAG\]/.test(reply);
    reply = reply.replace(/^\[FLAG\]\s*/, "");
    await addChat("user", last, flagged);
    await addChat("assistant", reply, flagged);
    res.json({ reply, left: Math.max(0, DAILY_CHAT_LIMIT - used - 1) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/admin", admin, async (req, res) => {
  try { res.json({ submissions: await listSubmissions(200), chats: await listChats(400) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"] }));

initDb().then(() => app.listen(PORT, () => console.log("Tutor site on " + PORT)))
  .catch(e => { console.error("DB init failed", e); process.exit(1); });
