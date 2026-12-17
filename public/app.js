/* ============================================================
   지윤 AI 화상 튜터 — 화면 동작 (v2: 실제 화상수업 UI + MP3 선생님 목소리)
   - 홈: 프로필 카드 그리드(지윤·채영·태영 + 추가 프로필), 영어/중국어 전환
   - 수업: 화상통화 프레임 + 공유 말풍선 + 다시 듣기/천천히 + 대답/말했어요 + 통화 툴바
   - 선생님 목소리: 서버 /api/tts MP3를 단일 <audio>로 재생 (제스처 안에서 미리 잠금 해제)
     오디오가 실패할 때만 speechSynthesis 로 폴백
   - 연속 음성인식(continuous + interim) 자막, 20분 타이머, PiP 내 카메라, 학습 기록(localStorage)
   ============================================================ */
(function () {
  'use strict';

  const D = window.TUTOR_DATA;
  const $ = (id) => document.getElementById(id);
  const STORE_KEY = 'jiyoonTutor.v1';
  const SESSION_MINUTES = 20;

  // iOS/Safari 오디오 잠금 해제용 짧은 무음 WAV (0.025초)
  const SILENT_WAV = 'data:audio/wav;base64,UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YZABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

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
    micAutoResume: false,
    recognition: null,
    finalText: '',
    interimText: '',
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
    voices: [],
    classToken: 0,
    sheetProfileId: null,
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

  function saveSettings() {
    store.settings.language = state.language;
    store.settings.profile = state.profileId;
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
  /** 중국어 수업에서는 이름을 중국어 독음으로 보여 주어 TTS가 자연스럽게 읽게 합니다. */
  function nameForLang(name, lang) {
    if (lang !== 'zh') return name;
    const map = { '지윤': '智允', '채영': '彩英', '태영': '泰英' };
    return map[name] || name;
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
    if (!grid) return;
    grid.innerHTML = '';
    profiles().forEach((p) => grid.appendChild(buildProfileCard(p)));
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
  function primeAudio() {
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

  function setTalking(on) {
    const stage = $('teacherStage');
    if (!stage) return;
    stage.classList.toggle('is-talking', Boolean(on));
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
    setTalking(false);
  }

  /** 오디오(MP3) 재생이 실패했을 때만 쓰는 speechSynthesis 폴백 */
  function speakFallback(text, opts, token) {
    const o = opts || {};
    const finish = () => {
      if (token !== state.speakToken) return;
      state.speaking = false;
      setTalking(false);
      if (o.onEnd) o.onEnd();
    };
    if (!synth) {
      state.speaking = true;
      setTalking(true);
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
    setTalking(true);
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
    setTalking(true);

    if (!clean) {
      state.speaking = false;
      setTalking(false);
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
      setTalking(false);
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

  /* ---------------------------------------------------------- 음성인식 (STT) */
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
    };

    rec.onerror = (event) => {
      const err = event && event.error;
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        state.wantListening = false;
        state.listening = false;
        renderMic();
        note('마이크 권한이 꺼져 있어요. 브라우저 주소창의 자물쇠 아이콘에서 마이크를 허용해 주세요. 대신 ⌨️ 직접 입력으로도 말할 수 있어요.');
      } else if (err === 'audio-capture') {
        note('마이크를 찾지 못했어요. 이어폰 마이크나 기기 마이크를 확인해 주세요.');
      } else if (err === 'network') {
        note('음성인식 서버에 연결이 잠시 끊겼어요. 다시 대답을 눌러 주세요.');
      }
      // 'no-speech', 'aborted' 는 무시하고 계속 듣습니다
    };

    rec.onend = () => {
      state.listening = false;
      renderMic();
      if (state.wantListening && state.inClass) {
        setTimeout(() => {
          if (!state.wantListening || !state.inClass) return;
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
    btn.classList.toggle('is-listening', state.listening);
    btn.setAttribute('aria-pressed', String(state.listening));
    btn.disabled = state.muted;
    if (label) label.textContent = state.listening ? '듣는 중…' : '대답...';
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

  function startListening() {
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
  }

  function stopListening(keepText) {
    state.wantListening = false;
    if (state.recognition) {
      try {
        state.recognition.stop();
      } catch (e) {
        /* 무시 */
      }
    }
    state.listening = false;
    renderMic();
    if (!keepText) {
      state.interimText = '';
      updateCaption();
    }
  }

  function updateCaption() {
    const box = $('liveCaption');
    const textEl = $('captionText');
    if (!box || !textEl) return;
    const finalText = state.finalText.trim();
    const interim = state.interimText.trim();
    const hasText = Boolean(finalText || interim);
    if (!state.listening && !hasText) {
      box.hidden = true;
    } else {
      box.hidden = false;
      const pieces = [];
      if (finalText) pieces.push(escapeHtml(finalText));
      if (interim) pieces.push(`<span class="ghost-text">${escapeHtml(interim)}</span>`);
      textEl.innerHTML = pieces.length ? pieces.join(' ') : '<span class="ghost-text">이제 편하게 말해 보세요…</span>';
    }
    $('sendBtn').disabled = !hasText || state.busy;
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

  /* ---------------------------------------------------------- 수업 시작/종료 */
  function beginClassFor(profileId) {
    primeAudio();
    state.profileId = profileId;
    saveSettings();
    if (state.pinRequired && !state.pin) {
      state.pendingStart = profileId;
      openPin();
      return;
    }
    startClass();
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
    state.remaining = SESSION_MINUTES * 60;
    state.timerPaused = false;
    state.warned = false;
    state.finalText = '';
    state.interimText = '';
    state.speaking = false;
    state.muted = false;

    // 수업 화면 세팅
    $('lessonTitle').textContent = lessonTitle(lang, lesson);
    $('lessonMeta').textContent = `${levelLabelFor(profile, lang)} · ${lessonMinutes(lesson)}분 · ${profile.name}의 수업`;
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
    $('timerText').textContent = formatTime(state.remaining);
    $('progressFill').style.width = '0%';
    $('timerChip').classList.remove('is-paused', 'is-low');
    $('textRow').hidden = true;
    $('kbBtn').classList.remove('is-on');
    $('soundTip').classList.remove('is-alert');
    stopCamera();

    $('lobby').hidden = true;
    $('summary').hidden = true;
    $('classroom').hidden = false;

    startTimer();
    saveSettings();

    const greeting = fillName(t.greeting, nameForLang(profile.name, lang));
    const opening = fillName(lesson.opening, nameForLang(profile.name, lang));
    const spoken = `${greeting} ${opening}`;
    setShareText(spoken);
    state.shareCurrentText = spoken;
    state.lastTeacherText = spoken;
    state.history.push({ role: 'teacher', text: spoken });

    playTeacher(spoken, {
      onEnd: () => {
        if (token !== state.classToken) return;
        if (!state.listening && !state.muted) {
          note('🎙️ 대답을 누르고 편하게 말해 보세요. 다 말했으면 ✓ 말했어요를 눌러요.');
        }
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
    stopCamera();
    state.listening = false;
    renderMic();

    const profile = currentProfile();
    const lang = state.language;
    const t = teacherFor(profile, lang);
    const lesson = currentLessonObj();
    const elapsedMin = Math.max(1, Math.round((SESSION_MINUTES * 60 - Math.max(0, state.remaining)) / 60));
    const stars = Math.max(1, Math.min(5, 1 + Math.floor(state.turns / 3) + (state.fixes === 0 && state.turns >= 3 ? 1 : 0)));
    recordProgress(stars);

    // 직접 고른 레슨을 마쳤으면 선택을 비워 다음 수업이 다음 레슨으로 이어지게 합니다.
    const key = `${profile.id}:${lang}`;
    if (store.settings.lessonByProfile[key] === state.lessonId) {
      delete store.settings.lessonByProfile[key];
      saveStore(store);
    }

    $('classroom').hidden = true;
    $('summary').hidden = false;
    $('summaryTitle').textContent = reason === 'time' ? '20분 수업 완료!' : '수업 끝!';
    $('summarySub').textContent = `${t.nameKo || t.name} · ${lessonTitle(lang, lesson)} · ${profile.name}`;
    $('summaryStars').innerHTML = Array.from({ length: 5 }, (_, i) => (i < stars ? '⭐' : '<span class="off">⭐</span>')).join('');
    $('statTurns').textContent = String(state.turns);
    $('statFixes').textContent = String(state.fixes);
    $('statHints').textContent = String(state.hints);
    $('statTime').textContent = `${elapsedMin}분`;
    $('summaryNote').textContent = state.turns === 0
      ? '다음에는 🎙️ 대답을 눌러 한 문장이라도 이야기해 보세요. 선생님이 기다리고 있어요.'
      : state.fixes > 0
      ? `오늘 고친 표현 ${state.fixes}개를 다음 수업에서 다시 써 보면 실력이 쌓여요.`
      : '오늘 문장이 아주 자연스러웠어요. 내일은 조금 더 길게 말해 볼까요?';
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
      studentName: nameForLang(profile.name, state.language),
      teacherName: t.aiName || t.name,
      lesson: { title: lesson.title, subtitle: lesson.subtitle, phrases: lesson.phrases || [] },
      hintUsed: state.hintUsedForTurn,
      history: state.history.slice(-12),
      message: text,
    };
    if (opts && opts.next) payload.action = 'next';

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify(payload),
    });

    if (res.status === 401) {
      openPin();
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

    if (!isNext) {
      addHistoryBubble('student', text);
      state.turns += 1;
      state.history.push({ role: 'student', text });
    }

    // 선생님 목소리를 마이크가 듣지 않도록 잠시 인식을 멈춥니다.
    const wasListening = state.wantListening;
    state.micAutoResume = wasListening && !state.muted;
    stopListening(false);
    state.finalText = '';
    state.interimText = '';
    if ($('textInput')) $('textInput').value = '';
    updateCaption();
    note('');

    const typing = addTyping();

    try {
      const data = await askTeacher(isNext ? '(next question)' : text, { next: isNext });
      typing.remove();
      applyReply(data, text);
    } catch (err) {
      typing.remove();
      state.busy = false;
      updateCaption();
      if (err && err.message === 'pin_required') {
        note('수업 PIN을 입력하면 다시 이야기할 수 있어요.');
        return;
      }
      note('AI 연결이 잠시 끊겼어요. ✓ 말했어요를 한 번 더 눌러 주세요. (계속 안 되면 새로고침)');
    }
  }

  function applyReply(data) {
    const reply = String(data.reply || '').trim();
    const praise = String(data.praise || '').trim();
    const correction = String(data.correction || '').trim();
    const hint = String(data.hint || '').trim();

    // 이전 선생님 말은 보낼 때 이미 기록으로 내렸습니다. 새 말을 공유 카드에 크게 보여 줍니다.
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

    if (correction) {
      state.fixes += 1;
      addCard('fix', '💡 이렇게 말하면 더 자연스러워요', correction, '따라 하지 않아도 괜찮아요. 다음에 내 말로 한 번 써 보세요.');
    }

    state.lastReply = { reply, hint, correction };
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
    scrollHistory();

    playTeacher(reply, {
      onEnd: () => {
        if (!state.inClass) return;
        if (state.micAutoResume) {
          state.micAutoResume = false;
          if (!state.muted) {
            startListening();
            toast('이제 대답해 보세요. 다 말하면 ✓ 말했어요!', 2000);
          }
        }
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
    addCard('hint', '💡 힌트 · 예시 답', fillName(hintText, nameForLang(currentProfile().name, state.language)), '그대로 읽지 않아도 괜찮아요. 내 상황에 맞게 바꿔 말해 보세요.');
  }

  function replayLast(slow) {
    primeAudio();
    if (!state.lastTeacherText) {
      toast('아직 다시 들을 말이 없어요.');
      return;
    }
    playTeacher(state.lastTeacherText, { slow: Boolean(slow) });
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

  /* ---------------------------------------------------------- 마이크 음소거 */
  function toggleMute() {
    state.muted = !state.muted;
    if (state.muted) stopListening(true);
    updateMuteUi();
    toast(state.muted ? '마이크를 껐어요. 다시 누르면 켜져요.' : '마이크를 켰어요.', 1800);
  }

  /* ---------------------------------------------------------- PIN */
  function openPin() {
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

    $('sheetClose').addEventListener('click', closeLessonSheet);
    $('lessonSheet').addEventListener('click', (e) => {
      if (e.target === $('lessonSheet')) closeLessonSheet();
    });

    $('micBtn').addEventListener('click', () => {
      primeAudio();
      if (state.muted) {
        toast('마이크가 꺼져 있어요. 아래 🎙️ 마이크 버튼을 눌러 켜 주세요.');
        return;
      }
      if (state.listening) {
        stopListening(true);
        toast('말한 내용을 확인하고 ✓ 말했어요를 눌러 주세요.', 2200);
      } else {
        startListening();
      }
    });

    $('sendBtn').addEventListener('click', () => {
      primeAudio();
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
      if (window.confirm('수업을 끝낼까요?')) endClass('manual');
    });
    $('nextBtn').addEventListener('click', () => {
      primeAudio();
      if (state.busy) return;
      const text = (state.finalText + ' ' + state.interimText).replace(/\s+/g, ' ').trim();
      if (text) sendMessage(text);
      else sendMessage('(next question)', { next: true });
    });

    $('againBtn').addEventListener('click', () => startClass());
    $('lobbyBtn').addEventListener('click', () => {
      $('summary').hidden = true;
      $('lobby').hidden = false;
      renderLobby();
    });

    $('pinOk').addEventListener('click', submitPin);
    $('pinCancel').addEventListener('click', () => { closePin(); state.pendingStart = null; });
    $('pinInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitPin();
    });

    // 어떤 버튼이든 첫 탭 순간에 <audio> 잠금을 풀어 둡니다.
    document.addEventListener('click', primeAudio, true);

    window.addEventListener('beforeunload', () => {
      stopSpeaking();
      stopListening(false);
      stopCamera();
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
    try {
      state.pin = sessionStorage.getItem('jiyoonTutor.pin') || '';
    } catch (e) {
      state.pin = '';
    }

    renderLobby();
    bind();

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
