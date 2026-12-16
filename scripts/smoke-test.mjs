#!/usr/bin/env node
/**
 * 로컬 검증 스크립트 — API 키 없이도 서버·정적 파일·응답 형식이 정상인지 확인합니다.
 *   node scripts/smoke-test.mjs
 * 실제 AI 호출은 하지 않습니다(키가 없으면 로컬 기본 응답으로 동작).
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ✅ ${name}`);
  } else {
    failed += 1;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function startServer(port, env) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GEMINI_API_KEY: '',
      GROQ_API_KEY: '',
      ACCESS_PIN: '',
      UPSTREAM_TIMEOUT_MS: '3000',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`    [server] ${d}`));
  child.stderr.on('data', (d) => process.stdout.write(`    [server:err] ${d}`));
  return child;
}

async function waitHealthy(base, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return true;
    } catch (_) {
      /* 아직 준비 중 */
    }
    await sleep(150);
  }
  return false;
}

function stopServer(child) {
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 2000).unref();
  });
}

const chatBody = (over = {}) => ({
  language: 'en',
  level: 3,
  studentName: '지윤',
  teacherName: 'Miss Lucy',
  lesson: { title: 'Free Talk', subtitle: '자유 대화', phrases: ['weekend'] },
  history: [
    { role: 'teacher', text: 'What did you do today?' },
    { role: 'student', text: 'I go to work.' },
  ],
  message: 'Yesterday I play soccer.',
  hintUsed: false,
  ...over,
});

async function main() {
  // ---------------------------------------------- 1) 키 없음 · PIN 없음
  const port = 4611;
  const base = `http://127.0.0.1:${port}`;
  console.log('\n[1] API 키 없이 기동 (기본 응답 모드)');
  const server = startServer(port, {});
  const up = await waitHealthy(base);
  check('서버가 /api/health 로 응답', up);
  if (!up) {
    await stopServer(server);
    process.exit(1);
  }

  const health = await (await fetch(`${base}/api/health`)).json();
  check('health.ok === true', health.ok === true);
  check('키가 없으면 degraded === true', health.degraded === true);
  check('pinRequired === false (ACCESS_PIN 미설정)', health.pinRequired === false);
  check('기본 Gemini 모델 노출', health.gemini && health.gemini.model === 'gemini-3.5-flash-lite', JSON.stringify(health.gemini));
  check('health 응답에 키 값이 없음', !JSON.stringify(health).includes('AIza'));

  const indexRes = await fetch(`${base}/`);
  const indexHtml = await indexRes.text();
  check('GET / 200', indexRes.status === 200);
  check('index.html 에 수업 화면 요소 존재', indexHtml.includes('teacherStage') && indexHtml.includes('micBtn'));
  check('index.html 에 힌트/천천히/다시 듣기 버튼', indexHtml.includes('hintBtn') && indexHtml.includes('slowBtn') && indexHtml.includes('replayBtn'));

  for (const file of ['/styles.css', '/app.js', '/curriculum.js']) {
    const res = await fetch(`${base}${file}`);
    const body = await res.text();
    check(`정적 파일 ${file} 200 (${body.length} bytes)`, res.status === 200 && body.length > 200);
  }

  const chatRes = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(chatBody()),
  });
  const chat = await chatRes.json();
  check('/api/chat 200', chatRes.status === 200);
  check('chat.ok === true', chat.ok === true);
  check('chat.degraded === true (키 없음)', chat.degraded === true);
  check('chat.source === local-fallback', chat.source === 'local-fallback');
  check('응답 필드 reply/praise/correction/hint/followUpQuestion 존재',
    ['reply', 'praise', 'correction', 'hint', 'followUpQuestion'].every((k) => typeof chat[k] === 'string'),
    JSON.stringify(chat).slice(0, 200));

  const zhChat = await (
    await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody({ language: 'zh', studentName: '채영' })),
    })
  ).json();
  check('중국어 요청도 응답', zhChat.ok === true && /[\u4e00-\u9fff]/.test(zhChat.reply), zhChat.reply);

  const badLangRes = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(chatBody({ language: 'jp' })),
  });
  check('잘못된 language → 400', badLangRes.status === 400);

  const emptyRes = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(chatBody({ message: '   ' })),
  });
  check('빈 발화 → 400', emptyRes.status === 400);

  const notFound = await fetch(`${base}/api/nope`);
  check('없는 API → 404 JSON', notFound.status === 404 && (await notFound.json()).error === 'not_found');

  const spaRes = await fetch(`${base}/some/deep/link`);
  check('SPA 경로도 index.html 반환', spaRes.status === 200 && (await spaRes.text()).includes('micBtn'));

  await stopServer(server);

  // ---------------------------------------------- 2) PIN 설정
  console.log('\n[2] ACCESS_PIN=2468 설정');
  const port2 = 4612;
  const base2 = `http://127.0.0.1:${port2}`;
  const server2 = startServer(port2, { ACCESS_PIN: '2468' });
  const up2 = await waitHealthy(base2);
  check('PIN 모드로 기동', up2);
  if (up2) {
    const h2 = await (await fetch(`${base2}/api/health`)).json();
    check('health.pinRequired === true', h2.pinRequired === true);
    check('health 에 PIN 값 미노출', !JSON.stringify(h2).includes('2468'));

    const noPin = await fetch(`${base2}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody()),
    });
    check('PIN 없이 /api/chat → 401', noPin.status === 401 && (await noPin.json()).error === 'pin_required');

    const wrongPin = await fetch(`${base2}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Pin': '0000' },
      body: JSON.stringify(chatBody()),
    });
    check('틀린 PIN → 401', wrongPin.status === 401);

    const rightPin = await fetch(`${base2}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Pin': '2468' },
      body: JSON.stringify(chatBody()),
    });
    check('맞는 PIN → 200', rightPin.status === 200);

    await stopServer(server2);
  }

  // ---------------------------------------------- 3) ACCESS_PIN=off
  console.log('\n[3] ACCESS_PIN=off (비활성 표기)');
  const port3 = 4613;
  const base3 = `http://127.0.0.1:${port3}`;
  const server3 = startServer(port3, { ACCESS_PIN: 'off' });
  const up3 = await waitHealthy(base3);
  if (up3) {
    const h3 = await (await fetch(`${base3}/api/health`)).json();
    check('off 표기는 PIN 비활성', h3.pinRequired === false);
    await stopServer(server3);
  } else {
    check('off 모드 기동', false);
  }

  console.log(`\n결과: ${passed} 통과 · ${failed} 실패`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
