/* ============================================================
   지윤 AI 화상 튜터 — 화면 동작
   - 연속 음성인식(continuous + interim) 자막, 전송 버튼을 눌러야만 AI에게 전달
   - Web Speech TTS (en-US / zh-CN), 0.85x 천천히 / 다시 듣기
   - 20분 수업 타이머, PiP 내 카메라, 힌트 토글, 학습 기록(localStorage)
   ============================================================ */
(function () {
  'use strict';

  const D = window.TUTOR_DATA;
  const $ = (id) => document.getElementById(id);
  const STORE_KEY = 'jiyoonTutor.v1';
  const SESSION_MINUTES = 20;

  const synth = window.speechSynthesis || null;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  const state = {
    language: 'en',
    profile: '지윤',
    level: 3,
    lessonId: 'free',
    inClass: false,
    messages: [],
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
    speaking: false,
    speakToken: 0,
    lastTeacherText: '',
    lastReply: null,
    hintUsedForTurn: false,
    busy: false,
    pin: '',
    pinRequired: false,
    voices: [],
    zhVoiceWarned: false,
    classToken: 0,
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
  store.progress = store.progress || {};

  function saveSettings() {
    store.settings = {
      language: state.language,
      profile: state.profile,
      level: state.level,
      lessonByLang: Object.assign({}, store.settings.lessonByLang, { [state.language]: state.lessonId }),
    };
    saveStore(store);
  }

  function progressFor(profile, lang, lessonId) {
    const p = store.progress[profile] || {};
    return p[`${lang}:${lessonId}`] || null;
  }
  function recordProgress(stars) {
    store.progress[state.profile] = store.progress[state.profile] || {};
    const key = `${state.language}:${state.lessonId}`;
    const prev = store.progress[state.profile][key] || { stars: 0, turns: 0 };
    store.progress[state.profile][key] = {
      stars: Math.max(prev.stars || 0, stars),
      turns: (prev.turns || 0) + state.turns,
      lastAt: new Date().toISOString(),
    };
    saveStore(store);
  }

  /* ---------------------------------------------------------- 도우미 */
  function teacher() {
    return D.TEACHERS[state.language];
  }
  function lessonsOf(lang) {
    return D.LESSONS[lang] || [];
  }
  function currentLesson() {
    const found = lessonsOf(state.language).find((l) => l.id === state.lessonId);
    return found || D.FREE_TALK[state.language];
  }
  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function fillName(text) {
    return String(text || '').replace(/\{name\}/g, state.profile);
  }
  let toastTimer = null;
  function toast(text, ms) {
    const el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, ms || 2600);
  }
  function note(text) {
    const el = $('ctlNote');
    if (!text) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.hidden = false;
  }

  /* ---------------------------------------------------------- 로비 렌더 */
  function renderProfiles() {
    const row = $('profileRow');
    row.innerHTML = '';
    D.PROFILES.forEach((p) => {
      const btn = document.createElement('button');
      btn.className = 'chip' + (p.id === state.profile ? ' is-active' : '');
      btn.type = 'button';
      btn.innerHTML = `<span class="chip-emoji">${p.emoji}</span>${escapeHtml(p.name)}`;
      btn.onclick = () => {
        state.profile = p.id;
        saveSettings();
        renderProfiles();
        updateStartLabel();
      };
      row.appendChild(btn);
    });
    if (!D.PROFILES.some((p) => p.id === state.profile)) {
      const btn = document.createElement('button');
      btn.className = 'chip is-active';
      btn.type = 'button';
      btn.innerHTML = `<span class="chip-emoji">🙂</span>${escapeHtml(state.profile)}`;
      row.appendChild(btn);
    }
  }

  function renderLevels() {
    const row = $('levelRow');
    row.innerHTML = '';
    D.LEVELS.forEach((lv) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'level-btn' + (lv.id === state.level ? ' is-active' : '');
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(lv.id === state.level));
      btn.innerHTML = `<strong>${lv.id}단계</strong><span>${lv.exam}</span>`;
      btn.onclick = () => {
        state.level = lv.id;
        saveSettings();
        renderLevels();
        updateStartLabel();
      };
      row.appendChild(btn);
    });
    const lv = D.LEVELS.find((l) => l.id === state.level);
    $('levelNote').textContent = lv ? `${lv.name} · ${lv.desc}` : '';
  }

  function renderLessons() {
    const wrap = $('lessonList');
    wrap.innerHTML = '';

    const free = D.FREE_TALK[state.language];
    const freeCard = document.createElement('button');
    freeCard.type = 'button';
    freeCard.className = 'lesson-card free' + (state.lessonId === 'free' ? ' is-active' : '');
    const freeProgress = progressFor(state.profile, state.language, 'free');
    freeCard.innerHTML = `
      <span class="lc-title">${escapeHtml(free.title)} <span style="opacity:.6">·</span> ${escapeHtml(free.subtitle)}</span>
      <span class="lc-sub">오늘 하고 싶은 이야기로 자유롭게</span>
      <span class="lc-stars">${freeProgress && freeProgress.stars ? '⭐'.repeat(freeProgress.stars) : ''}</span>`;
    freeCard.onclick = () => selectLesson('free');
    wrap.appendChild(freeCard);

    const groups = [
      { key: 'kids', label: '어린이 · 말하기 중심 (A1)' },
      { key: 'adult', label: '성인 · 실전 회화 (A2 이상)' },
    ];
    groups.forEach((g) => {
      const items = lessonsOf(state.language).filter((l) => l.stage === g.key);
      if (!items.length) return;
      const title = document.createElement('p');
      title.className = 'lesson-group-title';
      title.textContent = g.label;
      wrap.appendChild(title);
      const grid = document.createElement('div');
      grid.className = 'lesson-grid';
      items.forEach((l) => {
        const pr = progressFor(state.profile, state.language, l.id);
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'lesson-card' + (state.lessonId === l.id ? ' is-active' : '');
        card.innerHTML = `
          <span class="lc-title">${escapeHtml(l.title)}</span>
          <span class="lc-sub">${escapeHtml(l.subtitle)}</span>
          <span class="lc-stars">${pr && pr.stars ? '⭐'.repeat(pr.stars) : ''}</span>`;
        card.onclick = () => selectLesson(l.id);
        grid.appendChild(card);
      });
      wrap.appendChild(grid);
    });
  }

  function selectLesson(id) {
    state.lessonId = id;
    saveSettings();
    renderLessons();
    updateStartLabel();
  }

  function updateStartLabel() {
    const t = teacher();
    const lv = D.LEVELS.find((l) => l.id === state.level);
    const lesson = currentLesson();
    $('startSub').textContent = `${t.nameKo || t.name} · ${lv ? lv.id + '단계' : ''} · ${lesson.title}`;
  }

  function setLanguage(lang) {
    state.language = lang;
    document.body.classList.toggle('lang-en', lang === 'en');
    document.body.classList.toggle('lang-zh', lang === 'zh');
    document.querySelectorAll('.lang-card').forEach((c) => {
      const on = c.dataset.lang === lang;
      c.classList.toggle('is-active', on);
      c.setAttribute('aria-checked', String(on));
    });
    const saved = (store.settings.lessonByLang || {})[lang];
    if (saved && (saved === 'free' || lessonsOf(lang).some((l) => l.id === saved))) {
      state.lessonId = saved;
    } else {
      state.lessonId = 'free';
    }
    saveSettings();
    renderLessons();
    updateStartLabel();
  }

  /* ---------------------------------------------------------- 음성: TTS */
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
    const st = $('stageStatus');
    if (st) {
      st.innerHTML = on ? '<i class="dot"></i>말하는 중…' : (state.listening ? '<i class="dot"></i>내 말을 듣는 중' : '<i class="dot"></i>듣고 있어요');
    }
  }

  function stopSpeaking() {
    state.speakToken += 1;
    state.speaking = false;
    if (synth) {
      try {
        synth.cancel();
      } catch (e) {
        /* 무시 */
      }
    }
    setTalking(false);
  }

  /**
   * 선생님 말을 한 문장씩 끊어 재생합니다.
   * @param {string} text
   * @param {{rate?:number, onEnd?:Function}} opts
   */
  function speak(text, opts) {
    const o = opts || {};
    const rate = o.rate || 0.9;
    const lang = teacher().lang;
    stopSpeaking();
    const token = state.speakToken;

    const done = () => {
      if (token !== state.speakToken) return;
      state.speaking = false;
      setTalking(false);
      if (o.onEnd) o.onEnd();
    };

    if (!synth) {
      setTalking(true);
      setTimeout(done, Math.min(7000, 900 + String(text).length * 55));
      return;
    }

    const sentences = splitSentences(text);
    if (!sentences.length) {
      done();
      return;
    }
    const voice = pickVoice(lang);
    if (lang === 'zh-CN' && !voice && !state.zhVoiceWarned) {
      state.zhVoiceWarned = true;
      toast('이 기기에 중국어 음성이 없어요. 아이폰은 설정 > 손쉬운 사용 > 콘텐츠 말하기에서 중국어 음성을 내려받을 수 있어요.', 5200);
    }

    state.speaking = true;
    setTalking(true);
    let index = 0;

    const speakNext = () => {
      if (token !== state.speakToken) return;
      if (index >= sentences.length) {
        done();
        return;
      }
      const sentence = sentences[index++];
      const utter = new SpeechSynthesisUtterance(sentence);
      utter.lang = lang;
      utter.rate = rate;
      utter.pitch = teacher().id === 'lucy' ? 1.06 : 1.1;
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

    // cancel 직후 바로 speak하면 무시되는 브라우저가 있어 살짝 기다립니다.
    setTimeout(speakNext, 60);
  }

  /* ---------------------------------------------------------- 음성: STT */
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
        note('마이크 권한이 꺼져 있어요. 브라우저 주소창의 자물쇠 아이콘에서 마이크를 허용해 주세요. 대신 아래 ⌨️ 입력으로도 말할 수 있어요.');
      } else if (err === 'audio-capture') {
        note('마이크를 찾지 못했어요. 이어폰 마이크나 기기 마이크를 확인해 주세요.');
      } else if (err === 'network') {
        note('음성인식 서버에 연결이 잠시 끊겼어요. 다시 말하기를 눌러 주세요.');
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
    if (label) label.textContent = state.listening ? '듣는 중…' : '말하기';
    if ($('stageStatus')) {
      $('stageStatus').innerHTML = state.speaking
        ? '<i class="dot"></i>말하는 중…'
        : state.listening
        ? '<i class="dot"></i>내 말을 듣는 중'
        : '<i class="dot"></i>듣고 있어요';
    }
  }

  function startListening() {
    if (!state.inClass) return;
    if (!SR) {
      note('이 브라우저는 음성인식을 지원하지 않아요. 아래 ⌨️ 입력으로 이야기해 주세요. (아이폰은 Safari, 안드로이드는 Chrome 권장)');
      $('textRow').hidden = false;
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

  /* ---------------------------------------------------------- 말풍선 */
  function scrollBoard() {
    const board = $('bubbles');
    if (board) board.scrollTop = board.scrollHeight;
  }

  function addBubble(role, text, opts) {
    const o = opts || {};
    const wrap = document.createElement('div');
    wrap.className = `bubble ${role}` + (o.interim ? ' is-interim' : '');
    let html = '';
    if (o.tag) html += `<span class="bubble-tag">${escapeHtml(o.tag)}</span>`;
    html += escapeHtml(text);
    if (o.ko) html += `<span class="bubble-ko">${escapeHtml(o.ko)}</span>`;
    wrap.innerHTML = html;
    $('bubbles').appendChild(wrap);
    scrollBoard();
    return wrap;
  }

  function addTyping() {
    const wrap = document.createElement('div');
    wrap.className = 'bubble teacher';
    wrap.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    $('bubbles').appendChild(wrap);
    scrollBoard();
    return wrap;
  }

  function addCard(kind, label, text, tip) {
    const wrap = document.createElement('div');
    wrap.className = `play-card ${kind}`;
    wrap.innerHTML = `<span class="pc-label">${escapeHtml(label)}</span><span class="fix-quote">${escapeHtml(text)}</span>` +
      (tip ? `<span class="pc-hint-tip">${escapeHtml(tip)}</span>` : '');
    $('bubbles').appendChild(wrap);
    scrollBoard();
    return wrap;
  }

  function removeHintCard() {
    const old = document.querySelectorAll('.play-card.hint');
    old.forEach((el) => el.remove());
  }

  /* ---------------------------------------------------------- 수업 시작/종료 */
  function startClass() {
    const token = ++state.classToken;
    state.inClass = true;
    state.turns = 0;
    state.fixes = 0;
    state.hints = 0;
    state.history = [];
    state.messages = [];
    state.lastReply = null;
    state.lastTeacherText = '';
    state.hintUsedForTurn = false;
    state.busy = false;
    state.remaining = SESSION_MINUTES * 60;
    state.timerPaused = false;
    state.warned = false;
    state.finalText = '';
    state.interimText = '';
    state.speaking = false;

    document.body.classList.toggle('lang-en', state.language === 'en');
    document.body.classList.toggle('lang-zh', state.language === 'zh');

    const t = teacher();
    const lesson = currentLesson();
    const lv = D.LEVELS.find((l) => l.id === state.level);

    $('stageName').textContent = t.name;
    $('lessonChip').textContent = lesson.title;
    $('levelChip').textContent = lv ? `${lv.id}단계 ${lv.name}` : '';
    $('studentChip').textContent = state.profile;
    $('bubbles').innerHTML = '';
    note('');
    $('micBtn').disabled = false;
    renderMic();

    $('lobby').hidden = true;
    $('summary').hidden = true;
    $('classroom').hidden = false;

    $('timerText').textContent = formatTime(state.remaining);
    $('timerChip').classList.remove('is-paused', 'is-low');
    startTimer();

    const greeting = fillName(t.greeting);
    const opening = fillName(lesson.opening);
    const spoken = `${greeting} ${opening}`;
    addBubble('teacher', greeting, { ko: state.language === 'zh' ? '안녕하세요, ' + state.profile + '! 저는 샤오메이 선생님이에요. 오늘 만나서 반가워요.' : '안녕, ' + state.profile + '! 나는 루시 선생님이야. 오늘 만나서 정말 반가워.' });
    addBubble('teacher', opening, { ko: lesson.openingKo });
    state.lastTeacherText = spoken;
    state.history.push({ role: 'teacher', text: spoken });

    // iOS Safari: 첫 사용자 동작 안에서 음성 잠금을 풀어 둡니다(무음 1회).
    if (synth) {
      try {
        const unlock = new SpeechSynthesisUtterance(' ');
        unlock.volume = 0;
        unlock.rate = 1;
        synth.speak(unlock);
      } catch (e) {
        /* 무시 */
      }
    }

    speak(spoken, {
      rate: 0.9,
      onEnd: () => {
        if (token !== state.classToken) return;
        if (!state.listening) note('🎤 말하기를 누르고 편하게 대답해 보세요. 다 말했으면 전송을 눌러요.');
      },
    });
    saveSettings();
  }

  function formatTime(sec) {
    const m = Math.floor(Math.max(0, sec) / 60);
    const s = Math.max(0, sec) % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function startTimer() {
    clearInterval(state.timerId);
    state.timerId = setInterval(() => {
      if (state.timerPaused) return;
      state.remaining -= 1;
      const el = $('timerText');
      if (el) el.textContent = formatTime(state.remaining);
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

    const elapsedMin = Math.max(1, Math.round((SESSION_MINUTES * 60 - Math.max(0, state.remaining)) / 60));
    const stars = Math.max(1, Math.min(5, 1 + Math.floor(state.turns / 3) + (state.fixes === 0 && state.turns >= 3 ? 1 : 0)));
    recordProgress(stars);

    $('classroom').hidden = true;
    $('summary').hidden = false;
    $('summaryTitle').textContent = reason === 'time' ? '20분 수업 완료!' : '수업 끝!';
    $('summarySub').textContent = `${teacher().nameKo || teacher().name} · ${currentLesson().title} · ${state.profile}`;
    $('summaryStars').innerHTML = Array.from({ length: 5 }, (_, i) => (i < stars ? '⭐' : '<span class="off">⭐</span>')).join('');
    $('statTurns').textContent = String(state.turns);
    $('statFixes').textContent = String(state.fixes);
    $('statHints').textContent = String(state.hints);
    $('statTime').textContent = `${elapsedMin}분`;
    $('summaryNote').textContent = state.turns === 0
      ? '다음에는 🎤 말하기를 눌러 한 문장이라도 이야기해 보세요. 선생님이 기다리고 있어요.'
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

  async function askTeacher(text) {
    const lesson = currentLesson();
    const payload = {
      language: state.language,
      level: state.level,
      studentName: state.profile,
      teacherName: teacher().name,
      lesson: { title: lesson.title, subtitle: lesson.subtitle, phrases: lesson.phrases || [] },
      hintUsed: state.hintUsedForTurn,
      history: state.history.slice(-12),
      message: text,
    };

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

  async function sendMessage(rawText) {
    const text = String(rawText || '').trim();
    if (!text) {
      toast('먼저 말해 주세요. 🎤를 누르고 이야기한 뒤 전송을 눌러요.');
      return;
    }
    if (state.busy) return;

    state.busy = true;
    $('sendBtn').disabled = true;
    removeHintCard();

    addBubble('student', text);
    state.turns += 1;
    state.history.push({ role: 'student', text });

    // 선생님 목소리를 마이크가 듣지 않도록 잠시 인식을 멈춥니다.
    const wasListening = state.wantListening;
    state.micAutoResume = wasListening;
    stopListening(false);
    state.finalText = '';
    state.interimText = '';
    if ($('textInput')) $('textInput').value = '';
    updateCaption();

    const typing = addTyping();

    try {
      const data = await askTeacher(text);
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
      note('AI 연결이 잠시 끊겼어요. 전송을 한 번 더 눌러 주세요. (계속 안 되면 새로고침)');
    }
  }

  function applyReply(data, studentText) {
    const reply = String(data.reply || '').trim();
    const praise = String(data.praise || '').trim();
    const correction = String(data.correction || '').trim();
    const hint = String(data.hint || '').trim();

    const showTag = praise && reply.toLowerCase().indexOf(praise.toLowerCase()) === -1;
    addBubble('teacher', reply, { tag: showTag ? `👍 ${praise}` : '' });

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

    speak(reply, {
      rate: 0.9,
      onEnd: () => {
        if (!state.inClass) return;
        if (state.micAutoResume) {
          state.micAutoResume = false;
          startListening();
          toast('이제 대답해 보세요. 다 말하면 전송!', 2000);
        }
      },
    });
  }

  function showHint() {
    const reply = state.lastReply;
    const lesson = currentLesson();
    const hintText = (reply && reply.hint) || lesson.hint;
    if (!hintText) {
      toast('아직 힌트가 없어요. 선생님 질문을 먼저 들어 보세요.');
      return;
    }
    removeHintCard();
    state.hints += 1;
    state.hintUsedForTurn = true;
    addCard('hint', '💡 힌트 · 예시 답', hintText, '그대로 읽지 않아도 괜찮아요. 내 상황에 맞게 바꿔 말해 보세요.');
  }

  function replayLast(rate) {
    if (!state.lastTeacherText) {
      toast('아직 다시 들을 말이 없어요.');
      return;
    }
    speak(state.lastTeacherText, { rate });
  }

  /* ---------------------------------------------------------- 카메라 */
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
      $('pip').classList.add('is-on');
      $('camBtn').textContent = '🚫';
      $('camBtn').setAttribute('aria-label', '내 카메라 끄기');
      state.cameraOn = true;
    } catch (err) {
      state.cameraOn = false;
      $('pip').classList.remove('is-on');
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
    if ($('pip')) $('pip').classList.remove('is-on');
    if ($('camBtn')) {
      $('camBtn').textContent = '📷';
      $('camBtn').setAttribute('aria-label', '내 카메라 켜기');
    }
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
    if (!state.inClass) startClass();
  }

  /* ---------------------------------------------------------- 이벤트 연결 */
  function bind() {
    document.querySelectorAll('.lang-card').forEach((card) => {
      card.addEventListener('click', () => setLanguage(card.dataset.lang));
    });

    $('nameApply').addEventListener('click', () => {
      const value = $('customName').value.trim();
      if (!value) {
        toast('이름을 먼저 입력해 주세요.');
        return;
      }
      state.profile = value.slice(0, 12);
      $('customName').value = '';
      saveSettings();
      renderProfiles();
      renderLessons();
      updateStartLabel();
    });
    $('customName').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('nameApply').click();
    });

    $('startBtn').addEventListener('click', () => {
      if (state.pinRequired && !state.pin) {
        openPin();
        return;
      }
      startClass();
    });

    $('micBtn').addEventListener('click', () => {
      if (state.listening) {
        stopListening(true);
        toast('말한 내용을 확인하고 전송을 눌러 주세요.', 2200);
      } else {
        if (synth) {
          // iOS/Safari에서 첫 사용자 동작에서 오디오를 풀어 둡니다.
          try {
            synth.resume();
          } catch (e) {
            /* 무시 */
          }
        }
        startListening();
      }
    });

    $('sendBtn').addEventListener('click', () => {
      const text = (state.finalText + ' ' + state.interimText).replace(/\s+/g, ' ').trim();
      if (!text) {
        toast('먼저 말해 주세요. 🎤를 누르고 이야기한 뒤 전송을 눌러요.');
        return;
      }
      sendMessage(text);
    });

    $('hintBtn').addEventListener('click', showHint);
    $('slowBtn').addEventListener('click', () => replayLast(0.85));
    $('replayBtn').addEventListener('click', () => replayLast(1));

    $('kbBtn').addEventListener('click', () => {
      const row = $('textRow');
      row.hidden = !row.hidden;
      $('kbBtn').classList.toggle('is-on', !row.hidden);
      if (!row.hidden) $('textInput').focus();
    });

    $('textSend').addEventListener('click', () => {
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

    $('camBtn').addEventListener('click', toggleCamera);
    $('timerChip').addEventListener('click', toggleTimerPause);
    $('endBtn').addEventListener('click', () => {
      if (window.confirm('수업을 끝낼까요?')) endClass('manual');
    });

    $('againBtn').addEventListener('click', () => startClass());
    $('lobbyBtn').addEventListener('click', () => {
      $('summary').hidden = true;
      $('lobby').hidden = false;
      renderLessons();
      updateStartLabel();
    });

    $('pinOk').addEventListener('click', submitPin);
    $('pinCancel').addEventListener('click', closePin);
    $('pinInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitPin();
    });

    window.addEventListener('beforeunload', () => {
      stopSpeaking();
      stopListening(false);
      stopCamera();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && state.speaking && state.inClass) {
        // 화면을 벗어나면 TTS가 끊기는 브라우저가 있어 상태만 정리합니다.
        stopSpeaking();
      }
    });
  }

  /* ---------------------------------------------------------- 초기화 */
  async function init() {
    const s = store.settings || {};
    state.language = s.language === 'zh' ? 'zh' : 'en';
    state.profile = s.profile || '지윤';
    state.level = Math.min(5, Math.max(1, Number(s.level) || 3));
    state.lessonId = (s.lessonByLang && s.lessonByLang[state.language]) || 'free';
    try {
      state.pin = sessionStorage.getItem('jiyoonTutor.pin') || '';
    } catch (e) {
      state.pin = '';
    }

    setLanguage(state.language);
    renderProfiles();
    renderLevels();
    renderLessons();
    updateStartLabel();
    bind();
    if (!SR) {
      note('이 브라우저는 음성인식을 지원하지 않아요. ⌨️ 입력으로 대화할 수 있어요.');
    }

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
