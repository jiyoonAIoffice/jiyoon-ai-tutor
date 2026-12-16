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

const SERVICE = 'jiyoon-ai-tutor';
const VERSION = '1.0.0';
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
function rateLimit(req, res, next) {
  const now = Date.now();
  const ip = (req.ip || req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  let hits = rateBuckets.get(ip) || [];
  hits = hits.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (hits.length >= RATE_LIMIT_MAX) {
    const retryAfter = Math.ceil((RATE_LIMIT_WINDOW_MS - (now - hits[0])) / 1000);
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
      ok: false,
      error: 'rate_limited',
      message: '오늘 수업 요청이 너무 많았어요. 잠시 뒤에 다시 이야기해 주세요.',
    });
  }
  hits.push(now);
  rateBuckets.set(ip, hits);
  if (rateBuckets.size > 500) {
    for (const [key, list] of rateBuckets) {
      if (!list.some((t) => now - t < RATE_LIMIT_WINDOW_MS)) rateBuckets.delete(key);
    }
  }
  next();
}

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

function systemPrompt({ language, level, lesson, studentName, teacherName }) {
  const isZh = language === 'zh';
  const target = isZh ? 'Mandarin Chinese (简体中文, Simplified characters)' : 'American English';
  const guide = LEVEL_GUIDE[level] || LEVEL_GUIDE[3];
  const topic = lesson && lesson.title ? lesson.title : 'free conversation';
  const subtopic = lesson && lesson.subtitle ? lesson.subtitle : '';
  const phrases = lesson && Array.isArray(lesson.phrases) && lesson.phrases.length
    ? lesson.phrases.join(', ')
    : '(free choice)';
  const location = isZh ? 'Beijing' : 'Seattle';

  return [
    `You are ${teacherName}, a warm and cheerful ${target} conversation tutor. You are on a live video call with your student ${studentName} (a Korean learner).`,
    ``,
    `Lesson topic today: ${topic}${subtopic ? ` — ${subtopic}` : ''}`,
    `Target words / expressions for today (use them naturally, do not drill them): ${phrases}`,
    `Student level: ${guide.label}. ${guide.sentence} ${guide.detail}`,
    ``,
    `HOW YOU TALK:`,
    `1. This is a real conversation, not a drill. NEVER tell the student to repeat after you. Banned patterns: "You say ...", "Say: ...", "Repeat after me", "Please repeat", and any instruction to imitate your sentence.`,
    `2. Always react first: warm, specific praise or empathy about WHAT the student said (not generic "good").`,
    `3. Correct only when there is a real grammar or word-choice error, and correct gently by naturally restating the better sentence once. If the student wrote something correct, or just one word, do not correct: expand it into a short sentence in your own reply instead.`,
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
    `}`,
    ``,
    `The hint is shown only if the student presses a hint button, so it must be a natural answer to YOUR follow-up question.`,
  ].join('\n');
}

function userTurn({ message, history, hintUsed, lesson }) {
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
  lines.push(`The student just said: "${message}"`);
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

async function callGemini(system, user) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: {
      temperature: 0.75,
      topP: 0.95,
      maxOutputTokens: 512,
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

async function callGroq(system, user) {
  const t = withTimeout(UPSTREAM_TIMEOUT_MS);
  try {
    const send = async (withJsonMode) => {
      const payload = {
        model: GROQ_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.75,
        max_tokens: 500,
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

  return {
    reply: reply || pick(fb.reply),
    praise: praise || pick(fb.praise),
    correction: correction && correction !== '""' ? correction : '',
    followUpQuestion: followUp,
    hint: hint || fb.hint[0],
  };
}

function localFallbackResponse(ctx) {
  const fb = LOCAL_FALLBACK[ctx.language === 'zh' ? 'zh' : 'en'];
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  return {
    reply: pick(fb.reply),
    praise: pick(fb.praise),
    correction: '',
    followUpQuestion: '',
    hint: fb.hint[0],
  };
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

app.post('/api/chat', requirePin, rateLimit, async (req, res) => {
  const body = req.body || {};
  const language = body.language === 'zh' ? 'zh' : body.language === 'en' ? 'en' : '';
  if (!language) {
    return res.status(400).json({ ok: false, error: 'bad_language', message: 'language는 en 또는 zh 여야 합니다.' });
  }

  const message = cleanText(body.message, 1000);
  if (!message) {
    return res.status(400).json({ ok: false, error: 'empty_message', message: '학생의 말이 비어 있습니다.' });
  }

  const level = Math.min(5, Math.max(1, Number(body.level) || 3));
  const studentName = cleanText(body.studentName, 24) || '학생';
  const teacherName = cleanText(body.teacherName, 24) || (language === 'zh' ? '小梅老师' : 'Miss Lucy');
  const lesson = body.lesson && typeof body.lesson === 'object'
    ? {
        title: cleanText(body.lesson.title, 80),
        subtitle: cleanText(body.lesson.subtitle, 120),
        phrases: Array.isArray(body.lesson.phrases)
          ? body.lesson.phrases.slice(0, 8).map((p) => cleanText(p, 40)).filter(Boolean)
          : [],
      }
    : null;

  const history = Array.isArray(body.history)
    ? body.history
        .filter((h) => h && (h.role === 'teacher' || h.role === 'student') && typeof h.text === 'string')
        .slice(-12)
        .map((h) => ({ role: h.role, text: cleanText(h.text, 400) }))
        .filter((h) => h.text)
    : [];

  const ctx = { language, level, lesson, studentName, teacherName };
  const system = systemPrompt(ctx);
  const user = userTurn({ message, history, hintUsed: Boolean(body.hintUsed), lesson });

  let out = null;
  const attempts = [];

  if (GEMINI_API_KEY) {
    try {
      out = await callGemini(system, user);
    } catch (err) {
      attempts.push(scrub(err.message));
    }
  }
  if (!out && GROQ_API_KEY) {
    try {
      out = await callGroq(system, user);
    } catch (err) {
      attempts.push(scrub(err.message));
    }
  }

  if (!out) {
    // 키가 없거나 두 제공자 모두 실패: 수업이 끊기지 않도록 부드러운 기본 응답
    const degraded = localFallbackResponse(ctx);
    return res.json({
      ok: true,
      ...degraded,
      source: 'local-fallback',
      degraded: true,
      note: attempts.length ? 'AI 연결 실패로 기본 응답을 보냈습니다.' : 'API 키가 설정되지 않아 기본 응답을 보냈습니다.',
      detail: attempts.join(' | ').slice(0, 300),
    });
  }

  const parsed = extractJson(out.text);
  if (!parsed) {
    const degraded = localFallbackResponse(ctx);
    return res.json({
      ok: true,
      ...degraded,
      source: out.source,
      degraded: true,
      note: 'AI 응답 형식을 읽지 못해 기본 응답을 보냈습니다.',
      raw: cleanText(out.text, 300),
    });
  }

  return res.json({ ok: true, ...normalizeResponse(parsed, ctx), source: out.source, degraded: false });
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
