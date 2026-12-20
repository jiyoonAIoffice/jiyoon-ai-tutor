#!/usr/bin/env node
/**
 * 로컬 검증 스크립트 — API 키 없이도 서버·정적 파일·응답 형식이 정상인지 확인합니다.
 *   node scripts/smoke-test.mjs
 * 실제 AI 호출은 하지 않습니다(키가 없으면 로컬 기본 응답/휴리스틱 성적표로 동작).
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
  message: 'Yesterday I play soccer.',
  hintUsed: false,
  ...over,
});

const reportBody = (over = {}) => ({
  language: 'en',
  level: 3,
  studentName: '지윤',
  lesson: {
    title: 'A Busy Morning',
    subtitle: '바쁜 아침',
    phrases: ['wake up', 'commute', 'coffee', 'on time'],
    missions: [{ text: '몇 시에 일어나는지 말해 보세요', key: 'wake up' }],
    steps: {
      learn: [{ text: 'wake up', ko: '일어나다' }, { text: 'commute', ko: '출근하다' }, { text: 'on time', ko: '제시간에' }],
      practice: [{ text: 'I usually wake up at six.', ko: '보통 6시에 일어나요.' }],
      apply: [{ text: 'I wake up early to commute on time.', ko: '제시간에 출근하려고 일찍 일어나요.' }],
    },
  },
  history: [
    { role: 'teacher', text: 'How does your morning usually start?' },
    { role: 'student', text: 'I wake up at six and drink coffee.', better: 'I wake up at six and have coffee.', reason_ko: '커피는 have coffee가 더 자연스러워요.' },
    { role: 'teacher', text: 'What time do you commute?' },
    { role: 'student', text: 'I commute at seven every day.' },
  ],
  durationSec: 640,
  ...over,
});

async function main() {
  // ---------------------------------------------- 1) 키 없음 · PIN 없음
  const port = 4611;
  const base = `http://127.0.0.1:${port}`;
  console.log('\n[1] API 키 없이 기동 (기본 응답/휴리스틱 모드)');
  const server = startServer(port, {});
  const up = await waitHealthy(base);
  check('서버가 /api/health 로 응답', up);
  if (!up) {
    await stopServer(server);
    process.exit(1);
  }

  const health = await (await fetch(`${base}/api/health`)).json();
  check('health.ok === true', health.ok === true);
  check('version === 3.0.0', health.version === '3.0.0', health.version);
  check('health.live 정보 노출(키 없음이면 configured=false · 무료 한도 20)', health.live && health.live.configured === false && health.live.model === 'gemini-live-1' && health.live.limit === 20 && health.live.used === 0 && Boolean(health.live.resetAt), JSON.stringify(health.live));
  check('health.tts 엔진 노출', Boolean(health.tts && health.tts.engine), JSON.stringify(health.tts));
  check('health.stt 정보 노출 (키 없음이면 configured=false)', health.stt && health.stt.model === 'whisper-large-v3-turbo' && health.stt.configured === false, JSON.stringify(health.stt));
  check('health.stt 자동언어·환각필터 표시', health.stt && health.stt.languageMode === 'auto' && health.stt.hallucinationFilter === true, JSON.stringify(health.stt));
  check('health.report 정보 노출', Boolean(health.report && health.report.available === true));
  check('키가 없으면 degraded === true', health.degraded === true);
  check('pinRequired === false (ACCESS_PIN 미설정)', health.pinRequired === false);
  check('기본 Gemini 모델은 상위 Flash(gemini-3.8-flash)', health.gemini && health.gemini.model === 'gemini-3.8-flash', JSON.stringify(health.gemini));
  check('Gemini 모델 목록: 상위 모델 우선 + lite 폴백 포함', health.gemini && Array.isArray(health.gemini.models) && health.gemini.models[0] === 'gemini-3.8-flash' && health.gemini.models.includes('gemini-3.5-flash-lite'), JSON.stringify(health.gemini));
  check('health 응답에 키 값이 없음', !JSON.stringify(health).includes('AIza'));

  const indexRes = await fetch(`${base}/`);
  const indexHtml = await indexRes.text();
  check('GET / 200', indexRes.status === 200);
  check('index.html 에 홈 프로필 그리드·언어 전환·지난 성적표 요소', indexHtml.includes('profileGrid') && indexHtml.includes('langSwitch') && indexHtml.includes('pastReportsBtn'));
  check('index.html 에 화상 프레임·공유 말풍선 요소', indexHtml.includes('teacherPhoto') && indexHtml.includes('shareText') && indexHtml.includes('shareTitle'));
  check('index.html 에 v2 Hands-free UI 요소', ['handsFreeBtn', 'teacherStateBadge', 'waveBars', 'panelToggleBtn', 'micBtn', 'sendBtn', 'ttsAudio'].every((id) => indexHtml.includes(`id="${id}"`)));
  check('index.html 에 우측 교재·교정 패널 요소', ['studyPanel', 'tabLive', 'tabLesson', 'paneLive', 'paneLesson', 'liveList', 'lessonSteps', 'missionList'].every((id) => indexHtml.includes(`id="${id}"`)));
  check('index.html 에 AI 성적표·플래시카드 요소', ['reportRadar', 'scoreBars', 'reportCorrections', 'reportNextMission', 'flashcard', 'flashExpr', 'flashMeaning', 'flashListen', 'againBtn', 'lobbyBtn'].every((id) => indexHtml.includes(`id="${id}"`)));

  for (const file of ['/styles.css', '/app.js', '/curriculum.js']) {
    const res = await fetch(`${base}${file}`);
    const body = await res.text();
    check(`정적 파일 ${file} 200 (${body.length} bytes)`, res.status === 200 && body.length > 200);
  }
  const appJs = await (await fetch(`${base}/app.js`)).text();
  check('app.js 가 /api/tts 와 <audio> 재생을 사용', appJs.includes('/api/tts') && appJs.includes('ttsAudio'));
  check('app.js 에 speechSynthesis 폴백과 음량/무음모드 안내 존재', appJs.includes('speechSynthesis') && indexHtml.includes('음량/무음모드'));
  check('app.js 가 Hands-free(MediaRecorder + VAD + /api/stt + SR 폴백) 구현', appJs.includes('MediaRecorder') && appJs.includes('createAnalyser') && appJs.includes('/api/stt') && appJs.includes('SpeechRecognition'));
  check('v2.1: VAD 무음 대기 1.8초', appJs.includes('VAD_SILENCE_MS = 1800'), 'VAD_SILENCE_MS=1800 아님');
  check('v2.1: correctedStudentName 세션 이름 갱신 + STT studentName 전송', appJs.includes('correctedStudentName') && appJs.includes('studentName: studentDisplayName()') && appJs.includes('sessionStudentName'));
  check('v2.1: 내가 한 말 말풍선 태그', appJs.includes('🎙 내가 한 말'));
  check('v2.1: 한국어 이름 로마자/한자 매핑', appJs.includes("'지윤': 'Jiyoon'") && appJs.includes("'채영': '彩英'"));
  check('v3.0 index: 마이크 테스트·음량 미터·이름 수정·자유 대화·모드 배지·실시간 오디오 요소', ['micTestBtn', 'micTestModal', 'micTestDeviceName', 'micTestBar', 'micDeviceSelect', 'micStatus', 'micDbText', 'editNameModal', 'freeTalkChip', 'engineBadge', 'engineModeBtn', 'srLangBtn', 'liveAudio', 'liveLobbyNote'].every((id) => indexHtml.includes(`id="${id}"`)));
  check('v3.0 P0: iOS audioSession 우회(auto→gUM→play-and-record→playback)', appJs.includes("navigator.audioSession") && appJs.includes("setAudioSessionType('play-and-record')") && appJs.includes("setAudioSessionType('playback')") && appJs.includes("setAudioSessionType('auto')"));
  check('v3.0 P0: enumerateDevices·devicechange·track.onmute/onended', appJs.includes('enumerateDevices') && appJs.includes("addEventListener('devicechange'") && appJs.includes('track.onmute') && appJs.includes('track.onended'));
  check('v3.0 P0: 적응형 VAD(max(0.010, noise×3)) + 자동 재시도', appJs.includes('VAD_MIN_THRESHOLD = 0.010') && appJs.includes('noise * 3') && appJs.includes('noSpeechRetries'));
  check('v3.0 P0: 브라우저 음성인식 폴백 언어 선택·재시도', appJs.includes('currentSrLang') && appJs.includes('cycleSrLang') && appJs.includes('srErrCount'));
  check('v3.0 P1: 이름 영구 저장 nameByProfile + 이름 수정 모달 + startClass에서 초기화 않음', appJs.includes('nameByProfile') && appJs.includes('openEditName') && appJs.includes('submitEditName') && !/state\.sessionStudentName = '';[\s\S]{0,400}state\.startedAt = Date\(\)/.test(appJs));
  check('v3.0 P1: 자유 대화 상시 칩·로비 카드 자유 대화', appJs.includes('switchToFreeTalk') && appJs.includes('p-free-talk') && indexHtml.includes('freeTalkChip'));
  check('v3.0 Live: /api/live/token · /api/live/webrtc · WebRTC RTCPeerConnection · 자동 폴백', appJs.includes('/api/live/token') && appJs.includes('/api/live/webrtc') && appJs.includes('RTCPeerConnection') && appJs.includes("createDataChannel('events')") && appJs.includes('liveFatal') && appJs.includes('startTurnBasedGreeting'));
  check('v3.0 Live: 전사(start/delta/stop) → history → /api/report 연결', appJs.includes('output.transcript.start') && appJs.includes('output.transcript.stop') && appJs.includes('output.transcript.delta') && appJs.includes('interaction.status_update') && appJs.includes('interaction.complete'));
  check('app.js 가 /api/report · localStorage 성적표 저장 · 플래시카드 구현', appJs.includes('/api/report') && appJs.includes('store.reports') && appJs.includes('flashcard'));
  const curriculumJs = await (await fetch(`${base}/curriculum.js`)).text();
  check('curriculum.js 에 Learn/Practice/Apply 단계와 미션 3개 포함', curriculumJs.includes('steps') && curriculumJs.includes('missions') && curriculumJs.includes('Learn'));

  // 선생님 사진 4장
  for (const teacher of ['emma', 'mia', 'lily', 'xiaomei']) {
    const res = await fetch(`${base}/images/teacher-${teacher}.png`);
    const buf = Buffer.from(await res.arrayBuffer());
    const isPng = buf.length > 1000 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    check(`이미지 /images/teacher-${teacher}.png 200 PNG (${buf.length} bytes)`, res.status === 200 && isPng, String(res.headers.get('content-type')));
  }

  // 선생님 목소리 MP3 (/api/tts)
  const ttsEnRes = await fetch(`${base}/api/tts?lang=en&text=Hello`);
  const ttsEn = Buffer.from(await ttsEnRes.arrayBuffer());
  const mp3En = ttsEn.length > 500 && (ttsEn[0] === 0xff || ttsEn.slice(0, 3).toString('latin1') === 'ID3');
  check('/api/tts?lang=en&text=Hello → 200 audio/mpeg MP3', ttsEnRes.status === 200 && (ttsEnRes.headers.get('content-type') || '').includes('audio/mpeg') && mp3En, `${ttsEnRes.status} ${ttsEnRes.headers.get('content-type')} ${ttsEnRes.headers.get('x-tts-provider')} ${ttsEn.length}b`);

  const ttsZhRes = await fetch(`${base}/api/tts?lang=zh&text=${encodeURIComponent('你好')}`);
  const ttsZh = Buffer.from(await ttsZhRes.arrayBuffer());
  const mp3Zh = ttsZh.length > 500 && (ttsZh[0] === 0xff || ttsZh.slice(0, 3).toString('latin1') === 'ID3');
  check('/api/tts?lang=zh&text=你好 → 200 audio/mpeg MP3', ttsZhRes.status === 200 && (ttsZhRes.headers.get('content-type') || '').includes('audio/mpeg') && mp3Zh, `${ttsZhRes.status} ${ttsZhRes.headers.get('x-tts-provider')} ${ttsZh.length}b`);

  const ttsSlowRes = await fetch(`${base}/api/tts?lang=en&text=${encodeURIComponent('Hello, nice to meet you.')}&slow=1`);
  const ttsSlow = Buffer.from(await ttsSlowRes.arrayBuffer());
  check('/api/tts slow=1 → 200 · X-TTS-Rate 0.72', ttsSlowRes.status === 200 && ttsSlowRes.headers.get('x-tts-rate') === '0.72' && ttsSlow.length > 500, `${ttsSlowRes.status} rate=${ttsSlowRes.headers.get('x-tts-rate')} ${ttsSlow.length}b`);

  const ttsPostRes = await fetch(`${base}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'en', text: 'Hello from POST', voice: 'emma' }),
  });
  const ttsPost = Buffer.from(await ttsPostRes.arrayBuffer());
  check('POST /api/tts → 200 audio/mpeg', ttsPostRes.status === 200 && (ttsPostRes.headers.get('content-type') || '').includes('audio/mpeg') && ttsPost.length > 500, `${ttsPostRes.status} ${ttsPostRes.headers.get('x-tts-voice')}`);

  const ttsCacheRes = await fetch(`${base}/api/tts?lang=en&text=Hello`);
  check('/api/tts 같은 문장 재요청은 캐시로 즉시 응답', ttsCacheRes.status === 200 && /cache/.test(ttsCacheRes.headers.get('x-tts-provider') || ''), ttsCacheRes.headers.get('x-tts-provider'));

  const ttsBadLang = await fetch(`${base}/api/tts?lang=jp&text=Hello`);
  check('/api/tts 잘못된 lang → 400', ttsBadLang.status === 400);
  const ttsEmpty = await fetch(`${base}/api/tts?lang=en&text=`);
  check('/api/tts 빈 text → 400', ttsEmpty.status === 400);

  // /api/chat (키 없음 · 로컬 폴백)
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
  check('응답 필드 reply/praise/correction/hint/followUpQuestion/korean_note/correctedStudentName 존재',
    ['reply', 'praise', 'correction', 'hint', 'followUpQuestion', 'korean_note', 'correctedStudentName'].every((k) => typeof chat[k] === 'string'),
    JSON.stringify(chat).slice(0, 240));
  check('v2.1: 로컬 폴백은 뻔한 칭찬을 강제하지 않음(praise 빈 문자열)', chat.praise === '', JSON.stringify(chat.praise));
  check('v2.1: 로컬 폴백은 상태를 한국어 메모로 안내', chat.korean_note && chat.korean_note.includes('AI 연결'), JSON.stringify(chat.korean_note));
  check('응답에 paraphrase 필드 존재(null 허용) · mission_hit 숫자', (chat.paraphrase === null || typeof chat.paraphrase === 'object') && typeof chat.mission_hit === 'number', JSON.stringify(chat).slice(0, 240));

  // v2.1 로컬 폴백 이름 정정 처리
  const nameFixEn = await (
    await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody({ message: '내 이름이 틀렸어요. 지윤이 아니라 채영이에요.' })),
    })
  ).json();
  check('v2.1: 로컬 폴백 한국어 이름 정정 → correctedStudentName Chaeyoung', nameFixEn.correctedStudentName === 'Chaeyoung', JSON.stringify(nameFixEn));
  check('v2.1: 로컬 폴백 이름 정정 응답에 새 이름 반영', nameFixEn.reply.includes('Chaeyoung') && nameFixEn.praise === '', nameFixEn.reply);

  const nameFixEn2 = await (
    await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody({ message: 'My name is wrong. Call me Jiyoon, not Ji-eun.' })),
    })
  ).json();
  check('v2.1: 로컬 폴백 영어 이름 정정 → correctedStudentName Jiyoon', nameFixEn2.correctedStudentName === 'Jiyoon', JSON.stringify(nameFixEn2));

  const nameFixZh = await (
    await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody({ language: 'zh', studentName: '智允', message: '我不是智允，我叫彩英。' })),
    })
  ).json();
  check('v2.1: 중국어 이름 정정 → correctedStudentName 彩英', nameFixZh.correctedStudentName === '彩英', JSON.stringify(nameFixZh));

  const noNameFix = await (
    await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody({ message: 'I wake up at six every morning.' })),
    })
  ).json();
  check('v2.1: 일반 발화에는 correctedStudentName 이 빈 문자열', noNameFix.correctedStudentName === '', JSON.stringify(noNameFix.correctedStudentName));

  const missionChat = await (
    await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody({ message: 'I wake up at six every morning.' })),
    })
  ).json();
  check('로컬 폴백에서도 미션 표현("wake up")을 쓰면 mission_hit === 1', missionChat.mission_hit === 1, String(missionChat.mission_hit));

  const missionDoneChat = await (
    await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody({ message: 'I wake up at six every morning.', missionsDone: [1] })),
    })
  ).json();
  check('이미 완료한 미션은 다시 체크하지 않음 (mission_hit === 0)', missionDoneChat.mission_hit === 0, String(missionDoneChat.mission_hit));

  const zhChat = await (
    await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody({ language: 'zh', studentName: '채영' })),
    })
  ).json();
  check('중국어 요청도 응답', zhChat.ok === true && /[\u4e00-\u9fff]/.test(zhChat.reply), zhChat.reply);

  const nextRes = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(chatBody({ action: 'next', message: '' })),
  });
  const nextChat = await nextRes.json();
  check('action:next (빈 message) → 200 다음 질문 응답', nextRes.status === 200 && nextChat.ok === true && typeof nextChat.reply === 'string' && nextChat.reply.length > 0, nextRes.status);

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

  // /api/stt (키 없음 → fallback:true)
  const sttDummy = Buffer.alloc(800, 1).toString('base64');
  const sttNoKey = await fetch(`${base}/api/stt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audioBase64: sttDummy, mimeType: 'audio/webm', language: 'en' }),
  });
  const sttNoKeyJson = await sttNoKey.json();
  check('/api/stt (GROQ 키 없음) → 200 { ok:false, fallback:true }', sttNoKey.status === 200 && sttNoKeyJson.ok === false && sttNoKeyJson.fallback === true, JSON.stringify(sttNoKeyJson));

  const sttDataUrl = await fetch(`${base}/api/stt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audioBase64: `data:audio/mp4;base64,${sttDummy}`, language: 'zh' }),
  });
  const sttDataUrlJson = await sttDataUrl.json();
  check('/api/stt data URL 형식 base64 도 접수 (fallback:true)', sttDataUrl.status === 200 && sttDataUrlJson.ok === false && sttDataUrlJson.fallback === true, JSON.stringify(sttDataUrlJson));

  const sttRaw = await fetch(`${base}/api/stt`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/webm' },
    body: Buffer.alloc(1024, 7),
  });
  const sttRawJson = await sttRaw.json();
  check('/api/stt raw audio 본문도 접수 (fallback:true)', sttRaw.status === 200 && sttRawJson.fallback === true, `${sttRaw.status} ${JSON.stringify(sttRawJson)}`);

  const sttEmptyRes = await fetch(`${base}/api/stt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audioBase64: '', language: 'en' }),
  });
  check('/api/stt 빈 오디오 → 400', sttEmptyRes.status === 400 && (await sttEmptyRes.json()).error === 'empty_audio');

  const sttTooBig = await fetch(`${base}/api/stt`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/webm' },
    body: Buffer.alloc(6 * 1024 * 1024 + 1024, 1),
  });
  check('/api/stt 6MB 초과 오디오 → 413', sttTooBig.status === 413, String(sttTooBig.status));

  // /api/report (키 없음 → 결정적 휴리스틱 성적표)
  const reportRes = await fetch(`${base}/api/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reportBody()),
  });
  const report = await reportRes.json();
  check('/api/report 200', reportRes.status === 200);
  check('report.ok === true · degraded === true · source heuristic-fallback', report.ok === true && report.degraded === true && report.source === 'heuristic-fallback', JSON.stringify(report).slice(0, 200));
  check('report.scores 4영역+overall 모두 0-100 정수', ['accuracy', 'fluency', 'vocabulary', 'naturalness', 'overall'].every((k) => Number.isInteger(report.scores[k]) && report.scores[k] >= 0 && report.scores[k] <= 100), JSON.stringify(report.scores));
  check('report.summary_ko 비어 있지 않음', typeof report.summary_ko === 'string' && report.summary_ko.length > 10);
  check('report.corrections 배열 (최대 5) · 교정 문장 포함', Array.isArray(report.corrections) && report.corrections.length >= 1 && report.corrections.length <= 5 && report.corrections[0].better.includes('have coffee'), JSON.stringify(report.corrections));
  check('report.key_expressions 3~4개 (교재 표현 기반)', Array.isArray(report.key_expressions) && report.key_expressions.length >= 3 && report.key_expressions.length <= 4, String(report.key_expressions && report.key_expressions.length));
  check('report.next_mission_ko 비어 있지 않음', typeof report.next_mission_ko === 'string' && report.next_mission_ko.length > 3);

  const report2 = await (
    await fetch(`${base}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reportBody()),
    })
  ).json();
  check('휴리스틱 성적표는 결정적 (같은 입력 → 같은 점수)', JSON.stringify(report.scores) === JSON.stringify(report2.scores), `${JSON.stringify(report.scores)} vs ${JSON.stringify(report2.scores)}`);

  const reportEmpty = await (
    await fetch(`${base}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reportBody({ history: [], durationSec: 12 })),
    })
  ).json();
  check('대화가 아주 짧아도 성적표가 깨지지 않음', reportEmpty.ok === true && ['accuracy', 'overall'].every((k) => Number.isInteger(reportEmpty.scores[k])) && reportEmpty.key_expressions.length >= 3 && reportEmpty.summary_ko.length > 5, JSON.stringify(reportEmpty).slice(0, 200));

  const reportZh = await (
    await fetch(`${base}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reportBody({ language: 'zh', studentName: '채영', lesson: { title: '你好！自我介绍', phrases: ['你好', '我叫', '很高兴'], steps: { learn: [{ text: '你好', ko: '안녕하세요' }, { text: '我叫', ko: '저는 ~라고 해요' }, { text: '很高兴', ko: '반가워요' }] }, missions: [{ text: '이름을 말해 보세요', key: '我叫' }] }, history: [{ role: 'teacher', text: '你叫什么名字？' }, { role: 'student', text: '我叫彩英，很高兴认识你。' }] })),
    })
  ).json();
  check('중국어 성적표 요청도 동작', reportZh.ok === true && reportZh.key_expressions.length >= 3 && reportZh.scores.overall >= 0, JSON.stringify(reportZh).slice(0, 160));

  const reportBad = await fetch(`${base}/api/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reportBody({ language: 'jp' })),
  });
  check('/api/report 잘못된 language → 400', reportBad.status === 400);

  const notFound = await fetch(`${base}/api/nope`);
  check('없는 API → 404 JSON', notFound.status === 404 && (await notFound.json()).error === 'not_found');

  const spaRes = await fetch(`${base}/some/deep/link`);
  check('SPA 경로도 index.html 반환', spaRes.status === 200 && (await spaRes.text()).includes('micBtn'));

  // v3.0 live API(키 없음) — 항상 폴백 가능한 응답
  const liveTokenNoKey = await fetch(`${base}/api/live/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: 'en', level: 3, studentName: 'Jiyoon', teacherName: 'Teacher Mia' }),
  });
  const liveTokenNoKeyJson = await liveTokenNoKey.json().catch(() => ({}));
  check('/api/live/token (키 없음) → 503 live_not_configured · fallback:true', liveTokenNoKey.status === 503 && liveTokenNoKeyJson.error === 'live_not_configured' && liveTokenNoKeyJson.fallback === true, `${liveTokenNoKey.status} ${JSON.stringify(liveTokenNoKeyJson)}`);
  const liveStatus = await (await fetch(`${base}/api/live/status`)).json();
  check('/api/live/status → available:false · limit 20 · remaining 20', liveStatus.ok === true && liveStatus.available === false && liveStatus.limit === 20 && liveStatus.remaining === 20, JSON.stringify(liveStatus));
  const liveBadLang = await fetch(`${base}/api/live/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: 'fr' }) });
  check('/api/live/token 잘못된 language → 400 bad_language', liveBadLang.status === 400 && (await liveBadLang.json()).error === 'bad_language');
  const liveBadOffer = await fetch(`${base}/api/live/webrtc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ interactionId: 'int_1', authToken: 'auth_tokens/zz', offerSdp: 'x' }) });
  check('/api/live/webrtc 잘못된 인자 → 400', liveBadOffer.status === 400);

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

    const sttNoPin = await fetch(`${base2}/api/stt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64: sttDummy, language: 'en' }),
    });
    check('PIN 없이 /api/stt → 401', sttNoPin.status === 401);

    const sttWithPin = await fetch(`${base2}/api/stt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Pin': '2468' },
      body: JSON.stringify({ audioBase64: sttDummy, language: 'en' }),
    });
    const sttWithPinJson = await sttWithPin.json();
    check('맞는 PIN으로 /api/stt → 200', sttWithPin.status === 200 && sttWithPinJson.fallback === true);

    const reportNoPin = await fetch(`${base2}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reportBody()),
    });
    check('PIN 없이 /api/report → 401', reportNoPin.status === 401 && (await reportNoPin.json()).error === 'pin_required');

    const reportWithPin = await fetch(`${base2}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Access-Pin': '2468' },
      body: JSON.stringify(reportBody()),
    });
    check('맞는 PIN으로 /api/report → 200', reportWithPin.status === 200 && (await reportWithPin.json()).ok === true);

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
