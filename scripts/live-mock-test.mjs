#!/usr/bin/env node
/**
 * v3.0 Gemini Live 1 계약 테스트 — 실제 API 키 없이 /api/live/* 를 검증합니다.
 *   node scripts/live-mock-test.mjs
 * 검증: 세션 생성(store:false, speech_config 배열, 시스템 프롬프트), interaction-scoped 토큰 발급,
 *      API 키 비노출, 무료 일일 한도(429), 업스트림 오류 폴백 코드, WebRTC SDP 중계, 토큰 폐기, health 노출
 */
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 4631;
process.env.PORT = String(PORT);
process.env.GEMINI_API_KEY = 'test-live-secret-key-123456';
process.env.GROQ_API_KEY = '';
process.env.ACCESS_PIN = '';
process.env.UPSTREAM_TIMEOUT_MS = '4000';
process.env.LIVE_DAILY_LIMIT = '3';
process.env.LIVE_TOKEN_TTL_MIN = '30';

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
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

let liveMode = 'ok';
let tokenCounter = 0;
const calls = [];
let lastOffer = null;

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('generativelanguage.googleapis.com')) {
    const body = (() => {
      try { return JSON.parse(opts.body || '{}'); } catch (_e) { return {}; }
    })();
    calls.push({ url: u, method: opts.method || 'GET', headers: opts.headers || {}, body });

    if (/\/v1beta\/interactions$/.test(u) && opts.method === 'POST') {
      if (liveMode === 'tier-required') {
        return jsonRes({ error: { code: 403, message: 'This API key is not eligible for gemini-live-1. Billing must be enabled on a paid tier.', status: 'PERMISSION_DENIED' } }, 403);
      }
      if (liveMode === 'quota') {
        return jsonRes({ error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' } }, 429);
      }
      if (liveMode === 'model-404') {
        return jsonRes({ error: { code: 404, message: 'models/gemini-live-1 is not found', status: 'NOT_FOUND' } }, 404);
      }
      if (liveMode === 'thinking-400' && body.generation_config && body.generation_config.thinking_level) {
        return jsonRes({ error: { code: 400, message: 'Invalid JSON payload: generation_config.thinking_level is invalid' } }, 400);
      }
      if (liveMode === 'server-500') {
        return jsonRes({ error: { code: 500, message: 'Internal error' } }, 500);
      }
      return jsonRes({ id: `int_live_${++tokenCounter}` });
    }
    if (/\/v1beta\/interactions\/[^/]+\/auth_tokens$/.test(u) && opts.method === 'POST') {
      return jsonRes({ auth_token: `auth_tokens/${'a'.repeat(48)}${tokenCounter}`, expires_at: body.expire_time || '' });
    }
    if (/\/v1beta\/interactions\/[^/]+\/auth_tokens\/[0-9a-f]+$/i.test(u) && opts.method === 'DELETE') {
      return jsonRes({ ok: true });
    }
    if (/:webrtc$/.test(u) && opts.method === 'POST') {
      lastOffer = { url: u, offer: body.offer_sdp, key: opts.headers && opts.headers['x-goog-api-key'] };
      if (liveMode === 'webrtc-fail') {
        return jsonRes({ error: { code: 400, message: 'Invalid SDP offer' } }, 400);
      }
      return jsonRes({ answer_sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=mock-answer\r\n' });
    }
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
    } catch (_e) { /* 준비 중 */ }
    await sleep(150);
  }
  return false;
}
const tokenReq = (over = {}) => realFetch(`${base}/api/live/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    language: 'en',
    level: 3,
    studentName: 'Jiyoon',
    teacherName: 'Teacher Mia',
    lesson: { id: 'free', title: 'Free Talk', subtitle: '자유 대화 · 무엇이든 좋아요', phrases: [] },
    ...over,
  }),
});

async function main() {
  const up = await waitHealthy();
  check('서버 기동', up);
  if (!up) process.exit(1);

  console.log('\n[1] health · live 상태 노출');
  const health = await (await realFetch(`${base}/api/health`)).json();
  check('version === 3.0.0', health.version === '3.0.0', health.version);
  check('health.live 설정: configured true · model gemini-live-1 · limit 3', health.live && health.live.configured === true && health.live.model === 'gemini-live-1' && health.live.limit === 3, JSON.stringify(health.live));
  check('health.live.used 0 · remaining 3 · resetAt 있음', health.live.used === 0 && health.live.remaining === 3 && Boolean(health.live.resetAt), JSON.stringify(health.live));
  check('health 응답에 실제 API 키 문자열 없음', !JSON.stringify(health).includes('test-live-secret-key'));
  const status = await (await realFetch(`${base}/api/live/status`)).json();
  check('/api/live/status ok · available true · remaining 3', status.ok === true && status.available === true && status.remaining === 3, JSON.stringify(status));

  console.log('\n[2] 업스트림 오류 → 폴백 코드(카운터 미소모)');
  liveMode = 'tier-required';
  let r = await tokenReq();
  let j = await r.json();
  check('유료 등급 필요(403) → 403 live_tier_required · fallback true', r.status === 403 && j.ok === false && j.error === 'live_tier_required' && j.fallback === true, `${r.status} ${JSON.stringify(j)}`);
  check('오류 응답에 API 키 없음', !JSON.stringify(j).includes('test-live-secret-key'));
  liveMode = 'quota';
  r = await tokenReq();
  j = await r.json();
  check('할당량 초과(429) → 429 live_quota_exceeded · fallback true', r.status === 429 && j.error === 'live_quota_exceeded' && j.fallback === true, `${r.status} ${JSON.stringify(j)}`);
  liveMode = 'model-404';
  r = await tokenReq();
  j = await r.json();
  check('모델 없음(404) → 502 live_model_unavailable', r.status === 502 && j.error === 'live_model_unavailable', `${r.status} ${JSON.stringify(j)}`);
  liveMode = 'server-500';
  r = await tokenReq();
  j = await r.json();
  check('업스트림 500 → 502 live_upstream_error', r.status === 502 && j.error === 'live_upstream_error' && j.fallback === true, `${r.status} ${JSON.stringify(j)}`);
  const afterErr = await (await realFetch(`${base}/api/live/status`)).json();
  check('실패 호출은 일일 카운터를 늘리지 않음(used 0)', afterErr.used === 0, String(afterErr.used));

  console.log('\n[3] 정상 토큰 발급 — 요청 스펙·프롬프트·비노출');
  liveMode = 'ok';
  calls.length = 0;
  r = await tokenReq();
  j = await r.json();
  check('POST /api/live/token → 200 ok', r.status === 200 && j.ok === true, `${r.status} ${JSON.stringify(j)}`);
  check('interactionId·authToken(auth_tokens/...) 반환 · used 1/3', typeof j.interactionId === 'string' && /^auth_tokens\/[0-9a-f]+$/.test(j.authToken || '') && j.used === 1 && j.limit === 3 && j.remaining === 2, JSON.stringify(j));
  check('응답에 실제 GEMINI_API_KEY 없음', !JSON.stringify(j).includes('test-live-secret-key'));
  const createCall = calls.find((c) => /\/v1beta\/interactions$/.test(c.url));
  check('interactions.create 호출: model gemini-live-1 · store false', Boolean(createCall) && createCall.body.model === 'gemini-live-1' && createCall.body.store === false, JSON.stringify(createCall && createCall.body).slice(0, 300));
  check('speech_config 는 배열 [{voice, language:en-US}]', createCall && Array.isArray(createCall.body.generation_config.speech_config) && createCall.body.generation_config.speech_config[0].language === 'en-US' && typeof createCall.body.generation_config.speech_config[0].voice === 'string', JSON.stringify(createCall && createCall.body.generation_config));
  check('thinking_level 은 소문자(minimal)', createCall && createCall.body.generation_config.thinking_level === 'minimal', String(createCall && createCall.body.generation_config.thinking_level));
  check('vad_mode auto (WebRTC)', createCall && createCall.body.generation_config.audio_config && createCall.body.generation_config.audio_config.vad_mode === 'auto', JSON.stringify(createCall && createCall.body.generation_config.audio_config));
  const sys = (createCall && createCall.body.system_instruction) || '';
  check('시스템 프롬프트: 교사 페르소나(Teacher Mia) + 학생(Jiyoon)', sys.includes('Teacher Mia') && sys.includes('Jiyoon'));
  check('시스템 프롬프트: 한국어 혼합 발화 이해 지시', sys.includes('may speak Korean') && sys.includes('내 이름이 틀렸어요'));
  check('시스템 프롬프트: 실시간 통화·끼어들기 지시', /LIVE/.test(sys) && /interrupt/i.test(sys));
  check('시스템 프롬프트: 자유 대화(Free Talk) 안내', /Free Talk/.test(sys));
  check('interactions.create 헤더에만 x-goog-api-key 사용', createCall && createCall.headers['x-goog-api-key'] === 'test-live-secret-key-123456');
  const tokenCall = calls.find((c) => /auth_tokens$/.test(c.url));
  check('auth_tokens 발급 호출 + expire_time 포함', Boolean(tokenCall) && tokenCall.method === 'POST' && /^\d{4}-\d{2}-\d{2}T/.test(tokenCall.body.expire_time || ''), JSON.stringify(tokenCall && tokenCall.body));

  console.log('\n[4] 중국어·다른 선생님·자유 대화 아님');
  calls.length = 0;
  r = await tokenReq({ language: 'zh', teacherName: 'Xiaomei (小美老师)', studentName: '彩英', lesson: { id: 'zh-1', title: '点餐', subtitle: '주문하기', phrases: ['我要这个'] } });
  j = await r.json();
  check('중국어 토큰 발급 성공 · used 2/3', r.status === 200 && j.ok === true && j.used === 2, `${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  const zhCreate = calls.find((c) => /\/v1beta\/interactions$/.test(c.url));
  check('중국어 speech_config language zh-CN', zhCreate && zhCreate.body.generation_config.speech_config[0].language === 'zh-CN', JSON.stringify(zhCreate && zhCreate.body.generation_config.speech_config));
  check('중국어 시스템 프롬프트에 小美老师·简体中文 포함', /Xiaomei/.test(zhCreate.body.system_instruction) && /简体中文/.test(zhCreate.body.system_instruction));
  check('레슨 주제(点餐) 포함', zhCreate.body.system_instruction.includes('点餐'));

  console.log('\n[5] thinking_level 거부 시 자동 재시도');
  liveMode = 'thinking-400';
  calls.length = 0;
  r = await tokenReq();
  j = await r.json();
  check('thinking_level 400 → 빼고 재시도해 성공(used 3/3)', r.status === 200 && j.ok === true && j.used === 3, `${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  const createCalls = calls.filter((c) => /\/v1beta\/interactions$/.test(c.url));
  check('재시도 본문에 thinking_level 없음', createCalls.length === 2 && createCalls[1].body.generation_config.thinking_level === undefined);

  console.log('\n[6] 무료 일일 한도(3회) 초과 → 429 fallback');
  liveMode = 'ok';
  r = await tokenReq();
  j = await r.json();
  check('4번째 요청 → 429 live_daily_limit · fallback true · remaining 0', r.status === 429 && j.error === 'live_daily_limit' && j.fallback === true && j.remaining === 0 && Boolean(j.resetAt), `${r.status} ${JSON.stringify(j)}`);
  check('한도 메시지에 일반 턴제 모드 안내 포함', /턴제/.test(j.message || ''), j.message);

  console.log('\n[7] WebRTC SDP 중계 프록시');
  const goodTok = 'auth_tokens/' + 'a'.repeat(48) + '1';
  r = await realFetch(`${base}/api/live/webrtc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ interactionId: 'int_live_1', authToken: goodTok, offerSdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=mock-offer\r\n' }),
  });
  j = await r.json();
  check('POST /api/live/webrtc → 200 answerSdp', r.status === 200 && j.ok === true && /mock-answer/.test(j.answerSdp || ''), `${r.status} ${JSON.stringify(j)}`);
  check('업스트림 :webrtc 경로 + 단기 토큰을 x-goog-api-key 로 전달', lastOffer && /interactions\/int_live_1:webrtc$/.test(lastOffer.url) && lastOffer.key === goodTok && lastOffer.offer.includes('mock-offer'), JSON.stringify(lastOffer));
  r = await realFetch(`${base}/api/live/webrtc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ interactionId: '../x', authToken: goodTok, offerSdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' }) });
  check('잘못된 interactionId → 400', r.status === 400);
  r = await realFetch(`${base}/api/live/webrtc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ interactionId: 'int_live_1', authToken: 'auth_tokens/short', offerSdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' }) });
  check('형식이 틀린 authToken → 400', r.status === 400);
  r = await realFetch(`${base}/api/live/webrtc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ interactionId: 'int_live_1', authToken: goodTok, offerSdp: '' }) });
  check('빈 SDP offer → 400', r.status === 400);
  liveMode = 'webrtc-fail';
  r = await realFetch(`${base}/api/live/webrtc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ interactionId: 'int_live_1', authToken: goodTok, offerSdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=offer\r\n' }) });
  j = await r.json();
  check('업스트림 WebRTC 실패 → 502 + 오류 코드', r.status === 502 && j.ok === false && Boolean(j.error), `${r.status} ${JSON.stringify(j)}`);
  liveMode = 'ok';

  console.log('\n[8] 세션 종료 시 토큰 폐기');
  calls.length = 0;
  r = await realFetch(`${base}/api/live/end`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ interactionId: 'int_live_1', authToken: goodTok }) });
  j = await r.json();
  const delCall = calls.find((c) => c.method === 'DELETE');
  check('/api/live/end → ok · DELETE auth_tokens/{hex}', r.status === 200 && j.ok === true && Boolean(delCall) && delCall.url.endsWith('/auth_tokens/' + 'a'.repeat(48) + '1'), JSON.stringify(delCall && delCall.url));

  console.log('\n[9] health?probe=live 진단(카운터 미증가)');
  const probeRes = await (await realFetch(`${base}/api/health?probe=live`)).json();
  check('probe.live ok true · provider gemini-live:gemini-live-1', probeRes.probe && probeRes.probe.ok === true && probeRes.probe.provider === 'gemini-live:gemini-live-1', JSON.stringify(probeRes.probe));
  check('probe.live 에 authToken 전체·API 키 없음', probeRes.probe && !JSON.stringify(probeRes.probe).includes('a'.repeat(48)) && !JSON.stringify(probeRes.probe).includes('test-live-secret-key'));
  check('probe 는 일일 카운터 유지(used 3)', probeRes.live.used === 3, String(probeRes.live.used));

  console.log(`\n결과: 통과 ${passed} · 실패 ${failed}`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
