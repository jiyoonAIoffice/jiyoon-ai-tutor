/* ============================================================
   지윤 AI 화상 튜터 — 화면 동작 (v2.1.0)
   - 실시간 화상수업 UI + MP3 선생님 목소리(/api/tts)
   - 손 안 대는 자동 대화(Hands-free): TTS가 끝나면 마이크 자동 시작
     → MediaRecorder + Web Audio VAD(1.8초 무음 감지) → /api/stt(Groq Whisper 자동언어)
     → 실패/미지원 시 브라우저 SpeechRecognition 자동 폴백
   - 실시간 교정 노트(원어민 표현 + 이유 + 🔊) / 오늘의 교재(Learn→Practice→Apply + 미션 3개)
   - 이름 정정(correctedStudentName) 시 수업 세션 이름 즉시 갱신 · 수업 후 AI 성적표
   - 수업 종료 시 /api/report → 4영역 AI 성적표 + 복습 플래시카드, localStorage 저장(지난 성적표)
   ============================================================ */
(function () {
  'use strict';

  const D = window.TUTOR_DATA;
  const $ = (id) => document.getElementById(id);
  const STORE_KEY = 'jiyoonTutor.v1';
  const SESSION_MINUTES = 20;
  const VAD_SILENCE_MS = 1800;
  const VAD_NO_SPEECH_MS = 11000;
  const VAD_MAX_MS = 30000;
  const VAD_SPEECH_RMS = 0.035;
  const SR_AUTO_SEND_MS = 1700;

  // iOS/Safari 오디오 잠금 해제용 짧은 무음 WAV (0.025초)
  const SILENT_WAV = 'data:audio/wav;base64,UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YZABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

  const synth = window.speechSynthesis || null;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  const state = {
    language: 'en',
    profileId: '지윤',
    lessonId: 'en-a1',
    inClass: false,
    history: [],
    turns: 0,
    fixes: 0,
    hints: 0,
    startedAt: 0,
    remaining: SESSION_MINUTES * 60,
    timerId: null,
    timerPaused: false,
    warned: false,
    listening: false,
    wantListening: false,
    srHandsFree: false,
    srAutoTimer: null,
    recognition: null,
    finalText: '',
    interimText: '',
    captionBusy: false,
    cameraOn: false,
    stream: null,
    muted: false,
    speaking: false,
    speakToken: 0,
    audioUnlocked: false,
    lastTeacherText: '',
    shareCurrentText: '',
    lastReply: null,
    hintUsedForTurn: false,
    busy: false,
    pin: '',
    pinRequired: false,
    pendingStart: null,
    afterPin: null,
    voices: [],
    classToken: 0,
    sheetProfileId: null,
    // v2.0
    handsFree: true,
    recording: false,
    recorder: null,
    recorderSend: false,
    recChunks: [],
    sttMime: '',
    sttBusy: false,
    sttSending: false,
    micStream: null,
    audioCtx: null,
    analyser: null,
    vadData: null,
    vadTimer: null,
    vadSpoke: false,
    vadSilenceStart: 0,
    micLevel: 0,
    waveRaf: 0,
    liveNotes: [],
    missionsDone: [],
    currentStudentEntry: null,
    panelTab: 'live',
    panelOpen: false,
    report: null,
    reportCtx: null,
    sampleAudio: null,
    sampleToken: 0,
    // v2.1: 수업 중 학생이 이름을 정정하면 이 세션에서만 새 이름으로 부릅니다
    sessionStudentName: '',
  };

  /* ---------------------------------------------------------- 저장소 */
  function loadStore() {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
    } catch (e) {
      return {};
    }
  }
  function saveStore(data) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch (e) {
      /* 저장 실패는 수업을 막지 않습니다 */
    }
  }
  const store = loadStore();
  store.settings = store.settings || {};
  store.settings.lessonByProfile = store.settings.lessonByProfile || {};
  store.settings.levelByProfile = store.settings.levelByProfile || {};
  store.settings.customProfiles = Array.isArray(store.settings.customProfiles) ? store.settings.customProfiles : [];
  store.progress = store.progress || {};
  store.reports = Array.isArray(store.reports) ? store.reports : [];

  function saveSettings() {
    store.settings.language = state.language;
    store.settings.profile = state.profileId;
    store.settings.handsFree = state.handsFree;
    saveStore(store);
  }

  /* ---------------------------------------------------------- 프로필 · 선생님 · 레슨 */
  function profiles() {
    const builtIns = D.PROFILES || [];
    const custom = (store.settings.customProfiles || []).filter((p) => p && p.id && p.name);
    return builtIns.concat(custom);
  }
  function profileById(id) {
    const all = profiles();
    return all.find((p) => p.id === id) || all[0];
  }
  function currentProfile() {
    return profileById(state.profileId);
  }
  function profileLevel(profile) {
    const saved = store.settings.levelByProfile[profile.id];
    const n = Math.min(5, Math.max(1, Number(saved) || Number(profile.level) || 3));
    return n;
  }
  function teacherFor(profile, lang) {
    const langKey = lang === 'zh' ? 'zh' : 'en';
    const table = D.TEACHERS[langKey] || D.TEACHERS.en;
    const map = (profile && profile.teacher) || {};
    let teacherId = map[langKey];
    if (!teacherId) teacherId = langKey === 'zh' ? 'xiaomei' : (profile && profile.stage === 'kids' ? 'emma' : 'mia');
    return table[teacherId] || table[Object.keys(table)[0]];
  }
  function teacher() {
    return teacherFor(currentProfile(), state.language);
  }
  function badgeFor(p, lang) {
    if (p.badge && p.badge[lang]) return p.badge[lang];
    if (lang === 'zh') return p.stage === 'kids' ? '기초 중국어 A1' : 'HSK 4~5급 도약';
    return p.stage === 'kids' ? 'A1 말하기 중심' : 'A2 성인 회화';
  }
  function lessonsOf(lang) {
    return D.LESSONS[lang] || [];
  }
  function lessonNumber(lang, lesson) {
    if (!lesson || lesson.stage === 'any' || lesson.id === 'free') return 0;
    const items = lessonsOf(lang).filter((l) => l.stage === lesson.stage);
    return Math.max(0, items.findIndex((l) => l.id === lesson.id) + 1);
  }
  function lessonTitle(lang, lesson) {
    if (!lesson) return '';
    const n = lessonNumber(lang, lesson);
    if (!n) return lesson.title;
    return lang === 'zh' ? `第${n}课. ${lesson.title}` : `Lesson ${n}. ${lesson.title}`;
  }
  function lessonMinutes(lesson) {
    return lesson && lesson.stage === 'kids' ? 3 : (lesson && lesson.stage === 'adult' ? 5 : 3);
  }
  function levelLabelFor(profile, lang) {
    const lv = D.LEVELS.find((l) => l.id === profileLevel(profile)) || D.LEVELS[2];
    if (lang === 'zh') return lv.id >= 3 ? 'HSK 4~5급' : '기초 중국어 A1';
    return lv.exam;
  }
  function currentLessonObj() {
    const lang = state.language;
    if (state.lessonId === 'free') return D.FREE_TALK[lang];
    return lessonsOf(lang).find((l) => l.id === state.lessonId) || D.FREE_TALK[lang];
  }
  function normalizeMissionList(lesson) {
    if (!lesson) return [];
    const raw = Array.isArray(lesson.missions) ? lesson.missions : [];
    return raw.map((m) => (typeof m === 'string' ? { text: m, key: '' } : m)).filter((m) => m && m.text).slice(0, 3);
  }
  function lessonSteps(lesson) {
    if (lesson && lesson.steps) return lesson.steps;
    const phrases = (lesson && lesson.phrases) || [];
    const entry = (p) => ({ text: p, ko: '' });
    return {
      learn: phrases.slice(0, 2).map(entry),
      practice: phrases.slice(2, 4).map(entry),
      apply: phrases.slice(4, 6).map(entry),
    };
  }

  function nextLessonFor(profile, lang) {
    const key = `${profile.id}:${lang}`;
    const saved = store.settings.lessonByProfile[key];
    if (saved === 'free') return D.FREE_TALK[lang];
    const list = lessonsOf(lang).filter((l) => l.stage === profile.stage);
    if (saved) {
      const hit = list.find((l) => l.id === saved);
      if (hit) return hit;
    }
    const fresh = list.find((l) => !progressFor(profile.id, lang, l.id));
    if (fresh) return fresh;
    if (list.length) {
      const sorted = list.slice().sort((a, b) => {
        const pa = progressFor(profile.id, lang, a.id) || { lastAt: '' };
        const pb = progressFor(profile.id, lang, b.id) || { lastAt: '' };
        return String(pa.lastAt).localeCompare(String(pb.lastAt));
      });
      return sorted[0];
    }
    return D.FREE_TALK[lang];
  }

  function progressFor(profileId, lang, lessonId) {
    const p = store.progress[profileId] || {};
    return p[`${lang}:${lessonId}`] || null;
  }
  function totalStars(profileId, lang) {
    const p = store.progress[profileId] || {};
    let total = 0;
    Object.keys(p).forEach((k) => {
      if (k.indexOf(lang + ':') === 0) total += Number(p[k] && p[k].stars) || 0;
    });
    return total;
  }
  function recordProgress(stars) {
    store.progress[state.profileId] = store.progress[state.profileId] || {};
    const key = `${state.language}:${state.lessonId}`;
    const prev = store.progress[state.profileId][key] || { stars: 0, turns: 0 };
    store.progress[state.profileId][key] = {
      stars: Math.max(prev.stars || 0, stars),
      turns: (prev.turns || 0) + state.turns,
      lastAt: new Date().toISOString(),
    };
    saveStore(store);
  }

  /* ---------------------------------------------------------- 도우미 */
  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function fillName(text, name) {
    return String(text || '').replace(/\{name\}/g, name || '');
  }
  // 한국어 이름은 영어 수업에서 로마자로, 중국어 수업에서는 한자로 (역방향도 지원)
  const NAME_MAPS = {
    en: { '지윤': 'Jiyoon', '채영': 'Chaeyoung', '태영': 'Taeyoung', '智允': 'Jiyoon', '彩英': 'Chaeyoung', '泰英': 'Taeyoung' },
    zh: {
      '지윤': '智允', '채영': '彩英', '태영': '泰英',
      'Jiyoon': '智允', 'Chaeyoung': '彩英', 'Taeyoung': '泰英',
      'jiyoon': '智允', 'chaeyoung': '彩英', 'taeyoung': '泰英',
    },
  };
  function nameForLang(name, lang) {
    const map = NAME_MAPS[lang === 'zh' ? 'zh' : 'en'];
    return map[name] || name;
  }
  function normalizeCorrectedName(raw, lang) {
    const s = String(raw == null ? '' : raw).trim().replace(/^["'“”‘’]+|["'“”‘’.,!?。！？]+$/g, '');
    if (!s || /^(none|null|student|학생|선생님|teacher)$/i.test(s)) return '';
    return nameForLang(s, lang);
  }
  /** 이번 수업 세션에서 부를 이름 (이름 정정이 있으면 그 이름 우선) */
  function studentDisplayName() {
    return state.sessionStudentName || currentProfile().name;
  }
  function studentNameForClass() {
    return nameForLang(studentDisplayName(), state.language);
  }
  let toastTimer = null;
  function toast(text, ms) {
    const el = $('toast');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, ms || 2600);
  }
  function note(text) {
    const el = $('ctlNote');
    if (!el) return;
    if (!text) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.hidden = false;
  }
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  function formatDate(iso) {
    const d = iso ? new Date(iso) : new Date();
    if (Number.isNaN(d.getTime())) return '';
    try {
      return d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return d.toISOString().slice(0, 16).replace('T', ' ');
    }
  }
  function gradeOf(score) {
    const n = Number(score) || 0;
    if (n >= 92) return { grade: 'A+', emoji: '🏆' };
    if (n >= 86) return { grade: 'A', emoji: '🎉' };
    if (n >= 80) return { grade: 'B+', emoji: '😊' };
    if (n >= 72) return { grade: 'B', emoji: '👍' };
    if (n >= 62) return { grade: 'C+', emoji: '🌱' };
    if (n >= 52) return { grade: 'C', emoji: '💪' };
    return { grade: 'D', emoji: '🌤' };
  }

  /* ---------------------------------------------------------- 홈 렌더 */
  function renderLobby() {
    document.querySelectorAll('.lang-pill').forEach((el) => {
      const on = el.dataset.lang === state.language;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-checked', String(on));
    });
    const sub = $('lobbySub');
    if (sub) {
      sub.textContent = state.language === 'zh'
        ? '자기 이름을 누르면 자기 선생님이 나와요 · 채영·태영 기초 / 지윤 HSK 4~5급 · 20분 화상중국어'
        : '자기 이름을 누르면 자기 선생님이 나와요 · 채영·태영 A1 / 지윤 A2 · 20분 화상영어';
    }
    const grid = $('profileGrid');
    if (grid) {
      grid.innerHTML = '';
      profiles().forEach((p) => grid.appendChild(buildProfileCard(p)));
    }
    const past = $('pastReportsBtn');
    if (past) {
      const count = store.reports.length;
      past.hidden = count === 0;
      const c = $('pastReportsCount');
      if (c) c.textContent = count ? `${count}개` : '';
    }
  }

  function buildProfileCard(p) {
    const lang = state.language;
    const t = teacherFor(p, lang);
    const lesson = nextLessonFor(p, lang);
    const stars = totalStars(p.id, lang);
    const initial = (p.name || '?').trim().charAt(0);

    const card = document.createElement('article');
    card.className = 'profile-card';
    card.dataset.profile = p.id;

    const photo = document.createElement('div');
    photo.className = 'profile-photo';
    photo.innerHTML = `
      <img src="${escapeHtml(t.photo)}" alt="${escapeHtml(t.name)} 선생님" loading="lazy" />
      <span class="p-badge">${escapeHtml(badgeFor(p, lang))}</span>
      <span class="p-stars" aria-label="모은 별 ${stars}개"><span class="star">★</span> ${stars}</span>
      <span class="p-teacher">${escapeHtml(t.name)}</span>`;

    const body = document.createElement('div');
    body.className = 'profile-body';
    body.innerHTML = `
      <div class="profile-name-row">
        <span class="p-avatar" style="background:${escapeHtml(p.color || '#3fb8a0')}">${escapeHtml(initial)}</span>
        <span class="profile-name">${escapeHtml(p.name)}</span>
      </div>
      <button class="p-next" type="button" aria-label="${escapeHtml(p.name)} 수업 고르기">
        <small>다음 수업</small>
        <span class="p-next-title">${escapeHtml(lessonTitle(lang, lesson))}</span>
        <span class="p-edit">바꾸기</span>
      </button>
      <button class="p-start" type="button">▶ 수업 시작</button>`;

    body.querySelector('.p-next').addEventListener('click', (ev) => {
      ev.stopPropagation();
      openLessonSheet(p.id);
    });
    body.querySelector('.p-start').addEventListener('click', () => beginClassFor(p.id));

    card.appendChild(photo);
    card.appendChild(body);
    return card;
  }

  function setLanguage(lang) {
    state.language = lang === 'zh' ? 'zh' : 'en';
    saveSettings();
    renderLobby();
  }

  /* ---------------------------------------------------------- 수업 고르기 시트 */
  function openLessonSheet(profileId) {
    state.sheetProfileId = profileId;
    renderSheet();
    $('lessonSheet').hidden = false;
  }
  function closeLessonSheet() {
    $('lessonSheet').hidden = true;
  }
  function renderSheet() {
    const p = profileById(state.sheetProfileId || state.profileId);
    const lang = state.language;
    $('sheetTitle').textContent = `${p.name} · 수업 고르기`;

    const lvRow = $('sheetLevelRow');
    lvRow.innerHTML = '';
    const curLevel = profileLevel(p);
    D.LEVELS.forEach((lv) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'level-btn' + (lv.id === curLevel ? ' is-active' : '');
      b.innerHTML = `<strong>${lv.id}단계</strong><span>${escapeHtml(lv.exam)}</span>`;
      b.addEventListener('click', () => {
        store.settings.levelByProfile[p.id] = lv.id;
        saveStore(store);
        renderSheet();
        renderLobby();
      });
      lvRow.appendChild(b);
    });

    const wrap = $('sheetLessonList');
    wrap.innerHTML = '';
    const list = lessonsOf(lang).filter((l) => l.stage === p.stage);
    const current = nextLessonFor(p, lang);
    const items = [D.FREE_TALK[lang]].concat(list);
    items.forEach((l) => {
      const pr = progressFor(p.id, lang, l.id);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sheet-lesson' + (current && current.id === l.id ? ' is-active' : '');
      const title = lessonNumber(lang, l) ? lessonTitle(lang, l) : l.title;
      b.innerHTML = `<strong>${escapeHtml(title)}</strong><span>${escapeHtml(l.subtitle || '')}</span>` +
        (pr && pr.stars ? `<span class="sl-stars">${'⭐'.repeat(pr.stars)}</span>` : '');
      b.addEventListener('click', () => {
        store.settings.lessonByProfile[`${p.id}:${lang}`] = l.id;
        saveStore(store);
        closeLessonSheet();
        renderLobby();
      });
      wrap.appendChild(b);
    });

    const removeBtn = $('sheetRemoveProfile');
    removeBtn.hidden = !p.custom;
    removeBtn.onclick = () => {
      if (!window.confirm(`'${p.name}' 프로필을 삭제할까요?`)) return;
      store.settings.customProfiles = (store.settings.customProfiles || []).filter((c) => c.id !== p.id);
      if (state.profileId === p.id) state.profileId = profiles()[0].id;
      saveStore(store);
      closeLessonSheet();
      renderLobby();
    };
  }

  /* ---------------------------------------------------------- 프로필 추가 */
  let addStage = 'adult';
  function renderAddType() {
    $('addTypeAdult').classList.toggle('is-active', addStage === 'adult');
    $('addTypeKids').classList.toggle('is-active', addStage === 'kids');
  }
  function openAddProfile() {
    addStage = 'adult';
    $('newProfileName').value = '';
    $('addProfileError').hidden = true;
    renderAddType();
    $('addProfileModal').hidden = false;
    setTimeout(() => $('newProfileName').focus(), 120);
  }
  function closeAddProfile() {
    $('addProfileModal').hidden = true;
  }
  function submitAddProfile() {
    const name = $('newProfileName').value.trim().slice(0, 10);
    const err = $('addProfileError');
    if (!name) {
      err.textContent = '이름을 입력해 주세요.';
      err.hidden = false;
      return;
    }
    if (profiles().some((p) => p.name === name)) {
      err.textContent = '이미 있는 이름이에요.';
      err.hidden = false;
      return;
    }
    const palette = ['#7c6cf0', '#e46a8a', '#2f9e8f', '#e08a3c', '#4a86e8'];
    const p = {
      id: name,
      name,
      emoji: '🙂',
      custom: true,
      level: addStage === 'kids' ? 2 : 3,
      stage: addStage,
      color: palette[(store.settings.customProfiles || []).length % palette.length],
      teacher: { en: addStage === 'kids' ? 'emma' : 'mia', zh: 'xiaomei' },
    };
    store.settings.customProfiles = (store.settings.customProfiles || []).concat([p]);
    saveStore(store);
    closeAddProfile();
    renderLobby();
  }

  /* ---------------------------------------------------------- 오디오 잠금 해제 · TTS */
  function primeAudioContext() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      if (!state.audioCtx) state.audioCtx = new AC();
      if (state.audioCtx.state === 'suspended') state.audioCtx.resume().catch(() => {});
    } catch (e) {
      /* 무시 */
    }
  }

  function primeAudio() {
    primeAudioContext();
    const audio = $('ttsAudio');
    if (!audio || state.audioUnlocked) return;
    try {
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      audio.src = SILENT_WAV;
      const p = audio.play();
      if (p && p.catch) p.catch(() => {});
      state.audioUnlocked = true;
      setTimeout(() => {
        if (audio.src === SILENT_WAV && !state.speaking) {
          try { audio.pause(); } catch (e) { /* 무시 */ }
        }
      }, 250);
    } catch (e) {
      /* 잠금 해제 실패는 재생 시 다시 시도합니다 */
    }
  }

  function showSoundTip() {
    const el = $('soundTip');
    if (!el) return;
    el.classList.add('is-alert');
    setTimeout(() => el.classList.remove('is-alert'), 8000);
  }

  function refreshVoices() {
    if (!synth) return;
    try {
      state.voices = synth.getVoices() || [];
    } catch (e) {
      state.voices = [];
    }
  }
  if (synth) {
    refreshVoices();
    synth.onvoiceschanged = refreshVoices;
  }

  function pickVoice(lang) {
    if (!state.voices.length) refreshVoices();
    const pool = state.voices.filter((v) => (v.lang || '').toLowerCase().replace('_', '-').startsWith(lang.toLowerCase()));
    if (!pool.length) return null;
    const preferred = lang === 'zh-CN'
      ? [/tingting/i, /ting-ting/i, /meijia/i, /mei-jia/i, /xiaoxiao/i, /xiaobei/i, /google.*(普通话|中文)/i, /lili/i, /huihui/i, /yaoyao/i]
      : [/samantha/i, /ava/i, /allison/i, /google us english/i, /aria/i, /jenny/i, /karen/i, /serena/i, /en-us/i];
    for (const re of preferred) {
      const hit = pool.find((v) => re.test(v.name || '') || re.test(v.voiceURI || ''));
      if (hit) return hit;
    }
    return pool.find((v) => v.localService) || pool[0];
  }

  function splitSentences(text) {
    const parts = String(text || '').match(/[^.!?。！？]+[.!?。！？]*/g) || [];
    return parts.map((s) => s.trim()).filter(Boolean);
  }

  /* ---------------------------------------------------------- 선생님 상태 · 파형 */
  function updateTeacherState() {
    const stage = $('teacherStage');
    const badge = $('teacherStateBadge');
    const badgeText = $('teacherStateText');
    let mode = 'idle';
    let label = '대기 중';
    if (state.speaking) {
      mode = 'speaking';
      label = '말하는 중';
    } else if (state.busy || state.sttBusy || state.captionBusy) {
      mode = 'thinking';
      label = '생각 중...';
    } else if (state.listening || state.recording) {
      mode = 'listening';
      label = '듣고 있어요';
    }
    if (stage) {
      stage.classList.toggle('is-talking', mode === 'speaking');
      stage.classList.toggle('is-listening', mode === 'listening');
      stage.classList.toggle('is-thinking', mode === 'thinking');
    }
    if (badge) badge.dataset.state = mode;
    if (badgeText) badgeText.textContent = label;
  }

  function setTalking(on) {
    state.speaking = Boolean(on);
    updateTeacherState();
  }

  function startWaveLoop() {
    if (state.waveRaf) return;
    const bars = Array.prototype.slice.call(document.querySelectorAll('#waveBars i'));
    if (!bars.length) return;
    const tick = () => {
      state.waveRaf = 0;
      const active = state.inClass && (state.speaking || state.listening || state.recording || state.busy || state.sttBusy);
      const t = performance.now() / 1000;
      bars.forEach((bar, i) => {
        let h = 4;
        if (state.recording) {
          const lvl = Math.max(0.08, Math.min(1, state.micLevel || 0));
          h = 4 + lvl * 22 * (0.55 + 0.45 * Math.abs(Math.sin(t * 9 + i * 0.9)));
        } else if (state.listening) {
          h = 5 + Math.abs(Math.sin(t * 5 + i * 0.8)) * 8;
        } else if (state.speaking) {
          const env = 0.5 + 0.5 * Math.sin(t * 3.1 + i * 0.35);
          h = 5 + Math.abs(Math.sin(t * (7 + i * 0.45) + i * 1.3)) * 18 * env + 3;
        } else if (state.busy || state.sttBusy) {
          h = 4 + Math.abs(Math.sin(t * 4 + i)) * 5;
        }
        bar.style.height = `${Math.max(3, Math.min(26, h)).toFixed(1)}px`;
      });
      if (state.inClass && active) {
        state.waveRaf = requestAnimationFrame(tick);
      } else if (state.inClass && !active) {
        // 다음에 활성 상태가 되면 다시 시작할 수 있도록 짧게 쉬고 확인
        state.waveRaf = setTimeout(() => {
          state.waveRaf = 0;
          if (state.inClass && (state.speaking || state.listening || state.recording || state.busy || state.sttBusy)) startWaveLoop();
        }, 300);
      }
    };
    state.waveRaf = requestAnimationFrame(tick);
  }
  function stopWaveLoop() {
    if (state.waveRaf) {
      if (typeof state.waveRaf === 'number' && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(state.waveRaf);
      clearTimeout(state.waveRaf);
    }
    state.waveRaf = 0;
    document.querySelectorAll('#waveBars i').forEach((bar) => { bar.style.height = '4px'; });
  }

  function stopSpeaking() {
    state.speakToken += 1;
    state.speaking = false;
    const audio = $('ttsAudio');
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch (e) {
        /* 무시 */
      }
    }
    if (synth) {
      try {
        synth.cancel();
      } catch (e) {
        /* 무시 */
      }
    }
    updateTeacherState();
  }

  /** 오디오(MP3) 재생이 실패했을 때만 쓰는 speechSynthesis 폴백 */
  function speakFallback(text, opts, token) {
    const o = opts || {};
    const finish = () => {
      if (token !== state.speakToken) return;
      state.speaking = false;
      updateTeacherState();
      if (o.onEnd) o.onEnd();
    };
    if (!synth) {
      state.speaking = true;
      updateTeacherState();
      setTimeout(finish, Math.min(7000, 900 + String(text).length * 55));
      return;
    }
    const lang = teacher().lang;
    const rate = o.slow ? 0.72 : 0.92;
    const sentences = splitSentences(text);
    if (!sentences.length) {
      finish();
      return;
    }
    const voice = pickVoice(lang);
    state.speaking = true;
    updateTeacherState();
    let index = 0;
    const speakNext = () => {
      if (token !== state.speakToken) return;
      if (index >= sentences.length) {
        finish();
        return;
      }
      const sentence = sentences[index++];
      const utter = new SpeechSynthesisUtterance(sentence);
      utter.lang = lang;
      utter.rate = rate;
      utter.pitch = 1.08;
      utter.volume = 1;
      if (voice) utter.voice = voice;
      let advanced = false;
      const advance = () => {
        if (advanced) return;
        advanced = true;
        setTimeout(() => {
          if (token !== state.speakToken) return;
          speakNext();
        }, 180);
      };
      utter.onend = advance;
      utter.onerror = advance;
      try {
        synth.speak(utter);
      } catch (e) {
        advance();
      }
    };
    setTimeout(speakNext, 60);
  }

  /**
   * 선생님 말을 단일 <audio> 요소로 /api/tts MP3에서 재생합니다.
   * @param {string} text
   * @param {{slow?:boolean, onEnd?:Function}} opts
   */
  function playTeacher(text, opts) {
    const o = opts || {};
    const clean = String(text || '').trim();
    stopSpeaking();
    const token = state.speakToken;
    state.speaking = true;
    updateTeacherState();

    if (!clean) {
      state.speaking = false;
      updateTeacherState();
      if (o.onEnd) o.onEnd();
      return;
    }

    const audio = $('ttsAudio');
    if (!audio) {
      speakFallback(clean, o, token);
      return;
    }

    const t = teacher();
    const url = `/api/tts?lang=${encodeURIComponent(state.language)}`
      + `&voice=${encodeURIComponent(t.id)}`
      + `&text=${encodeURIComponent(clean)}`
      + (o.slow ? '&slow=1' : '');

    let finished = false;
    let started = false;
    let watchdog = null;

    const detach = () => {
      clearTimeout(watchdog);
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
    };
    const finish = () => {
      if (finished || token !== state.speakToken) return;
      finished = true;
      detach();
      state.speaking = false;
      updateTeacherState();
      if (o.onEnd) o.onEnd();
    };
    const fallback = () => {
      if (finished || token !== state.speakToken) return;
      finished = true;
      detach();
      try { audio.pause(); } catch (e) { /* 무시 */ }
      showSoundTip();
      speakFallback(clean, o, token);
    };

    audio.onplaying = () => { started = true; };
    audio.onended = finish;
    audio.onerror = fallback;
    try {
      audio.pause();
      audio.src = url;
      audio.playbackRate = 1;
      const p = audio.play();
      if (p && p.catch) p.catch(() => fallback());
    } catch (e) {
      fallback();
      return;
    }
    watchdog = setTimeout(() => {
      if (finished || token !== state.speakToken) return;
      if (!started || audio.paused) fallback();
    }, 12000);
  }

  /** 교정 문장·교재 표현·플래시카드용 짧은 듣기 (수업 흐름/자동 대화에 영향 없음) */
  function playSample(text, opts) {
    const clean = String(text || '').trim();
    if (!clean) return;
    primeAudio();
    const o = opts || {};
    const lang = o.language || (state.inClass ? state.language : (state.reportCtx && state.reportCtx.language) || state.language);
    const voiceId = o.voice || (state.inClass ? teacher().id : (state.reportCtx && state.reportCtx.voice) || teacher().id);
    try {
      if (state.sampleAudio) {
        state.sampleAudio.pause();
        state.sampleAudio.src = '';
      }
    } catch (e) { /* 무시 */ }
    if (state.inClass && state.speaking) stopSpeaking();
    const token = ++state.sampleToken;
    const url = `/api/tts?lang=${encodeURIComponent(lang)}&voice=${encodeURIComponent(voiceId)}&text=${encodeURIComponent(clean)}`;
    try {
      const a = new Audio(url);
      a.playsInline = true;
      state.sampleAudio = a;
      a.onerror = () => {
        if (token !== state.sampleToken) return;
        speakSampleFallback(clean, lang);
      };
      const p = a.play();
      if (p && p.catch) p.catch(() => {
        if (token !== state.sampleToken) return;
        speakSampleFallback(clean, lang);
      });
    } catch (e) {
      speakSampleFallback(clean, lang);
    }
  }
  function speakSampleFallback(text, lang) {
    if (!synth) return;
    try {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang === 'zh' ? 'zh-CN' : 'en-US';
      utter.rate = 0.95;
      synth.cancel();
      synth.speak(utter);
    } catch (e) { /* 무시 */ }
  }

  /* ---------------------------------------------------------- 음성인식 (STT) */
  function pickRecorderMime() {
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    const cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/ogg;codecs=opus'];
    for (const m of cands) {
      try {
        if (MediaRecorder.isTypeSupported(m)) return m;
      } catch (e) { /* 무시 */ }
    }
    return '';
  }

  async function ensureMicStream() {
    if (state.micStream && state.micStream.active) return state.micStream;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('no_media_devices');
    state.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    return state.micStream;
  }

  function releaseMic() {
    cleanupVad();
    if (state.micStream) {
      try { state.micStream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
    }
    state.micStream = null;
    state.analyser = null;
    state.vadData = null;
    if (state.audioCtx) {
      try { state.audioCtx.close(); } catch (e) { /* 무시 */ }
    }
    state.audioCtx = null;
    state.micLevel = 0;
  }

  function cleanupVad() {
    if (state.vadTimer) {
      clearInterval(state.vadTimer);
      state.vadTimer = null;
    }
    state.vadSpoke = false;
    state.vadSilenceStart = 0;
  }

  function startVadAnalysis() {
    try {
      primeAudioContext();
      if (state.audioCtx && state.micStream && !state.analyser) {
        const src = state.audioCtx.createMediaStreamSource(state.micStream);
        state.analyser = state.audioCtx.createAnalyser();
        state.analyser.fftSize = 1024;
        state.analyser.smoothingTimeConstant = 0.55;
        src.connect(state.analyser);
        state.vadData = new Uint8Array(state.analyser.fftSize);
      }
    } catch (e) {
      state.analyser = null;
    }
    cleanupVad();
    const startedAt = performance.now();
    state.vadTimer = setInterval(() => {
      if (!state.recording) {
        cleanupVad();
        return;
      }
      let level = 0;
      if (state.analyser && state.vadData) {
        try {
          state.analyser.getByteTimeDomainData(state.vadData);
          let sum = 0;
          for (let i = 0; i < state.vadData.length; i += 1) {
            const v = (state.vadData[i] - 128) / 128;
            sum += v * v;
          }
          level = Math.sqrt(sum / state.vadData.length);
        } catch (e) {
          level = 0;
        }
      }
      state.micLevel = Math.min(1, level * 4.5);
      const now = performance.now();
      if (level > VAD_SPEECH_RMS) {
        state.vadSpoke = true;
        state.vadSilenceStart = 0;
      } else if (state.vadSpoke) {
        if (!state.vadSilenceStart) state.vadSilenceStart = now;
        if (now - state.vadSilenceStart >= VAD_SILENCE_MS) {
          stopRecordingAndSend('vad');
          return;
        }
      } else if (now - startedAt > VAD_NO_SPEECH_MS) {
        cancelRecording();
        state.listening = false;
        renderMic();
        updateCaption();
        updateTeacherState();
        note('잘 안 들렸어요. 🎙️ 대답을 누르거나 ⌨️ 직접 입력으로 말해 보세요.');
        return;
      }
      if (now - startedAt > VAD_MAX_MS) {
        stopRecordingAndSend('max');
      }
    }, 80);
  }

  async function startHandsFreeListen() {
    if (!state.inClass || state.muted || state.busy || state.sttBusy || state.sttSending) return;
    if (state.speaking || state.recording || state.listening) return;
    const token = state.classToken;
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      startBrowserListening(Boolean(state.handsFree));
      return;
    }
    try {
      await ensureMicStream();
      if (token !== state.classToken || !state.inClass || state.muted || state.busy) return;
      if (state.recording || state.listening) return;
      const mime = pickRecorderMime();
      const rec = mime ? new MediaRecorder(state.micStream, { mimeType: mime }) : new MediaRecorder(state.micStream);
      state.recorder = rec;
      state.recChunks = [];
      state.recorderSend = false;
      state.sttMime = mime || rec.mimeType || 'audio/webm';
      state.finalText = '';
      state.interimText = '';
      state.captionBusy = false;
      updateCaption();
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) state.recChunks.push(ev.data);
      };
      rec.onerror = () => {
        cleanupVad();
        state.recording = false;
        state.listening = false;
        state.recorderSend = false;
        renderMic();
        updateCaption();
        updateTeacherState();
        note('녹음에 문제가 있어 브라우저 음성인식으로 들을게요.');
        startBrowserListening(Boolean(state.handsFree));
      };
      rec.onstop = () => {
        finalizeRecording();
      };
      rec.start(250);
      state.recording = true;
      state.listening = true;
      state.vadSpoke = false;
      state.vadSilenceStart = 0;
      renderMic();
      updateCaption();
      updateTeacherState();
      note('');
      startVadAnalysis();
    } catch (err) {
      cleanupVad();
      state.recording = false;
      state.listening = false;
      renderMic();
      updateTeacherState();
      note('마이크를 켤 수 없어요. 권한을 허용했는지 확인하거나 ⌨️ 직접 입력을 이용해 주세요.');
      if (SR) startBrowserListening(Boolean(state.handsFree));
    }
  }

  function stopRecordingAndSend() {
    if (!state.recording || !state.recorder) return;
    state.recorderSend = true;
    cleanupVad();
    state.recording = false;
    state.micLevel = 0;
    try {
      if (state.recorder.state !== 'inactive') state.recorder.stop();
      else finalizeRecording();
    } catch (e) {
      finalizeRecording();
    }
    renderMic();
    updateCaption();
    updateTeacherState();
  }

  function cancelRecording() {
    state.recorderSend = false;
    cleanupVad();
    state.recording = false;
    state.listening = false;
    state.micLevel = 0;
    state.recChunks = [];
    const rec = state.recorder;
    state.recorder = null;
    if (rec) {
      try {
        if (rec.state !== 'inactive') rec.stop();
      } catch (e) { /* 무시 */ }
    }
    renderMic();
    updateCaption();
    updateTeacherState();
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('read_failed'));
      reader.readAsDataURL(blob);
    });
  }

  async function finalizeRecording() {
    cleanupVad();
    state.recording = false;
    state.listening = false;
    state.micLevel = 0;
    const shouldSend = state.recorderSend;
    const chunks = state.recChunks;
    const mime = state.sttMime || 'audio/webm';
    state.recChunks = [];
    state.recorder = null;
    state.recorderSend = false;
    renderMic();
    updateTeacherState();
    if (!shouldSend) {
      updateCaption();
      return;
    }
    const blob = new Blob(chunks, { type: mime });
    if (blob.size < 600) {
      updateCaption();
      note('잘 안 들렸어요. 다시 한 번 말해 주세요.');
      return;
    }
    await sendAudioToStt(blob);
  }

  async function sendAudioToStt(blob) {
    if (state.sttSending) return;
    state.sttSending = true;
    state.sttBusy = true;
    state.captionBusy = true;
    updateCaption();
    updateTeacherState();
    try {
      const dataUrl = await blobToDataUrl(blob);
      const res = await fetch('/api/stt', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({
          audioBase64: dataUrl,
          mimeType: blob.type || state.sttMime || 'audio/webm',
          language: state.language,
          studentName: studentDisplayName(),
          teacherName: teacher().aiName || teacher().name,
        }),
      });
      if (res.status === 401) {
        openPin(() => { state.sttSending = false; state.sttBusy = false; state.captionBusy = false; });
        return;
      }
      const data = await res.json().catch(() => ({}));
      state.sttSending = false;
      state.sttBusy = false;
      state.captionBusy = false;
      if (res.ok && data && data.ok && data.text) {
        state.finalText = String(data.text).trim();
        state.interimText = '';
        updateCaption();
        updateTeacherState();
        await sleep(120);
        sendMessage(state.finalText);
        return;
      }
      if (res.ok && data && data.ok && !data.text) {
        updateCaption();
        updateTeacherState();
        note('잘 안 들렸어요. 다시 한 번 말씀해 주세요.');
        if (state.handsFree && state.inClass && !state.muted) {
          setTimeout(() => { startHandsFreeListen(); }, 550);
        }
        return;
      }
      // Groq Whisper 없음/실패 → 브라우저 음성인식으로 자동 폴백
      updateCaption();
      updateTeacherState();
      note('브라우저 음성인식으로 듣고 있어요. 다 말하면 ✓ 말했어요를 눌러 주세요.');
      if (SR) startBrowserListening(Boolean(state.handsFree));
      else {
        note('음성인식을 쓸 수 없어요. ⌨️ 직접 입력으로 이야기해 주세요.');
        $('textRow').hidden = false;
        $('kbBtn').classList.add('is-on');
      }
    } catch (err) {
      state.sttSending = false;
      state.sttBusy = false;
      state.captionBusy = false;
      updateCaption();
      updateTeacherState();
      note('음성 인식 서버에 연결하지 못했어요. 다시 말하거나 ⌨️ 직접 입력을 이용해 주세요.');
    }
  }

  function buildRecognition() {
    if (!SR) return null;
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = teacher().lang;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      state.listening = true;
      renderMic();
      updateTeacherState();
      note('');
    };

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = (result[0] && result[0].transcript) || '';
        if (result.isFinal) {
          state.finalText = (state.finalText ? state.finalText + ' ' : '') + transcript.trim();
        } else {
          interim += transcript;
        }
      }
      state.interimText = interim;
      updateCaption();
      if (state.srHandsFree && state.handsFree) {
        clearTimeout(state.srAutoTimer);
        state.srAutoTimer = setTimeout(() => {
          if (!state.listening || state.busy) return;
          const text = (state.finalText + ' ' + state.interimText).replace(/\s+/g, ' ').trim();
          stopBrowserRecognition();
          if (text) sendMessage(text);
        }, SR_AUTO_SEND_MS);
      }
    };

    rec.onerror = (event) => {
      const err = event && event.error;
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        state.wantListening = false;
        state.listening = false;
        renderMic();
        updateTeacherState();
        note('마이크 권한이 꺼져 있어요. 브라우저 주소창의 자물쇠 아이콘에서 마이크를 허용해 주세요. 대신 ⌨️ 직접 입력으로도 말할 수 있어요.');
      } else if (err === 'audio-capture') {
        note('마이크를 찾지 못했어요. 이어폰 마이크나 기기 마이크를 확인해 주세요.');
      } else if (err === 'network') {
        note('음성인식 서버에 연결이 잠시 끊겼어요. 다시 대답을 눌러 주세요.');
      }
      // 'no-speech', 'aborted' 는 무시하고 계속 듣습니다
    };

    rec.onend = () => {
      state.listening = state.recording;
      renderMic();
      updateTeacherState();
      if (state.wantListening && state.inClass) {
        setTimeout(() => {
          if (!state.wantListening || !state.inClass || state.recording) return;
          try {
            rec.start();
          } catch (e) {
            /* 이미 시작된 경우 무시 */
          }
        }, 250);
      }
    };

    return rec;
  }

  function renderMic() {
    const btn = $('micBtn');
    const label = $('micLabel');
    if (!btn) return;
    btn.classList.toggle('is-listening', Boolean(state.listening || state.recording));
    btn.setAttribute('aria-pressed', String(Boolean(state.listening || state.recording)));
    btn.disabled = state.muted;
    if (label) label.textContent = (state.listening || state.recording) ? '듣는 중…' : '대답...';
    updateSendBtn();
  }

  function updateSendBtn() {
    const btn = $('sendBtn');
    if (!btn) return;
    const hasText = Boolean((state.finalText + ' ' + state.interimText).trim());
    btn.disabled = !(hasText || state.recording) || state.busy || state.sttBusy || state.sttSending;
  }

  function updateMuteUi() {
    const b = $('muteBtn');
    if (b) {
      b.textContent = state.muted ? '🔇' : '🎙️';
      b.classList.toggle('is-off', state.muted);
      b.setAttribute('aria-pressed', String(state.muted));
      b.setAttribute('aria-label', state.muted ? '마이크 켜기' : '마이크 음소거');
    }
    renderMic();
  }

  function updateHandsFreeUi() {
    const b = $('handsFreeBtn');
    if (!b) return;
    b.classList.toggle('is-on', Boolean(state.handsFree));
    b.setAttribute('aria-pressed', String(Boolean(state.handsFree)));
    b.textContent = `🔁 자동 대화 ${state.handsFree ? 'ON' : 'OFF'}`;
  }

  function startBrowserListening(handsFree) {
    if (!state.inClass || state.muted) return;
    if (!SR) {
      note('이 브라우저는 음성인식을 지원하지 않아요. ⌨️ 직접 입력으로 이야기해 주세요. (아이폰은 Safari, 안드로이드는 Chrome 권장)');
      $('textRow').hidden = false;
      $('kbBtn').classList.add('is-on');
      $('textInput').focus();
      return;
    }
    stopSpeaking();
    if (!state.recognition) state.recognition = buildRecognition();
    if (!state.recognition) return;
    state.recognition.lang = teacher().lang;
    state.wantListening = true;
    state.srHandsFree = Boolean(handsFree);
    state.finalText = '';
    state.interimText = '';
    updateCaption();
    try {
      state.recognition.start();
    } catch (e) {
      // 이미 실행 중이면 무시
    }
    state.listening = true;
    renderMic();
    updateTeacherState();
  }

  function stopBrowserRecognition() {
    state.wantListening = false;
    state.srHandsFree = false;
    if (state.srAutoTimer) {
      clearTimeout(state.srAutoTimer);
      state.srAutoTimer = null;
    }
    if (state.recognition) {
      try {
        state.recognition.stop();
      } catch (e) {
        /* 무시 */
      }
    }
    state.listening = state.recording;
    renderMic();
    updateTeacherState();
  }

  function stopListening(keepText) {
    state.wantListening = false;
    state.srHandsFree = false;
    if (state.srAutoTimer) {
      clearTimeout(state.srAutoTimer);
      state.srAutoTimer = null;
    }
    if (state.recording) cancelRecording();
    if (state.recognition) {
      try {
        state.recognition.stop();
      } catch (e) {
        /* 무시 */
      }
    }
    state.listening = false;
    state.micLevel = 0;
    renderMic();
    updateTeacherState();
    if (!keepText) {
      state.interimText = '';
      updateCaption();
    }
  }

  function updateCaption() {
    const box = $('liveCaption');
    const textEl = $('captionText');
    const labelEl = $('captionLabel');
    if (!box || !textEl) return;
    const finalText = state.finalText.trim();
    const interim = state.interimText.trim();
    const hasText = Boolean(finalText || interim);
    if (state.captionBusy) {
      box.hidden = false;
      if (labelEl) labelEl.textContent = '🎧 듣는 중';
      textEl.innerHTML = '<span class="ghost-text">말씀하신 내용을 정확하게 받아 적는 중이에요…</span>';
      updateSendBtn();
      return;
    }
    if (!state.listening && !state.recording && !hasText) {
      box.hidden = true;
    } else {
      box.hidden = false;
      if (labelEl) labelEl.textContent = state.recording ? '🎙 말하는 중' : '🎙 인식 중';
      const pieces = [];
      if (finalText) pieces.push(escapeHtml(finalText));
      if (interim) pieces.push(`<span class="ghost-text">${escapeHtml(interim)}</span>`);
      textEl.innerHTML = pieces.length ? pieces.join(' ') : '<span class="ghost-text">이제 편하게 말해 보세요…</span>';
    }
    updateSendBtn();
  }

  /* ---------------------------------------------------------- 대화 기록 · 공유 카드 */
  function scrollHistory() {
    const el = $('bubbles');
    if (el) el.scrollTop = el.scrollHeight;
  }

  function addHistoryBubble(role, text, opts) {
    const o = opts || {};
    const el = document.createElement('div');
    el.className = `hist ${role}`;
    let html = '';
    if (o.tag) html += `<span class="hist-tag">${escapeHtml(o.tag)}</span>`;
    html += escapeHtml(text);
    if (o.ko) html += `<span class="bubble-ko">${escapeHtml(o.ko)}</span>`;
    el.innerHTML = html;
    $('bubbles').appendChild(el);
    scrollHistory();
    return el;
  }

  function addCard(kind, label, text, tip) {
    const el = document.createElement('div');
    el.className = `hist ${kind}`;
    el.innerHTML = `<span class="pc-label">${escapeHtml(label)}</span><span class="fix-quote">${escapeHtml(text)}</span>` +
      (tip ? `<span class="pc-hint-tip">${escapeHtml(tip)}</span>` : '');
    $('bubbles').appendChild(el);
    scrollHistory();
    return el;
  }

  function addTyping() {
    const el = document.createElement('div');
    el.className = 'hist typing';
    el.innerHTML = '<i></i><i></i><i></i>';
    $('bubbles').appendChild(el);
    scrollHistory();
    return el;
  }

  function removeHintCard() {
    document.querySelectorAll('#bubbles .hist.hint').forEach((el) => el.remove());
  }

  function setShareText(text) {
    const el = $('shareText');
    if (!el) return;
    el.textContent = text;
    el.scrollTop = 0;
  }

  /* ---------------------------------------------------------- 우측 패널: 실시간 교정 · 오늘의 교재 */
  function setPanelTab(tab) {
    state.panelTab = tab === 'lesson' ? 'lesson' : 'live';
    const live = state.panelTab === 'live';
    const tabLive = $('tabLive');
    const tabLesson = $('tabLesson');
    if (tabLive) {
      tabLive.classList.toggle('is-active', live);
      tabLive.setAttribute('aria-selected', String(live));
    }
    if (tabLesson) {
      tabLesson.classList.toggle('is-active', !live);
      tabLesson.setAttribute('aria-selected', String(!live));
    }
    if ($('paneLive')) $('paneLive').hidden = !live;
    if ($('paneLesson')) $('paneLesson').hidden = live;
  }

  function openPanel(tab) {
    if (tab) setPanelTab(tab);
    state.panelOpen = true;
    const panel = $('studyPanel');
    if (panel) panel.classList.add('is-open');
    const bd = $('panelBackdrop');
    if (bd) bd.hidden = false;
  }
  function closePanel() {
    state.panelOpen = false;
    const panel = $('studyPanel');
    if (panel) panel.classList.remove('is-open');
    const bd = $('panelBackdrop');
    if (bd) bd.hidden = true;
  }

  function renderLiveNotes() {
    const wrap = $('liveList');
    const empty = $('liveEmpty');
    const count = $('liveCount');
    if (count) count.textContent = String(state.liveNotes.length);
    if (!wrap || !empty) return;
    wrap.innerHTML = '';
    if (!state.liveNotes.length) {
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    state.liveNotes.forEach((n) => {
      const card = document.createElement('div');
      card.className = 'live-note-card';
      card.innerHTML = `
        <div class="note-said"><span class="note-label">내가 한 말</span><span class="note-text">${escapeHtml(n.said)}</span></div>
        <div class="note-arrow" aria-hidden="true">↓</div>
        <div class="note-natural"><span class="note-label">원어민 표현</span><strong>${escapeHtml(n.natural)}</strong></div>
        ${n.reason ? `<p class="note-reason">${escapeHtml(n.reason)}</p>` : ''}
        <button class="note-listen" type="button">🔊 듣기</button>`;
      card.querySelector('.note-listen').addEventListener('click', () => playSample(n.natural));
      wrap.appendChild(card);
    });
    wrap.scrollTop = wrap.scrollHeight;
  }

  function renderLessonPanel() {
    const lesson = currentLessonObj();
    const lang = state.language;
    const titleEl = $('lessonPanelTitle');
    const subEl = $('lessonPanelSub');
    if (titleEl) titleEl.textContent = lessonTitle(lang, lesson);
    if (subEl) subEl.textContent = lesson.subtitle || '';

    const stepsWrap = $('lessonSteps');
    if (stepsWrap) {
      stepsWrap.innerHTML = '';
      const steps = lessonSteps(lesson);
      const defs = [
        { key: 'learn', label: 'Learn · 핵심 표현', emoji: '📘' },
        { key: 'practice', label: 'Practice · 문장 연습', emoji: '✏️' },
        { key: 'apply', label: 'Apply · 실전 말하기', emoji: '🎯' },
      ];
      defs.forEach((def) => {
        const items = Array.isArray(steps[def.key]) ? steps[def.key] : [];
        if (!items.length) return;
        const block = document.createElement('div');
        block.className = 'step-block';
        block.innerHTML = `<div class="step-title">${def.emoji} ${escapeHtml(def.label)}</div>`;
        items.forEach((it) => {
          const text = typeof it === 'string' ? it : it.text;
          const ko = typeof it === 'string' ? '' : it.ko;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'phrase-chip';
          btn.innerHTML = `<span class="phrase-text">${escapeHtml(text)}${ko ? `<small>${escapeHtml(ko)}</small>` : ''}</span><span class="phrase-listen" aria-hidden="true">🔊</span>`;
          btn.addEventListener('click', () => playSample(text));
          block.appendChild(btn);
        });
        stepsWrap.appendChild(block);
      });
    }

    const mWrap = $('missionList');
    const missions = normalizeMissionList(lesson);
    const mCount = $('missionCount');
    if (mCount) mCount.textContent = `${state.missionsDone.length}/${missions.length}`;
    if (mWrap) {
      mWrap.innerHTML = '';
      missions.forEach((m, i) => {
        const idx = i + 1;
        const done = state.missionsDone.includes(idx);
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'mission-item' + (done ? ' is-done' : '');
        item.innerHTML = `<span class="mission-check" aria-hidden="true">${done ? '✅' : '⬜'}</span>` +
          `<span class="mission-text">${escapeHtml(m.text)}${m.key ? `<small>“${escapeHtml(m.key)}”</small>` : ''}</span>`;
        item.addEventListener('click', () => {
          if (state.missionsDone.includes(idx)) {
            state.missionsDone = state.missionsDone.filter((n) => n !== idx);
            renderLessonPanel();
          } else {
            markMissionDone(idx);
          }
        });
        mWrap.appendChild(item);
      });
    }
  }

  function markMissionDone(idx) {
    if (!idx || state.missionsDone.includes(idx)) return;
    const missions = normalizeMissionList(currentLessonObj());
    if (idx < 1 || idx > missions.length) return;
    state.missionsDone.push(idx);
    renderLessonPanel();
    toast(`미션 ${idx} 완료! 🎉 “${missions[idx - 1].key || missions[idx - 1].text}” 잘 썼어요`, 2400);
  }

  function localMissionHit(text) {
    const lower = String(text || '').toLowerCase();
    if (!lower) return 0;
    const missions = normalizeMissionList(currentLessonObj());
    for (let i = 0; i < missions.length; i += 1) {
      const idx = i + 1;
      if (state.missionsDone.includes(idx)) continue;
      const key = String(missions[i].key || '').trim().toLowerCase();
      if (!key) continue;
      if (/[\u4e00-\u9fff]/.test(key)) {
        if (lower.includes(key)) return idx;
      } else {
        const re = new RegExp(`(^|[^a-z])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i');
        if (re.test(lower)) return idx;
      }
    }
    return 0;
  }

  /* ---------------------------------------------------------- 수업 시작/종료 */
  function beginClassFor(profileId) {
    primeAudio();
    state.profileId = profileId;
    saveSettings();
    if (state.pinRequired && !state.pin) {
      state.pendingStart = profileId;
      openPin(null);
      return;
    }
    startClass();
  }

  function onTeacherFinished() {
    if (!state.inClass) return;
    if (state.handsFree && !state.muted && !state.busy) {
      setTimeout(() => {
        if (!state.inClass || !state.handsFree || state.muted || state.busy) return;
        if (state.speaking || state.listening || state.recording) return;
        startHandsFreeListen();
      }, 380);
    }
  }

  function startClass() {
    const token = ++state.classToken;
    const profile = currentProfile();
    const lang = state.language;
    const t = teacherFor(profile, lang);
    const lesson = nextLessonFor(profile, lang);
    const level = profileLevel(profile);

    state.inClass = true;
    state.lessonId = lesson.id;
    state.turns = 0;
    state.fixes = 0;
    state.hints = 0;
    state.history = [];
    state.lastReply = null;
    state.lastTeacherText = '';
    state.shareCurrentText = '';
    state.hintUsedForTurn = false;
    state.busy = false;
    state.sttBusy = false;
    state.sttSending = false;
    state.captionBusy = false;
    state.remaining = SESSION_MINUTES * 60;
    state.timerPaused = false;
    state.warned = false;
    state.finalText = '';
    state.interimText = '';
    state.speaking = false;
    state.muted = false;
    state.listening = false;
    state.recording = false;
    state.wantListening = false;
    state.srHandsFree = false;
    state.recorder = null;
    state.recorderSend = false;
    state.recChunks = [];
    state.liveNotes = [];
    state.missionsDone = [];
    state.currentStudentEntry = null;
    state.report = null;
    state.sessionStudentName = '';
    state.startedAt = Date.now();
    state.lastTurnAt = 0;
    stopWaveLoop();
    stopSpeaking();
    cancelRecording();
    if (state.recognition) {
      try { state.recognition.abort ? state.recognition.abort() : state.recognition.stop(); } catch (e) { /* 무시 */ }
    }

    // 수업 화면 세팅
    $('lessonTitle').textContent = lessonTitle(lang, lesson);
    $('lessonMeta').textContent = `${levelLabelFor(profile, lang)} · ${lessonMinutes(lesson)}분 · ${studentDisplayName()}의 수업`;
    $('teacherPhoto').src = t.photo;
    $('teacherPhoto').alt = `${t.name} 선생님 화상 화면`;
    $('shareAvatar').src = t.photo;
    $('teacherNamePlate').textContent = t.name;
    $('shareTitle').textContent = `${t.name} is sharing`;
    $('shareTag').hidden = true;
    setShareText('');
    $('bubbles').innerHTML = '';
    setTalking(false);
    note('');
    updateMuteUi();
    updateCaption();
    updateHandsFreeUi();
    $('timerText').textContent = formatTime(state.remaining);
    $('progressFill').style.width = '0%';
    $('timerChip').classList.remove('is-paused', 'is-low');
    $('textRow').hidden = true;
    $('kbBtn').classList.remove('is-on');
    $('soundTip').classList.remove('is-alert');
    $('reportLoading').hidden = true;
    $('reportBody').hidden = true;
    closePanel();
    setPanelTab('live');
    renderLiveNotes();
    renderLessonPanel();
    stopCamera();

    $('lobby').hidden = true;
    $('summary').hidden = true;
    $('classroom').hidden = false;
    window.scrollTo(0, 0);

    startTimer();
    startWaveLoop();
    updateTeacherState();
    saveSettings();

    const greeting = fillName(t.greeting, studentNameForClass());
    const opening = fillName(lesson.opening, studentNameForClass());
    const spoken = `${greeting} ${opening}`;
    setShareText(spoken);
    state.shareCurrentText = spoken;
    state.lastTeacherText = spoken;
    state.history.push({ role: 'teacher', text: spoken });

    playTeacher(spoken, {
      onEnd: () => {
        if (token !== state.classToken) return;
        onTeacherFinished();
      },
    });
  }

  function formatTime(sec) {
    const m = Math.floor(Math.max(0, sec) / 60);
    const s = Math.max(0, sec) % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function updateProgressBar() {
    const total = SESSION_MINUTES * 60;
    const elapsed = Math.max(0, Math.min(total, total - state.remaining));
    const el = $('progressFill');
    if (el) el.style.width = `${(elapsed / total) * 100}%`;
  }

  function startTimer() {
    clearInterval(state.timerId);
    updateProgressBar();
    state.timerId = setInterval(() => {
      if (state.timerPaused) return;
      state.remaining -= 1;
      const el = $('timerText');
      if (el) el.textContent = formatTime(state.remaining);
      updateProgressBar();
      const chip = $('timerChip');
      if (chip) chip.classList.toggle('is-low', state.remaining <= 60);
      if (state.remaining === 60 && !state.warned) {
        state.warned = true;
        toast('1분 남았어요. 마지막 인사를 나눠 볼까요?');
      }
      if (state.remaining <= 0) {
        clearInterval(state.timerId);
        endClass('time');
      }
    }, 1000);
  }

  function toggleTimerPause() {
    state.timerPaused = !state.timerPaused;
    $('timerChip').classList.toggle('is-paused', state.timerPaused);
    toast(state.timerPaused ? '타이머를 멈췄어요. 다시 누르면 이어져요.' : '타이머를 다시 시작했어요.', 1800);
  }

  function endClass(reason) {
    if (!state.inClass) return;
    state.inClass = false;
    state.classToken += 1;
    clearInterval(state.timerId);
    stopSpeaking();
    stopListening(false);
    cancelRecording();
    releaseMic();
    stopCamera();
    stopWaveLoop();
    closePanel();
    state.listening = false;
    state.recording = false;
    state.busy = false;
    state.sttBusy = false;
    state.sttSending = false;
    renderMic();
    updateTeacherState();

    const profile = currentProfile();
    const lang = state.language;
    const t = teacherFor(profile, lang);
    const lesson = currentLessonObj();
    const elapsedSec = Math.max(1, SESSION_MINUTES * 60 - Math.max(0, state.remaining));
    const elapsedMin = Math.max(1, Math.round(elapsedSec / 60));
    const stars = Math.max(1, Math.min(5, 1 + Math.floor(state.turns / 3) + (state.fixes === 0 && state.turns >= 3 ? 1 : 0)));
    recordProgress(stars);

    // 직접 고른 레슨을 마쳤으면 선택을 비워 다음 수업이 다음 레슨으로 이어지게 합니다.
    const key = `${profile.id}:${lang}`;
    if (store.settings.lessonByProfile[key] === state.lessonId) {
      delete store.settings.lessonByProfile[key];
      saveStore(store);
    }

    const meta = {
      profileId: profile.id,
      profileName: studentDisplayName(),
      language: lang,
      teacherName: t.nameKo || t.name,
      teacherId: t.id,
      lessonTitle: lessonTitle(lang, lesson),
      durationSec: elapsedSec,
      elapsedMin,
      turns: state.turns,
      fixes: state.fixes,
      hints: state.hints,
      stars,
      at: new Date().toISOString(),
      review: false,
    };

    const payload = {
      language: lang,
      level: profileLevel(profile),
      studentName: studentNameForClass(),
      lesson: {
        title: lesson.title,
        subtitle: lesson.subtitle || '',
        phrases: lesson.phrases || [],
        missions: normalizeMissionList(lesson),
        steps: lessonSteps(lesson),
      },
      history: state.history.slice(-40).map((h) => {
        const item = { role: h.role, text: h.text };
        if (h.role === 'student' && h.better) {
          item.better = h.better;
          item.reason_ko = h.reason_ko || '';
        }
        return item;
      }),
      durationSec: elapsedSec,
    };

    $('classroom').hidden = true;
    $('summary').hidden = false;
    $('reportLoading').hidden = false;
    $('reportBody').hidden = true;
    window.scrollTo(0, 0);
    requestReport(payload, meta);
  }

  async function requestReport(payload, meta) {
    let data = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 35000);
      let res;
      try {
        res = await fetch('/api/report', {
          method: 'POST',
          headers: apiHeaders(),
          body: JSON.stringify(payload),
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (res.status === 401) {
        openPin(() => requestReport(payload, meta));
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json().catch(() => null);
      if (!data || !data.ok) throw new Error('bad_report');
    } catch (err) {
      data = clientFallbackReport(payload);
    }
    if (!data.scores) data = clientFallbackReport(payload);
    renderReport(data, meta, { review: Boolean(meta.review) });
    if (!meta.review) saveReport(meta, data);
  }

  /** 서버에도 닿지 못했을 때 화면이 절대 멈추지 않도록 만드는 간단한 기본 성적표 */
  function clientFallbackReport(payload) {
    const history = Array.isArray(payload.history) ? payload.history : [];
    const turns = history.filter((h) => h.role === 'student' && h.text).length;
    const texts = history.filter((h) => h.role === 'student' && h.text).map((h) => h.text);
    const all = texts.join(' ').toLowerCase();
    const phrases = (payload.lesson && payload.lesson.phrases) || [];
    let hits = 0;
    phrases.forEach((p) => { if (String(p || '').toLowerCase() && all.includes(String(p).toLowerCase())) hits += 1; });
    const corrections = [];
    history.forEach((h) => {
      if (h.role === 'student' && h.better && corrections.length < 5) {
        corrections.push({ said: h.text, better: h.better, reason_ko: h.reason_ko || '더 자연스러운 표현이에요.' });
      }
    });
    const base = turns === 0 ? 58 : Math.min(92, 60 + turns * 3 + hits * 4);
    const scores = turns === 0
      ? { accuracy: 60, fluency: 55, vocabulary: 55, naturalness: 62, overall: 58 }
      : { accuracy: base, fluency: Math.min(95, base + 2), vocabulary: Math.min(95, base + 3), naturalness: Math.min(95, base + 1), overall: base };
    const steps = payload.lesson && payload.lesson.steps;
    const keys = [];
    const push = (expr, meaning, example) => {
      const e = String(expr || '').trim();
      if (!e || keys.some((k) => k.expr.toLowerCase() === e.toLowerCase()) || keys.length >= 4) return;
      keys.push({ expr: e, meaning_ko: meaning || '', example: example || '' });
    };
    if (steps) {
      ['learn', 'practice', 'apply'].forEach((k) => (steps[k] || []).forEach((it) => push(it.text, it.ko, '')));
    }
    phrases.forEach((p) => push(p, '', ''));
    ['Can you say that again?', 'That sounds great!', 'How was your day?'].forEach((e) => {
      if (keys.length < 3) push(e, '', '');
    });
    const missions = (payload.lesson && payload.lesson.missions) || [];
    return {
      ok: true,
      scores,
      summary_ko: turns
        ? `${payload.studentName}님이 오늘 ${turns}번 말했어요. ${hits > 0 ? `오늘 배운 표현을 ${hits}개나 써 줬어요.` : '한 문장 한 문장 차근차근 잘 이어 갔어요.'} 복습 카드로 오늘의 표현을 한 번 더 익혀 봐요.`
        : `${payload.studentName}님은 오늘 선생님 말을 듣고 수업을 시작했어요. 다음에는 짧은 한 문장이라도 말해 보면 성적표가 훨씬 풍부해져요.`,
      corrections,
      key_expressions: keys,
      next_mission_ko: missions.length ? `${missions[0].text}${missions[0].key ? ` (“${missions[0].key}” 표현 꼭 쓰기)` : ''}` : '다음 수업에서 오늘 배운 표현으로 한 문장 더 길게 말해 보세요.',
      source: 'client-fallback',
      degraded: true,
      note: '서버에 연결하지 못해 기기에서 간단히 정리한 성적표예요.',
    };
  }

  /* ---------------------------------------------------------- 성적표 렌더 */
  function saveReport(meta, data) {
    const entry = {
      id: 'r' + Date.now(),
      at: meta.at || new Date().toISOString(),
      profileId: meta.profileId,
      profileName: meta.profileName,
      language: meta.language,
      teacherName: meta.teacherName,
      teacherId: meta.teacherId,
      lessonTitle: meta.lessonTitle,
      durationSec: meta.durationSec,
      turns: meta.turns,
      fixes: meta.fixes,
      hints: meta.hints,
      stars: meta.stars,
      report: {
        scores: data.scores,
        summary_ko: data.summary_ko,
        corrections: data.corrections || [],
        key_expressions: data.key_expressions || [],
        next_mission_ko: data.next_mission_ko,
        source: data.source,
        degraded: Boolean(data.degraded),
        note: data.note || '',
      },
    };
    const prevReports = (store.reports || []).filter((r) => r && r.id !== entry.id);
    store.reports = [entry].concat(prevReports).slice(0, 30);
    saveStore(store);
    renderLobby();
  }

  function renderRadar(scores) {
    const svg = $('reportRadar');
    if (!svg) return;
    svg.setAttribute('viewBox', '0 0 220 210');
    const cx = 110;
    const cy = 106;
    const R = 58;
    const axes = [
      { key: 'accuracy', label: '정확성', ang: -Math.PI / 2 },
      { key: 'fluency', label: '유창성', ang: 0 },
      { key: 'vocabulary', label: '어휘', ang: Math.PI / 2 },
      { key: 'naturalness', label: '자연성', ang: Math.PI },
    ];
    const pt = (ang, r) => [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r];
    const clamp = (v) => Math.max(0, Math.min(100, Number(v) || 0));
    let html = '';
    [0.25, 0.5, 0.75, 1].forEach((f) => {
      const pts = axes.map((a) => pt(a.ang, R * f).map((n) => n.toFixed(1)).join(',')).join(' ');
      html += `<polygon points="${pts}" fill="none" stroke="#d9e8e6" stroke-width="1" />`;
    });
    axes.forEach((a) => {
      const [x, y] = pt(a.ang, R);
      html += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#d9e8e6" stroke-width="1" />`;
    });
    const dataPts = axes.map((a) => pt(a.ang, (R * clamp(scores[a.key])) / 100).map((n) => n.toFixed(1)).join(',')).join(' ');
    html += `<polygon points="${dataPts}" fill="rgba(255,106,69,0.26)" stroke="#ff6a45" stroke-width="2.5" stroke-linejoin="round" />`;
    axes.forEach((a) => {
      const [x, y] = pt(a.ang, (R * clamp(scores[a.key])) / 100);
      html += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="#ff6a45" stroke="#fff" stroke-width="1.5" />`;
    });
    axes.forEach((a) => {
      const [x, y] = pt(a.ang, R + 16);
      const anchor = a.ang === 0 ? 'start' : a.ang === Math.PI ? 'end' : 'middle';
      const dy = a.ang === -Math.PI / 2 ? -2 : (a.ang === Math.PI / 2 ? 10 : 3);
      html += `<text x="${x.toFixed(1)}" y="${(y + dy).toFixed(1)}" text-anchor="${anchor}" font-size="10.5" font-weight="800" fill="#284e58">${a.label}</text>`;
    });
    svg.innerHTML = html;
  }

  function renderScoreBars(scores) {
    const wrap = $('scoreBars');
    if (!wrap) return;
    const defs = [
      { key: 'accuracy', label: '정확성', emoji: '🎯' },
      { key: 'fluency', label: '유창성', emoji: '💬' },
      { key: 'vocabulary', label: '어휘', emoji: '📚' },
      { key: 'naturalness', label: '자연스러움', emoji: '🌿' },
    ];
    wrap.innerHTML = '';
    defs.forEach((d) => {
      const v = Math.max(0, Math.min(100, Math.round(Number(scores[d.key]) || 0)));
      const row = document.createElement('div');
      row.className = 'score-row';
      row.innerHTML = `<div class="score-row-head"><span>${d.emoji} ${d.label}</span><strong>${v}</strong></div>` +
        `<div class="score-track"><div class="score-fill" style="width:${v}%"></div></div>`;
      wrap.appendChild(row);
    });
  }

  function renderReport(data, meta, opts) {
    const review = Boolean(opts && opts.review);
    const scores = data.scores || { accuracy: 0, fluency: 0, vocabulary: 0, naturalness: 0, overall: 0 };
    const overall = Math.round(Number(scores.overall) || ((Number(scores.accuracy) || 0) + (Number(scores.fluency) || 0) + (Number(scores.vocabulary) || 0) + (Number(scores.naturalness) || 0)) / 4);
    const g = gradeOf(overall);
    const stars = Math.max(1, Math.min(5, Math.round(overall / 20)));

    state.reportCtx = { language: meta.language || state.language, voice: meta.teacherId || teacher().id };
    state.report = {
      data,
      meta,
      review,
      flash: {
        cards: Array.isArray(data.key_expressions) ? data.key_expressions : [],
        idx: 0,
        flipped: false,
      },
    };

    $('summary').hidden = false;
    $('reportLoading').hidden = true;
    $('reportBody').hidden = false;
    $('reportEmoji').textContent = review ? '📊' : g.emoji;
    $('reportTitle').textContent = review ? '지난 성적표' : (meta.reason === 'time' ? '20분 수업 성적표!' : '오늘의 성적표');
    const dateText = meta.dateText || formatDate(meta.at);
    $('reportSub').textContent = `${meta.teacherName || ''} · ${meta.lessonTitle || ''} · ${meta.profileName || ''}${dateText ? ` · ${dateText}` : ''}`;
    $('reportOverallScore').textContent = String(overall);
    $('reportGrade').textContent = g.grade;
    $('reportOverall').dataset.grade = g.grade;
    $('summaryStars').innerHTML = Array.from({ length: 5 }, (_, i) => (i < stars ? '⭐' : '<span class="off">⭐</span>')).join('');

    renderRadar({ ...scores, overall });
    renderScoreBars(scores);
    $('reportSummary').textContent = data.summary_ko || '';

    const stats = $('reportStats');
    if (stats) {
      stats.innerHTML = `
        <div class="stat"><strong id="statTurns">${meta.turns != null ? meta.turns : 0}</strong><span>내가 말한 문장</span></div>
        <div class="stat"><strong id="statFixes">${meta.fixes != null ? meta.fixes : 0}</strong><span>고친 표현</span></div>
        <div class="stat"><strong id="statHints">${meta.hints != null ? meta.hints : 0}</strong><span>힌트 사용</span></div>
        <div class="stat"><strong id="statTime">${meta.elapsedMin || Math.max(1, Math.round((meta.durationSec || 0) / 60))}분</strong><span>수업 시간</span></div>`;
    }

    const corrWrap = $('reportCorrections');
    if (corrWrap) {
      corrWrap.innerHTML = '';
      const list = Array.isArray(data.corrections) ? data.corrections : [];
      if (!list.length) {
        const empty = document.createElement('p');
        empty.className = 'report-empty';
        empty.textContent = '오늘은 큰 교정 없이 자연스러웠어요! 👏';
        corrWrap.appendChild(empty);
      } else {
        list.forEach((c) => {
          const card = document.createElement('div');
          card.className = 'corr-card';
          card.innerHTML = `
            <div class="corr-said"><span class="note-label">내가 한 말</span><span>${escapeHtml(c.said || '')}</span></div>
            <div class="corr-arrow" aria-hidden="true">↓</div>
            <div class="corr-better"><span class="note-label">원어민 표현</span><strong>${escapeHtml(c.better || '')}</strong></div>
            ${c.reason_ko ? `<p class="corr-reason">${escapeHtml(c.reason_ko)}</p>` : ''}
            <button class="note-listen" type="button">🔊 듣기</button>`;
          card.querySelector('.note-listen').addEventListener('click', () => playSample(c.better));
          corrWrap.appendChild(card);
        });
      }
    }

    $('reportNextMission').textContent = data.next_mission_ko || '';
    renderFlashcard();

    const noteEl = $('reportNote');
    if (noteEl) {
      if (data.degraded) {
        noteEl.hidden = false;
        noteEl.textContent = data.note || '기본 분석으로 만든 성적표예요.';
      } else {
        noteEl.hidden = true;
        noteEl.textContent = '';
      }
    }

    const again = $('againBtn');
    const lobby = $('lobbyBtn');
    if (again) again.hidden = review;
    if (lobby) lobby.textContent = review ? '홈으로' : '다른 수업 고르기';
    window.scrollTo(0, 0);
  }

  function renderFlashcard() {
    if (!state.report) return;
    const f = state.report.flash;
    const card = $('flashcard');
    if (!card) return;
    const cards = f.cards;
    if (!cards.length) {
      $('flashExpr').textContent = '';
      $('flashMeaning').textContent = '';
      $('flashExample').textContent = '';
      $('flashCounter').textContent = '';
      return;
    }
    if (f.idx >= cards.length) f.idx = 0;
    if (f.idx < 0) f.idx = cards.length - 1;
    const c = cards[f.idx];
    $('flashExpr').textContent = c.expr || '';
    $('flashMeaning').textContent = c.meaning_ko || '';
    $('flashExample').textContent = c.example || '';
    $('flashCounter').textContent = `${f.idx + 1} / ${cards.length}`;
    card.classList.toggle('is-flipped', Boolean(f.flipped));
  }

  function flipFlashcard() {
    if (!state.report || !state.report.flash.cards.length) return;
    state.report.flash.flipped = !state.report.flash.flipped;
    renderFlashcard();
  }
  function moveFlashcard(delta) {
    if (!state.report || !state.report.flash.cards.length) return;
    const f = state.report.flash;
    f.idx = (f.idx + delta + f.cards.length) % f.cards.length;
    f.flipped = false;
    renderFlashcard();
  }
  function listenFlashcard() {
    if (!state.report || !state.report.flash.cards.length) return;
    const c = state.report.flash.cards[state.report.flash.idx];
    if (c) playSample(c.expr);
  }

  /* ---------------------------------------------------------- 지난 성적표 */
  function openReportsSheet() {
    renderReportsList();
    $('reportsSheet').hidden = false;
  }
  function closeReportsSheet() {
    $('reportsSheet').hidden = true;
  }
  function renderReportsList() {
    const wrap = $('reportsList');
    if (!wrap) return;
    wrap.innerHTML = '';
    const list = store.reports || [];
    if (!list.length) {
      wrap.innerHTML = '<p class="report-empty">아직 저장된 성적표가 없어요. 첫 수업을 끝내면 여기에 쌓여요!</p>';
      return;
    }
    list.forEach((entry) => {
      const rep = entry.report || {};
      const scores = rep.scores || {};
      const overall = Math.round(Number(scores.overall) || 0);
      const g = gradeOf(overall);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'report-list-item';
      b.innerHTML = `
        <div class="rli-left">
          <strong>${escapeHtml(entry.lessonTitle || '수업')}</strong>
          <span>${escapeHtml(entry.profileName || '')} · ${escapeHtml(formatDate(entry.at))}</span>
        </div>
        <div class="rli-score">
          <strong>${overall}<small>점</small></strong>
          <em>${g.grade}</em>
        </div>`;
      b.addEventListener('click', () => {
        closeReportsSheet();
        $('lobby').hidden = true;
        $('classroom').hidden = true;
        renderReport(rep, {
          ...entry,
          elapsedMin: Math.max(1, Math.round((entry.durationSec || 0) / 60)),
          dateText: formatDate(entry.at),
          review: true,
        }, { review: true });
      });
      wrap.appendChild(b);
    });
  }

  /* ---------------------------------------------------------- AI 대화 */
  function apiHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    if (state.pin) headers['X-Access-Pin'] = state.pin;
    return headers;
  }

  async function askTeacher(text, opts) {
    const profile = currentProfile();
    const lesson = currentLessonObj();
    const t = teacher();
    const payload = {
      language: state.language,
      level: profileLevel(profile),
      studentName: studentNameForClass(),
      teacherName: t.aiName || t.name,
      lesson: {
        title: lesson.title,
        subtitle: lesson.subtitle,
        phrases: lesson.phrases || [],
        missions: normalizeMissionList(lesson),
      },
      hintUsed: state.hintUsedForTurn,
      missionsDone: state.missionsDone.slice(),
      history: state.history.slice(-12).map((h) => ({ role: h.role, text: h.text })),
      message: text,
    };
    if (opts && opts.next) payload.action = 'next';

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify(payload),
    });

    if (res.status === 401) {
      openPin(() => {
        if (state.inClass) askTeacher(text, opts).then((data) => applyReply(data, text)).catch(() => {});
      });
      throw new Error('pin_required');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data.message || `HTTP ${res.status}`);
    }
    return data;
  }

  async function sendMessage(rawText, opts) {
    const o = opts || {};
    const isNext = Boolean(o.next);
    const text = String(rawText || '').trim();
    if (!isNext && !text) {
      toast('먼저 🎙️ 대답을 누르고 말해 주세요.');
      return;
    }
    if (state.busy) return;

    state.busy = true;
    $('sendBtn').disabled = true;
    removeHintCard();

    // 보내는 순간 이전 선생님 말을 기록으로 내려 시간 순서를 맞춥니다.
    if (state.shareCurrentText) {
      addHistoryBubble('teacher', state.shareCurrentText);
      state.shareCurrentText = '';
    }

    let studentEntry = null;
    if (!isNext) {
      addHistoryBubble('student', text, { tag: '🎙 내가 한 말' });
      state.turns += 1;
      studentEntry = { role: 'student', text };
      state.history.push(studentEntry);
    }
    state.currentStudentEntry = studentEntry;

    // 선생님 목소리를 마이크가 듣지 않도록 잠시 인식을 멈춥니다.
    stopListening(false);
    state.finalText = '';
    state.interimText = '';
    if ($('textInput')) $('textInput').value = '';
    updateCaption();
    note('');
    updateTeacherState();

    const typing = addTyping();

    try {
      const data = await askTeacher(isNext ? '(next question)' : text, { next: isNext });
      typing.remove();
      applyReply(data, text, { isNext });
    } catch (err) {
      typing.remove();
      state.busy = false;
      updateCaption();
      updateTeacherState();
      if (err && err.message === 'pin_required') {
        note('수업 PIN을 입력하면 다시 이야기할 수 있어요.');
        return;
      }
      note('AI 연결이 잠시 끊겼어요. ✓ 말했어요를 한 번 더 눌러 주세요. (계속 안 되면 새로고침)');
    }
  }

  function applyReply(data, studentText, opts) {
    const o = opts || {};
    const reply = String(data.reply || '').trim();
    const praise = String(data.praise || '').trim();
    const correction = String(data.correction || '').trim();
    const hint = String(data.hint || '').trim();
    const paraphrase = data.paraphrase && data.paraphrase.natural ? data.paraphrase : null;
    const koreanNote = String(data.korean_note || '').trim() === '""' ? '' : String(data.korean_note || '').trim();

    // v2.1: 학생이 이름을 정정(fixed correctedStudentName)하면 이번 수업 세션의 이름을 바로 바꿉니다.
    const corrected = normalizeCorrectedName(data.correctedStudentName, state.language);
    if (corrected && corrected !== studentNameForClass()) {
      state.sessionStudentName = corrected;
      const metaEl = $('lessonMeta');
      if (metaEl && state.inClass) {
        const lesson = currentLessonObj();
        metaEl.textContent = `${levelLabelFor(currentProfile(), state.language)} · ${lessonMinutes(lesson)}분 · ${corrected}의 수업`;
      }
      toast(`앞으로 ${corrected}(이)라고 부를게요.`, 2600);
    }

    const tagEl = $('shareTag');
    const showTag = praise && reply.toLowerCase().indexOf(praise.toLowerCase()) === -1;
    if (showTag) {
      tagEl.textContent = `👍 ${praise}`;
      tagEl.hidden = false;
    } else {
      tagEl.hidden = true;
    }
    setShareText(reply);
    state.shareCurrentText = reply;

    const isUtterance = !o.isNext && studentText && studentText !== '(next question)';
    const naturalText = (paraphrase && paraphrase.natural) || correction;
    const reason = (paraphrase && paraphrase.reason_ko) || koreanNote || '';
    const noteShownInFix = Boolean(paraphrase && paraphrase.reason_ko && koreanNote === paraphrase.reason_ko);

    if (isUtterance) {
      if (correction) {
        addCard('fix', '💡 이렇게 말하면 더 자연스러워요', correction, '따라 하지 않아도 괜찮아요. 다음에 내 말로 한 번 써 보세요.');
      } else if (naturalText && naturalText.trim().toLowerCase() !== studentText.trim().toLowerCase()) {
        addCard('fix', '✨ 원어민은 이렇게 말해요', naturalText, '따라 하지 않아도 괜찮아요. 다음에 내 말로 한 번 써 보세요.');
      }

      if (naturalText && naturalText.trim().toLowerCase() !== studentText.trim().toLowerCase()) {
        state.fixes += 1;
        state.liveNotes.push({
          said: studentText,
          natural: naturalText,
          reason: reason || '더 자연스러운 원어민 표현이에요.',
        });
        renderLiveNotes();
        if (state.currentStudentEntry) {
          state.currentStudentEntry.better = naturalText;
          state.currentStudentEntry.reason_ko = reason;
        }
      }

      // 미션 달성: 서버가 알려 준 번호 우선, 없으면 로컬에서도 확인
      let hit = parseInt(data.mission_hit, 10);
      if (!Number.isFinite(hit) || hit < 1) hit = localMissionHit(studentText);
      if (hit >= 1) markMissionDone(hit);

      // 한국어 메모(이름 정정·뜻 설명 등)는 화면에 보여 주되, 이미 교정 패널의 이유로 보인 내용과 같으면 생략
      if (koreanNote && !noteShownInFix) {
        addCard('hint', '🇰🇷 한국어 메모', koreanNote, '');
      }
    }

    state.lastReply = { reply, hint, correction, paraphrase };
    state.lastTeacherText = reply;
    state.history.push({ role: 'teacher', text: reply });
    state.hintUsedForTurn = false;

    if (data.degraded) {
      note(data.note || 'AI 연결이 원활하지 않아 기본 응답을 보냈어요.');
    } else {
      note('');
    }

    state.busy = false;
    updateCaption();
    updateTeacherState();
    scrollHistory();

    playTeacher(reply, {
      onEnd: () => {
        if (!state.inClass) return;
        onTeacherFinished();
      },
    });
  }

  function showHint() {
    const reply = state.lastReply;
    const lesson = currentLessonObj();
    const hintText = (reply && reply.hint) || lesson.hint;
    if (!hintText) {
      toast('아직 힌트가 없어요. 선생님 질문을 먼저 들어 보세요.');
      return;
    }
    removeHintCard();
    state.hints += 1;
    state.hintUsedForTurn = true;
    addCard('hint', '💡 힌트 · 예시 답', fillName(hintText, studentNameForClass()), '그대로 읽지 않아도 괜찮아요. 내 상황에 맞게 바꿔 말해 보세요.');
  }

  function replayLast(slow) {
    primeAudio();
    if (!state.lastTeacherText) {
      toast('아직 다시 들을 말이 없어요.');
      return;
    }
    playTeacher(state.lastTeacherText, {
      slow: Boolean(slow),
      onEnd: () => {
        if (state.inClass) onTeacherFinished();
      },
    });
  }

  /* ---------------------------------------------------------- 카메라 */
  function updateCamUi() {
    const camBtn = $('camBtn');
    if (camBtn) {
      camBtn.textContent = state.cameraOn ? '📹' : '📷';
      camBtn.setAttribute('aria-pressed', String(state.cameraOn));
      camBtn.setAttribute('aria-label', state.cameraOn ? '내 카메라 끄기' : '내 카메라 켜기');
      camBtn.classList.toggle('is-off', false);
    }
    const pip = $('pip');
    if (pip) pip.classList.toggle('is-on', Boolean(state.cameraOn));
  }

  async function toggleCamera() {
    if (state.cameraOn) {
      stopCamera();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('이 브라우저에서는 카메라를 켤 수 없어요. 수업은 그대로 진행돼요.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 } },
        audio: false,
      });
      state.stream = stream;
      const video = $('selfVideo');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play().catch(() => {});
      state.cameraOn = true;
      updateCamUi();
    } catch (err) {
      state.cameraOn = false;
      updateCamUi();
      toast('카메라를 켤 수 없어요. 권한을 허용했는지 확인해 주세요. 수업은 그대로 진행돼요.', 3400);
    }
  }

  function stopCamera() {
    if (state.stream) {
      state.stream.getTracks().forEach((track) => track.stop());
    }
    state.stream = null;
    state.cameraOn = false;
    const video = $('selfVideo');
    if (video) video.srcObject = null;
    updateCamUi();
  }

  /* ---------------------------------------------------------- 마이크 음소거 · 자동 대화 토글 */
  function toggleMute() {
    state.muted = !state.muted;
    if (state.muted) stopListening(true);
    updateMuteUi();
    updateTeacherState();
    toast(state.muted ? '마이크를 껐어요. 다시 누르면 켜져요.' : '마이크를 켰어요.', 1800);
  }

  function toggleHandsFree() {
    state.handsFree = !state.handsFree;
    saveSettings();
    updateHandsFreeUi();
    if (!state.handsFree) {
      if (state.recording || state.listening) stopListening(true);
      toast('자동 대화를 껐어요. 🎙️ 대답을 누를 때만 들어요.', 2200);
    } else {
      toast('자동 대화를 켰어요. 선생님이 말을 마치면 자동으로 들을게요.', 2200);
      if (state.inClass && !state.speaking && !state.busy && !state.muted) startHandsFreeListen();
    }
  }

  /* ---------------------------------------------------------- PIN */
  function openPin(after) {
    state.afterPin = typeof after === 'function' ? after : null;
    $('pinModal').hidden = false;
    $('pinError').hidden = true;
    setTimeout(() => $('pinInput').focus(), 120);
  }
  function closePin() {
    $('pinModal').hidden = true;
    $('pinInput').value = '';
  }
  function submitPin() {
    const value = $('pinInput').value.trim();
    if (!value) return;
    state.pin = value;
    try {
      sessionStorage.setItem('jiyoonTutor.pin', value);
    } catch (e) {
      /* 무시 */
    }
    closePin();
    if (state.afterPin) {
      const fn = state.afterPin;
      state.afterPin = null;
      fn();
      return;
    }
    if (!state.inClass) {
      if (state.pendingStart) {
        state.profileId = state.pendingStart;
        state.pendingStart = null;
      }
      startClass();
    }
  }

  /* ---------------------------------------------------------- 이벤트 연결 */
  function bind() {
    document.querySelectorAll('.lang-pill').forEach((card) => {
      card.addEventListener('click', () => setLanguage(card.dataset.lang));
    });

    $('addProfileBtn').addEventListener('click', openAddProfile);
    $('addTypeAdult').addEventListener('click', () => { addStage = 'adult'; renderAddType(); });
    $('addTypeKids').addEventListener('click', () => { addStage = 'kids'; renderAddType(); });
    $('addProfileCancel').addEventListener('click', closeAddProfile);
    $('addProfileOk').addEventListener('click', submitAddProfile);
    $('newProfileName').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitAddProfile();
    });

    $('pastReportsBtn').addEventListener('click', () => { primeAudio(); openReportsSheet(); });
    $('reportsClose').addEventListener('click', closeReportsSheet);
    $('reportsSheet').addEventListener('click', (e) => {
      if (e.target === $('reportsSheet')) closeReportsSheet();
    });

    $('sheetClose').addEventListener('click', closeLessonSheet);
    $('lessonSheet').addEventListener('click', (e) => {
      if (e.target === $('lessonSheet')) closeLessonSheet();
    });

    $('panelToggleBtn').addEventListener('click', () => {
      primeAudio();
      if (state.panelOpen) closePanel();
      else openPanel(state.panelTab);
    });
    $('panelCloseBtn').addEventListener('click', closePanel);
    $('panelBackdrop').addEventListener('click', closePanel);
    $('tabLive').addEventListener('click', () => setPanelTab('live'));
    $('tabLesson').addEventListener('click', () => setPanelTab('lesson'));

    $('handsFreeBtn').addEventListener('click', () => {
      primeAudio();
      toggleHandsFree();
    });

    $('micBtn').addEventListener('click', () => {
      primeAudio();
      if (state.muted) {
        toast('마이크가 꺼져 있어요. 아래 🎙️ 마이크 버튼을 눌러 켜 주세요.');
        return;
      }
      if (state.recording) {
        stopRecordingAndSend();
        return;
      }
      if (state.listening) {
        stopListening(true);
        toast('말한 내용을 확인하고 ✓ 말했어요를 눌러 주세요.', 2200);
        return;
      }
      if (state.speaking) stopSpeaking();
      if (state.handsFree) startHandsFreeListen();
      else startBrowserListening(false);
    });

    $('sendBtn').addEventListener('click', () => {
      primeAudio();
      if (state.recording) {
        stopRecordingAndSend();
        return;
      }
      const text = (state.finalText + ' ' + state.interimText).replace(/\s+/g, ' ').trim();
      if (!text) {
        toast('먼저 🎙️ 대답을 누르고 말해 주세요.');
        return;
      }
      sendMessage(text);
    });

    $('hintBtn').addEventListener('click', () => {
      primeAudio();
      showHint();
    });
    $('slowBtn').addEventListener('click', () => replayLast(true));
    $('replayBtn').addEventListener('click', () => replayLast(false));

    $('kbBtn').addEventListener('click', () => {
      primeAudio();
      const row = $('textRow');
      row.hidden = !row.hidden;
      $('kbBtn').classList.toggle('is-on', !row.hidden);
      if (!row.hidden) $('textInput').focus();
    });

    $('textSend').addEventListener('click', () => {
      primeAudio();
      const value = $('textInput').value.trim();
      if (!value) return;
      sendMessage(value);
    });
    $('textInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('textSend').click();
      }
    });

    $('muteBtn').addEventListener('click', toggleMute);
    $('camBtn').addEventListener('click', toggleCamera);
    $('pipCamBtn').addEventListener('click', toggleCamera);
    $('timerChip').addEventListener('click', toggleTimerPause);
    $('endBtn').addEventListener('click', () => {
      primeAudio();
      endClass('manual');
    });
    $('nextBtn').addEventListener('click', () => {
      primeAudio();
      if (state.busy) return;
      if (state.recording) cancelRecording();
      const text = (state.finalText + ' ' + state.interimText).replace(/\s+/g, ' ').trim();
      if (text) sendMessage(text);
      else sendMessage('(next question)', { next: true });
    });

    $('againBtn').addEventListener('click', () => {
      primeAudio();
      $('summary').hidden = true;
      startClass();
    });
    $('lobbyBtn').addEventListener('click', () => {
      stopSpeaking();
      if (state.sampleAudio) {
        try { state.sampleAudio.pause(); } catch (e) { /* 무시 */ }
      }
      $('summary').hidden = true;
      $('summary').querySelectorAll('.flashcard').forEach((el) => el.classList.remove('is-flipped'));
      $('classroom').hidden = true;
      $('lobby').hidden = false;
      state.report = null;
      renderLobby();
      window.scrollTo(0, 0);
    });

    $('flashcard').addEventListener('click', flipFlashcard);
    $('flashcard').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        flipFlashcard();
      }
    });
    $('flashPrev').addEventListener('click', () => moveFlashcard(-1));
    $('flashNext').addEventListener('click', () => moveFlashcard(1));
    $('flashListen').addEventListener('click', listenFlashcard);

    $('pinOk').addEventListener('click', submitPin);
    $('pinCancel').addEventListener('click', () => { closePin(); state.pendingStart = null; state.afterPin = null; });
    $('pinInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitPin();
    });

    // 어떤 버튼이든 첫 탭 순간에 <audio> 잠금을 풀어 둡니다.
    document.addEventListener('click', primeAudio, true);

    window.addEventListener('beforeunload', () => {
      stopSpeaking();
      stopListening(false);
      stopCamera();
      releaseMic();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && state.speaking && state.inClass) {
        stopSpeaking();
      }
    });
  }

  /* ---------------------------------------------------------- 초기화 */
  async function init() {
    const s = store.settings || {};
    state.language = s.language === 'zh' ? 'zh' : 'en';
    state.profileId = s.profile && profiles().some((p) => p.id === s.profile) ? s.profile : '지윤';
    state.handsFree = s.handsFree !== false;
    try {
      state.pin = sessionStorage.getItem('jiyoonTutor.pin') || '';
    } catch (e) {
      state.pin = '';
    }

    renderLobby();
    bind();
    updateHandsFreeUi();
    setPanelTab('live');
    renderLiveNotes();

    try {
      const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      state.pinRequired = Boolean(data.pinRequired);
      if (data.degraded) {
        toast('아직 AI 키가 연결되지 않았어요. Render 환경변수에 GEMINI_API_KEY를 넣어 주세요.', 5200);
      }
    } catch (e) {
      /* 헬스 체크 실패는 수업을 막지 않습니다 */
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
