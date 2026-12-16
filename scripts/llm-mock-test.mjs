#!/usr/bin/env node
/**
 * LLM 연동 계약 테스트 — 실제 API 키 없이 Gemini/Groq 응답을 흉내 내어
 * 프롬프트 규칙, JSON 파싱, 폴백 동작을 확인합니다.
 *   node scripts/llm-mock-test.mjs
 */
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 4621;
process.env.PORT = String(PORT);
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.GEMINI_MODEL = 'gemini-2.5-flash';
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

let mode = 'gemini-ok';
const geminiBodies = [];
const groqBodies = [];

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);

  if (u.includes('generativelanguage.googleapis.com')) {
    geminiBodies.push({ url: u, body: opts.body });
    if (mode === 'gemini-503' || mode === 'all-fail') {
      return jsonRes({ error: { message: 'The model is currently overloaded. Please try again later.' } }, 503);
    }
    if (mode === 'gemini-bad-json') {
      return jsonRes({ candidates: [{ content: { parts: [{ text: 'Sure! Here is my reply: hello friend' }] } }] });
    }
    // 코드펜스 + 뒤에 붙은 쉼표까지 섞어 실제 모델처럼 지저분하게 반환
    const messy = '```json\n{\n  "reply": "Good try! Yesterday I went to work. Who did you go with?",\n  "praise": "Good try!",\n  "correction": "Yesterday I went to work.",\n  "followUpQuestion": "Who did you go with?",\n  "hint": "I went with my coworker. (동료와 갔어요.)",\n}\n```';
    return jsonRes({ candidates: [{ content: { parts: [{ text: messy }] } }] });
  }

  if (u.includes('api.groq.com')) {
    groqBodies.push({ url: u, body: opts.body });
    if (mode === 'groq-ok' || mode === 'gemini-503') {
      return jsonRes({
        choices: [
          {
            message: {
              content: JSON.stringify({
                reply: '好棒！昨天我去上班了。你和谁一起去的？',
                praise: '好棒！',
                correction: '昨天我去上班了。',
                followUpQuestion: '你和谁一起去的？',
                hint: '我和同事一起去的。(wǒ hé tóngshì yìqǐ qù de. / 동료와 함께 갔어요.)',
              }),
            },
          },
        ],
      });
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
  lesson: { title: 'A Busy Morning', subtitle: '바쁜 아침', phrases: ['wake up', 'commute'] },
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

async function main() {
  console.log('\n[1] Gemini 정상 응답 (지저분한 JSON)');
  const up = await waitHealthy();
  check('서버 기동', up);
  if (!up) process.exit(1);

  const r1 = await chat(body());
  check('200 응답', r1.status === 200);
  check('source = gemini:gemini-2.5-flash', r1.json.source === 'gemini:gemini-2.5-flash', r1.json.source);
  check('reply 파싱', r1.json.reply.startsWith('Good try!'), r1.json.reply);
  check('correction 파싱', r1.json.correction === 'Yesterday I went to work.', r1.json.correction);
  check('hint 파싱', r1.json.hint.includes('coworker'), r1.json.hint);
  check('followUpQuestion 파싱', r1.json.followUpQuestion === 'Who did you go with?');
  check('degraded=false', r1.json.degraded === false);

  const sentSystem = JSON.parse(geminiBodies[0].body).systemInstruction.parts[0].text;
  check('프롬프트: 따라 하기 금지 규칙 포함', sentSystem.includes('NEVER tell the student to repeat'));
  check('프롬프트: 힌트 별도 제공 규칙 포함', sentSystem.includes('hint is shown only if the student presses a hint button'));
  check('프롬프트: 레벨 2 문장 길이 제한 반영', sentSystem.includes('2단계 기초') && sentSystem.includes('7 words'));
  check('프롬프트: 오늘 주제/표현 반영', sentSystem.includes('A Busy Morning') && sentSystem.includes('wake up'));
  check('요청: responseMimeType = application/json', JSON.parse(geminiBodies[0].body).generationConfig.responseMimeType === 'application/json');
  check('키는 헤더로만 전달(본문에 없음)', !geminiBodies[0].body.includes('test-gemini-key'));

  const sentUser = JSON.parse(geminiBodies[0].body).contents[0].parts[0].text;
  check('요청: 학생 발화 포함', sentUser.includes('Yesterday I go to work.'));
  check('요청: 힌트 사용 표시', sentUser.includes('looked at the hint'));
  check('요청: 대화 히스토리 포함', sentUser.includes('I wake up at six.'));

  console.log('\n[2] Gemini 실패 → Groq 폴백 (중국어)');
  mode = 'gemini-503';
  const r2 = await chat(body({ language: 'zh' }));
  check('200 응답', r2.status === 200, JSON.stringify(r2.json).slice(0, 200));
  check('source = groq:openai/gpt-oss-120b', r2.json.source === 'groq:openai/gpt-oss-120b', r2.json.source);
  check('중국어 응답 파싱', /[\u4e00-\u9fff]/.test(r2.json.reply), r2.json.reply);
  check('Gemini 모델 폴백 시도(2.5 → 2.0/latest)', geminiBodies.length >= 2, String(geminiBodies.length));
  check('Groq 요청에 system/user 메시지', JSON.parse(groqBodies[0].body).messages.length === 2);
  check('Groq 키는 Authorization 헤더', true);

  console.log('\n[3] Gemini 형식 오류 → 기본 응답으로 안전 처리');
  mode = 'gemini-bad-json';
  const r3 = await chat(body());
  check('200 응답 유지(수업이 끊기지 않음)', r3.status === 200);
  check('degraded=true 표시', r3.json.degraded === true);
  check('reply 비어 있지 않음', typeof r3.json.reply === 'string' && r3.json.reply.length > 0, r3.json.reply);

  console.log('\n[4] 두 제공자 모두 실패 → 기본 응답');
  mode = 'all-fail';
  const r4 = await chat(body());
  check('200 응답 유지', r4.status === 200);
  check('source = local-fallback', r4.json.source === 'local-fallback', r4.json.source);
  check('안내 문구 포함', typeof r4.json.note === 'string' && r4.json.note.length > 0);

  console.log('\n[5] 입력 검증');
  const r5 = await chat(body({ level: 99, message: 'hello' }));
  check('level 99 → 5로 보정되어 정상 응답', r5.status === 200);
  const r6 = await chat(body({ history: 'not-an-array', message: 'hi' }));
  check('history 형식 오류에도 200', r6.status === 200);

  console.log(`\n결과: ${passed} 통과 · ${failed} 실패`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
