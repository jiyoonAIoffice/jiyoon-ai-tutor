/* ============================================================
   지윤 AI 화상 튜터 — 화면 동작 (v3.0.0)
   - v3.0: ⚡ Gemini Live 1 WebRTC 실시간 전화영어(무료 20회/일) + 자동 턴제 폴백
   - 마이크 P0: iOS audioSession 우회, 장치 선택·실제 track.label·dBFS 미터, 마이크 테스트 모달
     적응형 VAD(max(0.010, noise×3)), track.onmute/devicechange 재획득, SR 폴백 언어 선택
   - P1: 자유 대화 상시 칩, 프로필 이름 수정 + correctedStudentName 영구 저장(nameByProfile)
   - 기존 턴제 모드: MediaRecorder + VAD → /api/stt → /api/chat → /api/tts, 수업 후 /api/report 성적표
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
  const VAD_MIN_THRESHOLD = 0.010; // 하한 약 -40dBFS
  const VAD_NOISE_CALIB_MS = 500;  // 첫 0.5초 주변 소음 실측 후 적응형 임계값
  const SR_AUTO_SEND_MS = 1700;
  const SR_LANGS = [
    { id: 'en-US', label: 'English' },
    { id: 'ko-KR', label: '한국어' },
    { id: 'zh-CN', label: '中文' },
  ];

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
    // v2.1: 수업 중 학생이 이름을 정정하면 그 이름으로 부르고 store.settings.nameByProfile 에 영구 저장합니다
    sessionStudentName: '',
    // v3.0: 마이크 장치·레벨 · 적응형 VAD · 폴백 음성인식 언어 · 실시간 전화영어 선호
    audioInputs: [],
    micLabel: '',
    micDeviceId: '',
    micDeviceLabel: '',
    micLost: false,
    micDbfs: -80,
    vadCalibDone: false,
    vadNoise: 0,
    vadThreshold: 0,
    noSpeechRetries: 0,
    srLang: '',
    preferLive: true,
    liveAvailable: null,
    liveRemaining: null,
    liveLimit: null,
    prewarmPromise: null,
  };

  // v3.0 Gemini Live 1(WebRTC) 상태
  const live = {
    active: false,
    connecting: false,
    reconnecting: false,
    finalizing: false,
    pc: null,
    dc: null,
    dcOpen: false,
    stream: null,
    audioEl: null,
    interactionId: '',
    authToken: '',
    model: '',
    lastError: '',
    transcripts: new Map(),
    pendingSend: [],
    levelCtx: null,
    levelAnalyser: null,
    levelData: null,
    levelTimer: null,
    gotEvent: false,
    remoteStream: null,
    dcLocal: null,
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
  store.settings.nameByProfile = store.settings.nameByProfile || {};
  store.settings.customProfiles = Array.isArray(store.settings.customProfiles) ? store.settings.customProfiles : [];
  store.progress = store.progress || {};
  store.reports = Array.isArray(store.reports) ? store.reports : [];
  state.micDeviceId = store.settings.micDeviceId || '';
  state.micDeviceLabel = store.settings.micDeviceLabel || '';
  state.srLang = store.settings.srLang || '';
  state.preferLive = store.settings.preferLive !== false;

  function saveMicPref() {
    store.settings.micDeviceId = state.micDeviceId || '';
    store.settings.micDeviceLabel = state.micDeviceLabel || '';
    saveStore(store);
  }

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
  /** 프로필 표시 이름 — 사용자가 바꿨거나 대화 중 정정해 영구 저장한 이름 우선 */
  function profileDisplayName(p) {
    if (!p) return '';
    const saved = store.settings.nameByProfile && store.settings.nameByProfile[p.id];
    return String(saved || p.name || '').trim();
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
    return state.sessionStudentName || profileDisplayName(currentProfile());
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
    renderLiveLobbyNote();
  }

  function renderLiveLobbyNote() {
    const noteEl = $('liveLobbyNote');
    const btn = $('engineModeBtn');
    if (btn) {
      btn.textContent = state.preferLive ? '⚡ 실시간 전화영어(Gemini Live) ON' : '🎙 일반 턴제 모드만 사용';
      btn.classList.toggle('is-off', !state.preferLive);
      btn.setAttribute('aria-pressed', String(state.preferLive));
    }
    if (!noteEl) return;
    if (!state.preferLive) {
      noteEl.hidden = false;
      noteEl.textContent = '🎙 지금은 일반 턴제 모드로 수업해요. ⚡ 버튼을 누르면 실시간 전화영어를 다시 씁니다.';
      return;
    }
    if (!state.liveAvailable) {
      noteEl.hidden = false;
      noteEl.textContent = '🎙 실시간 전화영어를 지금 쓸 수 없어 일반 턴제 모드로 수업합니다.';
      return;
    }
    noteEl.hidden = false;
    const rem = state.liveRemaining;
    const lim = state.liveLimit;
    noteEl.textContent = rem != null && lim != null
      ? `⚡ 오늘 무료 실시간 전화영어 ${rem}/${lim}회 남았어요 (매일 오후 4시쯤 채워져요)`
      : '⚡ 실시간 전화영어(Gemini Live)를 먼저 시도해요';
    if (state.liveAvailable === null) {
      noteEl.textContent = '⚡ 실시간 전화영어(Gemini Live)를 먼저 시도하고, 안 되면 일반 턴제 모드로 이어가요';
    }
  }

  function buildProfileCard(p) {
    const lang = state.language;
    const t = teacherFor(p, lang);
    const lesson = nextLessonFor(p, lang);
    const stars = totalStars(p.id, lang);
    const displayName = profileDisplayName(p);
    const initial = (displayName || '?').trim().charAt(0);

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
        <span class="profile-name">${escapeHtml(displayName)}</span>
        <button class="p-rename" type="button" aria-label="${escapeHtml(displayName)} 이름 바꾸기" title="이름 바꾸기">✏️</button>
      </div>
      <button class="p-next" type="button" aria-label="${escapeHtml(displayName)} 수업 고르기">
        <small>다음 수업</small>
        <span class="p-next-title">${escapeHtml(lessonTitle(lang, lesson))}</span>
        <span class="p-edit">바꾸기</span>
      </button>
      <button class="p-free-talk" type="button" title="수업 주제 없이 자유롭게 이야기하기">💬 자유 대화로 바로 시작</button>
      <button class="p-start" type="button">▶ 수업 시작</button>`;

    body.querySelector('.p-rename').addEventListener('click', (ev) => {
      ev.stopPropagation();
      openEditName(p.id);
    });
    body.querySelector('.p-next').addEventListener('click', (ev) => {
      ev.stopPropagation();
      openLessonSheet(p.id);
    });
    body.querySelector('.p-free-talk').addEventListener('click', (ev) => {
      ev.stopPropagation();
      store.settings.lessonByProfile[`${p.id}:${lang}`] = 'free';
      saveStore(store);
      beginClassFor(p.id);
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
    $('sheetTitle').textContent = `${profileDisplayName(p)} · 수업 고르기`;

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

  /* ---------------------------------------------------------- 이름 바꾸기(기본 프로필 포함) */
  let editingProfileId = null;
  function openEditName(profileId) {
    const p = profileById(profileId);
    if (!p) return;
    editingProfileId = p.id;
    $('editNameInput').value = profileDisplayName(p);
    $('editNameError').hidden = true;
    $('editNameModal').hidden = false;
    setTimeout(() => {
      $('editNameInput').focus();
      try { $('editNameInput').select(); } catch (e) { /* 무시 */ }
    }, 120);
  }
  function closeEditName() {
    editingProfileId = null;
    $('editNameModal').hidden = true;
  }
  function submitEditName() {
    const p = profileById(editingProfileId || state.profileId);
    const name = $('editNameInput').value.trim().slice(0, 16);
    const err = $('editNameError');
    if (!p) { closeEditName(); return; }
    if (!name) {
      err.textContent = '이름을 입력해 주세요.';
      err.hidden = false;
      return;
    }
    store.settings.nameByProfile[p.id] = name;
    if (p.custom) p.name = name;
    saveStore(store);
    if (state.profileId === p.id) state.sessionStudentName = '';
    closeEditName();
    renderLobby();
    toast(`이름을 '${name}'(으)로 바꿨어요. 선생님이 그렇게 불러 드려요.`, 2600);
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
    // 실시간 전화영어 오디오 요소도 제스처 안에서 한 번 잠금 해제
    try {
      const liveEl = $('liveAudio');
      if (liveEl && !state.liveAudioUnlocked) {
        liveEl.src = SILENT_WAV;
        const lp = liveEl.play();
        if (lp && lp.catch) lp.catch(() => {});
        state.liveAudioUnlocked = true;
        setTimeout(() => {
          if (liveEl.src === SILENT_WAV && !live.active) {
            try { liveEl.pause(); } catch (e) { /* 무시 */ }
          }
        }, 250);
      }
    } catch (e) { /* 무시 */ }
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
    // v3.0: TTS 재생 전 마이크 트랙을 놓고 'playback' 세션으로 (iOS A2DP 고음질·헤드폰 라우팅)
    if (!live.active && !live.connecting) pauseMicForPlayback();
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

  /* ---------------------------------------------------------- 마이크 (v3.0 P0: iOS 오디오 세션·장치 선택·dBFS 미터) */
  /** iOS Safari(WebKit 282939) 우회: "auto" → getUserMedia → "play-and-record" */
  function setAudioSessionType(type) {
    try {
      if (navigator.audioSession && 'type' in navigator.audioSession) {
        navigator.audioSession.type = type;
      }
    } catch (e) { /* 미지원 브라우저 */ }
  }

  function micConstraintsFor(deviceId) {
    const audio = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    return { audio };
  }

  async function openMicStream(opts) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('no_media_devices');
    const o = opts || {};
    const deviceId = o.deviceId != null ? o.deviceId : (state.micDeviceId || '');
    setAudioSessionType('auto');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(micConstraintsFor(deviceId));
    } catch (err) {
      if (deviceId && err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
        state.micDeviceId = '';
        saveMicPref();
        stream = await navigator.mediaDevices.getUserMedia(micConstraintsFor(''));
      } else {
        throw err;
      }
    }
    setAudioSessionType('play-and-record');
    const track = stream.getAudioTracks()[0];
    if (track) {
      state.micLabel = track.label || state.micLabel || '기본 마이크';
      state.micLost = false;
      try {
        const settings = track.getSettings ? track.getSettings() : {};
        if (settings && settings.deviceId) state.micDeviceLabel = state.micLabel;
      } catch (e) { /* 무시 */ }
      track.onmute = () => { state.micLost = true; updateMicStatus(); };
      track.onunmute = () => { state.micLost = false; updateMicStatus(); };
      track.onended = () => {
        state.micLost = true;
        updateMicStatus();
        if (live.active || live.connecting) liveHandleMicTrackEnded();
      };
    }
    updateMicStatus();
    return stream;
  }

  async function ensureMicStream() {
    if (state.micStream && state.micStream.active && !state.micLost) return state.micStream;
    if (state.micStream) {
      try { state.micStream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
      state.micStream = null;
    }
    state.micStream = await openMicStream();
    return state.micStream;
  }

  /** 한 턴(녹음)이 끝나면 마이크를 놓아 A2DP 고음질 출력으로 돌아갑니다 */
  function releaseMicTurn() {
    if (live.active || live.connecting) return;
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
    state.micDbfs = -80;
    state.micLevel = 0;
    setAudioSessionType('playback');
    setTimeout(() => {
      if (!state.recording && !state.micStream && !live.active && !live.connecting) setAudioSessionType('auto');
    }, 350);
    updateMicStatus();
  }

  /** 선생님 TTS 재생 직전: 마이크 트랙을 정리하고 출력 세션(playback)으로 */
  function pauseMicForPlayback() {
    if (live.active || live.connecting) return;
    cleanupVad();
    if (state.micStream) {
      try { state.micStream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
      state.micStream = null;
    }
    if (state.audioCtx) {
      try { state.audioCtx.close(); } catch (e) { /* 무시 */ }
      state.audioCtx = null;
    }
    state.analyser = null;
    state.vadData = null;
    state.micDbfs = -80;
    state.micLevel = 0;
    setAudioSessionType('playback');
    setTimeout(() => {
      if (!state.recording && !live.active && !live.connecting) setAudioSessionType('auto');
    }, 500);
    updateMicStatus();
  }

  function releaseMic() {
    cleanupVad();
    if (live.active || live.connecting) liveStopSession({ skipComplete: true });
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
    state.micDbfs = -80;
    setAudioSessionType('playback');
    setTimeout(() => setAudioSessionType('auto'), 400);
    updateMicStatus();
  }

  function updateMicStatus() {
    const box = $('micStatus');
    if (!box) return;
    box.hidden = !state.inClass;
    const labelEl = $('micDeviceNow');
    if (labelEl) labelEl.textContent = `🎙 ${state.micLabel || '마이크 준비됨'}`;
    const db = typeof state.micDbfs === 'number' ? state.micDbfs : -80;
    const bar = $('micDbBar');
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
    const text = $('micDbText');
    if (text) text.textContent = db <= -79 ? '-∞ dBFS' : `${Math.round(db)} dBFS`;
  }

  /** 사용자 제스처(수업 시작 탭) 안에서 마이크를 한 번 열어 iOS가 헤드폰 마이크로 라우팅하게 함 */
  function primeMicInGesture() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
    if (state.micStream && state.micStream.active) return;
    setAudioSessionType('auto');
    state.prewarmPromise = openMicStream().then((stream) => {
      if (!state.micStream) state.micStream = stream;
      else if (state.micStream !== stream) stream.getTracks().forEach((t) => t.stop());
      return stream;
    }).catch(() => null);
  }

  async function refreshMicDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    let devices = [];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch (e) {
      return;
    }
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    state.audioInputs = inputs;
    const sel = $('micDeviceSelect');
    if (!sel) return;
    sel.innerHTML = '<option value="">자동 (기기에 연결된 기본 마이크)</option>';
    inputs.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId || '';
      opt.textContent = d.label || `마이크 ${i + 1}`;
      sel.appendChild(opt);
    });
    const wanted = state.micDeviceId || '';
    if (wanted && inputs.some((d) => d.deviceId === wanted)) sel.value = wanted;
    else if (state.micDeviceLabel) {
      const byLabel = inputs.find((d) => d.label === state.micDeviceLabel);
      if (byLabel) { sel.value = byLabel.deviceId; state.micDeviceId = byLabel.deviceId; }
    }
  }

  /* ---------------------------------------------------------- 마이크 테스트 모달 */
  const micTest = { stream: null, ctx: null, analyser: null, data: null, raf: 0, running: false };
  async function openMicTest() {
    $('micTestModal').hidden = false;
    $('micTestStop').hidden = true;
    $('micTestStart').textContent = '테스트 시작';
    $('micTestDeviceName').textContent = '아직 테스트 전';
    $('micTestDb').textContent = '음량 -∞ dBFS';
    $('micTestHint').textContent = '‘테스트 시작’을 누르고 “안녕하세요”라고 말해 보세요.';
    $('micTestBar').style.width = '0%';
    await refreshMicDevices();
  }
  function stopMicTest(silent) {
    micTest.running = false;
    if (micTest.raf) cancelAnimationFrame(micTest.raf);
    micTest.raf = 0;
    if (micTest.stream) {
      try { micTest.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
    }
    micTest.stream = null;
    if (micTest.ctx) {
      try { micTest.ctx.close(); } catch (e) { /* 무시 */ }
    }
    micTest.ctx = null;
    micTest.analyser = null;
    micTest.data = null;
    if (!silent) {
      setAudioSessionType('playback');
      setTimeout(() => setAudioSessionType('auto'), 350);
      $('micTestStop').hidden = true;
      $('micTestStart').textContent = '다시 테스트';
      const bar = $('micTestBar'); if (bar) bar.style.width = '0%';
      const db = $('micTestDb'); if (db) db.textContent = '음량 -∞ dBFS';
    }
  }
  function closeMicTest() {
    stopMicTest(false);
    $('micTestModal').hidden = true;
  }
  async function startMicTest() {
    stopMicTest(true);
    const sel = $('micDeviceSelect');
    state.micDeviceId = sel ? (sel.value || '') : '';
    saveMicPref();
    const nameEl = $('micTestDeviceName');
    const hint = $('micTestHint');
    if (hint) hint.textContent = '마이크를 켜는 중…';
    try {
      const stream = await openMicStream({ deviceId: state.micDeviceId });
      micTest.stream = stream;
      const track = stream.getAudioTracks()[0];
      const label = (track && track.label) || '알 수 없는 마이크';
      state.micLabel = label;
      if (nameEl) nameEl.textContent = label;
      if (hint) hint.textContent = '이제 “안녕하세요”라고 말해 보세요.';
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('no_audio_ctx');
      micTest.ctx = new AC();
      if (micTest.ctx.state === 'suspended') { try { await micTest.ctx.resume(); } catch (e) { /* 무시 */ } }
      const src = micTest.ctx.createMediaStreamSource(stream);
      const analyser = micTest.ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.5;
      src.connect(analyser);
      micTest.analyser = analyser;
      micTest.data = new Uint8Array(analyser.fftSize);
      micTest.running = true;
      $('micTestStop').hidden = false;
      $('micTestStart').textContent = '다시 테스트';
      const tick = () => {
        if (!micTest.running || !micTest.analyser) return;
        let sum = 0;
        try {
          micTest.analyser.getByteTimeDomainData(micTest.data);
          for (let i = 0; i < micTest.data.length; i += 1) {
            const v = (micTest.data[i] - 128) / 128;
            sum += v * v;
          }
        } catch (e) { /* 무시 */ }
        const rms = Math.sqrt(sum / (micTest.data ? micTest.data.length : 1));
        const dbfs = rms > 0 ? Math.max(-80, Math.min(0, 20 * Math.log10(rms))) : -80;
        const bar = $('micTestBar');
        if (bar) bar.style.width = `${Math.max(0, Math.min(100, ((dbfs + 60) / 60) * 100))}%`;
        const dbEl = $('micTestDb');
        if (dbEl) dbEl.textContent = dbfs <= -79 ? '음량 -∞ dBFS' : `음량 ${Math.round(dbfs)} dBFS`;
        const h = $('micTestHint');
        if (h && micTest.running) {
          if (dbfs > -40) h.textContent = '말소리가 잘 잡혀요! ✅ 이 마이크로 수업하면 돼요.';
          else if (dbfs > -55) h.textContent = '작게 들려요. 조금 더 가까이서 말해 보세요.';
        }
        micTest.raf = requestAnimationFrame(tick);
      };
      tick();
      refreshMicDevices();
    } catch (err) {
      const msg = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')
        ? '마이크 권한이 꺼져 있어요. 브라우저 주소창의 자물쇠에서 마이크를 허용해 주세요.'
        : err && err.name === 'NotFoundError'
          ? '마이크를 찾지 못했어요. 헤드폰이나 기기 마이크를 확인해 주세요.'
          : '마이크를 켜지 못했어요. 잠시 뒤 다시 시도해 주세요.';
      if (hint) hint.textContent = msg;
      if (nameEl) nameEl.textContent = '연결 안 됨';
    }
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
    const calibSamples = [];
    let calibDone = false;
    let threshold = Math.max(VAD_MIN_THRESHOLD, state.vadThreshold || 0.02);
    let speechFrames = 0;
    state.vadCalibDone = false;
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
      const dbfs = level > 0 ? Math.max(-80, Math.min(0, 20 * Math.log10(level))) : -80;
      state.micDbfs = dbfs;
      state.micLevel = Math.min(1, level * 4.5);
      updateMicStatus();
      const now = performance.now();

      // 첫 0.5초 주변 소음 실측 → 임계값 = max(0.010, noise × 3)
      if (!calibDone && now - startedAt < VAD_NOISE_CALIB_MS) {
        calibSamples.push(level);
        if (level > 0.08) speechFrames += 1; // 바로 말을 시작한 경우
      } else if (!calibDone) {
        calibDone = true;
        state.vadCalibDone = true;
        const sorted = calibSamples.slice().sort((a, b) => a - b);
        const noise = sorted.length ? sorted[Math.floor(sorted.length * 0.3)] : 0.004;
        state.vadNoise = noise;
        threshold = Math.min(0.08, Math.max(VAD_MIN_THRESHOLD, noise * 3));
        state.vadThreshold = threshold;
      }

      if (level > threshold) speechFrames += 1;
      else speechFrames = 0;
      const speakingNow = speechFrames >= 2;
      if (speakingNow) {
        state.vadSpoke = true;
        state.vadSilenceStart = 0;
      } else if (state.vadSpoke) {
        if (!state.vadSilenceStart) state.vadSilenceStart = now;
        if (now - state.vadSilenceStart >= VAD_SILENCE_MS) {
          stopRecordingAndSend('vad');
          return;
        }
      } else if (now - startedAt > VAD_NO_SPEECH_MS) {
        // 무음이면 자동으로 한 번 더 시도합니다.
        cancelRecording();
        state.listening = false;
        renderMic();
        updateCaption();
        updateTeacherState();
        const canRetry = (state.noSpeechRetries || 0) < 1 && state.handsFree && state.inClass && !state.muted;
        if (canRetry) {
          state.noSpeechRetries = (state.noSpeechRetries || 0) + 1;
          note('잘 안 들렸어요. 마이크를 다시 켜고 한 번 더 들을게요. 바로 말해 보세요.');
          setTimeout(() => {
            if (state.inClass && state.handsFree && !state.muted && !state.speaking && !state.busy && !state.recording) startHandsFreeListen();
          }, 650);
        } else {
          state.noSpeechRetries = 0;
          note('잘 안 들렸어요. 🎙️ 대답을 누르거나 ⌨️ 직접 입력으로 말해 보세요. (위 🎙 표시에서 마이크 이름·음량을 확인할 수 있어요)');
        }
        return;
      }
      if (now - startedAt > VAD_MAX_MS) {
        stopRecordingAndSend('max');
      }
    }, 80);
  }

  async function startHandsFreeListen() {
    if (!state.inClass || state.muted || state.busy || state.sttBusy || state.sttSending) return;
    if (live.active || live.connecting) return;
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
    releaseMicTurn();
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
    releaseMicTurn();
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
        state.noSpeechRetries = 0;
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

  /* ---------------------------------------------------------- 브라우저 음성인식 폴백 언어 선택 */
  function currentSrLang() {
    if (state.srLang) return state.srLang;
    return teacher().lang || 'en-US';
  }
  function srLangLabel() {
    if (!state.srLang) return `수업 언어 (${(teacher().lang || 'en-US').split('-')[0]})`;
    const hit = SR_LANGS.find((l) => l.id === state.srLang);
    return hit ? hit.label : state.srLang;
  }
  function updateSrLangUi() {
    const btn = $('srLangBtn');
    if (!btn) return;
    btn.hidden = !(state.inClass && SR) || Boolean(live.active);
    btn.textContent = `🌐 인식: ${srLangLabel()}`;
    btn.classList.toggle('is-ko', state.srLang === 'ko-KR');
  }
  function cycleSrLang() {
    const order = ['', 'ko-KR', 'en-US', 'zh-CN'].filter((v, i, arr) => arr.indexOf(v) === i);
    const idx = order.indexOf(state.srLang || '');
    const next = order[(idx + 1) % order.length];
    state.srLang = next;
    store.settings.srLang = next;
    saveStore(store);
    updateSrLangUi();
    toast(next ? `음성인식 언어를 ${srLangLabel()}(으)로 바꿨어요.` : `음성인식을 수업 언어(${teacher().lang})로 되돌렸어요.`, 2200);
    if (state.recognition && state.listening && !state.recording) {
      try {
        state.recognition.lang = currentSrLang();
        state.recognition.stop();
      } catch (e) { /* 무시 */ }
      if (state.wantListening) setTimeout(() => startBrowserListening(state.srHandsFree), 320);
    }
  }

  function buildRecognition() {
    if (!SR) return null;
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = currentSrLang();
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      state.listening = true;
      state.srErrCount = 0;
      renderMic();
      updateTeacherState();
      note('');
    };

    rec.onresult = (event) => {
      state.srErrCount = 0;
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
        note('음성인식 서버에 연결이 잠시 끊겼어요. 다시 이어서 들을게요.');
      }
      if (err === 'network' || err === 'no-speech' || err === 'aborted') {
        state.srErrCount = (state.srErrCount || 0) + 1;
        if (state.wantListening && state.srErrCount <= 3) {
          setTimeout(() => {
            if (!state.wantListening || !state.inClass || state.recording) return;
            try { rec.lang = currentSrLang(); rec.start(); } catch (e) { /* 이미 시작 */ }
          }, err === 'network' ? 900 : 280);
        } else if (err === 'network') {
          note('음성인식이 계속 연결되지 않아요. 🌐 인식 언어를 바꾸거나 ⌨️ 직접 입력으로 이야기해 주세요.');
        }
      }
      // 'no-speech', 'aborted' 는 재시도로 이어 듣습니다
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
    state.recognition.lang = currentSrLang();
    updateSrLangUi();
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
    primeMicInGesture();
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

  function startTurnBasedGreeting(token) {
    setClassroomMode('turn');
    state.busy = false;
    updateTeacherState();
    const lesson = currentLessonObj();
    const t = teacher();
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

  async function startClass() {
    const token = ++state.classToken;
    const profile = currentProfile();
    const lang = state.language;
    const t = teacherFor(profile, lang);
    const lesson = nextLessonFor(profile, lang);
    const level = profileLevel(profile);

    if (live.active || live.connecting || live.pc) {
      await liveStopSession({ skipComplete: true });
    }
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
    state.noSpeechRetries = 0;
    state.vadCalibDone = false;
    state.vadNoise = 0;
    state.vadThreshold = 0;
    state.micLost = false;
    state.micDbfs = -80;
    // v3.0: 이름 정정은 영구 저장된 nameByProfile 을 사용하고, 수업 시작마다 지우지 않습니다
    state.sessionStudentName = (store.settings.nameByProfile && store.settings.nameByProfile[profile.id]) || '';
    state.startedAt = Date.now();
    state.lastTurnAt = 0;
    stopWaveLoop();
    stopSpeaking();
    if (state.recording) cancelRecording();
    else cleanupVad();
    if (state.recognition) {
      try { state.recognition.abort ? state.recognition.abort() : state.recognition.stop(); } catch (e) { /* 무시 */ }
    }

    // 수업 화면 세팅
    $('lessonTitle').textContent = lessonTitle(lang, lesson);
    updateLessonMetaText();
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
    setClassroomMode('turn');
    updateSrLangUi();

    $('lobby').hidden = true;
    $('summary').hidden = true;
    $('classroom').hidden = false;
    window.scrollTo(0, 0);

    startTimer();
    startWaveLoop();
    updateTeacherState();
    updateMicStatus();
    saveSettings();

    // v3.0: 먼저 ⚡ Gemini Live 1 실시간 전화영어를 시도, 실패·한도 초과 시 턴제로 자동 전환
    if (state.preferLive && state.liveAvailable !== false) {
      setClassroomMode('live');
      setEngineBadge('connecting');
      note('⚡ 실시간 전화영어 선생님에게 연결하는 중이에요…');
      const result = await liveStart(token);
      if (token !== state.classToken) return;
      if (result && result.ok) { note(''); return; }
      if (result && (result.cancelled || result.reason === 'pin')) return;
      const msg = (result && result.message) || '실시간 전화영어를 시작하지 못해 일반 턴제 모드로 수업할게요.';
      note(msg);
      toast(msg, 3600);
      if (result && result.reason === 'live_daily_limit') {
        state.liveRemaining = 0;
        renderLiveLobbyNote();
      }
    }
    startTurnBasedGreeting(token);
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
    if (live.active || live.connecting || live.pc) liveStopSession();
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

  /* ---------------------------------------------------------- 자유 대화 (수업 중 상시 칩) */
  function switchToFreeTalk() {
    if (!state.inClass) return;
    const profile = currentProfile();
    const lang = state.language;
    state.lessonId = 'free';
    store.settings.lessonByProfile[`${profile.id}:${lang}`] = 'free';
    saveStore(store);
    const lesson = currentLessonObj();
    $('lessonTitle').textContent = lessonTitle(lang, lesson);
    updateLessonMetaText();
    renderLessonPanel();
    closePanel();
    toast('💬 자유 대화로 바꿨어요. 아무 이야기나 편하게 해 보세요.', 2600);
    if (live.active) {
      liveSendText('[System note: The student switched to Free Talk. From now on, chat freely about anything the student wants. Drop the previous lesson theme. Ask in a friendly way what they want to talk about.]', { hidden: true });
      return;
    }
    if (state.busy) return;
    state.busy = true;
    updateTeacherState();
    askTeacher('(next question)', { next: true })
      .then((data) => applyReply(data, '', { isNext: true }))
      .catch(() => { state.busy = false; updateTeacherState(); note('자유 대화로 바꿨지만 선생님 응답이 잠시 지연됐어요. 그냥 말해 보셔도 돼요.'); });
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
    // v3.0: 실시간 전화영어(Gemini Live) 중에는 글로 쓴 말을 Live 세션에 입력 턴으로 전달
    if (live.active) {
      if (!isNext) liveSendText(text);
      if ($('textInput')) $('textInput').value = '';
      updateSendBtn();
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

    // v3.0: 이름 정정(correctedStudentName) → 세션 이름 즉시 변경 + nameByProfile 영구 저장
    const corrected = normalizeCorrectedName(data.correctedStudentName, state.language);
    if (corrected && corrected !== studentNameForClass()) {
      saveCorrectedName(corrected);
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

  /* ---------------------------------------------------------- v3.0 Gemini Live 1 실시간 전화영어 (WebRTC) */
  function updateLessonMetaText() {
    const metaEl = $('lessonMeta');
    if (!metaEl) return;
    const profile = currentProfile();
    const lang = state.language;
    const lesson = currentLessonObj();
    metaEl.textContent = `${levelLabelFor(profile, lang)} · ${lessonMinutes(lesson)}분 · ${studentNameForClass()}의 수업`;
  }

  function setEngineBadge(engine, detail) {
    const el = $('engineBadge');
    if (!el) return;
    el.dataset.engine = engine;
    if (engine === 'live') el.textContent = '⚡ 실시간 전화영어 · Gemini Live';
    else if (engine === 'connecting') el.textContent = '⚡ 실시간 연결 중…';
    else if (engine === 'turn') el.textContent = '🎙 일반 턴제 모드';
    else el.textContent = '⚡ 실시간 전화영어';
    el.title = detail || '';
  }

  function updateLiveButtons() {
    const isLive = Boolean(live.active);
    const hf = $('handsFreeBtn'); if (hf) hf.hidden = isLive;
    const send = $('sendBtn'); if (send) send.hidden = isLive;
    const mic = $('micBtn'); if (mic) mic.hidden = isLive;
    const hint = $('hintBtn'); if (hint) hint.hidden = isLive;
    const sr = $('srLangBtn'); if (sr) sr.hidden = isLive || !SR || !state.inClass;
    const kb = $('kbBtn'); if (kb) kb.textContent = isLive ? '⌨️ 글로 말하기' : '⌨️ 직접 입력';
    const cls = $('classroom');
    if (cls) {
      cls.classList.toggle('is-live', isLive);
      cls.classList.toggle('is-turn', !isLive);
    }
  }

  function setClassroomMode(mode) {
    const cls = $('classroom');
    if (cls) {
      cls.classList.toggle('is-live', mode === 'live');
      cls.classList.toggle('is-turn', mode !== 'live');
    }
    setEngineBadge(mode === 'live' ? 'live' : 'turn');
    updateLiveButtons();
    updateSrLangUi();
    updateMicStatus();
  }

  function liveSendEvent(ev) {
    if (!ev) return false;
    if (live.dc && live.dc.readyState === 'open') {
      try {
        live.dc.send(JSON.stringify(ev));
        return true;
      } catch (e) { /* 큐에 넣기 */ }
    }
    live.pendingSend.push(ev);
    return false;
  }

  function flushPendingLiveSends() {
    if (!live.dc || live.dc.readyState !== 'open') return;
    const queue = live.pendingSend.splice(0, live.pendingSend.length);
    queue.forEach((ev) => {
      try { live.dc.send(JSON.stringify(ev)); } catch (e) { /* 무시 */ }
    });
  }

  function liveSendText(text, opts) {
    const o = opts || {};
    const t = String(text || '').trim();
    if (!t) return;
    if (!o.hidden) {
      if (state.shareCurrentText) {
        addHistoryBubble('teacher', state.shareCurrentText);
        state.shareCurrentText = '';
      }
      addHistoryBubble('student', t, { tag: '⌨️ 내가 쓴 말' });
      state.turns += 1;
      state.history.push({ role: 'student', text: t });
      maybePersistNameCorrection(t);
    }
    liveSendEvent({ event_type: 'input', content: [{ type: 'text', text: t }] });
  }

  function liveDisconnectPeer() {
    live.dcOpen = false;
    live.dcLocal = null;
    if (live.dc) {
      try {
        live.dc.onmessage = null; live.dc.onopen = null; live.dc.onclose = null; live.dc.onerror = null;
        live.dc.close();
      } catch (e) { /* 무시 */ }
    }
    live.dc = null;
    live.remoteStream = null;
    if (live.pc) {
      try {
        live.pc.ontrack = null; live.pc.onconnectionstatechange = null;
        live.pc.close();
      } catch (e) { /* 무시 */ }
    }
    live.pc = null;
    if (live.audioEl) {
      try { live.audioEl.pause(); } catch (e) { /* 무시 */ }
      try { live.audioEl.srcObject = null; } catch (e) { /* 무시 */ }
    }
  }

  function stopLiveLevelMeter() {
    if (live.levelTimer) clearInterval(live.levelTimer);
    live.levelTimer = null;
    live.levelAnalyser = null;
    live.levelData = null;
    if (live.levelCtx) {
      try { live.levelCtx.close(); } catch (e) { /* 무시 */ }
    }
    live.levelCtx = null;
  }

  function startLiveLevelMeter() {
    stopLiveLevelMeter();
    if (!live.stream) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      live.levelCtx = new AC();
      if (live.levelCtx.state === 'suspended') live.levelCtx.resume().catch(() => {});
      const src = live.levelCtx.createMediaStreamSource(live.stream);
      const analyser = live.levelCtx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.55;
      src.connect(analyser);
      live.levelAnalyser = analyser;
      live.levelData = new Uint8Array(analyser.fftSize);
      live.levelTimer = setInterval(() => {
        if (!live.levelAnalyser || !live.levelData) return;
        let sum = 0;
        try {
          live.levelAnalyser.getByteTimeDomainData(live.levelData);
          for (let i = 0; i < live.levelData.length; i += 1) {
            const v = (live.levelData[i] - 128) / 128;
            sum += v * v;
          }
        } catch (e) { /* 무시 */ }
        const rms = Math.sqrt(sum / live.levelData.length);
        const dbfs = rms > 0 ? Math.max(-80, Math.min(0, 20 * Math.log10(rms))) : -80;
        state.micDbfs = dbfs;
        state.micLevel = Math.min(1, rms * 4.5);
        updateMicStatus();
      }, 120);
    } catch (e) { /* 무시 */ }
  }

  function liveSetUserCaption(t) {
    state.finalText = t.finalText || '';
    state.interimText = t.interimText || '';
    updateCaption();
  }

  function handleLiveChannelMessage(raw) {
    const process = (text) => {
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (e) { return; }
      const events = Array.isArray(parsed && parsed.events) ? parsed.events : [parsed];
      events.forEach(handleLiveEvent);
    };
    if (typeof raw === 'string') { process(raw); return; }
    try {
      if (raw && typeof raw.text === 'function') raw.text().then(process).catch(() => {});
      else process(new TextDecoder().decode(raw));
    } catch (e) { /* 무시 */ }
  }

  function handleLiveEvent(ev) {
    if (!ev || !ev.event_type) return;
    live.gotEvent = true;
    const et = ev.event_type;
    if (et === 'output.transcript.start') {
      const id = ev.transcript_id || (`tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
      const t = { source: ev.source === 'user' ? 'user' : 'model', finalText: '', interimText: '' };
      live.transcripts.set(id, t);
      if (t.source === 'user') {
        state.listening = true;
        state.captionBusy = false;
        state.finalText = '';
        state.interimText = '';
        updateCaption();
        renderMic();
        updateTeacherState();
      }
      return;
    }
    if (et === 'output.transcript.delta') {
      const t = live.transcripts.get(ev.transcript_id);
      if (!t || !ev.text) return;
      if (ev.transcription_type === 'interim') {
        // interim delta 는 조각 단위로 옵니다(빈 문자열이면 대기 중인 임시 꼬리 지우기)
        t.interimText = ev.text === '' ? '' : ((t.interimText || '') + String(ev.text || ''));
      } else {
        t.finalText = (t.finalText || '') + String(ev.text || '');
        t.interimText = '';
      }
      if (t.source === 'user') {
        liveSetUserCaption(t);
      } else {
        setShareText((t.finalText + (t.interimText ? ` ${t.interimText}` : '')).trim());
      }
      return;
    }
    if (et === 'output.transcript.stop') {
      const t = live.transcripts.get(ev.transcript_id);
      if (!t) return;
      live.transcripts.delete(ev.transcript_id);
      const text = String(t.finalText || t.interimText || '').trim();
      if (t.source === 'user') {
        state.listening = false;
        state.finalText = '';
        state.interimText = '';
        updateCaption();
        renderMic();
        updateTeacherState();
        if (!text) return;
        if (state.shareCurrentText) {
          addHistoryBubble('teacher', state.shareCurrentText);
          state.shareCurrentText = '';
        }
        addHistoryBubble('student', text, { tag: '🎙 내가 한 말' });
        state.history.push({ role: 'student', text });
        state.turns += 1;
        maybePersistNameCorrection(text);
      } else if (text) {
        if (state.shareCurrentText && state.shareCurrentText !== text) {
          addHistoryBubble('teacher', state.shareCurrentText);
        }
        setShareText(text);
        state.shareCurrentText = text;
        state.lastTeacherText = text;
        state.history.push({ role: 'teacher', text });
      }
      return;
    }
    if (et === 'output.audio.start') {
      setTalking(true);
      return;
    }
    if (et === 'output.audio.stop') {
      return;
    }
    if (et === 'output.interrupted') {
      setTalking(false);
      return;
    }
    if (et === 'interaction.status_update') {
      const st = ev.status;
      if (st === 'in_progress' || st === 'requires_action') {
        state.busy = true;
        updateTeacherState();
      } else if (st === 'idle') {
        state.busy = false;
        setTalking(false);
        updateTeacherState();
      }
      return;
    }
    if (et === 'interaction.requires_reconnection') {
      liveReconnect();
      return;
    }
    if (et === 'interaction.completed' || et === 'interaction.cancelled') {
      if (live.active && !live.finalizing) {
        liveFatal('completed', '실시간 세션이 끝나 일반 턴제 모드로 이어서 수업할게요.');
      }
      return;
    }
    if (et === 'error') {
      const code = String((ev.error && (ev.error.code || ev.error.status)) || '');
      const msg = String((ev.error && ev.error.message) || '');
      if (/quota|rate_limit|too_many|resource_exhausted/i.test(`${code} ${msg}`)) {
        liveFatal('quota', '실시간 대화 무료 할당량에 도달했어요. 일반 턴제 모드로 이어서 수업할게요.');
      }
      return;
    }
  }

  function liveEndToken(interactionId, authToken) {
    if (!interactionId || !authToken) return;
    try {
      fetch('/api/live/end', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({ interactionId, authToken }),
        keepalive: true,
      }).catch(() => {});
    } catch (e) { /* 무시 */ }
  }

  async function liveStopSession(opts) {
    if (live.finalizing) return false;
    const o = opts || {};
    live.finalizing = true;
    const wasActive = live.active || live.connecting || Boolean(live.pc);
    live.active = false;
    live.connecting = false;
    stopLiveLevelMeter();
    try {
      if (live.dc && live.dc.readyState === 'open' && !o.skipComplete) {
        try { live.dc.send(JSON.stringify({ event_type: 'interaction.complete' })); } catch (e) { /* 무시 */ }
        await sleep(220);
      }
    } catch (e) { /* 무시 */ }
    liveDisconnectPeer();
    if (live.stream) {
      try { live.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
    }
    live.stream = null;
    if (state.micStream) {
      try { state.micStream.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
      state.micStream = null;
    }
    const iid = live.interactionId;
    const tok = live.authToken;
    live.interactionId = '';
    live.authToken = '';
    live.transcripts.clear();
    live.pendingSend = [];
    setAudioSessionType('playback');
    setTimeout(() => setAudioSessionType('auto'), 400);
    if (iid && tok && !o.keepToken) liveEndToken(iid, tok);
    live.finalizing = false;
    updateLiveButtons();
    return wasActive;
  }

  async function liveHandleMicTrackEnded() {
    if (!live.active || live.finalizing) return;
    toast('마이크 연결이 끊겨 다시 연결할게요…', 2000);
    await liveReplaceMicTrack();
  }

  async function liveReplaceMicTrack() {
    if (!live.pc || !live.active) return;
    try {
      const stream = await openMicStream({ deviceId: state.micDeviceId || '' });
      const track = stream.getAudioTracks()[0];
      const senders = live.pc.getSenders().filter((s) => s.track && s.track.kind === 'audio');
      let ok = false;
      for (const sender of senders) {
        if (track) { await sender.replaceTrack(track); ok = true; }
      }
      if (!ok) {
        stream.getTracks().forEach((t) => t.stop());
        toast('마이크를 다시 연결하지 못했어요. 수업을 다시 시작해 주세요.', 2600);
        return;
      }
      const old = live.stream;
      live.stream = stream;
      if (old && old !== stream) old.getTracks().forEach((t) => t.stop());
      state.micStream = stream;
      if (state.muted && track) track.enabled = false;
      startLiveLevelMeter();
      toast(`마이크를 다시 연결했어요: ${track.label || state.micLabel || '마이크'}`, 2400);
    } catch (e) {
      toast('마이크를 다시 연결하지 못했어요. 권한을 확인해 주세요.', 2600);
    }
  }

  async function liveReconnect() {
    if (!live.active || live.reconnecting || live.finalizing) return;
    live.reconnecting = true;
    try {
      const ok = await liveConnectWebRtc({ interactionId: live.interactionId, authToken: live.authToken }, state.classToken);
      if (ok) {
        flushPendingLiveSends();
        toast('실시간 연결을 다시 이어 붙였어요.', 1800);
      } else {
        liveFatal('reconnect', '실시간 연결이 끊겨 일반 턴제 모드로 이어서 수업할게요.');
      }
    } finally {
      live.reconnecting = false;
    }
  }

  async function liveConnectWebRtc(data, classToken) {
    try {
      liveDisconnectPeer();
      if (typeof RTCPeerConnection !== 'function') {
        live.lastError = '이 브라우저에서는 실시간 음성 연결을 지원하지 않아요.';
        return false;
      }
      const pc = new RTCPeerConnection();
      live.pc = pc;
      const stream = live.stream;
      if (stream) stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));
      try { pc.addTransceiver('video', { direction: 'recvonly' }); } catch (e) { /* 무시 */ }

      const attachChannel = (channel, isIncoming) => {
        if (!channel) return;
        channel.binaryType = 'arraybuffer';
        // 서버가 직접 여는 'events' 채널이 오면 그쪽을 우선 사용합니다(SDK 와 동일한 방식).
        if (isIncoming || !live.dc || live.dc.readyState !== 'open') live.dc = channel;
        channel.onopen = () => {
          live.dcOpen = true;
          if (channel === live.dc) flushPendingLiveSends();
        };
        channel.onmessage = (ev) => handleLiveChannelMessage(ev.data);
        channel.onerror = () => {};
        channel.onclose = () => {
          if (channel === live.dc && live.active && !live.finalizing && !live.reconnecting) {
            liveFatal('datachannel', '실시간 연결이 끊겨 일반 턴제 모드로 이어서 수업할게요.');
          }
        };
        if (channel.readyState === 'open') {
          live.dcOpen = true;
          if (channel === live.dc) flushPendingLiveSends();
        }
      };

      const dc = pc.createDataChannel('events');
      live.dcLocal = dc;
      attachChannel(dc, false);
      pc.ondatachannel = (ev) => {
        const ch = ev && ev.channel;
        if (!ch) return;
        if (ch.label === 'events' || ch.label === '' || ch.label === undefined) attachChannel(ch, true);
      };

      const audio = $('liveAudio');
      live.audioEl = audio;
      live.remoteStream = new MediaStream();
      if (audio) {
        audio.autoplay = true;
        audio.playsInline = true;
        const p = audio.play && audio.play();
        if (p && p.catch) p.catch(() => {});
      }
      pc.ontrack = (ev) => {
        // 오디오·비디오 트랙이 따로 들어오므로 하나의 원격 스트림으로 모아야 합니다.
        if (ev.track && live.remoteStream && !live.remoteStream.getTracks().includes(ev.track)) {
          live.remoteStream.addTrack(ev.track);
        }
        if (audio && live.remoteStream) {
          if (audio.srcObject !== live.remoteStream) audio.srcObject = live.remoteStream;
          const p = audio.play && audio.play();
          if (p && p.catch) p.catch(() => {});
        }
        if (ev.track && ev.track.kind === 'audio') {
          ev.track.onunmute = () => setTalking(true);
          ev.track.onmute = () => setTalking(false);
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc !== live.pc) return;
        if (pc.connectionState === 'failed' && live.active && !live.finalizing && !live.reconnecting) {
          liveFatal('ice_failed', '실시간 음성 연결이 끊겨 일반 턴제 모드로 이어서 수업할게요.');
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const offerSdp = (pc.localDescription && pc.localDescription.sdp) || offer.sdp;
      const res = await fetch('/api/live/webrtc', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({ interactionId: data.interactionId, authToken: data.authToken, offerSdp }),
      });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok || !answer.ok || !answer.answerSdp) {
        live.lastError = (answer && answer.message) || 'WebRTC 연결에 실패했어요.';
        liveDisconnectPeer();
        return false;
      }
      if (classToken && classToken !== state.classToken) {
        liveDisconnectPeer();
        return false;
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.answerSdp });
      const opened = await new Promise((resolve) => {
        const isOpen = () => Boolean(live.dc && live.dc.readyState === 'open');
        if (isOpen()) return resolve(true);
        const timer = setTimeout(() => resolve(isOpen()), 9000);
        const poll = setInterval(() => {
          if (isOpen()) { clearTimeout(timer); clearInterval(poll); resolve(true); }
        }, 120);
        pc.addEventListener('datachannel', () => {
          if (isOpen()) { clearTimeout(timer); clearInterval(poll); resolve(true); }
        });
      });
      if (!opened) {
        live.lastError = '실시간 데이터 연결이 열리지 않았어요.';
        liveDisconnectPeer();
        return false;
      }
      return true;
    } catch (err) {
      live.lastError = '실시간 음성 연결에 실패했어요.';
      liveDisconnectPeer();
      return false;
    }
  }

  /** startClass에서 호출: 세션 토큰 발급 → 마이크 → WebRTC → 첫 인사 지시 */
  async function liveStart(classToken) {
    const profile = currentProfile();
    const lang = state.language;
    const lesson = currentLessonObj();
    const t = teacher();
    live.connecting = true;
    live.active = false;
    live.lastError = '';
    live.gotEvent = false;
    state.busy = false;
    updateLiveButtons();

    // 사용자 제스처 안에서 마이크 열기(이미 프리웜된 스트림이 있으면 재사용)
    const micPromise = (async () => {
      if (state.prewarmPromise) {
        try { await state.prewarmPromise; } catch (e) { /* 무시 */ }
        state.prewarmPromise = null;
      }
      if (state.micStream && state.micStream.active && !state.micLost) return state.micStream;
      const s = await openMicStream();
      state.micStream = s;
      return s;
    })().catch((e) => ({ __micError: e }));

    let data = null;
    try {
      const res = await fetch('/api/live/token', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({
          language: lang,
          level: profileLevel(profile),
          studentName: studentNameForClass(),
          teacherName: t.aiName || t.name,
          lesson: { id: lesson.id, title: lesson.title, subtitle: lesson.subtitle || '', phrases: lesson.phrases || [] },
        }),
      });
      if (res.status === 401) {
        live.connecting = false;
        state.busy = false;
        updateLiveButtons();
        openPin(() => { startClass(); });
        return { ok: false, reason: 'pin' };
      }
      data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.ok) {
        live.connecting = false;
        state.busy = false;
        updateLiveButtons();
        return {
          ok: false,
          reason: (data && data.error) || `http_${res.status}`,
          message: (data && data.message) || '실시간 전화영어를 시작하지 못했어요. 일반 턴제 모드로 이어서 수업할게요.',
        };
      }
    } catch (err) {
      live.connecting = false;
      state.busy = false;
      updateLiveButtons();
      return { ok: false, reason: 'network', message: '실시간 전화영어 서버에 연결하지 못했어요. 일반 턴제 모드로 이어서 수업할게요.' };
    }
    if (classToken !== state.classToken) {
      live.connecting = false;
      liveEndToken(data.interactionId, data.authToken);
      updateLiveButtons();
      return { ok: false, cancelled: true };
    }

    const mic = await micPromise;
    if (!mic || mic.__micError) {
      live.connecting = false;
      updateLiveButtons();
      liveEndToken(data.interactionId, data.authToken);
      return { ok: false, reason: 'mic', message: '마이크를 켤 수 없어 실시간 전화영어 대신 일반 턴제 모드로 수업할게요. 마이크 권한을 확인해 주세요.' };
    }
    live.stream = mic;
    if (!state.micStream) state.micStream = mic;

    const ok = await liveConnectWebRtc(data, classToken);
    if (!ok) {
      live.connecting = false;
      const wasMic = live.stream;
      if (wasMic) { try { wasMic.getTracks().forEach((tr) => tr.stop()); } catch (e) { /* 무시 */ } }
      live.stream = null;
      if (state.micStream === wasMic) state.micStream = null;
      setAudioSessionType('playback');
      setTimeout(() => setAudioSessionType('auto'), 400);
      liveEndToken(data.interactionId, data.authToken);
      updateLiveButtons();
      return { ok: false, reason: 'webrtc', message: live.lastError || '실시간 음성 연결에 실패했어요. 일반 턴제 모드로 이어서 수업할게요.' };
    }
    if (classToken !== state.classToken) {
      liveEndToken(data.interactionId, data.authToken);
      await liveStopSession({ keepToken: true });
      return { ok: false, cancelled: true };
    }

    live.interactionId = data.interactionId;
    live.authToken = data.authToken;
    live.model = data.model || 'gemini-live-1';
    live.active = true;
    live.connecting = false;
    live.finalizing = false;
    state.busy = false;
    if (typeof data.remaining === 'number') {
      state.liveRemaining = data.remaining;
      state.liveLimit = data.limit;
      state.liveAvailable = true;
    }
    setClassroomMode('live');
    setEngineBadge('live', `${live.model} · 오늘 남은 횟수 ${state.liveRemaining != null ? state.liveRemaining : '-'}회`);
    startLiveLevelMeter();
    state.muted = false;
    updateMuteUi();
    note('');
    updateTeacherState();
    // 통화 시작: 선생님이 먼저 인사하고 주제를 꺼내도록 첫 텍스트 턴 전송
    const freeNote = lesson && lesson.id === 'free'
      ? ' Since this is Free Talk, ask what the student wants to talk about.'
      : '';
    liveSendText(`[Class start. Greet ${studentNameForClass()} warmly now as ${t.name} in the target language.${freeNote}]`, { hidden: true });
    return { ok: true };
  }

  /** 실시간 세션이 도중에 끊겼을 때: 안내 후 기존 턴제 모드로 끊김 없이 이어서 */
  function liveFatal(code, message) {
    if (!state.inClass || live.finalizing) return;
    const token = state.classToken;
    const msg = message || '실시간 연결에 문제가 생겨 일반 턴제 모드로 이어서 수업할게요.';
    liveStopSession({ skipComplete: true }).finally(() => {
      if (!state.inClass || token !== state.classToken) return;
      setClassroomMode('turn');
      state.busy = false;
      state.listening = false;
      state.recording = false;
      renderMic();
      updateCaption();
      updateTeacherState();
      note(msg);
      toast(msg, 3400);
      const line = state.language === 'zh'
        ? '好，我们换成普通通话模式继续吧。你想说什么？'
        : "Okay, let's keep going in the regular call mode. What would you like to say next?";
      setShareText(line);
      state.shareCurrentText = line;
      state.lastTeacherText = line;
      state.history.push({ role: 'teacher', text: line });
      playTeacher(line, {
        onEnd: () => {
          if (token !== state.classToken) return;
          onTeacherFinished();
        },
      });
    });
  }

  /* ---------------------------------------------------------- 이름 정정 자동 영구 저장 (실시간 전사·턴제 공통) */
  function saveCorrectedName(corrected, opts) {
    const o = opts || {};
    const clean = normalizeCorrectedName(corrected, state.language);
    if (!clean) return '';
    if (clean === studentNameForClass() && !o.force) return clean;
    const profile = currentProfile();
    state.sessionStudentName = clean;
    if (profile && profile.id) {
      store.settings.nameByProfile[profile.id] = clean;
      if (profile.custom) profile.name = clean;
      saveStore(store);
      renderLobby();
    }
    updateLessonMetaText();
    toast(`앞으로 ${clean}(이)라고 부를게요. 이름을 저장했어요.`, 2600);
    return clean;
  }

  function detectNameCorrectionText(text) {
    const s = String(text || '').trim();
    if (!s) return '';
    const patterns = [
      /(?:내\s*)?이름(?:은|이|을)?[^.?!。\n]{0,20}?(?:아니라|아니고|말고)\s*([A-Za-z\u4e00-\u9fff]{2,12}|[가-힣]{2,4})/,
      /(?:지금부터|앞으로|오늘부터)\s*([A-Za-z\u4e00-\u9fff]{2,12}|[가-힣]{2,4})\s*(?:라고|이라고|로|으로)\s*(?:불러|불러줘|불러 주세요|해)/,
      /([A-Za-z\u4e00-\u9fff]{2,12}|[가-힣]{2,4})\s*(?:라고|이라고)\s*불러\s*(?:줘|주세요|봐)/,
      /call me\s+([A-Za-z\u4e00-\u9fff]{2,12})/i,
      /(?:my name is wrong|not my name|change my name)[^.?!\n]{0,30}?(?:call me|it'?s|i'?m)\s+([A-Za-z][A-Za-z-]{1,14})/i,
    ];
    for (const re of patterns) {
      const m = s.match(re);
      if (m && m[1]) {
        const cand = m[1].trim();
        if (!/^(name|wrong|not|please|sorry|okay|ok)$/i.test(cand)) return cand;
      }
    }
    return '';
  }

  function maybePersistNameCorrection(text) {
    const cand = detectNameCorrectionText(text);
    if (!cand) return;
    saveCorrectedName(cand);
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
    if (live.active && live.stream) {
      try {
        live.stream.getAudioTracks().forEach((t) => { t.enabled = !state.muted; });
      } catch (e) { /* 무시 */ }
    }
    updateMuteUi();
    updateTeacherState();
    toast(state.muted ? '마이크를 껐어요. 다시 누르면 켜져요.' : '마이크를 켰어요.', 1800);
  }

  function toggleHandsFree() {
    if (live.active) {
      toast('실시간 전화영어에서는 자동으로 듣고 말해요. 주제를 바꾸려면 💬 자유 대화를 눌러 보세요.', 2400);
      return;
    }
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
    $('micTestBtn').addEventListener('click', () => { primeAudio(); openMicTest(); });
    $('micTestClose').addEventListener('click', closeMicTest);
    $('micTestStart').addEventListener('click', () => { primeAudio(); startMicTest(); });
    $('micTestStop').addEventListener('click', () => stopMicTest(false));
    $('micTestModal').addEventListener('click', (e) => {
      if (e.target === $('micTestModal')) closeMicTest();
    });
    $('micDeviceSelect').addEventListener('change', () => {
      const sel = $('micDeviceSelect');
      state.micDeviceId = sel.value || '';
      const opt = sel.options[sel.selectedIndex];
      state.micDeviceLabel = state.micDeviceId && opt ? opt.textContent : '';
      saveMicPref();
      if (micTest.running) startMicTest();
    });
    $('engineModeBtn').addEventListener('click', () => {
      state.preferLive = !state.preferLive;
      store.settings.preferLive = state.preferLive;
      saveStore(store);
      renderLiveLobbyNote();
      toast(state.preferLive ? '⚡ 다음 수업부터 실시간 전화영어(Gemini Live)를 먼저 시도해요.' : '🎙 일반 턴제 모드만 사용할게요.', 2400);
    });
    $('editNameCancel').addEventListener('click', closeEditName);
    $('editNameOk').addEventListener('click', submitEditName);
    $('editNameInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitEditName();
    });
    $('editNameModal').addEventListener('click', (e) => {
      if (e.target === $('editNameModal')) closeEditName();
    });
    $('freeTalkChip').addEventListener('click', () => { primeAudio(); switchToFreeTalk(); });
    $('srLangBtn').addEventListener('click', cycleSrLang);
    $('micStatus').addEventListener('click', () => {
      if (live.active) liveReplaceMicTrack();
      else if (!state.recording) openMicTest();
    });
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', () => {
        refreshMicDevices();
        if (state.inClass && !live.active) toast('마이크·이어폰 연결이 바뀌었어요. 다음 차례에 새 장치로 다시 들을게요.', 2200);
      });
    }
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
      if (live.active) {
        liveSendText('[System note: The student pressed Next. Give a very short reaction to what they said and ask one new, simple question.]', { hidden: true });
        return;
      }
      if (state.busy) return;
      if (state.recording) cancelRecording();
      const text = (state.finalText + ' ' + state.interimText).replace(/\s+/g, ' ').trim();
      if (text) sendMessage(text);
      else sendMessage('(next question)', { next: true });
    });

    $('againBtn').addEventListener('click', () => {
      primeAudio();
      primeMicInGesture();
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
      if (live.active || live.connecting || live.pc) liveStopSession({ skipComplete: true });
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
      if (data.live) {
        state.liveAvailable = Boolean(data.live.configured);
        if (typeof data.live.remaining === 'number') state.liveRemaining = data.live.remaining;
        if (typeof data.live.limit === 'number') state.liveLimit = data.live.limit;
      }
    } catch (e) {
      /* 헬스 체크 실패는 수업을 막지 않습니다 */
    }
    try {
      const r2 = await fetch('/api/live/status', { headers: { Accept: 'application/json' } });
      const d2 = await r2.json();
      if (d2 && d2.ok) {
        state.liveAvailable = Boolean(d2.available);
        if (typeof d2.remaining === 'number') state.liveRemaining = d2.remaining;
        if (typeof d2.limit === 'number') state.liveLimit = d2.limit;
      }
    } catch (e) { /* 무시 */ }
    renderLiveLobbyNote();
    refreshMicDevices();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
