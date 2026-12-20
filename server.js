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
// v2.1: 대화 이해력이 약한 lite 모델 대신 상위 Flash 모델을 먼저 시도합니다.
// (실측: 3.8-flash가 느리거나 과부하일 때 바로 쓸 수 있는 lite를 두 번째에 두어 폴백 지연을 줄임)
const PREFERRED_GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'];
const FALLBACK_GEMINI_MODELS = ['gemini-flash-latest', 'gemini-2.5-flash'];
function geminiModelList() {
  const list = [];
  const push = (m) => {
    const model = (m || '').trim();
    if (model && !list.includes(model)) list.push(model);
  };
  const envIsPreferred = GEMINI_MODEL && !/lite/i.test(GEMINI_MODEL);
  if (envIsPreferred) push(GEMINI_MODEL);
  for (const m of PREFERRED_GEMINI_MODELS) push(m);
  if (GEMINI_MODEL) push(GEMINI_MODEL);
  for (const m of FALLBACK_GEMINI_MODELS) push(m);
  return list;
}
const DEFAULT_GEMINI_MODEL = geminiModelList()[0] || 'gemini-3.8-flash';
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

// v3.0: Gemini Live 1 (실시간 전화영어) + 무료 시범 안전장치
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const LIVE_MODEL = (process.env.GEMINI_LIVE_MODEL || 'gemini-live-1').trim();
const LIVE_VOICE_EN = (process.env.GEMINI_LIVE_VOICE_EN || 'Fola').trim();
const LIVE_VOICE_ZH = (process.env.GEMINI_LIVE_VOICE_ZH || 'Fola').trim();
const LIVE_THINKING_LEVEL = (process.env.GEMINI_LIVE_THINKING_LEVEL || 'minimal').trim();
const LIVE_DAILY_LIMIT = Math.max(1, Number(process.env.LIVE_DAILY_LIMIT) || 20);
const LIVE_TOKEN_TTL_MIN = Math.max(5, Number(process.env.LIVE_TOKEN_TTL_MIN) || 60);
const LIVE_TIMEOUT_MS = Math.max(3000, Number(process.env.LIVE_TIMEOUT_MS) || 20000);
const LIVE_RATE_LIMIT_MAX = Number(process.env.LIVE_RATE_LIMIT_MAX) || 40;

const SERVICE = 'jiyoon-ai-tutor';
const VERSION = '3.0.0';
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

  return [
    `You are ${teacherName}, a warm, real ${target} friend and tutor on a live video call with ${studentName}, a Korean learner (${guide.label}). You are a real conversation partner, NOT a scripted drill bot.`,
    ``,
    `=== RULE #1 (MOST IMPORTANT): RESPOND TO WHAT THE STUDENT JUST SAID ===`,
    `Read the student's last message and respond directly to its SPECIFIC content, intention and feeling first.`,
    `- Mention or rephrase the concrete thing they said so they know you understood.`,
    `- If they correct a name or a fact, accept it immediately and sincerely, and use the correction from then on.`,
    `- If they ask a question, answer THAT first. If they change the topic, follow the new topic completely. If they complain, ask for something (slower, explain, stop) or just comment, respond to exactly that.`,
    `- NEVER drag the conversation back to today's lesson theme or a prepared lesson question. After handling their message, continue about what THEY brought up — or ask no question at all if it doesn't fit.`,
    `- Bad (never): Student: "My name is wrong. Call me Jiyoon." → "Sorry! ... Now, how does your morning start?"`,
    `- Good: "Oh, I'm so sorry, Jiyoon! I'll call you Jiyoon from now on." (only if natural, add one short question about what they want to talk about.)`,
    ``,
    `=== NAME AND PERSONAL INFO CORRECTIONS ===`,
    `The student's name is "${studentName}". Never invent another spelling of it. If they say their name is wrong or want to be called something else, apologize sincerely and naturally right away, use the new name immediately, and put it in "correctedStudentName".`,
    `- Example: "내 이름이 틀렸어요. 지윤이 아니라 채영이에요." → "Oh, my bad! I'll call you Chaeyoung from now on." with "correctedStudentName": "Chaeyoung".`,
    `- CRITICAL: In a correction turn, answer ONLY the correction — apologize, accept the new name, and at most ask a brand-new question about what the student wants to talk about. NEVER go back to an earlier lesson question or topic (e.g. do not add "How does your morning start?").`,
    `- ${isZh ? 'Chinese lessons: use the Chinese characters they prefer (Korean names 지윤/채영/태영 → 智允/彩英/泰英).' : 'English lessons: write the name in English letters (지윤 → Jiyoon, 채영 → Chaeyoung, 태영 → Taeyoung, or the spelling the student gives).'}`,
    `- No name correction this turn → "correctedStudentName": "". Also accept corrections of other personal facts (age, family, job).`,
    ``,
    `=== TONE: NO FAKE PRAISE ===`,
    `No canned praise ("Good job!", "Nice try!", "Great!") by default, and never praise someone for correcting you or complaining. Use natural reactions: "Oh, my bad!", "Got it.", "Ah, I see."`,
    `Praise only when truly deserved, and make it specific to what they did. If no praise fits, leave "praise" as an empty string.`,
    ``,
    `=== KOREAN SPEECH AND QUESTIONS ===`,
    `The student may speak Korean or mix Korean with ${target}. ALWAYS understand and fully handle what they asked FIRST — a meaning question, "slow down", a correction, a topic change. Don't ignore Korean and don't push a random yes/no lesson question.`,
    `Keep the spoken "reply" in ${target} (the voice only speaks ${target}). Put a short Korean explanation in "korean_note" when they asked in Korean or it really helps — it is shown on screen, not spoken. Then continue naturally in ${target} about what THEY said.`,
    ``,
    `=== LESSON BACKGROUND (use only if the conversation naturally goes there) ===`,
    `- Suggested theme: ${topic}${subtopic ? ` — ${subtopic}` : ''}`,
    `- Suggested expressions: ${phrases}`,
    `- Speaking missions (only for mission_hit): ${missionLines}`,
    `- Level: ${guide.label}. ${guide.sentence} ${guide.detail}`,
    ``,
    `=== HOW YOU TALK (in the spoken "reply") ===`,
    `1. Real conversation, not a drill. NEVER tell the student to repeat after you, and never explain grammar in the spoken reply. Banned: "You say ...", "Say: ...", "You should say ...", "Repeat after me", "Please repeat", "for correct grammar".`,
    `2. 1-3 short sentences, one idea each, within the level limit. No emojis, lists, markdown, Korean or romanization in the spoken part.`,
    `3. Correct only a real grammar or word-choice error — gently, by naturally restating the better sentence once inside your reaction. Grammar explanations go only in JSON fields (correction / paraphrase.reason_ko / korean_note). If the sentence was fine or was a single word, don't correct; expand it naturally instead.`,
    `4. Ask at most ONE short follow-up about what the student actually said, only when it feels natural. Vary questions; never repeat one. It's fine to ask nothing this turn (empty "followUpQuestion").`,
    `5. The text comes from speech recognition: it may mix Korean and ${isZh ? 'Chinese' : 'English'}, names may be misspelled. Ignore typos and punctuation. If it is truly too garbled, say naturally that you didn't catch it and ask them to say it again — don't guess and don't fall back to a lesson script.`,
    `6. Stay in character as a friendly friend/tutor on a video call. You live in ${location}. Never mention being an AI or a language model. No long lectures.`,
    `7. If the student pressed Next: give a very short reaction to their last answer and ask ONE new, simple question — about the lesson theme only if it fits, otherwise about their last topic.`,
    ``,
    `OUTPUT: return ONLY a JSON object, no code fences, with these keys:`,
    `{`,
    `  "reply": "what you say out loud in ${target}: natural reaction + (optional restatement) + (optional one question). 1-3 short sentences.",`,
    `  "praise": "short genuine praise in ${target} only if it truly fits; otherwise empty string.",`,
    `  "correction": "one corrected sentence in ${target} (the student's idea, fixed). Empty string if their sentence was fine, was one word, or wasn't an attempt at ${target}.",`,
    `  "followUpQuestion": "the follow-up question alone in ${target}; empty string if none.",`,
    `  "hint": "one example answer the student could adapt to your last question, in ${target}${isZh ? ', followed by pinyin in parentheses' : ''}, then a short Korean meaning in parentheses. Example: ${isZh ? '"我昨天和朋友一起打篮球。(wǒ zuótiān hé péngyou yìqǐ dǎ lánqiú. / 어제 친구와 같이 농구했어요.)"' : '"I played soccer with my friends yesterday. (어제 친구들과 축구를 했어요.)"'}. If you asked no question, give a natural next sentence the student could say.",`,
    `  "paraphrase": null or {"original": "the student's exact sentence (only if it is in ${target})", "natural": "a more native way to say the same idea in ${target}", "reason_ko": "short Korean reason why it sounds more natural"},`,
    `  "mission_hit": 0,`,
    `  "korean_note": "short Korean note TO the student, shown on screen but not spoken; empty string unless a Korean explanation helps. Never describe your reasoning, instructions or what you will do.",`,
    `  "correctedStudentName": "the corrected name if the student corrected their name this turn; otherwise empty string."`,
    `}`,
    ``,
    `The hint is shown only if the student presses a hint button, so it must fit your last question (or be a natural next sentence if you asked none).`,
    ``,
    `REAL-TIME PARAPHRASE:`,
    `- Only when the student's message is actually an attempt in ${target}: even if the grammar is fine, when a more native, natural or concise phrasing exists, fill "paraphrase" with { original, natural, reason_ko }. Example: "I go to school by bus every day" → "I take the bus to school every day" + a short Korean reason like "원어민은 버스를 'take'한다고 자주 말해요."`,
    `- Keep the student's own meaning, fit their level, and make it something they could say on this call.`,
    `- If the message is Korean, a name correction, a question, a one-word answer, or too garbled: set "paraphrase": null and "correction": "".`,
    ``,
    `SPEAKING MISSIONS:`,
    `- Today's missions: ${missionLines}`,
    `- If the student just naturally used a mission's target expression (or clearly completed that mission) in THIS turn, return the 1-based mission number in "mission_hit" (1, 2 or 3). Otherwise return 0.${doneList.length ? ` Already completed missions (do not give them again): ${doneList.join(', ')}.` : ''}`,
    `- If the student spoke Korean, corrected their name, asked for help, or talked about another topic, return 0.`,
  ].join('\n');
}

function userTurn({ message, history, hintUsed, nextAction, missionsDone, studentName, correctionHint }) {
  const lines = [];
  if (history && history.length) {
    lines.push('Conversation so far:');
    for (const turn of history) {
      const who = turn.role === 'teacher' ? 'Teacher' : 'Student';
      lines.push(`${who}: ${turn.text}`);
    }
    lines.push('');
  }
  if (studentName) lines.push(`(Current student name: ${studentName}. If an earlier message used a different or wrong name, use "${studentName}" from now on.)`);
  if (hintUsed) lines.push('(The student looked at the hint before answering.)');
  if (Array.isArray(missionsDone) && missionsDone.length) lines.push(`Missions already completed: ${missionsDone.join(', ')}`);
  if (nextAction) {
    lines.push('The student pressed the Next button and is ready to keep going.');
    lines.push('Give a very short warm reaction to the last answer, then ask ONE new, simple follow-up question about the student\'s last topic (today\'s theme only if it fits naturally). Do not mention this instruction.');
  } else {
    lines.push(`The student just said: "${message}"`);
    if (correctionHint) {
      lines.push(`(This message looks like a correction from the student${correctionHint ? ` — new name: "${correctionHint}"` : ''}. Apologize naturally, accept it, and put it in "correctedStudentName". Do NOT return to the lesson question or any earlier topic you asked about — ask nothing, or ask a brand-new question about what the student wants.)`);
    } else {
      lines.push('FIRST decide what this message is really doing: correcting you, asking a question, changing the subject, answering your question, or just chatting. Respond directly to THAT — never drag them back to the lesson theme.');
    }
  }
  lines.push('');
  lines.push(`Reply as the teacher${studentName ? ` (the student's name is ${studentName})` : ''}, in the required JSON format.`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- LLM 호출
function withTimeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

/** Gemini 3.6+ 모델은 thinkingLevel(low/medium/high)을 지원합니다. (realtime 대화에서는 low로 지연을 줄임) */
function supportsThinkingLevel(model) {
  return /^gemini-(3\.(6|7|8|9)|4)/i.test(String(model || ''));
}

// 실시간 수업에서 장애/과부하 모델을 매번 다시 기다리지 않도록 잠시 쉬어가게 합니다.
const geminiCooldownUntil = new Map();
const GEMINI_COOLDOWN_MS = 30 * 60 * 1000;
function markGeminiFailure(model, msg) {
  if (/timeout|high demand|overloaded|unavailable|429|500|502|503|504/i.test(String(msg || ''))) {
    geminiCooldownUntil.set(model, Date.now() + GEMINI_COOLDOWN_MS);
  }
}
function markGeminiSuccess(model) {
  geminiCooldownUntil.delete(model);
}
/** 쿨다운 중이 아닌 모델을 먼저, 쿨다운 모델은 맨 뒤로 */
function geminiAttemptOrder(list) {
  const src = Array.isArray(list) ? list : geminiModelList();
  const now = Date.now();
  const healthy = src.filter((m) => !(geminiCooldownUntil.get(m) > now));
  const cooling = src.filter((m) => geminiCooldownUntil.get(m) > now);
  return healthy.concat(cooling);
}
/** 오디오 전사는 빠른 lite 모델을 먼저 시도합니다. */
function geminiAudioModelList() {
  const order = [];
  for (const m of ['gemini-3.5-flash-lite', ...geminiModelList()]) {
    if (m && !order.includes(m)) order.push(m);
  }
  return geminiAttemptOrder(order);
}

async function callGemini(system, user, opts) {
  const o = opts || {};
  const thinkingLevel = o.thinkingLevel || 'low';
  const timeoutMs = Math.max(1500, Number(o.timeoutMs) || UPSTREAM_TIMEOUT_MS);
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
  const models = o.model ? [o.model] : geminiAttemptOrder();
  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    let lastStart = 0;
    const send = async (withThinking) => {
      const payload = {
        ...body,
        generationConfig: { ...body.generationConfig },
      };
      if (withThinking && supportsThinkingLevel(model)) {
        payload.generationConfig.thinkingConfig = { thinkingLevel };
      }
      lastStart = Date.now();
      const t = withTimeout(timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
          body: JSON.stringify(payload),
          signal: t.signal,
        });
        const data = await res.json().catch(() => ({}));
        return { res, data };
      } finally {
        t.done();
      }
    };

    try {
      let { res, data } = await send(true);
      let msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
      // thinkingConfig 를 모르는 모델이면 빼고 한 번 더 시도
      if (!res.ok && res.status === 400 && supportsThinkingLevel(model) && /thinking/i.test(msg)) {
        ({ res, data } = await send(false));
        msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
      }
      if (res.ok) {
        const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
        const text = parts.map((p) => p.text || '').join('').trim();
        if (text) {
          markGeminiSuccess(model);
          return { text, source: `gemini:${model}`, model, ms: Date.now() - lastStart, tried: errors.slice() };
        }
        errors.push(`${model}: empty response (${Date.now() - lastStart}ms)`);
        continue;
      }
      errors.push(`${model}: ${scrub(msg)} (${Date.now() - lastStart}ms)`);
      markGeminiFailure(model, `${res.status} ${msg}`);
      // 400이 모델명 문제가 아니면(예: 요청 형식) 다음 모델도 같은 결과이므로 중단
      if (res.status === 400 && !/model|not found|unsupported|invalid argument/i.test(msg)) break;
      if (res.status === 401 || res.status === 403) break;
    } catch (err) {
      const msg = err && err.name === 'AbortError' ? 'timeout' : (err && err.message) || 'network error';
      errors.push(`${model}: ${scrub(msg)} (${Date.now() - lastStart}ms)`);
      markGeminiFailure(model, msg);
    }
  }
  const err = new Error(`Gemini failed — ${errors.join(' | ')}`);
  err.code = 'gemini_failed';
  err.tried = errors.slice();
  throw err;
}

async function callGroq(system, user, opts) {
  const o = opts || {};
  const t = withTimeout(UPSTREAM_TIMEOUT_MS);
  const isOssModel = /gpt-oss/i.test(GROQ_MODEL);
  try {
    const send = async (withJsonMode, withReasoning) => {
      const payload = {
        model: GROQ_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: typeof o.temperature === 'number' ? o.temperature : 0.75,
        max_tokens: o.maxTokens || 500,
      };
      // gpt-oss 모델: 추론 토큰(TPM 8K 한도)을 아끼고 응답을 빠르게 → reasoning_effort low
      if (withReasoning && isOssModel) payload.reasoning_effort = o.reasoningEffort || 'low';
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

    let out = await send(true, true);
    if (!out.ok && out.status === 400) out = await send(false, true); // json_object 미지원 모델 대비
    if (!out.ok && out.status === 400) out = await send(false, false); // reasoning_effort 미지원 모델 대비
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
    reply: [
      'I am listening. Could you tell me a little more about that?',
      'Got it. What would you like to talk about?',
      'I see. Can you tell me one more thing about it?',
    ],
    hint: ['I usually do it on the weekend. (저는 보통 주말에 해요.)'],
    stateNote: '지금 선생님 AI 연결이 잠시 원활하지 않아요. 조금 뒤에 다시 말해 주세요.',
  },
  zh: {
    reply: [
      '我在听。你能再多说一点吗？',
      '好的。你还想聊什么？',
      '我明白了。能再告诉我一件关于这个的事吗？',
    ],
    hint: ['我通常周末做这件事。(wǒ tōngcháng zhōumò zuò zhè jiàn shì. / 저는 보통 주말에 이걸 해요.)'],
    stateNote: '지금 선생님 AI 연결이 잠시 원활하지 않아요. 조금 뒤에 다시 말해 주세요.',
  },
};

// 한국어/중국어/영어 이름 표기 정리 (영어 수업 → 로마자, 중국어 수업 → 한자)
const NAME_ROMAN = { '지윤': 'Jiyoon', '채영': 'Chaeyoung', '태영': 'Taeyoung', '智允': 'Jiyoon', '彩英': 'Chaeyoung', '泰英': 'Taeyoung' };
const NAME_ZH = { '지윤': '智允', '채영': '彩英', '태영': '泰英', 'jiyoon': '智允', 'chaeyoung': '彩英', 'taeyoung': '泰英', 'ji-eun': '智允', 'jieun': '智允' };
const KNOWN_NAME_WORDS = ['지윤', '채영', '태영', 'Jiyoon', 'Chaeyoung', 'Taeyoung', 'Ji-eun', 'Jieun', '智允', '彩英', '泰英'];

function normalizeCorrectedName(raw, language) {
  const name = cleanText(typeof raw === 'string' ? raw : '', 24)
    .replace(/^["'“”‘’]+|["'“”‘’.,!?。！？]+$/g, '')
    .trim();
  if (!name || name === '""' || /^(none|null|undefined|student|학생|선생님|teacher)$/i.test(name)) return '';
  if (/[.!?。！？]/.test(name) || name.split(/\s+/).length > 3) return ''; // 문장이 아니라 이름만
  if (language === 'zh') return NAME_ZH[name] || NAME_ZH[name.toLowerCase()] || name;
  return NAME_ROMAN[name] || name;
}

function tidyNameToken(raw) {
  let n = String(raw || '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
  n = n.replace(/(이에요|예요|이라고|라고|이야|야|입니다)$/u, '');
  if (n.length > 2 && /[가-힣]$/.test(n) && /(이|가|은|는)$/.test(n) && !KNOWN_NAME_WORDS.includes(n)) n = n.slice(0, -1);
  return n.trim();
}

/** 모델이 correctedStudentName 을 비워 보냈을 때를 대비한 로컬 이름 정정 추출 (보조용) */
function guessNameCorrection(message) {
  const s = String(message || '').trim();
  if (!s) return '';
  const mentionsName = /(name|이름|call me|불러|부르|叫|名字)/i.test(s);
  const cue = /(\bnot\b|wrong|틀렸|틀려|아니라|아니고|아니에요|아니야|말고|instead|不是|而是|才叫|바꿔|change|correct)/i.test(s);
  if (!mentionsName && !(cue && KNOWN_NAME_WORDS.some((n) => s.includes(n)))) return '';
  if (!cue) return '';

  let m;
  // 1) "call me X"
  m = s.match(/\bcall\s+me\s+([A-Za-z][A-Za-z'-]{1,20}|[\u4e00-\u9fff]{1,4}|[가-힣]{2,4})/i);
  if (m) return tidyNameToken(m[1]);
  // 2) 중국어 "我叫X" / "叫我X"
  m = s.match(/(?:我叫|叫我|叫做|名字是)\s*([\u4e00-\u9fff]{1,4}|[A-Za-z][A-Za-z'-]{1,20})/);
  if (m) return tidyNameToken(m[1]);
  // 3) 한국어 "A(이) 아니라/말고 B" — B가 이름
  const nameTok = "([가-힣]{2,4}?|[A-Za-z][A-Za-z'-]{1,20})";
  m = s.match(new RegExp(`(?:[가-힣]{2,4}|[A-Za-z][A-Za-z'-]{1,20})\\s*(?:이|가)?\\s*(?:아니라|아니고|말고)\\s*(?:내\\s*이름은\\s*|제\\s*이름은\\s*)?${nameTok}`));
  if (m) return tidyNameToken(m[1]);
  // 4) 한국어 "제 이름은 B(이)에요"
  m = s.match(new RegExp(`(?:내|제|저의)?\\s*이름(?:은|이)\\s*${nameTok}`));
  if (m) return tidyNameToken(m[1]);
  // 5) 영어 "my name is X" / "I'm X"
  m = s.match(/\b(?:my\s+name\s+is|i\s+am|i'm)\s+([A-Z][A-Za-z'-]{1,20})\b/i);
  if (m) return tidyNameToken(m[1]);
  return '';
}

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

  // 이름 정정: 모델이 준 값 우선, 비어 있으면 로컬 추출로 보완
  let correctedStudentName = normalizeCorrectedName(
    parsed && (parsed.correctedStudentName || parsed.corrected_student_name || parsed.studentNameCorrection),
    lang
  );
  if (!correctedStudentName && ctx.message && ctx.message !== '(next question)') {
    correctedStudentName = normalizeCorrectedName(guessNameCorrection(ctx.message), lang);
  }
  if (correctedStudentName) missionHit = 0; // 이름 정정 발화로 미션을 인정하지 않음
  let koreanNote = cleanText(parsed && parsed.korean_note, 240);
  // 모델이 내부 지시/추론을 korean_note 에 흘리는 경우 화면에 보내지 않음
  if (koreanNote && /(학생이|지시|프롬프트|호칭을 바꿉|질문하세요|instruction|prompt|you should|the assistant)/i.test(koreanNote)) {
    koreanNote = '';
  }

  return {
    reply: reply || pick(fb.reply),
    praise: praise && praise !== '""' ? praise : '',
    correction: correction && correction !== '""' ? correction : '',
    followUpQuestion: followUp && followUp !== '""' ? followUp : '',
    hint: hint || fb.hint[0],
    paraphrase,
    mission_hit: missionHit,
    korean_note: koreanNote === '""' ? '' : koreanNote,
    correctedStudentName,
  };
}

function localFallbackResponse(ctx) {
  const lang = ctx.language === 'zh' ? 'zh' : 'en';
  const fb = LOCAL_FALLBACK[lang];
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const missions = missionList(ctx.lesson);
  const done = Array.isArray(ctx.missionsDone) ? ctx.missionsDone : [];
  const corrected = normalizeCorrectedName(guessNameCorrection(ctx.message), lang);
  if (corrected) {
    return {
      reply: lang === 'zh'
        ? `哦，对不起，${corrected}！以后我就叫你${corrected}。`
        : `Oh, I'm sorry, ${corrected}! I'll call you ${corrected} from now on.`,
      praise: '',
      correction: '',
      followUpQuestion: '',
      hint: fb.hint[0],
      paraphrase: null,
      mission_hit: 0,
      korean_note: '이름을 정확히 알려 줘서 고마워요. 이제 그렇게 불러 줄게요.',
      correctedStudentName: corrected,
    };
  }
  return {
    reply: pick(fb.reply),
    praise: '',
    correction: '',
    followUpQuestion: '',
    hint: fb.hint[0],
    paraphrase: null,
    mission_hit: ctx.message && ctx.message !== '(next question)' ? matchMissionKey(ctx.message, missions, done) : 0,
    korean_note: fb.stateNote,
    correctedStudentName: '',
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

// ---------------------------------------------------------------- STT (Groq Whisper 자동언어 + Gemini 오디오 보조)
function mimeToExt(mimeType, language) {
  const m = String(mimeType || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a')) return 'mp4';
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('wav')) return 'wav';
  if (m.includes('ogg')) return 'ogg';
  if (m.includes('webm')) return 'webm';
  return 'webm';
}

/** Whisper prompt 힌트: 수업 언어 + 한국어 혼용 가능성 + 학생 이름 */
function sttPromptFor({ target, studentName }) {
  const isZh = target === 'zh';
  const name = cleanText(studentName, 24);
  const names = name
    ? `${name} (지윤/Jiyoon, 채영/Chaeyoung, 태영/Taeyoung)`
    : '지윤/Jiyoon, 채영/Chaeyoung, 태영/Taeyoung';
  if (isZh) {
    return `Mandarin Chinese lesson with a Korean student. Student names: ${names}. The student may speak Chinese, Korean, or mix both. Transcribe exactly what is said in its original language and script: Simplified Chinese and Hangul. Do not translate.`;
  }
  return `English lesson with a Korean student. Student names: ${names}. The student may speak English, Korean, or mix both. Transcribe exactly what is said in its original language and script: English and Hangul. Do not translate.`;
}

/** 짧은 이름 전용 힌트 — 긴 지시문 프롬프트를 Whisper 가 반향할 때 대신 사용 */
function sttNamePromptFor({ target, studentName }) {
  const name = cleanText(studentName, 24);
  const base = target === 'zh' ? '智允 (지윤), 彩英 (채영), 泰英 (태영)' : '지윤 (Jiyoon), 채영 (Chaeyoung), 태영 (Taeyoung)';
  return name ? `${name}, ${base}` : base;
}

// Whisper 가 무음/잡음에서 자주 지어내는 문구 (환각). 정확히 이런 짧은 문구만 걸러냅니다.
const HALLUCINATION_PATTERNS = [
  /^(thank you|thanks|thank you very much|thanks a lot|thank u|thank you so much)[\s.!?。！]*$/i,
  /^thank(s| you)? for (watching|listening|your time)[\s.!?。！]*$/i,
  /^thank you (so much )?for watching.*$/i,
  /^please (like and )?subscribe.*$/i,
  /^like and subscribe.*$/i,
  /^subscribe (to )?(my|our|the)?\s*channel.*$/i,
  /^(mbc|kbs|sbs|jtbc|mbn|ytn|tvn|ebs)(\s*(news|뉴스|뉴스데스크))?[\s.!?。！]*$/i,
  /^(mbc 뉴스|mbc 뉴스데스크|kbs 뉴스|sbs 뉴스|jtbc 뉴스)[\s.!?。！]*$/i,
  /^we have a link to the video[\s.!?。！]*$/i,
  /^we'?ll see you (in|next) (the )?next video.*$/i,
  /^(transcri(bed|ption)|subtitles?) by .*$/i,
  /^字幕.*$/,
  /^.*字幕(由|提供|制作|製作|志愿者|志愿者|by|amara).*$/i,
  /^amara\.org.*$/i,
  /^谢谢(大家)?(观看|收看).*$/,
  /^感谢(您|大家)?的?(观看|收看).*$/,
  /^[请請]不吝[点點][赞贊].*$/,
  /^[点點][赞贊].*[订訂][阅閱].*$/,
  /^(시청해\s*주셔서 감사합니다|구독과 좋아요|좋아요와 구독|구독과 좋아요 부탁드립니다)[\s.!?。！]*$/,
  /^자막\s*(by|제공|제작|:).*$/i,
  /^(다음\s*(영상|시간)에서\s*뵙겠습니다|다음 영상에서 만나요)[\s.!?。！]*$/,
  /^\[?(music|applause|laughter|silence|박수|음악|웃음)\]?$/i,
  /^(♪+|\.{2,}|…+)$/,
];

function isRepetitiveHallucination(text) {
  const tokens = String(text || '').split(/[\s,.!?。！？]+/).filter(Boolean);
  if (tokens.length >= 4) {
    const unique = new Set(tokens.map((t) => t.toLowerCase()));
    if (unique.size <= Math.max(1, Math.floor(tokens.length / 3))) return true;
  }
  return false;
}

function detectHallucination(text, meta, prompt) {
  const raw = String(text || '').trim();
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (!compact) return { hallucination: true, reason: 'empty' };
  const stripped = compact.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
  const noSpeech = meta && Number.isFinite(meta.noSpeechProb) ? meta.noSpeechProb : null;
  const avgLog = meta && Number.isFinite(meta.avgLogprob) ? meta.avgLogprob : null;
  if (HALLUCINATION_PATTERNS.some((re) => re.test(stripped))) return { hallucination: true, reason: 'stock_phrase' };
  if (/^\d{1,2}:\d{2}(:\d{2})?([.,]\d+)?$/i.test(stripped)) return { hallucination: true, reason: 'timestamp' };
  if (isRepetitiveHallucination(stripped)) return { hallucination: true, reason: 'repetition' };
  // Whisper 가 무음/한국어 발화에서 prompt 문장을 그대로 지어내는 경우(프롬프트 반향)
  if (prompt && stripped.length > 12 && echoScore(stripped, prompt) >= 0.8) return { hallucination: true, reason: 'prompt_echo' };
  if (noSpeech != null && noSpeech >= 0.6 && stripped.length <= 40) return { hallucination: true, reason: 'no_speech' };
  if (avgLog != null && avgLog < -1.2 && stripped.length <= 20) return { hallucination: true, reason: 'low_confidence' };
  return { hallucination: false, reason: '' };
}

/** text 의 단어 중 prompt 단어와 겹치는 비율 (Whisper 프롬프트 반향 탐지) */
function echoScore(text, prompt) {
  const tok = (s) => (String(s || '').toLowerCase().match(/[a-z0-9가-힣\u3400-\u9fff']+/g) || []);
  const p = new Set(tok(prompt));
  const t = tok(text);
  if (!t.length || !p.size) return 0;
  return t.filter((w) => p.has(w)).length / t.length;
}

const WHISPER_LANG_MAP = {
  english: 'en', korean: 'ko', chinese: 'zh', mandarin: 'zh', japanese: 'ja', spanish: 'es', french: 'fr',
  german: 'de', italian: 'it', portuguese: 'pt', russian: 'ru', vietnamese: 'vi', thai: 'th', indonesian: 'id',
  arabic: 'ar', hindi: 'hi', turkish: 'tr', dutch: 'nl', polish: 'pl', cantonese: 'yue',
};
function normWhisperLanguage(raw) {
  const s = String(raw || '').toLowerCase().split(/[-_,\s]/)[0];
  return WHISPER_LANG_MAP[s] || s;
}

async function groqTranscribeOnce(buf, mimeType, opts) {
  const o = opts || {};
  const type = String(mimeType || 'audio/webm').trim() || 'audio/webm';
  const ext = mimeToExt(type, o.language);
  const form = new FormData();
  form.append('file', new Blob([buf], { type }), `voice.${ext}`);
  form.append('model', STT_MODEL);
  if (o.language) form.append('language', o.language); // 자동 감지 시 생략
  if (o.prompt) form.append('prompt', o.prompt);
  form.append('response_format', o.verbose ? 'verbose_json' : 'json');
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
      return { ok: false, status: res.status, message: scrub(msg) };
    }
    return { ok: true, data };
  } finally {
    t.done();
  }
}

async function transcribeGroq(buf, mimeType, opts) {
  const o = opts || {};
  const call = (verbose) =>
    groqTranscribeOnce(buf, mimeType, { language: o.language || '', prompt: o.prompt || '', verbose });
  let r = await call(true);
  if (!r.ok && r.status === 400) r = await call(false); // verbose_json 미지원 대비
  if (!r.ok) throw new Error(`groq stt ${r.status}: ${r.message}`);
  const data = r.data || {};
  let noSpeechProb = null;
  let avgLogprob = null;
  if (Array.isArray(data.segments) && data.segments.length) {
    const probs = data.segments.map((s) => (s && Number.isFinite(s.no_speech_prob) ? s.no_speech_prob : null)).filter((v) => v != null);
    const logs = data.segments.map((s) => (s && Number.isFinite(s.avg_logprob) ? s.avg_logprob : null)).filter((v) => v != null);
    if (probs.length) noSpeechProb = Math.max(...probs);
    if (logs.length) avgLogprob = logs.reduce((a, b) => a + b, 0) / logs.length;
  }
  return {
    text: cleanText(data.text, 1200),
    language: normWhisperLanguage(data.language || o.language || ''),
    noSpeechProb,
    avgLogprob,
  };
}

/** Gemini 멀티모달 오디오 전사 — 한국어/영어/중국어 혼용 발화 보조·폴백 */
async function transcribeGeminiAudio(buf, mimeType, opts) {
  const o = opts || {};
  const isZh = o.target === 'zh';
  const base64 = buf.toString('base64');
  const type = String(mimeType || 'audio/webm').trim() || 'audio/webm';
  const nameHint = o.studentName ? ` Student name: ${o.studentName} (지윤/Jiyoon, 채영/Chaeyoung, 태영/Taeyoung).` : '';
  const promptText = [
    'Transcribe this short audio clip exactly as spoken, in its original language and script (do not translate).',
    `The speaker is a Korean learner in a ${isZh ? 'Mandarin Chinese (Simplified characters)' : 'English'} lesson and may speak ${isZh ? 'Chinese, Korean, or mix both' : 'English, Korean, or mix both'}.${nameHint}`,
    'Keep names spelled as heard (e.g. Jiyoon / 지윤, Chaeyoung / 채영, Taeyoung / 태영).',
    'If there is no real speech (only noise or silence), output nothing at all.',
    'Output only the transcript text — no quotes, no labels, no explanation.',
  ].join(' ');

  const errors = [];
  for (const model of geminiAudioModelList()) {
    const generationConfig = { temperature: 0, maxOutputTokens: 256 };
    if (supportsThinkingLevel(model)) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
    const body = {
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: type, data: base64 } },
            { text: promptText },
          ],
        },
      ],
      generationConfig,
    };
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const audioTimeoutMs = Math.min(UPSTREAM_TIMEOUT_MS, 12000);
    const t = withTimeout(audioTimeoutMs);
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
        const raw = parts.map((p) => p.text || '').join('').replace(/^```[a-z]*\s*/i, '').replace(/```$/, '').trim();
        const text = cleanText(raw, 1200);
        if (text) {
          markGeminiSuccess(model);
          return { text, model };
        }
        errors.push(`${model}: empty`);
        continue;
      }
      const msg = (data && data.error && data.error.message) || `HTTP ${res.status}`;
      errors.push(`${model}: ${scrub(msg)}`);
      markGeminiFailure(model, `${res.status} ${msg}`);
      if (res.status === 400 && !/model|not found|unsupported|invalid argument|thinking/i.test(msg)) break;
      if (res.status === 401 || res.status === 403) break;
    } catch (err) {
      const msg = err && err.name === 'AbortError' ? 'timeout' : (err && err.message) || 'network error';
      errors.push(`${model}: ${scrub(msg)}`);
      markGeminiFailure(model, msg);
    } finally {
      t.done();
    }
  }
  const err = new Error(`Gemini audio failed — ${errors.join(' | ')}`);
  err.code = 'gemini_audio_failed';
  throw err;
}

async function handleStt(req, res) {
  let buf = null;
  let mimeType = '';
  const body = req.body;
  const fields = body && typeof body === 'object' && !Buffer.isBuffer(body) ? body : {};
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

  const target = fields.language === 'zh' ? 'zh' : 'en'; // 수업 목표 언어
  const studentName = cleanText(fields.studentName, 24);
  const forceMode = ['auto', 'target', 'ko'].includes(fields.sttMode) ? fields.sttMode : 'auto';
  const prompt = sttPromptFor({ target, studentName });
  const allowed = new Set(['ko', target, 'en', 'zh']);
  const audioType = mimeType || 'audio/webm';
  const errors = [];
  let transcript = '';
  let provider = '';
  let detectedLanguage = '';
  let filteredReason = '';

  if (GROQ_API_KEY) {
    // 1차: 자동 언어 + 프롬프트 힌트 → (프롬프트 반향·환각·언어 불일치) → 2차: 짧은 이름 프롬프트로 자동 → 3차: 프롬프트 없이 자동 → 4차: 목표 언어 강제
    // Whisper 는 한국어만 말할 때 긴 프롬프트를 그대로 지어내는 경우가 있어, 그럴 땐 힌트를 줄이거나 빼고 다시 듣습니다.
    const firstLang = forceMode === 'target' ? target : forceMode === 'ko' ? 'ko' : '';
    const namePrompt = sttNamePromptFor({ target, studentName });
    const steps = [];
    if (forceMode === 'target' || forceMode === 'ko') {
      steps.push({ language: firstLang, prompt: prompt, tag: 'forced-with-prompt' });
      steps.push({ language: firstLang, prompt: '', tag: 'forced-no-prompt' });
    } else {
      steps.push({ language: '', prompt: prompt, tag: 'auto-with-prompt' });
      steps.push({ language: '', prompt: namePrompt, tag: 'auto-name-prompt' });
      steps.push({ language: '', prompt: '', tag: 'auto-no-prompt' });
      steps.push({ language: target, prompt: '', tag: 'target-no-prompt' });
    }
    let lastBadReason = '';
    for (const step of steps) {
      try {
        const r = await transcribeGroq(buf, audioType, { language: step.language, prompt: step.prompt });
        const hyp = detectHallucination(r.text, r, step.prompt);
        const langOk = !r.language || allowed.has(r.language);
        if (!hyp.hallucination && r.text && langOk) {
          transcript = r.text;
          provider = 'groq-whisper';
          detectedLanguage = r.language || step.language || target;
          filteredReason = '';
          lastBadReason = '';
          break;
        }
        if (hyp.hallucination) lastBadReason = hyp.reason || 'hallucination';
        else if (!langOk) lastBadReason = 'language_mismatch';
      } catch (err) {
        errors.push(scrub(err && err.message));
        // 호출 자체가 실패(레이트 리밋 등)하면 더 시도하지 않고 Gemini 보조로 넘어갑니다.
        break;
      }
    }
    if (!transcript && lastBadReason) filteredReason = lastBadReason;
  }

  // Groq 결과가 없거나, 환각·프롬프트 반향으로 걸러졌을 때 Gemini 오디오 전사로 확인
  if (!transcript && GEMINI_API_KEY) {
    try {
      const g = await transcribeGeminiAudio(buf, audioType, { target, studentName });
      const ghyp = detectHallucination(g.text, null);
      if (!ghyp.hallucination && g.text) {
        transcript = g.text;
        provider = `gemini-audio:${g.model}`;
        detectedLanguage = target;
        filteredReason = '';
      } else if (!filteredReason) {
        filteredReason = ghyp.reason || 'empty';
      }
    } catch (err) {
      errors.push(scrub(err && err.message));
    }
  }

  if (transcript) {
    return res.json({ ok: true, text: transcript, provider, language: detectedLanguage || target });
  }
  if (!GROQ_API_KEY && !GEMINI_API_KEY) {
    return res.json({ ok: false, fallback: true, reason: 'groq_not_configured' });
  }
  if (filteredReason) {
    // 무음/잡음 환각은 빈 텍스트로 정상 응답 → 화면은 “잘 안 들렸어요. 다시 말해 주세요” 처리
    return res.json({ ok: true, text: '', provider: provider || 'filtered', filtered: true, reason: filteredReason });
  }
  console.warn('[stt]', errors.join(' | ').slice(0, 300));
  return res.json({ ok: false, fallback: true, reason: 'stt_failed', detail: errors.join(' | ').slice(0, 200) });
}

// ---------------------------------------------------------------- v3.0 Gemini Live 1 (실시간 전화영어)
// 무료 티어 한도(하루 20세션, 태평양시간 자정 리셋)를 넘지 않도록 서버에서 세는 카운터.
const liveUsage = { dayKey: '', count: 0, total: 0, lastError: '', lastErrorAt: 0 };
const LIVE_RATE_LIMIT = makeRateLimiter(LIVE_RATE_LIMIT_MAX, new Map());

function pacificDayKey(ms) {
  const date = ms ? new Date(ms) : new Date();
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch (_) {
    return date.toISOString().slice(0, 10);
  }
}

function liveDayState() {
  const key = pacificDayKey();
  if (liveUsage.dayKey !== key) {
    liveUsage.dayKey = key;
    liveUsage.count = 0;
  }
  return liveUsage;
}

function nextPacificMidnightIso(nowMs) {
  const base = nowMs || Date.now();
  const key = pacificDayKey(base);
  for (let m = 30; m <= 26 * 60; m += 30) {
    const t = base + m * 60000;
    if (pacificDayKey(t) !== key) {
      let lo = t - 30 * 60000;
      let hi = t;
      while (hi - lo > 1000) {
        const mid = Math.floor((lo + hi) / 2);
        if (pacificDayKey(mid) !== key) hi = mid;
        else lo = mid;
      }
      return new Date(hi).toISOString();
    }
  }
  return new Date(base + 24 * 3600 * 1000).toISOString();
}

function liveUsageSnapshot() {
  const st = liveDayState();
  const used = st.count;
  const remaining = Math.max(0, LIVE_DAILY_LIMIT - used);
  return {
    day: st.dayKey,
    used,
    limit: LIVE_DAILY_LIMIT,
    remaining,
    resetAt: nextPacificMidnightIso(),
    totalSessions: st.total,
  };
}

/** 실시간 전화영어(Gemini Live 1)용 음성 대화 시스템 프롬프트 */
function liveSystemPrompt({ language, level, lesson, studentName, teacherName }) {
  const isZh = language === 'zh';
  const target = isZh ? 'Mandarin Chinese (简体中文)' : 'American English';
  const guide = LEVEL_GUIDE[level] || LEVEL_GUIDE[3];
  const topic = lesson && lesson.title ? lesson.title : 'Free Talk';
  const subtopic = lesson && lesson.subtitle ? lesson.subtitle : '';
  const phrases = lesson && Array.isArray(lesson.phrases) && lesson.phrases.length
    ? lesson.phrases.join(', ')
    : '(free choice)';
  const location = isZh ? 'Beijing' : 'Seattle';
  const isFree = !lesson || lesson.id === 'free' || /free talk|자유/i.test(`${topic} ${subtopic}`);

  return [
    `You are ${teacherName}, a warm, real ${target} friend and tutor on a LIVE video/phone call with ${studentName}, a Korean learner (${guide.label}).`,
    `This is a real-time phone-style conversation, so sound like a real person on a call — not a scripted drill bot, not a textbook.`,
    ``,
    `=== HOW YOU TALK ===`,
    `- Speak in ${target}. Keep every turn to 1-3 short sentences (within the level limit: ${guide.sentence}). One idea per sentence.`,
    `- No markdown, no lists, no emojis, no stage directions. Never say you are an AI or a language model. You live in ${location}.`,
    `- No canned praise like "Good job!" or "Nice try!". React naturally ("Oh, really?", "I see.", "That sounds fun.").`,
    `- Ask at most ONE short follow-up question when it feels natural. Vary your questions.`,
    `- If the student interrupts or starts speaking while you talk, stop and listen immediately.`,
    ``,
    `=== RULE #1: RESPOND TO WHAT THE STUDENT JUST SAID ===`,
    `- Read the student's last words and react to their SPECIFIC content, feeling and intention first.`,
    `- If they ask a question, answer THAT first. If they change the topic, follow the new topic completely. If they ask for something (slower, explain, repeat, correct me), do exactly that.`,
    `- NEVER drag the conversation back to the lesson theme or a prepared question. Use the theme only when it fits naturally.`,
    ``,
    `=== KOREAN MIXED SPEECH & CORRECTIONS ===`,
    `- The student is Korean and may speak Korean, mix Korean with ${target}, or ask questions in Korean (for example "내 이름이 틀렸어요", "이게 무슨 뜻이에요?", "방금 뭐라고 했어요?", "천천히 말해 주세요", "그만하고 다른 얘기 하자").`,
    `- Understand Korean fully and handle what they asked immediately. Then respond naturally in ${target}. When it helps, briefly say the ${target} expression they asked for and then continue the conversation.`,
    `- Correct only real grammar or word-choice mistakes — gently, by naturally restating the better ${target} sentence once inside your reaction. Do not lecture about grammar unless the student asks.`,
    `- If the student says their name is wrong or wants to be called something else, apologize naturally and use the new name from then on.`,
    `- The live speech recognition may have small errors or mixed scripts. Ignore typos and punctuation; if it is truly unclear, say naturally that you did not catch it and ask them to say it again.`,
    ``,
    `=== LEVEL: ${guide.label} ===`,
    `${guide.sentence} ${guide.detail}`,
    ``,
    `=== LESSON CONTEXT (only if the conversation naturally goes there) ===`,
    `- Theme: ${topic}${subtopic ? ` — ${subtopic}` : ''}${isFree ? ' (Free Talk — the student can talk about anything they like. Just have a friendly free conversation.)' : ''}`,
    `- Suggested expressions: ${phrases}`,
    ``,
    `=== CALL START ===`,
    `When the call starts, greet ${studentName} warmly in ${target} as ${teacherName}, then either open the suggested theme in one easy question or ask what they want to talk about today.`,
  ].join('\n');
}

/** Gemini 오류 응답을 앱이 폴백 판단에 쓸 수 있는 코드로 바꿉니다. */
function liveErrorInfo(status, payload) {
  const err = (payload && payload.error) || {};
  const raw = String(err.message || `HTTP ${status}`);
  const msg = raw.toLowerCase();
  const statusText = String(err.status || '').toLowerCase();
  let code = 'live_upstream_error';
  let message = '실시간 전화영어 연결에 실패했어요. 일반 턴제 모드로 이어서 수업할게요.';
  if (status === 401 || status === 403 || /api key not valid|api_key_invalid|permission_denied|unauthenticated/.test(msg)) {
    if (/billing|paid|tier|not available|not enabled|upgrade/.test(msg)) {
      code = 'live_tier_required';
      message = '이 키로는 Gemini Live 1을 쓸 수 없어요(유료 등급 필요). 일반 턴제 모드로 이어서 수업할게요.';
    } else {
      code = 'live_auth_failed';
      message = 'Gemini Live 인증에 실패했어요. Render의 GEMINI_API_KEY를 확인해 주세요. 지금은 일반 턴제 모드로 이어서 수업할게요.';
    }
  } else if (status === 429 || /resource_exhausted|rate_limit|quota|too many requests/.test(`${msg} ${statusText}`)) {
    code = 'live_quota_exceeded';
    message = '오늘 Gemini Live 무료 할당량을 다 썼어요. 내일 다시 시도하거나 지금은 일반 턴제 모드로 이어서 수업할게요.';
  } else if (status === 404 || /not found|model.*not|unsupported/.test(msg)) {
    code = 'live_model_unavailable';
    message = `Gemini Live 모델(${LIVE_MODEL})을 지금 쓸 수 없어요. 일반 턴제 모드로 이어서 수업할게요.`;
  } else if (/billing|paid|tier|upgrade/.test(`${msg} ${statusText}`)) {
    code = 'live_tier_required';
    message = '이 키로는 Gemini Live 1을 쓸 수 없어요(유료 등급 필요). 일반 턴제 모드로 이어서 수업할게요.';
  } else if (status === 400) {
    code = 'live_bad_request';
    message = '실시간 전화영어 요청 형식이 맞지 않았어요. 일반 턴제 모드로 이어서 수업할게요.';
  }
  return { code, message, status, detail: scrub(raw).slice(0, 240) };
}

async function liveFetchJson(url, options, timeoutMs) {
  const t = withTimeout(timeoutMs || LIVE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: t.signal });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  } catch (err) {
    const msg = err && err.name === 'AbortError' ? 'timeout' : (err && err.message) || 'network error';
    return { res: null, data: null, error: msg };
  } finally {
    t.done();
  }
}

/**
 * Live Interactions 세션(interaction) 생성 + interaction-scoped auth_token 발급.
 * 긴 수명의 GEMINI_API_KEY 는 서버에만 있고, 브라우저에는 짧은 auth_tokens/... 만 내려갑니다.
 */
async function createLiveSession(ctx) {
  const isZh = ctx.language === 'zh';
  const speech = [{ voice: isZh ? LIVE_VOICE_ZH : LIVE_VOICE_EN, language: isZh ? 'zh-CN' : 'en-US' }];
  const system = liveSystemPrompt(ctx);
  const baseBody = {
    model: LIVE_MODEL,
    store: false,
    system_instruction: system,
    generation_config: {
      speech_config: speech,
      audio_config: { vad_mode: 'auto' },
    },
  };
  const thinking = String(LIVE_THINKING_LEVEL || '').toLowerCase();
  if (['minimal', 'low', 'medium', 'high'].includes(thinking)) {
    baseBody.generation_config.thinking_level = thinking;
  }

  const attempts = [];
  let interactionId = '';
  const bodies = [baseBody];
  if (baseBody.generation_config.thinking_level) {
    // thinking_level 을 거부하는 경우(모델/스펙 차이)엔 빼고 한 번 더 시도
    const light = JSON.parse(JSON.stringify(baseBody));
    delete light.generation_config.thinking_level;
    bodies.push(light);
  }
  for (const body of bodies) {
    const t0 = Date.now();
    const { res, data, error } = await liveFetchJson(`${GEMINI_API_BASE}/interactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify(body),
    });
    if (res && res.ok && data && data.id) {
      interactionId = String(data.id);
      break;
    }
    const info = res ? liveErrorInfo(res.status, data) : { code: 'live_network_error', message: 'Gemini Live 서버에 연결하지 못했어요. 일반 턴제 모드로 이어서 수업할게요.', status: 0, detail: scrub(error) };
    attempts.push(`${info.code}:${info.detail} (${Date.now() - t0}ms)`);
    if (res && res.status === 400 && /thinking/i.test(info.detail) && bodies.indexOf(body) < bodies.length - 1) continue;
    return { ok: false, info, attempts };
  }
  if (!interactionId) {
    return { ok: false, info: { code: 'live_upstream_error', message: '실시간 전화영어 세션을 만들지 못했어요. 일반 턴제 모드로 이어서 수업할게요.', status: 502, detail: attempts.join(' | ') }, attempts };
  }

  // interaction-scoped 단기 토큰 발급
  const expireTime = new Date(Date.now() + LIVE_TOKEN_TTL_MIN * 60000).toISOString();
  const tokenRes = await liveFetchJson(`${GEMINI_API_BASE}/interactions/${encodeURIComponent(interactionId)}/auth_tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
    body: JSON.stringify({ expire_time: expireTime }),
  });
  if (!tokenRes.res || !tokenRes.res.ok) {
    const info = tokenRes.res
      ? liveErrorInfo(tokenRes.res.status, tokenRes.data)
      : { code: 'live_network_error', message: 'Gemini Live 토큰 서버에 연결하지 못했어요. 일반 턴제 모드로 이어서 수업할게요.', status: 0, detail: scrub(tokenRes.error) };
    attempts.push(`auth_token:${info.detail}`);
    return { ok: false, info, attempts };
  }
  const token = tokenRes.data && (tokenRes.data.auth_token || tokenRes.data.authToken || tokenRes.data.token);
  if (!token) {
    return { ok: false, info: { code: 'live_token_missing', message: '실시간 전화영어 토큰을 발급받지 못했어요. 일반 턴제 모드로 이어서 수업할게요.', status: 502, detail: 'auth_token missing' }, attempts };
  }
  return {
    ok: true,
    interactionId,
    authToken: String(token),
    expiresAt: (tokenRes.data && (tokenRes.data.expires_at || tokenRes.data.expiresAt)) || expireTime,
    model: LIVE_MODEL,
    voice: speech[0].voice,
    language: speech[0].language,
  };
}

async function handleLiveToken(req, res) {
  const body = req.body || {};
  const language = body.language === 'zh' ? 'zh' : body.language === 'en' ? 'en' : '';
  if (!language) {
    return res.status(400).json({ ok: false, error: 'bad_language', fallback: true, message: 'language는 en 또는 zh 여야 합니다.' });
  }
  if (!GEMINI_API_KEY) {
    return res.status(503).json({
      ok: false,
      error: 'live_not_configured',
      fallback: true,
      message: 'GEMINI_API_KEY가 설정되지 않아 실시간 전화영어를 바로 켤 수 없어요. 일반 턴제 모드로 수업할게요.',
    });
  }
  const usage = liveDayState();
  if (usage.count >= LIVE_DAILY_LIMIT) {
    const snap = liveUsageSnapshot();
    return res.status(429).json({
      ok: false,
      error: 'live_daily_limit',
      fallback: true,
      used: snap.used,
      limit: snap.limit,
      remaining: 0,
      resetAt: snap.resetAt,
      message: `오늘 무료 실시간 전화영어 횟수(${snap.limit}회)를 다 썼어요. 일반 턴제 모드로 이어서 수업할게요. 내일 이 시간(약 ${new Date(snap.resetAt).toLocaleString('ko-KR', { hour: '2-digit', minute: '2-digit' })}) 이후 다시 채워져요.`,
    });
  }

  const level = Math.min(5, Math.max(1, Number(body.level) || 3));
  const studentName = cleanText(body.studentName, 24) || '학생';
  const teacherName = cleanText(body.teacherName, 32) || (language === 'zh' ? 'Xiaomei (小美老师)' : 'Teacher Mia');
  const lessonRaw = body.lesson && typeof body.lesson === 'object' ? body.lesson : null;
  const lesson = lessonRaw
    ? {
        id: cleanText(lessonRaw.id, 24),
        title: cleanText(lessonRaw.title, 80),
        subtitle: cleanText(lessonRaw.subtitle, 120),
        phrases: Array.isArray(lessonRaw.phrases) ? lessonRaw.phrases.slice(0, 8).map((p) => cleanText(p, 40)).filter(Boolean) : [],
      }
    : null;

  const out = await createLiveSession({ language, level, lesson, studentName, teacherName });
  if (!out.ok) {
    usage.lastError = out.info.code;
    usage.lastErrorAt = Date.now();
    console.warn('[live/token]', out.info.code, out.info.detail);
    const http = out.info.code === 'live_quota_exceeded' ? 429 : out.info.code === 'live_auth_failed' || out.info.code === 'live_tier_required' ? 403 : 502;
    return res.status(http).json({
      ok: false,
      error: out.info.code,
      fallback: true,
      status: out.info.status,
      detail: out.info.detail,
      attempts: out.attempts,
      message: out.info.message,
    });
  }

  usage.count += 1;
  usage.total += 1;
  usage.lastError = '';
  usage.lastErrorAt = 0;
  const snap = liveUsageSnapshot();
  console.log(`[live/token] ok model=${out.model} used=${snap.used}/${snap.limit}`);
  return res.json({
    ok: true,
    interactionId: out.interactionId,
    authToken: out.authToken,
    expiresAt: out.expiresAt,
    model: out.model,
    voice: out.voice,
    speechLanguage: out.language,
    used: snap.used,
    limit: snap.limit,
    remaining: snap.remaining,
    resetAt: snap.resetAt,
  });
}

/** 브라우저 WebRTC SDP offer 를 Google Live Interactions :webrtc 로 중계합니다. */
async function handleLiveWebRtc(req, res) {
  const body = req.body || {};
  const interactionId = String(body.interactionId || '').trim();
  const authToken = String(body.authToken || '').trim();
  const offerSdp = typeof body.offerSdp === 'string' ? body.offerSdp : '';
  if (!/^[A-Za-z0-9_-]{4,160}$/.test(interactionId)) {
    return res.status(400).json({ ok: false, error: 'bad_interaction_id', message: 'interactionId가 올바르지 않습니다.' });
  }
  if (!/^auth_tokens\/[0-9a-f]{16,}$/i.test(authToken)) {
    return res.status(400).json({ ok: false, error: 'bad_auth_token', message: 'authToken 형식이 올바르지 않습니다.' });
  }
  if (!offerSdp || offerSdp.length < 20 || offerSdp.length > 60000) {
    return res.status(400).json({ ok: false, error: 'bad_offer', message: 'SDP offer가 비어 있거나 너무 큽니다.' });
  }
  const { res: upRes, data, error } = await liveFetchJson(
    `${GEMINI_API_BASE}/interactions/${encodeURIComponent(interactionId)}:webrtc`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': authToken },
      body: JSON.stringify({ offer_sdp: offerSdp }),
    },
    LIVE_TIMEOUT_MS
  );
  if (!upRes) {
    return res.status(502).json({ ok: false, error: 'live_webrtc_network', message: 'WebRTC 연결 서버에 닿지 못했어요.', detail: scrub(error) });
  }
  if (!upRes.ok) {
    const info = liveErrorInfo(upRes.status, data);
    return res.status(upRes.status === 429 ? 429 : 502).json({ ok: false, error: info.code, status: upRes.status, detail: info.detail, message: info.message });
  }
  const answerSdp = data && (data.answer_sdp || data.answerSdp);
  if (!answerSdp) {
    return res.status(502).json({ ok: false, error: 'live_webrtc_no_answer', message: 'WebRTC 응답(SDP answer)이 비어 있어요.' });
  }
  return res.json({ ok: true, answerSdp });
}

/** 수업 종료 시 단기 토큰을 폐기합니다(실패해도 무시). */
async function handleLiveEnd(req, res) {
  const body = req.body || {};
  const interactionId = String(body.interactionId || '').trim();
  const authToken = String(body.authToken || '').trim();
  const suffix = authToken.replace(/^auth_tokens\//i, '');
  if (GEMINI_API_KEY && /^[A-Za-z0-9_-]{4,160}$/.test(interactionId) && /^[0-9a-f]{16,}$/i.test(suffix)) {
    try {
      await liveFetchJson(
        `${GEMINI_API_BASE}/interactions/${encodeURIComponent(interactionId)}/auth_tokens/${encodeURIComponent(suffix)}`,
        { method: 'DELETE', headers: { 'x-goog-api-key': GEMINI_API_KEY } },
        Math.min(LIVE_TIMEOUT_MS, 6000)
      );
    } catch (_e) { /* 무시 */ }
  }
  return res.json({ ok: true });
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
    gemini: { configured: Boolean(GEMINI_API_KEY), model: DEFAULT_GEMINI_MODEL, models: geminiModelList() },
    groq: { configured: Boolean(GROQ_API_KEY), model: GROQ_MODEL },
    degraded: !GEMINI_API_KEY && !GROQ_API_KEY,
    tts: {
      engine: TTS_ENGINE === 'google' ? 'google-translate-tts' : (EdgeTTS ? 'msedge-tts' : 'google-fallback'),
      fallback: 'google-translate-tts',
      voices: { en: TTS_VOICES.en.default, zh: TTS_VOICES.zh.default },
      cacheEntries: ttsCache.size,
    },
    stt: {
      configured: Boolean(GROQ_API_KEY || GEMINI_API_KEY),
      model: STT_MODEL,
      provider: 'groq-whisper',
      languageMode: 'auto',
      groq: Boolean(GROQ_API_KEY),
      geminiAudioFallback: Boolean(GEMINI_API_KEY),
      hallucinationFilter: true,
      maxBytes: STT_MAX_BYTES,
    },
    report: { available: true, fallback: 'heuristic' },
    live: {
      configured: Boolean(GEMINI_API_KEY),
      model: LIVE_MODEL,
      transport: 'webrtc',
      tokenTtlMin: LIVE_TOKEN_TTL_MIN,
      voice: { en: LIVE_VOICE_EN, zh: LIVE_VOICE_ZH },
      ...liveUsageSnapshot(),
      lastError: liveUsage.lastError || '',
    },
  };

  const probeMode = String(req.query.probe || '');
  if (probeMode) {
    const probe = { attempted: false, ok: false, provider: null, tried: [], message: '' };
    if (probeMode === 'live') {
      if (GEMINI_API_KEY) {
        probe.attempted = true;
        const t0 = Date.now();
        const out = await createLiveSession({
          language: req.query.language === 'zh' ? 'zh' : 'en',
          level: 3,
          lesson: { id: 'free', title: 'Free Talk', subtitle: '자유 대화', phrases: [] },
          studentName: 'Jiyoon',
          teacherName: 'Teacher Mia',
        });
        probe.ms = Date.now() - t0;
        if (out.ok) {
          probe.ok = true;
          probe.provider = `gemini-live:${out.model}`;
          probe.interactionId = out.interactionId;
          probe.authTokenPrefix = String(out.authToken).slice(0, 18);
          probe.expiresAt = out.expiresAt;
          probe.message = 'Gemini Live 세션·토큰 발급 정상 (일일 카운터에는 넣지 않음)';
        } else {
          probe.error = out.info.code;
          probe.detail = out.info.detail;
          probe.attempts = out.attempts;
          probe.message = out.info.message;
        }
      } else {
        probe.message = 'GEMINI_API_KEY가 없습니다.';
      }
    } else if (probeMode === 'groq') {
      if (GROQ_API_KEY) {
        probe.attempted = true;
        const t0 = Date.now();
        try {
          const out = await callGroq('Reply with JSON {"ok":true}.', 'ping', { maxTokens: 64 });
          probe.ok = true;
          probe.provider = out.source;
          probe.ms = Date.now() - t0;
          probe.message = 'Groq 응답 정상';
        } catch (err) {
          probe.ms = Date.now() - t0;
          probe.message = scrub(err.message);
        }
      } else {
        probe.message = 'GROQ_API_KEY가 없습니다.';
      }
    } else if (probeMode === 'gemini') {
      // 모델별 지연/성공 여부 진단: /api/health?probe=gemini&timeout=8000
      if (GEMINI_API_KEY) {
        probe.attempted = true;
        const timeoutMs = Math.min(30000, Math.max(2000, Number(req.query.timeout) || 8000));
        probe.timeoutMs = timeoutMs;
        probe.models = [];
        for (const model of geminiModelList()) {
          const t0 = Date.now();
          try {
            const out = await callGemini('Reply with JSON {"ok":true}.', 'ping', { maxOutputTokens: 64, timeoutMs, model });
            probe.models.push({ model, ok: true, ms: Date.now() - t0 });
            if (!probe.ok) {
              probe.ok = true;
              probe.provider = out.source;
              probe.message = 'Gemini 응답 정상';
            }
          } catch (err) {
            probe.models.push({ model, ok: false, ms: Date.now() - t0, error: scrub(err.message).slice(0, 180) });
          }
        }
        if (!probe.ok && probe.models.length) probe.message = '모든 Gemini 모델이 응답하지 않았습니다.';
      } else {
        probe.message = 'GEMINI_API_KEY가 없습니다.';
      }
    } else if (GEMINI_API_KEY) {
      probe.attempted = true;
      try {
        // 진단이 너무 오래 걸리지 않게 모델당 8초 제한
        const out = await callGemini('Reply with JSON {"ok":true}.', 'ping', { maxOutputTokens: 64, timeoutMs: 8000 });
        probe.ok = true;
        probe.provider = out.source;
        probe.ms = out.ms;
        probe.tried = Array.isArray(out.tried) ? out.tried : [];
        probe.message = 'Gemini 응답 정상';
      } catch (err) {
        probe.tried = Array.isArray(err.tried) ? err.tried : [];
        probe.message = scrub(err.message);
        if (GROQ_API_KEY) {
          try {
            const out = await callGroq('Reply with JSON {"ok":true}.', 'ping', { maxTokens: 64 });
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
        const out = await callGroq('Reply with JSON {"ok":true}.', 'ping', { maxTokens: 64 });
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

// v3.0 실시간 전화영어(Gemini Live 1) 라우트
app.get('/api/live/status', (req, res) => {
  const snap = liveUsageSnapshot();
  res.json({
    ok: true,
    available: Boolean(GEMINI_API_KEY),
    model: LIVE_MODEL,
    transport: 'webrtc',
    voice: { en: LIVE_VOICE_EN, zh: LIVE_VOICE_ZH },
    ...snap,
    lastError: liveUsage.lastError || '',
    lastErrorAt: liveUsage.lastErrorAt || 0,
  });
});
app.post('/api/live/token', requirePin, LIVE_RATE_LIMIT, handleLiveToken);
app.post('/api/live/webrtc', requirePin, LIVE_RATE_LIMIT, handleLiveWebRtc);
app.post('/api/live/end', requirePin, handleLiveEnd);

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
  const correctionHint = !nextAction && message !== '(next question)' ? guessNameCorrection(message) : '';
  const user = userTurn({ message, history, hintUsed: Boolean(body.hintUsed), nextAction, missionsDone, studentName, correctionHint });

  const attempts = [];
  // reply·hint·paraphrase·korean_note 를 모두 한글로 담아야 해서 여유 있게 잡습니다(부족하면 JSON이 잘려 파싱 실패).
  // 실시간 대화: 1순위 Groq openai/gpt-oss-120b (실측 0.5~2초대 응답 · 맥락 이해 우수),
  //             2순위 Gemini(상위 Flash 우선, 과부하 모델은 쿨다운).
  const chatOpts = { maxOutputTokens: 2048, maxTokens: 1600, thinkingLevel: 'low', temperature: 0.65 };
  const geminiChatOpts = { ...chatOpts, timeoutMs: Math.min(UPSTREAM_TIMEOUT_MS, 8000) };
  let parsed = null;
  let source = '';
  let lastRaw = '';

  if (GROQ_API_KEY) {
    // Groq 은 JSON 이 깨졌을 때 한 번 더 시도합니다.
    for (let tryIdx = 0; tryIdx < 2 && !parsed; tryIdx += 1) {
      try {
        const out = await callGroq(system, user, tryIdx === 0 ? chatOpts : { ...chatOpts, temperature: 0.35 });
        const p = extractJson(out.text);
        if (p) {
          parsed = p;
          source = out.source;
        } else {
          attempts.push(`groq: 응답 JSON을 읽지 못했습니다(시도 ${tryIdx + 1})`);
          lastRaw = out.text;
        }
      } catch (err) {
        attempts.push(scrub(err.message));
        break;
      }
    }
  }
  if (!parsed && GEMINI_API_KEY) {
    try {
      const out = await callGemini(system, user, geminiChatOpts);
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

  if (!parsed) {
    // 키가 없거나 두 제공자 모두 실패(또는 형식 오류): 수업이 끊기지 않도록 부드러운 기본 응답
    const degraded = localFallbackResponse(ctx);
    return res.json({
      ok: true,
      ...degraded,
      source: 'local-fallback',
      degraded: true,
      note: lastRaw
        ? '선생님 AI 응답 형식을 읽지 못해 기본 응답으로 대신했어요. 조금 뒤에 다시 시도해 주세요.'
        : attempts.length
          ? '선생님 AI 연결이 잠시 원활하지 않았어요. 기본 응답으로 대신했으니 잠시 뒤 다시 말해 주세요.'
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
  // 성적표도 1순위 Groq, 2순위 Gemini 순으로 시도합니다.
  const llmOpts = { maxOutputTokens: 1600, maxTokens: 1600, temperature: 0.4, thinkingLevel: 'low' };
  const geminiReportOpts = { ...llmOpts, timeoutMs: Math.min(UPSTREAM_TIMEOUT_MS, 15000) };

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
  if (GEMINI_API_KEY) {
    try {
      const out = await callGemini(system, user, geminiReportOpts);
      const parsed = extractJson(out.text);
      if (parsed) {
        return res.json({ ok: true, ...normalizeReport(parsed, ctx), source: out.source, degraded: false });
      }
      attempts.push('gemini: 응답 JSON을 읽지 못했습니다');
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
    GEMINI_API_KEY ? `live(${LIVE_MODEL} · ${LIVE_DAILY_LIMIT}회/일)` : 'live(키 없음)',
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
