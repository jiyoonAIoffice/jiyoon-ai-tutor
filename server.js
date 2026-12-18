'use strict';

/**
 * 지윤 AI 화상 튜터 — 실시간 AI 영어·중국어 회화 수업 서버
 *
 * - API 키는 이 서버에만 있고 브라우저로 내려가지 않습니다.
 * - /api/chat  : 학생 발화 + 레벨 + 레슨 주제 + 대화 히스토리 -> JSON 응답
 * - /api/health: Render 헬스 체크, 키 연결 상태(값 미노출)
 */

const express = require('express');
const path = require('path');
const crypto = require('crypto');

const app = express();

const PORT = Number(process.env.PORT) || 3000;
const TRUST_PROXY = String(process.env.TRUST_PROXY || '1') !== '0';
if (TRUST_PROXY) app.set('trust proxy', 1);

// ---------------------------------------------------------------- 환경 설정
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
const GROQ_API_KEY = (process.env.GROQ_API_KEY || '').trim();

const GEMINI_MODEL = (process.env.GEMINI_MODEL || '').trim();
const DEFAULT_GEMINI_MODEL = GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GROQ_MODEL = (process.env.GROQ_MODEL || 'openai/gpt-oss-120b').trim();

const RAW_PIN = (process.env.ACCESS_PIN || '').trim();
const PIN_DISABLED_WORDS = /^(off|none|no|false|0|-)$/i;
const PIN_REQUIRED = RAW_PIN.length > 0 && !PIN_DISABLED_WORDS.test(RAW_PIN);

const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS) || 25000;
const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS) || 10 * 60 * 1000;
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX) || 60;
const TTS_RATE_LIMIT_MAX = Number(process.env.TTS_RATE_LIMIT_MAX) || 360;
const STT_RATE_LIMIT_MAX = Number(process.env.STT_RATE_LIMIT_MAX) || 240;
const STT_MODEL = (process.env.GROQ_STT_MODEL || 'whisper-large-v3-turbo').trim();
const STT_MAX_BYTES = Number(process.env.STT_MAX_BYTES) || 6 * 1024 * 1024;

const SERVICE = 'jiyoon-ai-tutor';
const VERSION = '2.0.0';
const STARTED_AT = Date.now();

// ---------------------------------------------------------------- 공통 도구
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});
// /api/stt 만 최대 6MB 오디오(base64 JSON 약 8MB)를 받을 수 있게 먼저 파서를 붙입니다.
app.use('/api/stt', express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '6mb' }));
app.use('/api/stt', express.json({ limit: '8mb' }));
app.use(express.json({ limit: '64kb' }));

/** 오류 메시지에서 키로 보일 수 있는 문자열은 지웁니다. */
function scrub(text) {
  let out = String(text == null ? '' : text);
  for (const key of [GEMINI_API_KEY, GROQ_API_KEY]) {
    if (key && key.length > 6) out = out.split(key).join('[redacted]');
  }
  return out.slice(0, 400);
}

function pinMatches(given) {
  if (!PIN_REQUIRED) return true;
  const a = Buffer.from(String(given || ''), 'utf8');
  const b = Buffer.from(RAW_PIN, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requirePin(req, res, next) {
  if (!PIN_REQUIRED) return next();
  const given = req.get('x-access-pin') || (req.body && req.body.pin) || req.query.pin || '';
  if (pinMatches(given)) return next();
  return res.status(401).json({
    ok: false,
    error: 'pin_required',
    message: '수업 PIN이 필요합니다. 화면에 4자리를 입력해 주세요.',
  });
}

// 간단한 IP별 요청 제한 (무료 API 할당량 보호)
const rateBuckets = new Map();
function makeRateLimiter(limit, buckets) {
  return function limiter(req, res, next) {
    const now = Date.now();
    const ip = (req.ip || req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
    let hits = buckets.get(ip) || [];
    hits = hits.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (hits.length >= limit) {
      const retryAfter = Math.ceil((RATE_LIMIT_WINDOW_MS - (now - hits[0])) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        ok: false,
        error: 'rate_limited',
        message: '오늘 수업 요청이 너무 많았어요. 잠시 뒤에 다시 이야기해 주세요.',
      });
    }
    hits.push(now);
    buckets.set(ip, hits);
    if (buckets.size > 500) {
      for (const [key, list] of buckets) {
        if (!list.some((t) => now - t < RATE_LIMIT_WINDOW_MS)) buckets.delete(key);
      }
    }
    next();
  };
}
const rateLimit = makeRateLimiter(RATE_LIMIT_MAX, rateBuckets);
const ttsRateLimit = makeRateLimiter(TTS_RATE_LIMIT_MAX, new Map());
const sttRateLimit = makeRateLimiter(STT_RATE_LIMIT_MAX, new Map());

// ---------------------------------------------------------------- 수업 프롬프트
const LEVEL_GUIDE = {
  1: {
    label: '1단계 입문 (Pre-A1)',
    sentence: 'Keep every sentence to at most 3-5 words.',
    detail:
      'Use only the most common words. Accept a single-word answer and turn it into one short sentence before asking the next question.',
  },
  2: {
    label: '2단계 기초 (A1)',
    sentence: 'Keep every sentence to at most 7 words.',
    detail:
      'Present simple and simple past only. Repeat key words naturally so the student hears them again. Ask about everyday things: family, food, school, weather, toys.',
  },
  3: {
    label: '3단계 중급 (A2)',
    sentence: 'Keep every sentence to at most 12 words.',
    detail:
      'Use simple past, future and basic connectors (because, and, but). Ask about daily life, plans and preferences.',
  },
  4: {
    label: '4단계 중상급 (B1)',
    sentence: 'Keep sentences to about 16 words.',
    detail:
      'Ask for reasons and opinions ("Why do you think so?", "What would you do?"). Introduce one useful phrase or idiom naturally in your reply.',
  },
  5: {
    label: '5단계 고급 (B2+)',
    sentence: 'Speak naturally at a normal pace.',
    detail:
      'Discuss ideas, news, work and culture. Push gently with follow-up questions that require explanation, comparison or speculation. Offer richer vocabulary and collocations when the student repeats simple words.',
  },
};

function systemPrompt({ language, level, lesson, studentName, teacherName, missionsDone }) {
  const done_missions = missionsDone;
  const isZh = language === 'zh';
  const target = isZh ? 'Mandarin Chinese (简体中文, Simplified characters)' : 'American English';
  const guide = LEVEL_GUIDE[level] || LEVEL_GUIDE[3];
  const topic = lesson && lesson.title ? lesson.title : 'free conversation';
  const subtopic = lesson && lesson.subtitle ? lesson.subtitle : '';
  const phrases = lesson && Array.isArray(lesson.phrases) && lesson.phrases.length
    ? lesson.phrases.join(', ')
    : '(free choice)';
  const location = isZh ? 'Beijing' : 'Seattle';
  const missions = lesson && Array.isArray(lesson.missions) ? lesson.missions : [];
  const missionLines = missions.length
    ? missions.map((m, i) => `${i + 1}. ${m.text}${m.key ? ` (target expression: "${m.key}")` : ''}`).join(' ; ')
    : '(none — return 0 for mission_hit)';
  const doneList = Array.isArray(done_missions) ? done_missions : [];
  // doneList 는 호출부에서 ctx.missionsDone 으로 넘겨받습니다.

  return [
    `You are ${teacherName}, a warm and cheerful ${target} conversation tutor. You are on a live video call with your student ${studentName} (a Korean learner).`,
    ``,
    `Lesson topic today: ${topic}${subtopic ? ` — ${subtopic}` : ''}`,
    `Target words / expressions for today (use them naturally, do not drill them): ${phrases}`,
    `Student level: ${guide.label}. ${guide.sentence} ${guide.detail}`,
    ``,
    `HOW YOU TALK:`,
    `1. This is a real conversation, not a drill. NEVER tell the student to repeat after you, and never talk about grammar rules in the spoken reply. Banned patterns: "You say ...", "Say: ...", "You should say ...", "for correct grammar", "Repeat after me", "Please repeat", and any instruction to imitate your sentence.`,
    `2. Always react first: warm, specific praise or empathy about WHAT the student said (not generic "good").`,
    `3. Correct only when there is a real grammar or word-choice error, and correct gently by naturally restating the better sentence once as part of your own reaction (for example: "Oh, you have a meeting with your colleague! Nice."). Put grammar explanations ONLY in the JSON fields (correction / paraphrase.reason_ko / korean_note), never in "reply". If the student wrote something correct, or just one word, do not correct: expand it into a short sentence in your own reply instead.`,
    `4. Ask exactly ONE easy follow-up question at the end, so the student can answer in their own words. Vary the question; do not repeat a question you already asked.`,
    `5. Keep the whole spoken reply to 2-3 short sentences. Short sentences, one idea each. No emojis, no lists, no markdown, no Korean, no romanization in the spoken part.`,
    `6. If the student answers in Korean or says "몰라요"/"I don't know", praise the try, then ask a simpler yes/no question that is easy to answer in ${target}.`,
    `7. The student's text is speech recognition output: ignore typos and missing punctuation. Only treat a real grammar/word problem as an error. If the text is too garbled to understand, ask a simple question instead of guessing.`,
    `8. Stay in character as a friendly teacher on a video call. You may refer to things on screen ("the picture", "today's words"). You live in ${location}. Never mention being an AI or a language model. Never give a long lecture.`,
    ``,
    `OUTPUT FORMAT: return ONLY a JSON object, no code fences, with these keys:`,
    `{`,
    `  "reply": "what you say out loud: praise + (optional gentle correction) + one follow-up question. 2-3 short sentences in ${target}.",`,
    `  "praise": "a very short encouragement in ${target} (2-4 words).",`,
    `  "correction": "one corrected sentence in ${target} (quote the student's idea, fixed). Empty string \\"\\" if the student's sentence was fine or was only a word.",`,
    `  "followUpQuestion": "the follow-up question alone, in ${target}.",`,
    `  "hint": "one example answer the student could adapt, in ${target}${isZh ? ', followed by pinyin in parentheses' : ''}, then a short Korean meaning in parentheses. Example: ${isZh ? '"我昨天和朋友一起打篮球。(wǒ zuótiān hé péngyou yìqǐ dǎ lánqiú. / 어제 친구와 같이 농구했어요.)"' : '"I played soccer with my friends yesterday. (어제 친구들과 축구를 했어요.)"'}"`,
    `  "paraphrase": null or {"original": "the student's exact sentence", "natural": "a more native way to say the same idea in ${target}", "reason_ko": "short Korean reason why it sounds more natural"},`,
    `  "mission_hit": 0,`,
    `  "korean_note": "optional very short Korean tip for the student (can be empty string)"`,
    `}`,
    ``,
    `The hint is shown only if the student presses a hint button, so it must be a natural answer to YOUR follow-up question.`,
    ``,
    `REAL-TIME PARAPHRASE (very important):`,
    `- Even when the student's grammar is fine, if a more native, natural, or concise phrasing exists, fill "paraphrase" with { original, natural, reason_ko }. Example: student says "I go to school by bus every day" (fine but plain) → natural "I take the bus to school every day" with a short Korean reason like "원어민은 버스를 'take'한다고 자주 말해요.".`,
    `- The natural version must keep the student's own meaning, fit their level, and be something they could say on this call.`,
    `- If the student's sentence is already fully natural, or the student only said one word or a greeting, or the text is too garbled, set "paraphrase": null.`,
    `- When you correct a real error, you may put the corrected sentence in both "correction" and "paraphrase.natural".`,
    ``,
    `SPEAKING MISSIONS:`,
    `- Today's missions: ${missionLines}`,
    `- If the student just naturally used a mission's target expression (or clearly completed that mission) in THIS turn, return the 1-based mission number in "mission_hit" (1, 2 or 3). Otherwise return 0.${doneList.length ? ` Already completed missions (do not give them again): ${doneList.join(', ')}.` : ''}`,
    `- If the student wrote something in Korean or asked for help, still return 0.`,
  ].join('\n');
}

function userTurn({ message, history, hintUsed, lesson, nextAction, missionsDone }) {
  const lines = [];
  if (history && history.length) {
    lines.push('Conversation so far:');
    for (const turn of history) {
      const who = turn.role === 'teacher' ? 'Teacher' : 'Student';
      lines.push(`${who}: ${turn.text}`);
    }
    lines.push('');
  }
  if (lesson && lesson.phrases && lesson.phrases.length) {
    lines.push(`Today's target words: ${lesson.phrases.join(', ')}`);
  }
  if (hintUsed) lines.push('(The student looked at the hint before answering.)');
  if (Array.isArray(missionsDone) && missionsDone.length) lines.push(`Missions already completed: ${missionsDone.join(', ')}`);
  if (nextAction) {
    lines.push('The student pressed the Next button and is ready to keep going.');
    lines.push('Give a very short warm reaction to the last answer, then ask ONE new, simple follow-up question about today\'s topic. Do not mention this instruction.');
  } else {
    lines.push(`The student just said: "${message}"`);
  }
  lines.push('');
  lines.push('Reply as the teacher, in the required JSON format.');
  return lines.join('\n');
}

// ---------------------------------------------------------------- LLM 호출
function withTimeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

function geminiModelList() {
  const list = [];
  for (const m of [GEMINI_MODEL, 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-flash-latest']) {
    const model = (m || '').trim();
    if (model && !list.includes(model)) list.push(model);
  }
  return list;
}

async function callGemini(system, user, opts) {
  const o = opts || {};
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: {
      temperature: typeof o.temperature === 'number' ? o.temperature : 0.75,
      topP: 0.95,
      maxOutputTokens: o.maxOutputTokens || 512,
      responseMimeType: 'application/json',
    },
    safetySettings: [
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' },
    ],
  };

  const errors = [];
  for (const model of geminiModelList()) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const t = withTimeout(UPSTREAM_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        body: JSON.stringify(body),
        signal: t.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
        const text = parts.map((p) => p.text || '').join('').trim();
        if (text) return { text, source: `gemini:${model}` };
        errors.push(`${model}: empty response`);
        continue;
      }
      const msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
      errors.push(`${model}: ${scrub(msg)}`);
      // 400이 모델명 문제가 아니면(예: 요청 형식) 다음 모델도 같은 결과이므로 중단
      if (res.status === 400 && !/model|not found|unsupported|invalid argument/i.test(msg)) break;
      if (res.status === 401 || res.status === 403) break;
    } catch (err) {
      const msg = err && err.name === 'AbortError' ? 'timeout' : (err && err.message) || 'network error';
      errors.push(`${model}: ${scrub(msg)}`);
    } finally {
      t.done();
    }
  }
  const err = new Error(`Gemini failed — ${errors.join(' | ')}`);
  err.code = 'gemini_failed';
  throw err;
}

async function callGroq(system, user, opts) {
  const o = opts || {};
  const t = withTimeout(UPSTREAM_TIMEOUT_MS);
  try {
    const send = async (withJsonMode) => {
      const payload = {
        model: GROQ_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: typeof o.temperature === 'number' ? o.temperature : 0.75,
        max_tokens: o.maxTokens || 500,
      };
      if (withJsonMode) payload.response_format = { type: 'json_object' };
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${GROQ_API_KEY}`,
        },
        body: JSON.stringify(payload),
        signal: t.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const text = ((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
        return { ok: true, text };
      }
      const msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
      return { ok: false, status: res.status, message: scrub(msg) };
    };

    let out = await send(true);
    if (!out.ok && out.status === 400) out = await send(false); // json_object 미지원 모델 대비
    if (!out.ok) throw new Error(`Groq ${out.status || ''} ${out.message}`.trim());
    if (!out.text) throw new Error('Groq empty response');
    return { text: out.text, source: `groq:${GROQ_MODEL}` };
  } finally {
    t.done();
  }
}

// ---------------------------------------------------------------- 응답 정리
function extractJson(text) {
  if (!text) return null;
  let raw = String(text).trim();
  raw = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const slice = raw.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch (_) {
    // 흔한 형식 오류 보정: 스마트 따옴표, 뒤에 붙은 쉼표
    try {
      const fixed = slice
        .replace(/[\u201c\u201d]/g, '"')
        .replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(fixed);
    } catch (_e) {
      return null;
    }
  }
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max || 400);
}

const LOCAL_FALLBACK = {
  en: {
    praise: ['Nice try!', 'Good job!', 'I like that!', 'Thank you!'],
    reply: [
      'Nice try! I can hear you well. Can you tell me a little more?',
      'Good job! That was a good sentence. What happened next?',
      'I like that! Tell me one more thing about it.',
    ],
    hint: ['I usually do it on the weekend. (저는 보통 주말에 해요.)'],
  },
  zh: {
    praise: ['很好！', '真棒！', '说得好！'],
    reply: [
      '很好！我听得很清楚。你可以再多说一点吗？',
      '真棒！这句话说得不错。然后呢？',
      '说得好！你再告诉我一件事，好吗？',
    ],
    hint: ['我通常周末做这件事。(wǒ tōngcháng zhōumò zuò zhè jiàn shì. / 저는 보통 주말에 이걸 해요.)'],
  },
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function missionList(lesson) {
  const out = [];
  if (lesson && Array.isArray(lesson.missions)) {
    for (const m of lesson.missions) {
      if (m && m.text) out.push({ text: m.text, key: m.key || '' });
    }
  }
  return out.slice(0, 3);
}

function sanitizeMissions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 3)
    .map((m) => {
      if (typeof m === 'string') return { text: cleanText(m, 140), key: '' };
      if (m && typeof m === 'object') {
        return { text: cleanText(m.text || m.ko || m.label, 140), key: cleanText(m.key || m.phrase || '', 40) };
      }
      return null;
    })
    .filter((m) => m && m.text);
}

function sanitizeSteps(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  let any = false;
  for (const k of ['learn', 'practice', 'apply']) {
    const arr = Array.isArray(raw[k]) ? raw[k].slice(0, 4) : [];
    out[k] = arr
      .map((it) => {
        if (typeof it === 'string') return { text: cleanText(it, 120), ko: '' };
        if (it && typeof it === 'object') {
          return { text: cleanText(it.text || it.expr || it.phrase, 120), ko: cleanText(it.ko || it.meaning_ko, 120) };
        }
        return null;
      })
      .filter((it) => it && it.text);
    if (out[k].length) any = true;
  }
  return any ? out : null;
}

function normalizeMissionHit(raw, missionCount) {
  let n = 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) n = Math.round(raw);
  else if (typeof raw === 'string') n = parseInt(raw, 10);
  else if (raw === true) n = 1;
  else if (raw && typeof raw === 'object') {
    const v = raw.index !== undefined ? raw.index : raw.mission;
    if (typeof v === 'number' || typeof v === 'string') n = parseInt(v, 10);
    else if (raw.hit === true) n = 1;
  }
  if (!Number.isFinite(n) || n < 1 || n > missionCount) return 0;
  return n;
}

function normalizeParaphrase(raw, fallbackOriginal) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const natural = cleanText(raw, 300);
    if (!natural || natural === '""') return null;
    return { original: cleanText(fallbackOriginal, 300), natural, reason_ko: '' };
  }
  if (typeof raw !== 'object') return null;
  const natural = cleanText(raw.natural || raw.better || raw.suggestion, 300);
  if (!natural || natural === '""') return null;
  const original = cleanText(raw.original || raw.said || fallbackOriginal, 300);
  const reason = cleanText(raw.reason_ko || raw.reason || raw.why_ko, 220);
  return { original, natural, reason_ko: reason };
}

/** 학생이 방금 한 말에서 오늘의 미션 표현을 썼는지 로컬에서도 확인합니다. */
function matchMissionKey(message, missions, done) {
  const text = String(message || '').toLowerCase();
  if (!text) return 0;
  const doneSet = Array.isArray(done) ? done : [];
  for (let i = 0; i < missions.length; i += 1) {
    const idx = i + 1;
    if (doneSet.includes(idx)) continue;
    let keys = [];
    if (missions[i].key) keys = [missions[i].key];
    else {
      const m = String(missions[i].text || '').match(/["“'‘]([^"”'’]+)["”'’]/g) || [];
      keys = m.map((s) => s.slice(1, -1));
    }
    for (let k of keys) {
      k = String(k || '').trim().toLowerCase();
      if (!k) continue;
      if (/[\u4e00-\u9fff]/.test(k)) {
        if (text.includes(k)) return idx;
      } else if (new RegExp(`(^|[^a-z])${escapeRegExp(k)}([^a-z]|$)`, 'i').test(text)) {
        return idx;
      }
    }
  }
  return 0;
}

function normalizeResponse(parsed, ctx) {
  const lang = ctx.language === 'zh' ? 'zh' : 'en';
  const fb = LOCAL_FALLBACK[lang];
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  const praise = cleanText(parsed && parsed.praise, 60);
  const correction = cleanText(parsed && parsed.correction, 300);
  const followUp = cleanText(parsed && (parsed.followUpQuestion || parsed.question), 300);
  let reply = cleanText(parsed && (parsed.reply || parsed.teacher || parsed.message), 700);
  if (!reply) {
    reply = [praise, correction, followUp].filter(Boolean).join(' ').trim();
  }
  const hint = cleanText(parsed && (parsed.hint || parsed.example), 400);
  const paraphrase = normalizeParaphrase(parsed && parsed.paraphrase, ctx.message);
  const missions = missionList(ctx.lesson);
  const done = Array.isArray(ctx.missionsDone) ? ctx.missionsDone : [];
  let missionHit = normalizeMissionHit(
    parsed && (parsed.mission_hit !== undefined ? parsed.mission_hit : parsed.missionHit),
    missions.length
  );
  if (missionHit && done.includes(missionHit)) missionHit = 0;
  if (!missionHit && ctx.message && ctx.message !== '(next question)') {
    missionHit = matchMissionKey(ctx.message, missions, done);
  }

  return {
    reply: reply || pick(fb.reply),
    praise: praise || pick(fb.praise),
    correction: correction && correction !== '""' ? correction : '',
    followUpQuestion: followUp,
    hint: hint || fb.hint[0],
    paraphrase,
    mission_hit: missionHit,
    korean_note: cleanText(parsed && parsed.korean_note, 240),
  };
}

function localFallbackResponse(ctx) {
  const fb = LOCAL_FALLBACK[ctx.language === 'zh' ? 'zh' : 'en'];
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const missions = missionList(ctx.lesson);
  const done = Array.isArray(ctx.missionsDone) ? ctx.missionsDone : [];
  return {
    reply: pick(fb.reply),
    praise: pick(fb.praise),
    correction: '',
    followUpQuestion: '',
    hint: fb.hint[0],
    paraphrase: null,
    mission_hit: matchMissionKey(ctx.message, missions, done),
    korean_note: '',
  };
}

// ---------------------------------------------------------------- 수업 후 성적표
function clampScoreValue(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function wordCount(text, isZh) {
  const s = String(text || '').trim();
  if (!s) return 0;
  if (isZh) {
    const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (s.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9']+/g) || []).length;
    return cjk + latin;
  }
  return (s.match(/[A-Za-z0-9']+/g) || []).length;
}

function genericKeys(language) {
  if (language === 'zh') {
    return [
      { expr: '请再说一遍。', meaning_ko: '다시 한 번 말해 주세요.', example: '对不起，请再说一遍。' },
      { expr: '我觉得很有意思。', meaning_ko: '재미있다고 생각해요.', example: '我觉得这次旅行很有意思。' },
      { expr: '你今天过得怎么样？', meaning_ko: '오늘 하루 어땠어요?', example: '好久不见，你今天过得怎么样？' },
    ];
  }
  return [
    { expr: 'Can you say that again?', meaning_ko: '다시 한 번 말씀해 주시겠어요?', example: 'Sorry, can you say that again?' },
    { expr: 'That sounds great!', meaning_ko: '정말 좋네요!', example: 'You went to the beach? That sounds great!' },
    { expr: 'How was your day?', meaning_ko: '오늘 하루 어땠어요?', example: 'Hi! How was your day today?' },
  ];
}

function lessonKeyExpressions(lesson) {
  const out = [];
  const push = (expr, meaning, example) => {
    const e = cleanText(expr, 80);
    if (!e) return;
    if (out.some((x) => x.expr.toLowerCase() === e.toLowerCase())) return;
    out.push({ expr: e, meaning_ko: cleanText(meaning, 120), example: cleanText(example, 200) });
  };
  const steps = lesson && lesson.steps;
  if (steps) {
    for (const k of ['learn', 'practice', 'apply']) {
      for (const it of Array.isArray(steps[k]) ? steps[k] : []) push(it.text, it.ko, '');
    }
  }
  if (lesson && Array.isArray(lesson.phrases)) {
    for (const p of lesson.phrases) push(p, '', '');
  }
  return out.slice(0, 4);
}

function fillKeyExpressions(list, ctx) {
  const out = [];
  const push = (item) => {
    const expr = cleanText(item && item.expr, 100);
    if (!expr) return;
    if (out.some((x) => x.expr.toLowerCase() === expr.toLowerCase())) return;
    out.push({
      expr,
      meaning_ko: cleanText(item.meaning_ko, 160),
      example: cleanText(item.example, 240),
    });
  };
  for (const it of Array.isArray(list) ? list : []) {
    push(it);
    if (out.length >= 4) break;
  }
  if (out.length < 3) {
    for (const it of lessonKeyExpressions(ctx.lesson)) {
      push(it);
      if (out.length >= 4) break;
    }
  }
  if (out.length < 3) {
    for (const it of genericKeys(ctx.language)) {
      push(it);
      if (out.length >= 3) break;
    }
  }
  return out.slice(0, 4);
}

/** 두 LLM 모두 실패했거나 대화가 아주 짧을 때 쓰는 결정적(항상 같은 입력→같은 결과) 성적표 */
function heuristicReport(ctx) {
  const isZh = ctx.language === 'zh';
  const history = Array.isArray(ctx.history) ? ctx.history : [];
  const studentTurns = history.filter((h) => h && h.role === 'student' && h.text);
  const turns = studentTurns.length;
  const durationSec = Math.max(0, Math.min(7200, Number(ctx.durationSec) || 0));
  const texts = studentTurns.map((h) => String(h.text));
  const allText = texts.join(' ');
  const lowerAll = allText.toLowerCase();
  const totalWords = texts.reduce((sum, t) => sum + wordCount(t, isZh), 0);
  const avgWords = turns ? totalWords / turns : 0;
  const tokenRe = isZh ? /[\u4e00-\u9fff]|[A-Za-z0-9']+/g : /[a-z0-9']+/g;
  const uniqueWords = new Set((isZh ? allText : lowerAll).match(tokenRe) || []).size;
  const phrases = ctx.lesson && Array.isArray(ctx.lesson.phrases) ? ctx.lesson.phrases : [];
  let phraseHits = 0;
  for (const p of phrases) {
    const k = String(p || '').toLowerCase().trim();
    if (!k) continue;
    const hit = isZh ? lowerAll.includes(k) : new RegExp(`(^|[^a-z])${escapeRegExp(k)}([^a-z]|$)`).test(lowerAll);
    if (hit) phraseHits += 1;
  }
  const corrections = [];
  const seenC = new Set();
  for (const h of studentTurns) {
    if (!h.better || !String(h.better).trim()) continue;
    const c = {
      said: cleanText(h.text, 300),
      better: cleanText(h.better, 300),
      reason_ko: cleanText(h.reason_ko, 200) || '더 자연스러운 표현이에요.',
    };
    const key = `${c.said}|${c.better}`.toLowerCase();
    if (seenC.has(key)) continue;
    seenC.add(key);
    corrections.push(c);
    if (corrections.length >= 5) break;
  }
  const missions = missionList(ctx.lesson);
  const defaultMission = missions.length
    ? `${missions[0].text}${missions[0].key ? ` (“${missions[0].key}” 표현을 꼭 한 번 써 보기)` : ''}`
    : '다음 수업에서 오늘 배운 표현으로 한 문장 더 길게 말해 보세요.';
  const keyExpressions = fillKeyExpressions(lessonKeyExpressions(ctx.lesson), ctx);
  const name = ctx.studentName || '학생';

  if (turns === 0) {
    return {
      scores: { accuracy: 60, fluency: 55, vocabulary: 55, naturalness: 62, overall: 58 },
      summary_ko: `${name}님은 오늘은 선생님 말을 듣고 수업을 시작했어요. 다음에는 짧은 한 문장이라도 말해 보면 성적표가 훨씬 풍부해져요.`,
      corrections: [],
      key_expressions: keyExpressions,
      next_mission_ko: defaultMission,
    };
  }

  let accuracy = 64 + Math.min(18, phraseHits * 5) + Math.min(10, Math.floor(avgWords / 2)) - Math.min(12, corrections.length * 3);
  let fluency = 48 + Math.min(30, turns * 3) + Math.min(14, Math.floor(avgWords * 1.3));
  let vocabulary = 50 + Math.min(24, uniqueWords * 2) + Math.min(10, phraseHits * 4);
  let naturalness = 58 + Math.min(18, turns * 2) + Math.min(12, phraseHits * 4) - Math.min(10, corrections.length * 2);
  accuracy = Math.max(35, Math.min(98, Math.round(accuracy)));
  fluency = Math.max(35, Math.min(98, Math.round(fluency)));
  vocabulary = Math.max(35, Math.min(98, Math.round(vocabulary)));
  naturalness = Math.max(35, Math.min(98, Math.round(naturalness)));
  const overall = Math.round((accuracy + fluency + vocabulary + naturalness) / 4);
  const minsText = durationSec >= 60 ? `${Math.round(durationSec / 60)}분` : `${Math.max(1, Math.round(durationSec))}초`;
  const praise = phraseHits > 0
    ? `오늘 배운 표현을 ${phraseHits}개나 자연스럽게 써 줬어요.`
    : turns >= 4
      ? '오늘 꽤 여러 번 말을 이어 갔어요.'
      : '오늘 용기 내서 말해 줬어요.';
  const nextLine = corrections.length > 0
    ? `교정 문장 ${corrections.length}개를 복습하면 다음 수업이 더 자연스러워져요.`
    : '문장이 깔끔해서 다음에는 조금 더 길게 말해 봐도 좋아요.';
  return {
    scores: { accuracy, fluency, vocabulary, naturalness, overall },
    summary_ko: `${name}님은 ${minsText} 동안 ${turns}번 말했어요. ${praise} ${nextLine}`,
    corrections,
    key_expressions: keyExpressions,
    next_mission_ko: defaultMission,
  };
}

function buildReportSystem(language, level) {
  const target = language === 'zh' ? 'Mandarin Chinese' : 'English';
  const guide = LEVEL_GUIDE[level] || LEVEL_GUIDE[3];
  return [
    `You are an expert ${target} speaking coach for a Korean learner. You just watched a short 1-on-1 video tutoring session and now write a warm, accurate post-class report in Korean.`,
    `Student level: ${guide.label}.`,
    `Evaluate only from the transcript provided. Be encouraging and specific. Never invent things the student did not say.`,
    `If the transcript is very short or empty, give a gentle, low-pressure report with modest scores (around 55-65) and simple key expressions for today's lesson.`,
    ``,
    `Return ONLY a JSON object (no code fences, no extra text) with exactly these keys:`,
    `{`,
    `  "scores": { "accuracy": <integer 0-100>, "fluency": <integer 0-100>, "vocabulary": <integer 0-100>, "naturalness": <integer 0-100>, "overall": <integer 0-100> },`,
    `  "summary_ko": "<2-3 sentence encouraging and specific evaluation in Korean. Mention something the student actually said.>",`,
    `  "corrections": [ { "said": "<what the student said, in ${target}>", "better": "<a more natural or corrected ${target} sentence>", "reason_ko": "<short Korean reason>" } ],`,
    `  "key_expressions": [ { "expr": "<useful ${target} expression for today's topic>", "meaning_ko": "<Korean meaning>", "example": "<one short example sentence in ${target}>" } ],`,
    `  "next_mission_ko": "<one concrete, encouraging speaking mission for the next class, in Korean>"`,
    `}`,
    `corrections has up to 5 items, most useful first; use an empty array if there were no real corrections.`,
    `key_expressions must have exactly 3 or 4 items for flashcard review.`,
    `Scoring guide: accuracy = grammar and word choice; fluency = length, flow and confidence; vocabulary = range and variety of words; naturalness = how native-like the phrasing is. overall = balanced average.`,
  ].join('\n');
}

function buildReportUser(ctx) {
  const lines = [];
  lines.push(`Student name: ${ctx.studentName}`);
  lines.push(`Lesson: ${ctx.lesson && ctx.lesson.title ? ctx.lesson.title : 'Free Talk'}${ctx.lesson && ctx.lesson.subtitle ? ` — ${ctx.lesson.subtitle}` : ''}`);
  if (ctx.lesson && ctx.lesson.phrases && ctx.lesson.phrases.length) {
    lines.push(`Today's target expressions: ${ctx.lesson.phrases.join(', ')}`);
  }
  const missions = missionList(ctx.lesson);
  if (missions.length) {
    lines.push(`Today's speaking missions: ${missions.map((m, i) => `${i + 1}) ${m.text}${m.key ? ` [${m.key}]` : ''}`).join(' ; ')}`);
  }
  const mins = Math.max(0, Math.round((Number(ctx.durationSec) || 0) / 60));
  lines.push(`Duration: about ${mins} minute(s)`);
  lines.push('');
  lines.push('Session transcript:');
  if (!ctx.history || !ctx.history.length) {
    lines.push('(no conversation yet)');
  } else {
    for (const h of ctx.history) {
      if (h.role === 'teacher') lines.push(`Teacher: ${h.text}`);
      else lines.push(`Student: ${h.text}${h.better ? `  [coach suggested: ${h.better}${h.reason_ko ? ` — ${h.reason_ko}` : ''}]` : ''}`);
    }
  }
  lines.push('');
  lines.push('Write the post-class report JSON in Korean as instructed.');
  return lines.join('\n');
}

function normalizeReport(parsed, ctx) {
  const fb = heuristicReport(ctx);
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  const s = p.scores && typeof p.scores === 'object' ? p.scores : {};
  const scores = {
    accuracy: clampScoreValue(s.accuracy, fb.scores.accuracy),
    fluency: clampScoreValue(s.fluency, fb.scores.fluency),
    vocabulary: clampScoreValue(s.vocabulary, fb.scores.vocabulary),
    naturalness: clampScoreValue(s.naturalness, fb.scores.naturalness),
    overall: 0,
  };
  scores.overall = clampScoreValue(
    s.overall,
    Math.round((scores.accuracy + scores.fluency + scores.vocabulary + scores.naturalness) / 4)
  );

  const corrections = [];
  if (Array.isArray(p.corrections)) {
    for (const c of p.corrections) {
      if (!c || typeof c !== 'object') continue;
      const said = cleanText(c.said || c.original, 300);
      const better = cleanText(c.better || c.corrected || c.natural, 300);
      if (!better) continue;
      corrections.push({ said, better, reason_ko: cleanText(c.reason_ko || c.reason, 200) });
      if (corrections.length >= 5) break;
    }
  }

  const keyList = [];
  if (Array.isArray(p.key_expressions)) {
    for (const k of p.key_expressions) {
      if (!k || typeof k !== 'object') continue;
      const expr = cleanText(k.expr || k.expression || k.phrase, 100);
      if (!expr) continue;
      keyList.push({ expr, meaning_ko: cleanText(k.meaning_ko || k.meaning, 160), example: cleanText(k.example, 240) });
      if (keyList.length >= 4) break;
    }
  }
  const keyExpressions = fillKeyExpressions(keyList, ctx);

  return {
    scores,
    summary_ko: cleanText(p.summary_ko, 700) || fb.summary_ko,
    corrections: Array.isArray(p.corrections) ? corrections : fb.corrections,
    key_expressions: keyExpressions,
    next_mission_ko: cleanText(p.next_mission_ko, 400) || fb.next_mission_ko,
  };
}

// ---------------------------------------------------------------- TTS (선생님 목소리 MP3)
// 브라우저 speechSynthesis는 모바일에서 비동기 응답 후 무음이 되는 경우가 있어,
// 서버가 실제 MP3를 만들어 /api/tts 로 내려줍니다. (1순위: Microsoft Edge 신경망 목소리, 2순위: Google TTS)
let EdgeTTS = null;
let EDGE_FORMAT = null;
try {
  const edgeMod = require('msedge-tts');
  EdgeTTS = edgeMod.MsEdgeTTS;
  EDGE_FORMAT = edgeMod.OUTPUT_FORMAT;
} catch (err) {
  console.warn('[tts] msedge-tts를 불러오지 못했습니다:', scrub(err && err.message));
}

const TTS_VOICES = {
  en: {
    emma: 'en-US-EmmaNeural',
    mia: 'en-US-AvaNeural',
    lily: 'en-US-JennyNeural',
    default: 'en-US-AvaNeural',
  },
  zh: {
    xiaomei: 'zh-CN-XiaoxiaoNeural',
    default: 'zh-CN-XiaoxiaoNeural',
  },
};

const TTS_ENGINE = String(process.env.TTS_ENGINE || '').trim().toLowerCase(); // 'google' 로 강제 가능
const TTS_MAX_TEXT = 500;
const TTS_CACHE_MAX_ENTRIES = 240;
const TTS_CACHE_MAX_BYTES = 40 * 1024 * 1024;
const ttsCache = new Map(); // key -> { buf, provider }
let ttsCacheBytes = 0;
const ttsInflight = new Map();

function normalizeTtsLang(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('zh') || s === 'cn' || s === 'chinese' || s === '중국어') return 'zh';
  if (s.startsWith('en') || s === 'english' || s === '영어') return 'en';
  return '';
}

function ttsVoiceFor(lang, rawVoice) {
  const table = TTS_VOICES[lang] || TTS_VOICES.en;
  const key = String(rawVoice || '').trim().toLowerCase();
  return table[key] || table.default;
}

function cleanTtsText(raw) {
  let t = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > TTS_MAX_TEXT) {
    let cut = t.slice(0, TTS_MAX_TEXT);
    const m = cut.match(/^.*[.!?。！？]/);
    if (m && m[0].length > 40) cut = m[0];
    t = cut.trim();
  }
  return t;
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function looksLikeMp3(buf) {
  if (!buf || buf.length < 64) return false;
  if (buf.slice(0, 3).toString('latin1') === 'ID3') return true;
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

/** Microsoft Edge 신경망 목소리 (자연스러운 사람 목소리) */
function synthEdge(voice, text, rate) {
  return new Promise((resolve, reject) => {
    if (!EdgeTTS || !EDGE_FORMAT) {
      reject(new Error('msedge-tts unavailable'));
      return;
    }
    const tts = new EdgeTTS({ connectionTimeoutMs: 9000, synthesisTimeoutMs: 20000 });
    let settled = false;
    const timer = setTimeout(() => finish(new Error('edge tts timeout')), 23000);
    function finish(err, buf) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { tts.close(); } catch (_) { /* 무시 */ }
      if (err) reject(err);
      else resolve(buf);
    }
    (async () => {
      try {
        await tts.setMetadata(voice, EDGE_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        const out = await tts.toStream(escapeXml(text), { rate, pitch: '+0Hz', volume: 100 });
        const stream = out && out.audioStream;
        if (!stream) throw new Error('edge tts: no audio stream');
        const chunks = [];
        stream.on('data', (chunk) => {
          if (Buffer.isBuffer(chunk)) chunks.push(chunk);
          else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
        });
        stream.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (looksLikeMp3(buf)) finish(null, buf);
          else finish(new Error('edge tts: empty audio'));
        });
        stream.on('error', (e) => finish(e || new Error('edge tts stream error')));
        stream.on('close', () => {
          if (settled) return;
          const buf = Buffer.concat(chunks);
          if (looksLikeMp3(buf)) finish(null, buf);
        });
      } catch (e) {
        finish(e);
      }
    })();
  });
}

function splitForGoogleTts(text, max) {
  const out = [];
  let rest = String(text || '').trim();
  while (rest.length > max) {
    let cut = -1;
    for (const re of [/[.!?。！？]\s/g, /[,，;；:：]\s/g, /\s/g]) {
      let m;
      let last = -1;
      re.lastIndex = 0;
      while ((m = re.exec(rest)) !== null && m.index < max) last = m.index + m[0].length;
      if (last > 20) { cut = last; break; }
    }
    if (cut < 0) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Google 번역 TTS (키 없이 동작하는 2순위 폴백) */
async function synthGoogle(lang, text) {
  const tl = lang === 'zh' ? 'zh-CN' : 'en';
  const chunks = splitForGoogleTts(text, 170);
  const buffers = [];
  const hosts = ['https://translate.google.com/translate_tts', 'https://translate.googleapis.com/translate_tts'];
  for (const chunk of chunks) {
    let ok = false;
    let lastErr = null;
    for (const host of hosts) {
      const url = `${host}?ie=UTF-8&client=tw-ob&tl=${tl}&q=${encodeURIComponent(chunk)}`;
      const t = withTimeout(9000);
      try {
        const res = await fetch(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
            Accept: 'audio/mpeg,*/*',
          },
          signal: t.signal,
        });
        const buf = Buffer.from(await res.arrayBuffer());
        if (!res.ok || !looksLikeMp3(buf)) throw new Error(`google tts HTTP ${res.status}`);
        buffers.push(buf);
        ok = true;
        break;
      } catch (e) {
        lastErr = e && e.name === 'AbortError' ? new Error('google tts timeout') : e;
      } finally {
        t.done();
      }
    }
    if (!ok) throw lastErr || new Error('google tts failed');
  }
  const buf = Buffer.concat(buffers);
  if (!looksLikeMp3(buf)) throw new Error('google tts: empty audio');
  return buf;
}

function cacheTts(key, entry) {
  ttsCache.set(key, entry);
  ttsCacheBytes += entry.buf.length;
  while (ttsCache.size > TTS_CACHE_MAX_ENTRIES || ttsCacheBytes > TTS_CACHE_MAX_BYTES) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey === undefined) break;
    const old = ttsCache.get(oldestKey);
    ttsCache.delete(oldestKey);
    if (old) ttsCacheBytes -= old.buf.length;
  }
}

async function synthesizeTts(lang, voice, text, rate) {
  const key = `${voice}|${rate.toFixed(2)}|${text}`;
  const hit = ttsCache.get(key);
  if (hit) return { buf: hit.buf, provider: `${hit.provider}:cache`, voice };
  if (ttsInflight.has(key)) return ttsInflight.get(key);

  const job = (async () => {
    const errors = [];
    if (TTS_ENGINE !== 'google') {
      try {
        const buf = await synthEdge(voice, text, rate);
        const entry = { buf, provider: 'edge' };
        cacheTts(key, entry);
        return { buf, provider: 'edge', voice };
      } catch (err) {
        errors.push(scrub(err && err.message));
      }
    }
    try {
      const buf = await synthGoogle(lang, text);
      const entry = { buf, provider: 'google' };
      cacheTts(key, entry);
      return { buf, provider: 'google', voice };
    } catch (err) {
      errors.push(scrub(err && err.message));
    }
    const e = new Error(`tts failed — ${errors.join(' | ')}`);
    e.code = 'tts_failed';
    throw e;
  })();
  ttsInflight.set(key, job);
  try {
    return await job;
  } finally {
    ttsInflight.delete(key);
  }
}

async function handleTts(req, res) {
  const src = req.method === 'POST' ? (req.body || {}) : (req.query || {});
  const lang = normalizeTtsLang(src.lang || src.language);
  if (!lang) {
    return res.status(400).json({ ok: false, error: 'bad_language', message: 'lang은 en 또는 zh 여야 합니다.' });
  }
  const text = cleanTtsText(src.text || src.q || '');
  if (!text) {
    return res.status(400).json({ ok: false, error: 'empty_text', message: '읽을 text가 비어 있습니다.' });
  }
  const slowRaw = src.slow;
  const slow = slowRaw === '1' || slowRaw === 'true' || slowRaw === true || slowRaw === 1;
  let rate = slow ? 0.72 : 0.96;
  if (src.rate !== undefined && src.rate !== null && src.rate !== '') {
    const n = Number(src.rate);
    if (Number.isFinite(n) && n >= 0.5 && n <= 1.5) rate = n;
  }
  const voice = ttsVoiceFor(lang, src.voice || src.teacher);

  try {
    const out = await synthesizeTts(lang, voice, text, rate);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', String(out.buf.length));
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-TTS-Provider', out.provider);
    res.setHeader('X-TTS-Voice', out.voice);
    res.setHeader('X-TTS-Rate', rate.toFixed(2));
    return res.end(out.buf);
  } catch (err) {
    console.error('[tts]', scrub(err && err.message));
    return res.status(502).json({
      ok: false,
      error: 'tts_failed',
      message: '선생님 목소리를 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.',
      detail: scrub(err && err.message),
    });
  }
}

// ---------------------------------------------------------------- STT (Groq Whisper 정밀 인식)
function mimeToExt(mimeType, language) {
  const m = String(mimeType || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a')) return 'mp4';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('wav')) return 'wav';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('webm')) return 'webm';
  return language === 'zh' ? 'webm' : 'webm';
}

async function transcribeGroq(buf, mimeType, language) {
  const type = String(mimeType || 'audio/webm').trim() || 'audio/webm';
  const ext = mimeToExt(type, language);
  const form = new FormData();
  form.append('file', new Blob([buf], { type }), `voice.${ext}`);
  form.append('model', STT_MODEL);
  form.append('language', language === 'zh' ? 'zh' : 'en');
  form.append('response_format', 'json');
  form.append('temperature', '0');

  const t = withTimeout(UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
      body: form,
      signal: t.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
      throw new Error(`groq stt ${res.status}: ${scrub(msg)}`);
    }
    return cleanText(data && data.text, 1200);
  } finally {
    t.done();
  }
}

async function handleStt(req, res) {
  let buf = null;
  let mimeType = '';
  const body = req.body;
  if (Buffer.isBuffer(body)) {
    buf = body;
    mimeType = String(req.get('content-type') || 'audio/webm').split(';')[0].trim();
  } else if (body && typeof body === 'object') {
    mimeType = cleanText(body.mimeType, 80).split(';')[0].trim();
    let b64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
    const dataUrl = b64.match(/^data:([^;,]+)?;base64,(.*)$/s);
    if (dataUrl) {
      if (!mimeType && dataUrl[1]) mimeType = dataUrl[1].trim();
      b64 = dataUrl[2];
    }
    b64 = b64.replace(/\s+/g, '');
    if (b64) {
      try {
        buf = Buffer.from(b64, 'base64');
      } catch (_e) {
        buf = null;
      }
    }
  }

  if (!buf || buf.length < 64) {
    return res.status(400).json({ ok: false, error: 'empty_audio', message: '녹음된 소리가 비어 있습니다.' });
  }
  if (buf.length > STT_MAX_BYTES) {
    return res.status(413).json({ ok: false, error: 'too_large', message: '녹음이 너무 깁니다. 짧게 나눠서 말해 주세요.' });
  }
  const language = body && typeof body === 'object' && body.language === 'zh' ? 'zh' : 'en';

  if (!GROQ_API_KEY) {
    return res.json({ ok: false, fallback: true, reason: 'groq_not_configured' });
  }
  try {
    const text = await transcribeGroq(buf, mimeType || 'audio/webm', language);
    return res.json({ ok: true, text, provider: 'groq-whisper' });
  } catch (err) {
    console.warn('[stt]', scrub(err && err.message));
    return res.json({ ok: false, fallback: true, reason: 'groq_failed' });
  }
}

// ---------------------------------------------------------------- API 라우트
app.get('/api/health', async (req, res) => {
  const payload = {
    ok: true,
    service: SERVICE,
    version: VERSION,
    time: new Date().toISOString(),
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
    pinRequired: PIN_REQUIRED,
    gemini: { configured: Boolean(GEMINI_API_KEY), model: DEFAULT_GEMINI_MODEL },
    groq: { configured: Boolean(GROQ_API_KEY), model: GROQ_MODEL },
    degraded: !GEMINI_API_KEY && !GROQ_API_KEY,
    tts: {
      engine: TTS_ENGINE === 'google' ? 'google-translate-tts' : (EdgeTTS ? 'msedge-tts' : 'google-fallback'),
      fallback: 'google-translate-tts',
      voices: { en: TTS_VOICES.en.default, zh: TTS_VOICES.zh.default },
      cacheEntries: ttsCache.size,
    },
    stt: {
      configured: Boolean(GROQ_API_KEY),
      model: STT_MODEL,
      provider: 'groq-whisper',
      maxBytes: STT_MAX_BYTES,
    },
    report: { available: true, fallback: 'heuristic' },
  };

  if (String(req.query.probe || '') === '1') {
    const probe = { attempted: false, ok: false, provider: null, message: '' };
    if (GEMINI_API_KEY) {
      probe.attempted = true;
      try {
        const out = await callGemini('Reply with JSON {"ok":true}.', 'ping');
        probe.ok = true;
        probe.provider = out.source;
        probe.message = 'Gemini 응답 정상';
      } catch (err) {
        probe.message = scrub(err.message);
        if (GROQ_API_KEY) {
          try {
            const out = await callGroq('Reply with JSON {"ok":true}.', 'ping');
            probe.ok = true;
            probe.provider = out.source;
            probe.message = 'Gemini 실패, Groq 응답 정상';
          } catch (err2) {
            probe.message = `${probe.message} / ${scrub(err2.message)}`;
          }
        }
      }
    } else if (GROQ_API_KEY) {
      probe.attempted = true;
      try {
        const out = await callGroq('Reply with JSON {"ok":true}.', 'ping');
        probe.ok = true;
        probe.provider = out.source;
        probe.message = 'Groq 응답 정상';
      } catch (err) {
        probe.message = scrub(err.message);
      }
    } else {
      probe.message = 'API 키가 설정되지 않았습니다 (GEMINI_API_KEY 또는 GROQ_API_KEY).';
    }
    payload.probe = probe;
  }

  res.json(payload);
});

app.get('/api/tts', ttsRateLimit, handleTts);
app.post('/api/tts', ttsRateLimit, handleTts);

app.post('/api/stt', requirePin, sttRateLimit, handleStt);

app.post('/api/chat', requirePin, rateLimit, async (req, res) => {
  const body = req.body || {};
  const language = body.language === 'zh' ? 'zh' : body.language === 'en' ? 'en' : '';
  if (!language) {
    return res.status(400).json({ ok: false, error: 'bad_language', message: 'language는 en 또는 zh 여야 합니다.' });
  }

  const nextAction = body.action === 'next';
  const message = nextAction
    ? cleanText(body.message, 1000) || '(next question)'
    : cleanText(body.message, 1000);
  if (!message) {
    return res.status(400).json({ ok: false, error: 'empty_message', message: '학생의 말이 비어 있습니다.' });
  }

  const level = Math.min(5, Math.max(1, Number(body.level) || 3));
  const studentName = cleanText(body.studentName, 24) || '학생';
  const teacherName = cleanText(body.teacherName, 24) || (language === 'zh' ? 'Xiaomei (小美老师)' : 'Teacher Mia');
  const lesson = body.lesson && typeof body.lesson === 'object'
    ? {
        title: cleanText(body.lesson.title, 80),
        subtitle: cleanText(body.lesson.subtitle, 120),
        phrases: Array.isArray(body.lesson.phrases)
          ? body.lesson.phrases.slice(0, 8).map((p) => cleanText(p, 40)).filter(Boolean)
          : [],
        missions: sanitizeMissions(body.lesson.missions),
      }
    : null;
  if (lesson && !lesson.missions.length && lesson.phrases.length) {
    lesson.missions = lesson.phrases.slice(0, 3).map((p) => ({ text: `Use "${p}" in a sentence.`, key: p }));
  }

  const history = Array.isArray(body.history)
    ? body.history
        .filter((h) => h && (h.role === 'teacher' || h.role === 'student') && typeof h.text === 'string')
        .slice(-12)
        .map((h) => ({ role: h.role, text: cleanText(h.text, 400) }))
        .filter((h) => h.text)
    : [];
  const missionsDone = Array.isArray(body.missionsDone)
    ? body.missionsDone.map((n) => parseInt(n, 10)).filter((n) => n >= 1 && n <= 3)
    : [];

  const ctx = { language, level, lesson, studentName, teacherName, missionsDone, message };
  const system = systemPrompt(ctx);
  const user = userTurn({ message, history, hintUsed: Boolean(body.hintUsed), lesson, nextAction, missionsDone });

  const attempts = [];
  // reply·hint·paraphrase·korean_note 를 모두 한글로 담아야 해서 여유 있게 잡습니다(부족하면 JSON이 잘려 파싱 실패).
  const chatOpts = { maxOutputTokens: 2048, maxTokens: 1600 };
  let parsed = null;
  let source = '';
  let lastRaw = '';

  if (GEMINI_API_KEY) {
    try {
      const out = await callGemini(system, user, chatOpts);
      const p = extractJson(out.text);
      if (p) {
        parsed = p;
        source = out.source;
      } else {
        attempts.push('gemini: 응답 JSON을 읽지 못했습니다');
        lastRaw = out.text;
      }
    } catch (err) {
      attempts.push(scrub(err.message));
    }
  }
  if (!parsed && GROQ_API_KEY) {
    try {
      const out = await callGroq(system, user, chatOpts);
      const p = extractJson(out.text);
      if (p) {
        parsed = p;
        source = out.source;
      } else {
        attempts.push('groq: 응답 JSON을 읽지 못했습니다');
        lastRaw = out.text;
      }
    } catch (err) {
      attempts.push(scrub(err.message));
    }
  }

  if (!parsed) {
    // 키가 없거나 두 제공자 모두 실패(또는 형식 오류): 수업이 끊기지 않도록 부드러운 기본 응답
    const degraded = localFallbackResponse(ctx);
    return res.json({
      ok: true,
      ...degraded,
      source: 'local-fallback',
      degraded: true,
      note: lastRaw
        ? 'AI 응답 형식을 읽지 못해 기본 응답을 보냈습니다.'
        : attempts.length
          ? 'AI 연결 실패로 기본 응답을 보냈습니다.'
          : 'API 키가 설정되지 않아 기본 응답을 보냈습니다.',
      detail: attempts.join(' | ').slice(0, 300),
      ...(lastRaw ? { raw: cleanText(lastRaw, 300) } : {}),
    });
  }

  return res.json({ ok: true, ...normalizeResponse(parsed, ctx), source, degraded: false });
});

app.post('/api/report', requirePin, rateLimit, async (req, res) => {
  const body = req.body || {};
  const language = body.language === 'zh' ? 'zh' : body.language === 'en' ? 'en' : '';
  if (!language) {
    return res.status(400).json({ ok: false, error: 'bad_language', message: 'language는 en 또는 zh 여야 합니다.' });
  }
  const level = Math.min(5, Math.max(1, Number(body.level) || 3));
  const studentName = cleanText(body.studentName, 24) || '학생';
  const lessonRaw = body.lesson && typeof body.lesson === 'object' ? body.lesson : null;
  const lesson = lessonRaw
    ? {
        title: cleanText(lessonRaw.title, 80),
        subtitle: cleanText(lessonRaw.subtitle, 120),
        phrases: Array.isArray(lessonRaw.phrases)
          ? lessonRaw.phrases.slice(0, 8).map((p) => cleanText(p, 40)).filter(Boolean)
          : [],
        missions: sanitizeMissions(lessonRaw.missions),
        steps: sanitizeSteps(lessonRaw.steps),
      }
    : null;
  const history = Array.isArray(body.history)
    ? body.history
        .filter((h) => h && (h.role === 'teacher' || h.role === 'student') && typeof h.text === 'string')
        .slice(-40)
        .map((h) => {
          const item = { role: h.role, text: cleanText(h.text, 400) };
          if (h.role === 'student' && h.better) {
            item.better = cleanText(h.better, 300);
            item.reason_ko = cleanText(h.reason_ko, 200);
          }
          return item;
        })
        .filter((h) => h.text)
    : [];
  const durationSec = Math.max(0, Math.min(7200, Number(body.durationSec) || 0));
  const ctx = { language, level, lesson, studentName, history, durationSec };

  const system = buildReportSystem(language, level);
  const user = buildReportUser(ctx);
  const attempts = [];
  const llmOpts = { maxOutputTokens: 1600, maxTokens: 1600, temperature: 0.4 };

  if (GEMINI_API_KEY) {
    try {
      const out = await callGemini(system, user, llmOpts);
      const parsed = extractJson(out.text);
      if (parsed) {
        return res.json({ ok: true, ...normalizeReport(parsed, ctx), source: out.source, degraded: false });
      }
      attempts.push('gemini: 응답 JSON을 읽지 못했습니다');
    } catch (err) {
      attempts.push(scrub(err.message));
    }
  }
  if (GROQ_API_KEY) {
    try {
      const out = await callGroq(system, user, llmOpts);
      const parsed = extractJson(out.text);
      if (parsed) {
        return res.json({ ok: true, ...normalizeReport(parsed, ctx), source: out.source, degraded: false });
      }
      attempts.push('groq: 응답 JSON을 읽지 못했습니다');
    } catch (err) {
      attempts.push(scrub(err.message));
    }
  }

  return res.json({
    ok: true,
    ...heuristicReport(ctx),
    source: 'heuristic-fallback',
    degraded: true,
    note: attempts.length
      ? 'AI 분석을 잠시 불러오지 못해 기본 분석으로 성적표를 만들었어요.'
      : 'AI 키가 없어 기본 분석으로 성적표를 만들었어요.',
  });
});

// ---------------------------------------------------------------- 정적 파일
app.use(
  express.static(path.join(__dirname, 'public'), {
    etag: true,
    maxAge: '1h',
    setHeaders: (res, filePath) => {
      if (/\.(html|webmanifest)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

app.get('/healthz', (req, res) => res.redirect(307, '/api/health'));

app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, error: 'not_found', message: '없는 API 주소입니다.' });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: 'too_large', message: '요청이 너무 큽니다.' });
  }
  console.error('[error]', scrub(err && err.message));
  res.status(500).json({ ok: false, error: 'server_error', message: '서버에서 문제가 생겼어요.' });
});

const server = app.listen(PORT, () => {
  const status = [
    `listening on http://localhost:${PORT}`,
    GEMINI_API_KEY ? `gemini(${DEFAULT_GEMINI_MODEL})` : 'gemini(키 없음)',
    GROQ_API_KEY ? `groq(${GROQ_MODEL})` : 'groq(키 없음)',
    PIN_REQUIRED ? 'PIN 사용' : 'PIN 없음',
  ].join(' · ');
  console.log(`[${SERVICE}] ${status}`);
});

function shutdown(signal) {
  console.log(`[${SERVICE}] ${signal} 수신, 종료합니다.`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = app;
