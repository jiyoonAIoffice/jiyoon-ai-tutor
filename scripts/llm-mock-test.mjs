#!/usr/bin/env node
/**
 * LLM 연동 계약 테스트 — 실제 API 키 없이 Gemini/Groq 응답을 흉내 내어
 * 프롬프트 규칙, JSON 파싱, paraphrase/mission_hit, /api/report, /api/stt(Groq Whisper),
 * 폴백 동작을 확인합니다.
 *   node scripts/llm-mock-test.mjs
 */
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 4621;
process.env.PORT = String(PORT);
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.GEMINI_MODEL = ''; // v2.1: 기본 모델 순서(상위 Flash 우선)를 그대로 사용
process.env.GROQ_API_KEY = 'test-groq-key';
process.env.ACCESS_PIN = '';
process.env.UPSTREAM_TIMEOUT_MS = '4000';

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log(`  ✅ ${name}`);
  } else {
    failed += 1;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function jsonRes(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

let mode = 'groq-ok';
let sttMode = 'ok';
let geminiAudioText = '我叫彩英，很高兴认识你。';
let chatOverride = null;
const geminiBodies = [];
const geminiAudioBodies = [];
const groqBodies = [];
const groqSttCalls = [];

function systemOfGemini(opts) {
  try {
    return JSON.parse(opts.body).systemInstruction.parts[0].text;
  } catch (_) {
    return '';
  }
}
function systemOfGroq(opts) {
  try {
    return JSON.parse(opts.body).messages[0].content;
  } catch (_) {
    return '';
  }
}
function isReportSystem(sys) {
  return /post-class report/i.test(sys);
}

const chatGeminiMessy = '```json\n{\n' +
  '  "reply": "Good try! Yesterday I went to work. Who did you go with?",\n' +
  '  "praise": "Good try!",\n' +
  '  "correction": "Yesterday I went to work.",\n' +
  '  "followUpQuestion": "Who did you go with?",\n' +
  '  "hint": "I went with my coworker. (동료와 갔어요.)",\n' +
  '  "paraphrase": {"original": "Yesterday I go to work.", "natural": "I went to work yesterday.", "reason_ko": "어제 일은 과거형 went로 말해요."},\n' +
  '  "mission_hit": 2,\n' +
  '  "korean_note": "과거 시제를 기억해요!",\n' +
  '  "correctedStudentName": ""\n' +
  '}\n```';

const chatGeminiNameFix = JSON.stringify({
  reply: "Oh, my bad! I'll call you Chaeyoung from now on.",
  praise: '',
  correction: '',
  followUpQuestion: '',
  hint: 'I like music. (나는 음악을 좋아해요.)',
  paraphrase: null,
  mission_hit: 0,
  korean_note: '이제 채영이라고 부를게요.',
  correctedStudentName: '채영',
});

const chatGroqContent = JSON.stringify({
  reply: '好棒！昨天我去上班了。你和谁一起去的？',
  praise: '好棒！',
  correction: '昨天我去上班了。',
  followUpQuestion: '你和谁一起去的？',
  hint: '我和同事一起去的。(wǒ hé tóngshì yìqǐ qù de. / 동료와 함께 갔어요.)',
  paraphrase: { original: '我昨天去上班。', natural: '我昨天去上班了。', reason_ko: '완료된 일은 了를 붙여요.' },
  mission_hit: 0,
  korean_note: '',
  correctedStudentName: '',
});

const chatGroqEn = JSON.stringify({
  reply: 'Nice try! Yesterday I went to work. Who did you go with?',
  praise: 'Nice try!',
  correction: 'Yesterday I went to work.',
  followUpQuestion: 'Who did you go with?',
  hint: 'I went with my coworker. (동료와 갔어요.)',
  paraphrase: { original: 'Yesterday I go to work.', natural: 'I went to work yesterday.', reason_ko: '어제 일은 과거형 went로 말해요.' },
  mission_hit: 2,
  korean_note: '과거 시제를 기억해요!',
  correctedStudentName: '',
});

const reportGeminiMessy = JSON.stringify({
  scores: { accuracy: 88.6, fluency: 120, vocabulary: -7, naturalness: '84', overall: 101 },
  summary_ko: '지윤님은 오늘 아침 일과를 잘 설명했어요. wake up과 commute 표현을 자연스럽게 썼고, 과거 시제만 조금 더 신경 쓰면 좋겠어요.',
  corrections: [
    { said: 'I go to work yesterday.', better: 'I went to work yesterday.', reason_ko: '어제 일은 과거형 went를 써요.' },
    { said: 'I wake up at six.', better: 'I wake up at six every morning.', reason_ko: '반복되는 일은 every morning을 덧붙여요.' },
    { said: 'a', better: 'b', reason_ko: 'c' },
    { said: 'd', better: 'e', reason_ko: 'f' },
    { said: 'g', better: 'h', reason_ko: 'i' },
    { said: 'too many', better: 'should be trimmed', reason_ko: 'j' },
    { said: 'no better field' },
  ],
  key_expressions: [{ expr: 'wake up', meaning_ko: '일어나다', example: 'I wake up at six.' }],
  next_mission_ko: '다음에는 출근길에 한 일을 두 문장으로 말해 보세요.',
});

const reportGroqContent = JSON.stringify({
  scores: { accuracy: 78, fluency: 72, vocabulary: 75, naturalness: 80, overall: 76 },
  summary_ko: '오늘 아침 루틴을 차분하게 설명했어요. 다음에는 시간 표현을 조금 더 다양하게 써 보세요.',
  corrections: [{ said: 'I go to work yesterday.', better: 'I went to work yesterday.', reason_ko: '과거 시제를 써요.' }],
  key_expressions: [
    { expr: 'wake up', meaning_ko: '일어나다', example: 'I wake up at six.' },
    { expr: 'commute', meaning_ko: '출근하다', example: 'I commute by bus.' },
    { expr: 'on time', meaning_ko: '제시간에', example: 'I arrived on time.' },
    { expr: 'have coffee', meaning_ko: '커피를 마시다', example: 'I have coffee before work.' },
  ],
  next_mission_ko: '다음에는 commute 문장을 두 개 만들어 보세요.',
});

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);

  if (u.includes('generativelanguage.googleapis.com')) {
    let reqBody = {};
    try {
      reqBody = JSON.parse(opts.body);
    } catch (_e) {
      reqBody = {};
    }
    const reqParts = (reqBody.contents && reqBody.contents[0] && reqBody.contents[0].parts) || [];
    const audioPart = reqParts.find((p) => p && p.inlineData);
    if (audioPart) {
      // v2.1: Gemini 오디오 전사 요청
      geminiAudioBodies.push({ url: u, body: reqBody, model: (u.match(/models\/([^:]+):/) || [])[1] });
      if (mode === 'gemini-503' || mode === 'all-fail') {
        return jsonRes({ error: { message: 'The model is currently overloaded. Please try again later.' } }, 503);
      }
      if (mode === 'gemini-audio-fail') {
        return jsonRes({ error: { message: 'mock audio failure' } }, 500);
      }
      return jsonRes({ candidates: [{ content: { parts: [{ text: geminiAudioText }] } }] });
    }
    const sys = systemOfGemini(opts);
    const model = (u.match(/models\/([^:]+):/) || [])[1] || '';
    geminiBodies.push({ url: u, body: opts.body, isReport: isReportSystem(sys), model });
    if (mode === 'gemini-503' || mode === 'all-fail') {
      return jsonRes({ error: { message: 'The model is currently overloaded. Please try again later.' } }, 503);
    }
    if (mode === 'gemini-bad-json') {
      return jsonRes({ candidates: [{ content: { parts: [{ text: 'Sure! Here is my reply: hello friend' }] } }] });
    }
    if (mode === 'gemini-3.8-busy' && model === 'gemini-3.8-flash') {
      return jsonRes({ error: { message: 'The model is currently experiencing high demand. Please try again later.' } }, 503);
    }
    if (isReportSystem(sys)) {
      return jsonRes({ candidates: [{ content: { parts: [{ text: '```json\n' + reportGeminiMessy + '\n```' }] } }] });
    }
    if (chatOverride) {
      return jsonRes({ candidates: [{ content: { parts: [{ text: chatOverride }] } }] });
    }
    return jsonRes({ candidates: [{ content: { parts: [{ text: chatGeminiMessy }] } }] });
  }

  if (u.includes('api.groq.com') && u.includes('/audio/transcriptions')) {
    const form = opts.body;
    const entry = {
      url: u,
      method: opts.method,
      model: form && form.get ? form.get('model') : null,
      language: form && form.get ? form.get('language') : null,
      prompt: form && form.get ? form.get('prompt') : null,
      response_format: form && form.get ? form.get('response_format') : null,
      file: form && form.get ? form.get('file') : null,
      auth: opts.headers && (opts.headers.Authorization || opts.headers.authorization),
    };
    groqSttCalls.push(entry);
    if (sttMode === 'fail') {
      return jsonRes({ error: { message: 'mock stt failure' } }, 500);
    }
    const detected = entry.language || (/(中文|Mandarin Chinese)/.test(entry.prompt || '') ? 'zh' : 'en');
    const fullName = detected === 'zh' ? 'chinese' : detected === 'ko' ? 'korean' : 'english';
    // 자동 감지가 엉뚱한 언어(일본어)로 간 상황
    if (sttMode === 'wronglang' && !entry.language) {
      return jsonRes({
        text: 'こんにちは',
        language: 'japanese',
        segments: [{ avg_logprob: -0.3, no_speech_prob: 0.05 }],
      });
    }
    // 한국어만 말할 때 Whisper 가 프롬프트를 그대로 지어내는 상황(프롬프트 반향)
    if (sttMode === 'echo' && !entry.language && entry.prompt) {
      return jsonRes({
        text: entry.prompt,
        language: 'english',
        segments: [{ avg_logprob: -0.4, no_speech_prob: 0.1 }],
      });
    }
    // Whisper 환각(무음에서 “Thank you.”) 상황
    if (sttMode === 'hallucinate') {
      return jsonRes({
        text: 'Thank you.',
        language: fullName,
        segments: [{ avg_logprob: -0.4, no_speech_prob: 0.2 }],
      });
    }
    if (sttMode === 'echo') {
      // 프롬프트 없이 다시 들으면 한국어를 바르게 받아 적음
      return jsonRes({
        text: '내 이름이 틀렸어요. 지윤이 아니라 채영이에요.',
        language: 'korean',
        segments: [{ avg_logprob: -0.25, no_speech_prob: 0.03 }],
      });
    }
    const text = detected === 'zh'
      ? '大家好，我叫彩英。'
      : detected === 'ko'
        ? '내 이름이 틀렸어요. 지윤이 아니라 채영이에요.'
        : 'Yesterday I played soccer with my friends.';
    return jsonRes({
      text,
      language: fullName,
      segments: [{ avg_logprob: -0.25, no_speech_prob: 0.03 }],
    });
  }

  if (u.includes('api.groq.com')) {
    const sys = systemOfGroq(opts);
    const isRep = isReportSystem(sys);
    groqBodies.push({ url: u, body: opts.body, isReport: isRep });
    if (mode === 'groq-bad-json') {
      return jsonRes({ choices: [{ message: { content: 'not a json response' } }] });
    }
    if (mode === 'groq-ok' || mode === 'gemini-503') {
      const content = (!isRep && chatOverride)
        ? chatOverride
        : isRep
          ? reportGroqContent
          : (/Mandarin Chinese/.test(sys) ? chatGroqContent : chatGroqEn);
      return jsonRes({ choices: [{ message: { content } }] });
    }
    return jsonRes({ error: { message: 'groq mocked failure' } }, 500);
  }

  return realFetch(url, opts);
};

const require = createRequire(import.meta.url);
require('../server.js');

const base = `http://127.0.0.1:${PORT}`;

async function waitHealthy(tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await realFetch(`${base}/api/health`);
      if (res.ok) return true;
    } catch (_) {
      /* 준비 중 */
    }
    await sleep(150);
  }
  return false;
}

const body = (over = {}) => ({
  language: 'en',
  level: 2,
  studentName: '지윤',
  teacherName: 'Miss Lucy',
  lesson: {
    title: 'A Busy Morning',
    subtitle: '바쁜 아침',
    phrases: ['wake up', 'commute', 'coffee'],
    missions: [
      { text: '몇 시에 일어나는지 말해 보세요', key: 'wake up' },
      { text: '아침에 마시는 것을 말해 보세요', key: 'coffee' },
      { text: '출근길 이야기를 해 보세요', key: 'commute' },
    ],
  },
  history: [
    { role: 'teacher', text: 'How does your morning usually start?' },
    { role: 'student', text: 'I wake up at six.' },
  ],
  message: 'Yesterday I go to work.',
  hintUsed: true,
  ...over,
});

async function chat(payload) {
  const res = await realFetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, json: await res.json() };
}

const reportPayload = (over = {}) => ({
  language: 'en',
  level: 2,
  studentName: '지윤',
  lesson: {
    title: 'A Busy Morning',
    subtitle: '바쁜 아침',
    phrases: ['wake up', 'commute', 'coffee', 'on time'],
    missions: [
      { text: '몇 시에 일어나는지 말해 보세요', key: 'wake up' },
      { text: '아침에 마시는 것을 말해 보세요', key: 'coffee' },
    ],
    steps: {
      learn: [{ text: 'wake up', ko: '일어나다' }, { text: 'commute', ko: '출근하다' }, { text: 'on time', ko: '제시간에' }],
      practice: [{ text: 'I usually wake up at six.', ko: '보통 6시에 일어나요.' }],
      apply: [{ text: 'I wake up early to commute on time.', ko: '제시간에 출근하려고 일찍 일어나요.' }],
    },
  },
  history: [
    { role: 'teacher', text: 'How does your morning usually start?' },
    { role: 'student', text: 'I wake up at six.', better: 'I wake up at six every morning.', reason_ko: '반복되는 일은 every morning을 붙여요.' },
    { role: 'teacher', text: 'When do you commute?' },
    { role: 'student', text: 'Yesterday I go to work.' },
  ],
  durationSec: 700,
  ...over,
});

async function report(payload) {
  const res = await realFetch(`${base}/api/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, json: await res.json() };
}

async function stt(payload) {
  const res = await realFetch(`${base}/api/stt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, json: await res.json() };
}

async function main() {
  console.log('\n[1] Groq 1순위 정상 응답 (지저분한 JSON + paraphrase + mission_hit)');
  const up = await waitHealthy();
  check('서버 기동', up);
  if (!up) process.exit(1);

  const health = await (await realFetch(`${base}/api/health`)).json();
  check('health.version === 2.1.0', health.version === '2.1.0', health.version);
  check('health.gemini.model === gemini-3.8-flash (폴백 상위 Flash 우선)', health.gemini && health.gemini.model === 'gemini-3.8-flash', JSON.stringify(health.gemini));
  check('health.stt.configured === true (GROQ 키 있음)', health.stt && health.stt.configured === true);
  check('health 응답에 키 값이 없음', !JSON.stringify(health).includes('test-gemini-key') && !JSON.stringify(health).includes('test-groq-key'));

  mode = 'groq-ok';
  const geminiBefore = geminiBodies.length;
  const r1 = await chat(body());
  check('200 응답', r1.status === 200);
  check('1순위 source = groq:openai/gpt-oss-120b', r1.json.source === 'groq:openai/gpt-oss-120b', r1.json.source);
  check('Groq 성공 시 Gemini 는 호출하지 않음', geminiBodies.length === geminiBefore, `${geminiBefore} → ${geminiBodies.length}`);
  check('reply 파싱', r1.json.reply.startsWith('Nice try!'), r1.json.reply);
  check('correction 파싱', r1.json.correction === 'Yesterday I went to work.', r1.json.correction);
  check('hint 파싱', r1.json.hint.includes('coworker'), r1.json.hint);
  check('followUpQuestion 파싱', r1.json.followUpQuestion === 'Who did you go with?');
  check('paraphrase 객체 정규화 { original, natural, reason_ko }', r1.json.paraphrase && r1.json.paraphrase.original === 'Yesterday I go to work.' && r1.json.paraphrase.natural === 'I went to work yesterday.' && r1.json.paraphrase.reason_ko.includes('went'), JSON.stringify(r1.json.paraphrase));
  check('mission_hit === 2 (1-based index)', r1.json.mission_hit === 2, String(r1.json.mission_hit));
  check('korean_note 파싱', r1.json.korean_note === '과거 시제를 기억해요!', r1.json.korean_note);
  check('correctedStudentName 필드 빈 문자열로 존재', r1.json.correctedStudentName === '', JSON.stringify(r1.json.correctedStudentName));
  check('degraded=false', r1.json.degraded === false);

  const firstGroq = groqBodies.find((b) => !b.isReport);
  const groqReq = JSON.parse(firstGroq.body);
  check('Groq 요청: system/user 메시지 2개 + json_object 모드', groqReq.messages.length === 2 && groqReq.response_format && groqReq.response_format.type === 'json_object');
  check('Groq 요청: max_tokens 상향(>=800)', groqReq.max_tokens >= 800, String(groqReq.max_tokens));
  const sentSystem = groqReq.messages[0].content;
  const sentUser = groqReq.messages[1].content;
  check('프롬프트: 따라 하기 금지 규칙 포함', sentSystem.includes('NEVER tell the student to repeat'));
  check('프롬프트: 힌트 별도 제공 규칙 포함', sentSystem.includes('hint is shown only if the student presses a hint button'));
  check('프롬프트: 레벨 2 문장 길이 제한 반영', sentSystem.includes('2단계 기초') && sentSystem.includes('7 words'));
  check('프롬프트: 오늘 주제/표현은 배경으로만 반영', sentSystem.includes('A Busy Morning') && sentSystem.includes('wake up') && sentSystem.includes('LESSON BACKGROUND'));
  check('프롬프트 v2.1: 1순위 = 학생이 방금 한 말의 구체적 내용에 반응', sentSystem.includes('RULE #1') && sentSystem.includes('RESPOND TO WHAT THE STUDENT JUST SAID') && sentSystem.includes('NEVER drag the conversation back'));
  check('프롬프트 v2.1: 이름 정정 규칙 + correctedStudentName 필드', sentSystem.includes('NAME AND PERSONAL INFO CORRECTIONS') && sentSystem.includes('"correctedStudentName"'));
  check('프롬프트 v2.1: 어색한 칭찬 강제 금지', sentSystem.includes('NO FAKE PRAISE') && sentSystem.includes('leave "praise" as'));
  check('프롬프트 v2.1: 한국어 질문은 먼저 해결하고 korean_note 로 설명', sentSystem.includes('KOREAN SPEECH AND QUESTIONS') && sentSystem.includes('FIRST') && sentSystem.includes('korean_note'));
  check('프롬프트: REAL-TIME PARAPHRASE 규칙 + 출력 필드 포함', sentSystem.includes('REAL-TIME PARAPHRASE') && sentSystem.includes('"paraphrase"'));
  check('프롬프트: SPEAKING MISSIONS + mission_hit 필드 포함', sentSystem.includes('SPEAKING MISSIONS') && sentSystem.includes('"mission_hit"') && sentSystem.includes('아침에 마시는 것을 말해 보세요'));
  check('요청: 학생 발화 포함', sentUser.includes('Yesterday I go to work.'));
  check('요청: 힌트 사용 표시', sentUser.includes('looked at the hint'));
  check('요청: 대화 히스토리 포함', sentUser.includes('I wake up at six.'));
  check('요청 v2.1: 학생 이름 재확인 + 맥락 이탈 방지 지시', sentUser.includes('Current student name: 지윤') && sentUser.includes('never drag them back to the lesson theme'));

  console.log('\n[1a] Groq 실패 → Gemini 상위 Flash 폴백 + 요청 규칙');
  mode = 'gemini-ok';
  const r1b = await chat(body());
  check('200 응답', r1b.status === 200, JSON.stringify(r1b.json).slice(0, 200));
  check('폴백 source = gemini:gemini-3.8-flash', r1b.json.source === 'gemini:gemini-3.8-flash', r1b.json.source);
  check('reply 파싱 (Gemini)', r1b.json.reply.startsWith('Good try!'), r1b.json.reply);
  const firstGemini = geminiBodies.find((b) => !b.isReport);
  check('요청: responseMimeType = application/json', JSON.parse(firstGemini.body).generationConfig.responseMimeType === 'application/json');
  check('요청: maxOutputTokens 상향(>=800)', JSON.parse(firstGemini.body).generationConfig.maxOutputTokens >= 800, String(JSON.parse(firstGemini.body).generationConfig.maxOutputTokens));
  check('요청 v2.1: 상위 Flash 모델에는 thinkingLevel low 적용', JSON.parse(firstGemini.body).generationConfig.thinkingConfig && JSON.parse(firstGemini.body).generationConfig.thinkingConfig.thinkingLevel === 'low', firstGemini.model);
  check('요청: 상위 Flash 모델을 먼저 호출', firstGemini.model === 'gemini-3.8-flash', firstGemini.model);
  check('키는 헤더로만 전달(본문에 없음)', !firstGemini.body.includes('test-gemini-key'));
  const geminiUser = JSON.parse(firstGemini.body).contents[0].parts[0].text;
  check('Gemini 폴백 요청에도 학생 발화·히스토리 포함', geminiUser.includes('Yesterday I go to work.') && geminiUser.includes('I wake up at six.'));

  console.log('\n[1b] v2.1 이름 정정 → correctedStudentName 정규화');
  chatOverride = chatGeminiNameFix;
  const rn = await chat(body({ studentName: 'Jiyoon', message: '내 이름이 틀렸어요. 지윤이 아니라 채영이에요.' }));
  check('영어 수업 이름 정정: correctedStudentName 채영 → Chaeyoung 정규화', rn.json.correctedStudentName === 'Chaeyoung', JSON.stringify(rn.json.correctedStudentName));
  check('이름 정정 답변: 빈 praise 유지(억지 칭찬 없음)', rn.json.praise === '', JSON.stringify(rn.json.praise));
  check('이름 정정 답변: 사과/새 이름 발화 + korean_note', rn.json.reply.includes('Chaeyoung') && rn.json.korean_note.includes('채영'), rn.json.reply);
  const nameTurnGem = geminiBodies.filter((b) => !b.isReport).pop();
  const nameTurnUser = JSON.parse(nameTurnGem.body).contents[0].parts[0].text;
  check('이름 정정 턴에는 정정 지시 추가(레슨 질문으로 돌아가지 말 것)', nameTurnUser.includes('looks like a correction') && nameTurnUser.includes('Do NOT return to the lesson question'), nameTurnUser.slice(0, 140));
  const rnZh = await chat(body({ language: 'zh', studentName: '智允', message: '我不是智允，我叫彩英。' }));
  check('중국어 수업 이름 정정: correctedStudentName 彩英', rnZh.json.correctedStudentName === '彩英', JSON.stringify(rnZh.json.correctedStudentName));
  chatOverride = JSON.stringify({ reply: 'Got it!', praise: '', correction: '', followUpQuestion: '', hint: '', paraphrase: null, mission_hit: 1, korean_note: '학생이 이름을 수정했으므로 호칭을 바꿉니다.', correctedStudentName: '' });
  const rnMeta = await chat(body({ message: 'Hello there' }));
  check('내부 추론이 섞인 korean_note 는 화면에 보내지 않음', rnMeta.json.korean_note === '', JSON.stringify(rnMeta.json.korean_note));
  chatOverride = null;
  const rn2 = await chat(body({ message: '내 이름이 틀렸어요. 지윤이 아니라 채영이에요.' }));
  check('모델이 correctedStudentName 을 비워도 로컬 추출로 보완(Chaeyoung)', rn2.json.correctedStudentName === 'Chaeyoung', JSON.stringify(rn2.json.correctedStudentName));

  console.log('\n[2] 중국어 응답 (Groq 1순위 경유)');
  mode = 'groq-ok';
  const r2 = await chat(body({ language: 'zh' }));
  check('200 응답', r2.status === 200, JSON.stringify(r2.json).slice(0, 200));
  check('source = groq:openai/gpt-oss-120b', r2.json.source === 'groq:openai/gpt-oss-120b', r2.json.source);
  check('중국어 응답 파싱', /[\u4e00-\u9fff]/.test(r2.json.reply), r2.json.reply);
  check('중국어 paraphrase 정규화', r2.json.paraphrase && r2.json.paraphrase.natural === '我昨天去上班了。', JSON.stringify(r2.json.paraphrase));
  check('Groq 요청에 system/user 메시지', JSON.parse(groqBodies[0].body).messages.length === 2);

  console.log('\n[3] Gemini 형식 오류 → 기본 응답으로 안전 처리');
  mode = 'gemini-bad-json';
  const r3 = await chat(body());
  check('200 응답 유지(수업이 끊기지 않음)', r3.status === 200);
  check('degraded=true 표시', r3.json.degraded === true);
  check('reply 비어 있지 않음', typeof r3.json.reply === 'string' && r3.json.reply.length > 0, r3.json.reply);
  check('형식 오류 폴백에도 paraphrase(null)/mission_hit 필드 유지', r3.json.paraphrase === null && typeof r3.json.mission_hit === 'number');

  console.log('\n[4] 두 제공자 모두 실패 → 기본 응답');
  mode = 'all-fail';
  const r4 = await chat(body({ message: 'I drink coffee every morning.' }));
  check('200 응답 유지', r4.status === 200);
  check('source = local-fallback', r4.json.source === 'local-fallback', r4.json.source);
  check('안내 문구 포함', typeof r4.json.note === 'string' && r4.json.note.length > 0);
  check('로컬 폴백에서도 미션 표현 감지 (coffee → mission_hit 2)', r4.json.mission_hit === 2, String(r4.json.mission_hit));

  console.log('\n[5] /api/chat 입력 검증');
  const r5 = await chat(body({ level: 99, message: 'hello' }));
  check('level 99 → 5로 보정되어 정상 응답', r5.status === 200);
  const r6 = await chat(body({ history: 'not-an-array', message: 'hi' }));
  check('history 형식 오류에도 200', r6.status === 200);

  console.log('\n[6] POST /api/stt (Groq Whisper 자동언어 + 프롬프트 + 환각필터 + Gemini 보조)');
  mode = 'gemini-ok';
  const audioB64 = Buffer.alloc(1600, 3).toString('base64');
  sttMode = 'ok';
  geminiAudioText = '我叫彩英，很高兴认识你。';
  const sttStart = groqSttCalls.length;
  const s1 = await stt({ audioBase64: audioB64, mimeType: 'audio/webm', language: 'en', studentName: '지윤' });
  check('200 + ok:true + provider groq-whisper', s1.status === 200 && s1.json.ok === true && s1.json.provider === 'groq-whisper', JSON.stringify(s1.json));
  check('전사 텍스트 반환', s1.json.text === 'Yesterday I played soccer with my friends.', s1.json.text);
  check('v2.1: Whisper 전체 언어명(english)을 en 으로 정규화', s1.json.language === 'en', String(s1.json.language));
  const call1 = groqSttCalls[sttStart];
  check('Groq Whisper 엔드포인트로 전송', Boolean(call1 && call1.url === 'https://api.groq.com/openai/v1/audio/transcriptions'));
  check('model = whisper-large-v3-turbo', call1 && call1.model === 'whisper-large-v3-turbo', String(call1 && call1.model));
  check('v2.1: language 강제 안 함(자동 감지)', call1 && call1.language === null, String(call1 && call1.language));
  check('v2.1: response_format = verbose_json (언어 감지 확률 확인)', call1 && call1.response_format === 'verbose_json', String(call1 && call1.response_format));
  check('v2.1: prompt 힌트에 학생 이름 + 한국어 혼용 안내 + 수업 언어 포함', call1 && /지윤/.test(call1.prompt || '') && /Korean/.test(call1.prompt || '') && /English/.test(call1.prompt || ''), String(call1 && call1.prompt));
  check('file 파트가 Blob/File 로 첨부됨', call1 && call1.file && typeof call1.file === 'object' && typeof call1.file.size === 'number' && call1.file.size === 1600, String(call1 && call1.file && call1.file.size));
  check('Authorization Bearer 헤더 사용', call1 && call1.auth === 'Bearer test-groq-key');

  const s2 = await stt({ audioBase64: `data:audio/mp4;base64,${audioB64}`, language: 'zh', studentName: '채영' });
  check('data URL + zh 수업 전사', s2.status === 200 && s2.json.ok === true && s2.json.text.includes('彩英'), JSON.stringify(s2.json));
  const call2 = groqSttCalls[sttStart + 1];
  check('v2.1: zh 수업도 자동 감지(language 없음) + 중문 프롬프트', call2 && call2.language === null && /Mandarin Chinese/.test(call2.prompt || '') && /채영/.test(call2.prompt || ''), JSON.stringify({ l: call2 && call2.language, p: call2 && call2.prompt && call2.prompt.slice(0, 60) }));

  const rawRes = await realFetch(`${base}/api/stt`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/mp4' },
    body: Buffer.alloc(900, 5),
  });
  const rawJson = await rawRes.json();
  check('raw audio 본문도 전사', rawRes.status === 200 && rawJson.ok === true && rawJson.provider === 'groq-whisper');

  // 자동 감지가 엉뚱한 언어로 갔을 때 → 2차 프롬프트 없이 자동, 3차 목표 언어 강제 재시도
  sttMode = 'wronglang';
  const wrongStart = groqSttCalls.length;
  const s4 = await stt({ audioBase64: audioB64, mimeType: 'audio/webm', language: 'en', studentName: '지윤' });
  check('자동 감지가 japanese → 재시도로 정상 전사', s4.json.ok === true && s4.json.text === 'Yesterday I played soccer with my friends.', JSON.stringify(s4.json));
  const w0 = groqSttCalls[wrongStart];
  const w1 = groqSttCalls[wrongStart + 1];
  const w2 = groqSttCalls[wrongStart + 2];
  const w3 = groqSttCalls[wrongStart + 3];
  check('자동 3단계(긴 프롬프트→이름 힌트→프롬프트 없음) 후 4차 목표 언어(en) 강제', Boolean(w0 && w0.language === null && w0.prompt) && Boolean(w1 && w1.language === null && w1.prompt) && Boolean(w2 && w2.language === null && w2.prompt === null) && Boolean(w3 && w3.language === 'en' && w3.prompt === null), JSON.stringify({ a: w0 && [w0.language, Boolean(w0.prompt)], b: w1 && [w1.language, Boolean(w1.prompt)], c: w2 && [w2.language, w2.prompt], d: w3 && [w3.language, w3.prompt] }));
  sttMode = 'ok';

  // Whisper 프롬프트 반향(한국어만 말할 때) → 짧은 이름 힌트 → 프롬프트 없이 재시도해 정상 전사
  sttMode = 'echo';
  const echoStart = groqSttCalls.length;
  const s4b = await stt({ audioBase64: audioB64, mimeType: 'audio/webm', language: 'en', studentName: '지윤' });
  check('v2.1: Whisper 프롬프트 반향은 걸러내고 재시도해 한국어 전사', s4b.json.ok === true && s4b.json.text === '내 이름이 틀렸어요. 지윤이 아니라 채영이에요.' && s4b.json.provider === 'groq-whisper', JSON.stringify(s4b.json));
  const e0 = groqSttCalls[echoStart];
  const e1 = groqSttCalls[echoStart + 1];
  const e2 = groqSttCalls[echoStart + 2];
  check('반향 시: 긴 프롬프트 → 짧은 이름 힌트 → 프롬프트 없음 순으로 재시도', Boolean(e0 && e0.prompt && /English lesson/.test(e0.prompt)) && Boolean(e1 && e1.prompt && /지윤 \(Jiyoon\)/.test(e1.prompt) && !/English lesson/.test(e1.prompt)) && Boolean(e2 && e2.prompt === null), JSON.stringify({ a: e0 && e0.prompt && e0.prompt.slice(0, 30), b: e1 && e1.prompt && e1.prompt.slice(0, 30), c: e2 && e2.prompt }));
  sttMode = 'ok';

  // Whisper 환각(무음에서 "Thank you.") 필터
  sttMode = 'hallucinate';
  geminiAudioText = '';
  const s5 = await stt({ audioBase64: audioB64, mimeType: 'audio/webm', language: 'en', studentName: '지윤' });
  check('v2.1: 무음 환각 "Thank you." → 빈 텍스트로 필터(filtered:true)', s5.status === 200 && s5.json.ok === true && s5.json.text === '' && s5.json.filtered === true, JSON.stringify(s5.json));
  sttMode = 'ok';
  geminiAudioText = '我叫彩英，很高兴认识你。';

  // Groq 실패 → Gemini 오디오 전사 폴백
  sttMode = 'fail';
  const gemStart = geminiAudioBodies.length;
  const s6 = await stt({ audioBase64: audioB64, mimeType: 'audio/webm', language: 'en', studentName: '지윤' });
  check('v2.1: Groq 실패 → Gemini 오디오 전사 보조로 폴백', s6.status === 200 && s6.json.ok === true && /^gemini-audio:/.test(s6.json.provider || '') && s6.json.text.includes('彩英'), JSON.stringify(s6.json));
  const gReq = geminiAudioBodies[gemStart];
  check('v2.1: Gemini 오디오 요청은 빠른 lite 모델부터 + inlineData(audio)', Boolean(gReq && gReq.model === 'gemini-3.5-flash-lite' && JSON.stringify(gReq.body).includes('inlineData')), JSON.stringify({ m: gReq && gReq.model }));
  sttMode = 'ok';

  // 두 모두 실패 → fallback
  sttMode = 'fail';
  mode = 'gemini-503';
  const s3 = await stt({ audioBase64: audioB64, mimeType: 'audio/webm', language: 'en' });
  check('모두 실패 → 200 { ok:false, fallback:true }', s3.status === 200 && s3.json.ok === false && s3.json.fallback === true, JSON.stringify(s3.json));
  sttMode = 'ok';
  mode = 'gemini-ok';

  console.log('\n[7] POST /api/report (Groq 1순위 정상 → 점수/배열 정규화)');
  mode = 'groq-ok';
  const rep1 = await report(reportPayload());
  check('200 + ok:true + source groq', rep1.status === 200 && rep1.json.ok === true && rep1.json.source === 'groq:openai/gpt-oss-120b', JSON.stringify(rep1.json).slice(0, 160));
  check('Groq 성적표 점수·배열 정규화', rep1.json.scores.overall === 76 && rep1.json.corrections.length === 1 && rep1.json.key_expressions.length === 4, JSON.stringify(rep1.json.scores));
  const repGroqReq = groqBodies.filter((b) => b.isReport).pop();
  const repSysG = JSON.parse(repGroqReq.body).messages[0].content;
  check('성적표 프롬프트: 4영역 점수·교정·핵심표현·다음 미션 요구', ['accuracy', 'fluency', 'vocabulary', 'naturalness', 'overall', 'next_mission_ko'].every((k) => repSysG.includes(k)));
  const repUserG = JSON.parse(repGroqReq.body).messages[1].content;
  check('성적표 요청에 대화 기록·교정 제안·수업 길이 포함', repUserG.includes('Yesterday I go to work.') && repUserG.includes('coach suggested') && repUserG.includes('about 12 minute'));

  console.log('\n[8] POST /api/report (Groq 실패 → Gemini 폴백 → 점수/배열 정규화)');
  mode = 'gemini-ok';
  // 먼저 probe=gemini 로 모델별 상태/지연 진단(성공한 모델은 쿨다운 해제)
  const probeRes = await (await realFetch(`${base}/api/health?probe=gemini&timeout=2000`)).json();
  check('probe=gemini 모델별 진단(6개 모델 시도 · ok)', probeRes.probe && probeRes.probe.ok === true && Array.isArray(probeRes.probe.models) && probeRes.probe.models.length === 6 && probeRes.probe.models.every((m) => typeof m.ms === 'number'), JSON.stringify(probeRes.probe).slice(0, 200));
  const rep2 = await report(reportPayload());
  check('200 + source gemini 폴백', rep2.status === 200 && rep2.json.source === 'gemini:gemini-3.8-flash', JSON.stringify(rep2.json).slice(0, 160));
  check('점수 정수 0-100 클램프 (accuracy 89, fluency 100, vocabulary 0, naturalness 84, overall 100)',
    rep2.json.scores.accuracy === 89 && rep2.json.scores.fluency === 100 && rep2.json.scores.vocabulary === 0 && rep2.json.scores.naturalness === 84 && rep2.json.scores.overall === 100,
    JSON.stringify(rep2.json.scores));
  check('corrections 최대 5개로 정리(빈 better 제외)', Array.isArray(rep2.json.corrections) && rep2.json.corrections.length === 5 && rep2.json.corrections.every((c) => c.better), JSON.stringify(rep2.json.corrections && rep2.json.corrections.length));
  check('key_expressions 3~4개로 보완 (1개 → 교재 표현으로 채움)', rep2.json.key_expressions.length >= 3 && rep2.json.key_expressions.length <= 4, String(rep2.json.key_expressions.length));
  check('summary_ko · next_mission_ko 유지', rep2.json.summary_ko.includes('아침 일과') && rep2.json.next_mission_ko.includes('두 문장'), rep2.json.summary_ko);

  console.log('\n[9] POST /api/report (모두 실패 → 결정적 휴리스틱 폴백)');
  mode = 'all-fail';
  const rep3 = await report(reportPayload());
  const rep3b = await report(reportPayload());
  check('200 + degraded + source heuristic-fallback', rep3.status === 200 && rep3.json.degraded === true && rep3.json.source === 'heuristic-fallback', JSON.stringify(rep3.json).slice(0, 120));
  check('같은 입력 → 같은 점수 (결정적)', JSON.stringify(rep3.json.scores) === JSON.stringify(rep3b.json.scores), JSON.stringify(rep3.json.scores));
  check('휴리스틱도 4영역+overall 0-100', ['accuracy', 'fluency', 'vocabulary', 'naturalness', 'overall'].every((k) => Number.isInteger(rep3.json.scores[k]) && rep3.json.scores[k] >= 0 && rep3.json.scores[k] <= 100), JSON.stringify(rep3.json.scores));
  check('히스토리의 교정 제안을 corrections 에 반영', rep3.json.corrections.length >= 1 && rep3.json.corrections[0].better.includes('every morning'), JSON.stringify(rep3.json.corrections));
  check('key_expressions 3~4개', rep3.json.key_expressions.length >= 3 && rep3.json.key_expressions.length <= 4);
  check('summary_ko · next_mission_ko 채워짐', rep3.json.summary_ko.length > 10 && rep3.json.next_mission_ko.length > 3);

  console.log('\n[10] /api/report 입력 검증');
  const repBad = await report(reportPayload({ language: 'jp' }));
  check('잘못된 language → 400', repBad.status === 400);

  console.log('\n[11] v2.1 진단 엔드포인트 · Gemini 상위 모델 장애 시 다음 모델 폴백');
  mode = 'groq-ok';
  const probeGroq = await (await realFetch(`${base}/api/health?probe=groq`)).json();
  check('probe=groq Groq 지연 진단', probeGroq.probe && probeGroq.probe.ok === true && probeGroq.probe.provider === 'groq:openai/gpt-oss-120b' && typeof probeGroq.probe.ms === 'number', JSON.stringify(probeGroq.probe));

  mode = 'gemini-3.8-busy';
  const beforeF = geminiBodies.filter((b) => !b.isReport).length;
  const rf = await chat(body());
  check('3.8-flash 과부하(503) → 바로 쓸 수 있는 lite로 폴백', rf.json.source === 'gemini:gemini-3.5-flash-lite' && geminiBodies.filter((b) => !b.isReport).length === beforeF + 2, `${rf.json.source} / ${beforeF} → ${geminiBodies.filter((b) => !b.isReport).length}`);
  mode = 'groq-ok';

  console.log(`\n결과: ${passed} 통과 · ${failed} 실패`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
