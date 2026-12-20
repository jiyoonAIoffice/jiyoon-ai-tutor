# 🎓 지윤 AI 화상 튜터 (jiyoon-ai-tutor)

**실제 선생님과 실시간 화상수업하는 느낌의 AI 영어·중국어 화상 회화 웹앱**입니다.
20분 화상영어 수업을 대신할 수 있도록 실제 웹캠 화상통화 화면처럼 만들었습니다. (현재 **v3.0.0**)

- ⚡ **v3.0 실시간 전화영어(Gemini Live 1 · WebRTC)**: 수업을 시작하면 먼저 Gemini Live 1 실시간 통화로 연결해 끼어들기·자동 VAD·실시간 전사 말풍선으로 전화영어처럼 대화합니다. 서버(`POST /api/live/token`)가 `store:false` 세션과 interaction-scoped 단기 토큰만 발급하고 API 키는 절대 내려보내지 않습니다. 전사된 대화는 그대로 기존 `/api/report` 성적표·교정노트·플래시카드로 이어집니다. **하루 20회 무료 한도**(서버 카운터 + Google 429 감지)에 닿거나 WebRTC·마이크 연결이 실패하면 안내 후 **기존 무료 턴제 모드(Groq/Edge TTS)로 자동 폴백**하고 화면 배지(`⚡ 실시간 전화영어` / `🎙 일반 턴제 모드`)로 현재 모드를 표시합니다.
- 🎙 **v3.0 마이크 P0 수정**: iOS Safari `navigator.audioSession` 우회(`auto` → `getUserMedia` → `play-and-record`, TTS 중엔 트랙 정리 후 `playback` → `auto`), `enumerateDevices` 마이크 장치 선택 + 실제 잡힌 `track.label`·dBFS 음량 미터, `devicechange`/`track.onmute`/`onended` 감지 후 재획득, 수업 전 **마이크 테스트 모달**(장치명·음량 막대·dBFS 확인), 적응형 VAD(첫 0.5초 소음 실측 → `max(0.010, noise×3)` + 무음 시 1회 자동 재시도), 브라우저 음성인식 폴백 언어 선택(🌐 버튼)·자동 재시도
- 💬 **v3.0 자유 대화·이름 영구 저장**: 로비 카드와 수업 화면 상단에 "💬 자유 대화" 칩을 상시 노출해 언제든 수업 밖 주제로 전환할 수 있고, 기본 프로필(지윤·채영·태영)도 ✏️ 버튼으로 이름을 바꿀 수 있습니다. 대화 중 이름을 정정하면(`correctedStudentName`) `store.settings.nameByProfile`에 영구 저장되어 다음 수업·로비·성적표에 계속 반영됩니다.

- 🔁 **손 안 대는 자동 대화(Hands-free, 기본 ON)**: 선생님이 말을 마치면 마이크가 자동으로 켜지고, 말을 멈추면(무음 1.8초 감지) 녹음을 끝내 **Groq Whisper(`/api/stt`, 자동 언어 감지 + 이름 힌트 + 환각 필터)**로 정확히 받아 적어 이어서 대답합니다. 실패하거나 결과가 이상하면 Gemini 오디오 전사로 보조하고, 그래도 안 되면 브라우저 음성인식으로 자동 폴백
- 🧠 **v2.1 진짜 대화 이해력**: 오늘 레슨 주제는 배경일 뿐, 학생이 **방금 한 말의 구체적 내용·의도·감정에 먼저 직접 반응**합니다. 이름을 정정하면 바로 사과하고 새 이름으로 부르며(`correctedStudentName`) 그 세션과 성적표에까지 새 이름을 씁니다. 한국어로 물어보면 먼저 끝까지 해결해 주고, 억지 칭찬(Good job!)은 쓰지 않습니다. 실시간 대화는 1순위 **Groq `openai/gpt-oss-120b`**(실측 0.5~2초대), 2순위 Gemini(`gemini-3.8-flash` → 바로 쓸 수 있는 `gemini-3.5-flash-lite` → 기타 · 과부하/타임아웃 모델은 30분 쿨다운)
- 🇰🇷 **한국어 혼용 발화 OK**: "내 이름이 틀렸어요", "천천히 말해줘"처럼 한국어를 섞어 말해도 그대로 받아 적고, 한국어 메모로 뜻/설명을 화면에 보여 줍니다
- 🎥 **실제 화상통화 느낌**: 말하는 중/듣고 있어요/생각 중... 상태 배지, 말/듣기 글로우 링, 목소리·마이크 음량에 맞춰 움직이는 파형
- 📝 **실시간 교정 노트(Ringle식)**: 내가 한 말 → 더 자연스러운 원어민 표현 + 한국어 이유 + 🔊 듣기 (데스크톱 오른쪽 패널 / 모바일 탭 드로어)
- 📘 **오늘의 교재**: Learn → Practice → Apply 핵심 표현(탭하면 🔊) + 말하기 미션 3개(표현을 쓰면 자동 체크)
- 📊 **수업 후 AI 성적표**: 정확성·유창성·어휘·자연스러움 4영역 점수·레이더 차트, 오늘의 교정 문장, 다음 수업 미션, 뒤집어 보는 **복습 플래시카드** — `localStorage`에 저장되어 홈의 **지난 성적표**에서 다시 볼 수 있음

- 홈: **누가 수업할까요?** 프로필 카드 그리드 — 지윤(A2 성인 회화 · Teacher Mia) · 채영(A1 말하기 중심 · Teacher Emma) · 태영(A1 말하기 중심 · Teacher Lily), 중국어로 바꾸면 Teacher 샤오메이(小美) · 프로필 추가 가능
- 선생님: 영어 **Teacher Emma / Teacher Mia / Teacher Lily** 🇺🇸, 중국어 **Teacher 샤오메이** 🇨🇳 — 실제 사람 같은 선생님 사진 4장(`public/images/teacher-*.png`)
- 난이도: 1단계(입문) ~ 5단계(고급) · 수업: 어린이 A1 8개 · 성인 A2 8개 · 중국어 8개 · 자유 대화
- 선생님 목소리: 서버 **`/api/tts`** 가 만들어 주는 실제 MP3(자연스러운 사람 목소리)를 단일 `<audio>`로 재생 — 모바일 Safari에서도 소리가 들립니다. 실패할 때만 `speechSynthesis` 폴백
- 실제 화상수업처럼: **20분 타이머 · 진행 바**, 말할 때 움직이는 **오디오 이퀄라이저**, **공유 말풍선 + 🔊 다시 듣기 / 🐢 천천히**, **🎙️ 대답... / ✓ 말했어요 / 다음 →**, 마이크·카메라·통화 종료 툴바, 내 카메라 PiP, 실시간 자막

---

## 1. Render에 배포하기 (3단계, 5분)

1. **GitHub 저장소 확인** — 이 저장소가 GitHub에 있어야 합니다.
   `https://github.com/jiyoonAIoffice/jiyoon-ai-tutor`
2. **Render에서 Blueprint 배포**
   - [Render 대시보드](https://dashboard.render.com/) → **New +** → **Blueprint**
   - GitHub 계정 연결 후 `jiyoonAIoffice/jiyoon-ai-tutor` 선택 → **Apply**
   - 루트의 `render.yaml`이 Web Service·헬스체크·환경변수를 자동으로 잡아 줍니다.
3. **AI 키 입력** (배포 화면의 Environment에서)
   - `GEMINI_API_KEY` — [Google AI Studio](https://aistudio.google.com/apikey)에서 **무료** 발급 (권장)
   - `GROQ_API_KEY` — [Groq Console](https://console.groq.com/keys)에서 **무료** 발급 (Gemini가 막힐 때 자동 폴백)
   - 둘 중 **하나만** 있어도 수업이 됩니다. → **Save** 하면 자동 재배포됩니다.

배포가 끝나면 `https://jiyoon-ai-tutor.onrender.com` 같은 주소가 생깁니다.
휴대폰 브라우저에서 열고 **홈 화면에 추가**하면 앱처럼 쓸 수 있어요.

> 무료 플랜은 15분간 접속이 없으면 잠들어서 **첫 접속에 30~60초** 걸립니다.
> 수업 전에 미리 한 번 열어 두면 좋습니다.

### 환경변수

| 이름 | 필수 | 설명 |
| --- | --- | --- |
| `GEMINI_API_KEY` | △ | Google AI Studio 무료 키. 가장 먼저 사용 |
| `GEMINI_MODEL` | ✕ | Gemini 폴백 모델 지정(기본 **`gemini-3.8-flash`**). 실패하면 `gemini-3.5-flash-lite` → `gemini-3.6-flash` → `gemini-3.5-flash` → `gemini-flash-latest` → `gemini-2.5-flash` 순으로 자동 재시도. (환경변수에 lite 모델을 넣어도 폴백 목록 뒤로 미룹니다. 실시간 대화·성적표는 Groq `openai/gpt-oss-120b`를 먼저 쓰고 Gemini는 폴백입니다) |
| `GROQ_API_KEY` | △ | Gemini가 없거나 실패할 때 쓰는 무료 폴백 (`openai/gpt-oss-120b`) |
| `ACCESS_PIN` | ✕ | 가족 전용 PIN. 비우면 PIN 없이 열림, `off`도 비활성과 같음 |
| `RATE_LIMIT_MAX` | ✕ | IP당 10분에 허용할 대화 수 (기본 60) |
| `TTS_RATE_LIMIT_MAX` | ✕ | IP당 10분에 허용할 TTS 요청 수 (기본 360) |
| `TTS_ENGINE` | ✕ | 비우면 Edge 신경망 목소리 우선(실패 시 Google 폴백), `google` 로 강제 가능 |
| `STT_RATE_LIMIT_MAX` | ✕ | IP당 10분에 허용할 음성인식(/api/stt) 요청 수 (기본 240) |
| `GROQ_STT_MODEL` | ✕ | Groq Whisper 모델 (기본 `whisper-large-v3-turbo`) |
| `STT_MAX_BYTES` | ✕ | 녹음 최대 크기 바이트 (기본 6MB) |
| `TRUST_PROXY` | ✕ | Render에서는 `1` 유지 |

---

## 2. 수업 사용법

1. 홈에서 **영어/중국어**를 고르고, 자기 이름 카드(**지윤 · 채영 · 태영**)의 주황색 **▶ 수업 시작**을 누릅니다.
   - 카드의 **다음 수업 / 바꾸기**를 누르면 난이도와 레슨을 바꿀 수 있어요.
   - **＋ 프로필 추가**로 가족 이름을 더 만들 수 있어요.
2. 선생님이 먼저 인사하고 질문합니다. (말할 때 화상 프레임의 노란 이퀄라이저가 움직여요)
3. 주황색 **🎙️ 대답...**을 누르고 편하게 말합니다. 말하는 동안 **실시간 자막**이 뜹니다.
4. 다 말했으면 **✓ 말했어요**를 누릅니다. ← *이 버튼을 눌러야만 AI에게 전달됩니다.*
5. 선생님이 칭찬 → 필요할 때만 부드러운 교정 → 다음 질문 순서로 대답합니다.

| 버튼 | 하는 일 |
| --- | --- |
| 🎙️ **대답...** | 연속 음성인식 시작/정지 (쉬어도 끊기지 않고 계속 받아요) |
| ✓ **말했어요** | 인식된 문장을 AI 선생님께 보냄 |
| 🔊 **다시 듣기** | 선생님 마지막 말을 MP3로 다시 재생 |
| 🐢 **천천히** | 선생님 마지막 말을 느리게(0.72x) 다시 재생 |
| 💡 **힌트** | 예시 답을 **누를 때만** 보여 줌 (먼저 보이지 않아요) |
| ⌨️ **직접 입력** | 마이크가 안 될 때 키보드로 입력 (영어·중국어·한국어 모두 가능) |
| 맨 아래 🎙️ | 마이크 음소거 (켜고 끄기) |
| 맨 아래 📷 | 내 카메라 켜기/끄기 → 화상 프레임 구석에 내 얼굴 PiP |
| 맨 아래 📞 | 통화 종료 → 별점과 오늘 기록 |
| 노란 **다음 →** | 대답을 안 했으면 선생님이 다음 질문을 이어서 물어요 (대답이 있으면 그 문장을 보냄) |
| ⏱ **타이머** | 누르면 20분 타이머 일시정지/재개 |

- 마이크가 **선생님 목소리를 듣지 않도록**, 보내면 인식을 잠시 멈추고 선생님이 말을 마치면 다시 켜집니다.
- 선생님은 **레벨에 맞춰 짧게** 말합니다. 1~2단계는 3~7단어, 5단계는 자연스러운 속도.
- **따라 말하기 지시는 하지 않습니다.** 학생이 자기 말로 답하도록 질문으로 이끕니다.
- **한국어로 말해도 됩니다** (예: “내 이름이 틀렸어요. 채영이에요”, “천천히 말해줘”). 선생님이 먼저 그 요청을 해결하고, 한국어 설명은 `🇰🇷 한국어 메모` 카드로 보여 줍니다. 이름을 정정하면 그 수업 내내 새 이름으로 부르고 성적표에도 반영합니다.
- 내가 한 말은 말풍선에 `🎙 내가 한 말` 태그로 표시됩니다.
- 소리가 안 들리면 화면의 안내대로 **기기 음량 / 무음모드**를 확인해 주세요.

---

## 3. 로컬에서 실행

```bash
npm install
GEMINI_API_KEY=발급받은키 npm start
# http://localhost:3000
```

키 없이도 실행됩니다(이때는 기본 응답 모드로 화면·마이크·타이머를 시험할 수 있어요).

### 검증 스크립트

```bash
npm run smoke              # 서버·정적 파일·응답 형식·TTS MP3·STT/성적표 폴백·PIN 동작 (89개 확인)
node scripts/llm-mock-test.mjs   # Groq 1순위·Gemini 폴백·프롬프트·이름 정정·paraphrase·mission_hit·/api/report·/api/stt(자동언어·환각/반향필터·Gemini 보조)·진단 프로브 목업 (104개 확인)
```

`/api/health?probe=1` 을 열면 **실제 키가 살아 있는지**까지 확인합니다(키 값은 노출되지 않음).

---

## 4. API

### `GET|POST /api/tts`

선생님 목소리 MP3를 실제로 만들어 내려 줍니다. (1순위: Microsoft Edge 신경망 목소리 `msedge-tts`, 2순위: Google 번역 TTS 키 불필요 폴백)

```
GET /api/tts?lang=en&text=Hello&voice=mia
GET /api/tts?lang=zh&text=你好&slow=1
```

- `lang`: `en` 또는 `zh` (필수) · `text`: 읽을 문장 (최대 500자) · `voice`: `emma|mia|lily|xiaomei` (선택)
- `slow=1`: 천천히(0.72x) · 응답: `audio/mpeg` + `X-TTS-Provider`, `X-TTS-Voice`, `X-TTS-Rate`
- 같은 문장은 메모리 캐시에서 즉시 재응답합니다.
- 환경변수 `TTS_ENGINE=google` 으로 Google 폴백을 강제할 수 있습니다.

### `POST /api/chat`

아래 JSON으로 보내며, `"action": "next"` 를 보내면 학생 대답 없이 선생님이 다음 질문을 이어서 물어 봅니다.

```json
{
  "language": "en",
  "level": 3,
  "studentName": "지윤",
  "teacherName": "Miss Lucy",
  "lesson": { "title": "Free Talk", "subtitle": "자유 대화", "phrases": ["weekend"], "missions": [{ "text": "주말에 한 일 말해 보세요", "key": "weekend" }] },
  "history": [{ "role": "teacher", "text": "What did you do today?" }],
  "message": "I went to the market.",
  "hintUsed": false,
  "missionsDone": []
}
```

응답(기존 필드 유지 + v2.0 `paraphrase`, `mission_hit`, `korean_note` + v2.1 `correctedStudentName` 추가):

```json
{
  "ok": true,
  "reply": "Nice work! You went to the market. What did you buy there?",
  "praise": "Nice work!",
  "correction": "",
  "followUpQuestion": "What did you buy there?",
  "hint": "I bought some fruit and vegetables. (과일과 채소를 샀어요.)",
  "paraphrase": { "original": "I went to the market.", "natural": "I stopped by the market.", "reason_ko": "원어민은 가볍게 들를 때 stop by를 자주 써요." },
  "mission_hit": 0,
  "korean_note": "",
  "correctedStudentName": "",
  "source": "groq:openai/gpt-oss-120b",
  "degraded": false
}
```

- `praise` 는 상황에 맞는 진심 어린 칭찬이 있을 때만 채워지고, 없으면 빈 문자열입니다.
- 학생이 이름을 정정하면 `correctedStudentName`(영어 수업은 로마자, 중국어 수업은 한자)이 채워지고, 프론트가 그 세션 이름과 성적표 이름을 바로 바꿉니다.

### `POST /api/stt`

고정확도 음성인식(Groq Whisper, **자동 언어 감지**). `requirePin` 보호 + IP 요청 제한. base64 JSON 또는 raw 오디오 본문을 받습니다.

```json
{ "audioBase64": "data:audio/webm;base64,...", "mimeType": "audio/webm", "language": "en", "studentName": "지윤" }
```

- v2.1: `language` 를 강제하지 않고 **자동 감지**하며, `prompt` 에 수업 언어 + 한국어 혼용 가능성 + 학생 이름(지윤/채영/태영, Jiyoon/Chaeyoung/Taeyoung)을 힌트로 보냅니다.
- Whisper 특유의 무음 환각(`Thank you.`, `Thanks for watching`, `MBC`, `字幕`, `시청해주셔서 감사합니다` 등)·타임스탬프(`00:01`)·**프롬프트 반향**(한국어만 말할 때 prompt 문장을 그대로 지어내는 현상)은 걸러냅니다.
- 걸러지거나 자동 감지가 엉뚱한 언어로 가면: ② **짧은 이름 전용 프롬프트**로 자동 재시도 → ③ 프롬프트 없이 자동 → ④ 목표 언어 강제 → ⑤ **Gemini 오디오 전사**(`provider: "gemini-audio:<모델>"`, 빠른 lite 우선) 순으로 확인합니다.
- 전사가 정말 없을 때는 `{ "ok": true, "text": "", "filtered": true }` 를 돌려 화면이 “잘 안 들렸어요. 다시 말해 주세요”를 안내하게 합니다.
- 성공: `{ "ok": true, "text": "...", "provider": "groq-whisper", "language": "en" }` (환각으로 걸러지면 `text: ""`, `filtered: true`)
- 모든 경로가 실패하면 200 `{ "ok": false, "fallback": true }` → 프론트가 브라우저 `SpeechRecognition` 으로 자동 폴백
- 최대 오디오 6MB, 빈 오디오 400, 초과 413

### `POST /api/report`

수업 후 4영역 AI 성적표. `requirePin` 보호 + IP 요청 제한.

```json
{ "language": "en", "level": 3, "studentName": "지윤", "lesson": { "title": "...", "phrases": [], "missions": [], "steps": {} }, "history": [], "durationSec": 640 }
```

응답: `scores { accuracy, fluency, vocabulary, naturalness, overall }` (0-100), `summary_ko`, `corrections` (최대 5개 `{said, better, reason_ko}`), `key_expressions` (3-4개 `{expr, meaning_ko, example}`), `next_mission_ko`. Gemini → Groq 순으로 시도하고, 둘 다 실패하거나 대화가 아주 짧으면 결정적 휴리스틱 성적표(`source: "heuristic-fallback"`, `degraded: true`)로 절대 깨지지 않습니다.

### `GET /api/health`

서비스 상태, 키 설정 여부(`configured`), 사용 모델, PIN 사용 여부를 알려 줍니다. **키 값은 절대 내려가지 않습니다.**

---

## 5. 파일 구조

```
server.js                 Express 서버 · /api/chat · /api/tts(MP3) · /api/stt(Groq Whisper) · /api/report · /api/health · PIN · 요청 제한
public/index.html         홈(프로필 카드 그리드) + 화상수업 화면(화상 프레임, 공유 말풍선, 통화 툴바)
public/app.js             화면 전환 · MP3 오디오 재생(<audio> 잠금 해제) · 음성인식 · 타이머 · 카메라 · 학습 기록
public/curriculum.js      선생님 4명(사진·음성) · 프로필 · 레벨 · 레슨 24개
public/styles.css         홈(밝은 민트 카드) + 수업(딥틸 화상통화) 레이아웃
public/images/teacher-*.png  선생님 실제 사진 4장 (emma / mia / lily / xiaomei)
render.yaml               Render Blueprint
scripts/smoke-test.mjs    로컬 검증 (API·TTS·이미지 포함)
scripts/llm-mock-test.mjs LLM 연동 계약 테스트 (키 불필요)
scripts/live-mock-test.mjs Gemini Live 1 계약 테스트 (토큰·한도·폴백·WebRTC 중계, 키 불필요)
```

---

## 6. 개인정보 · 안전

- API 키는 **서버에만** 있고 브라우저로 내려가지 않습니다. Gemini Live 은 서버가 만든 **interaction-scoped 단기 토큰(`auth_tokens/...`, 60분)** 만 WebRTC 연결에 쓰고 수업이 끝나면 폐기합니다.
- Live 세션은 `store:false`(저장 안 함)로 요청하며, 일일 무료 한도(기본 20회, `LIVE_DAILY_LIMIT`)를 서버에서 세어 넘으면 429로 일반 턴제 모드 폴백을 안내합니다. (Render 무료 플랜은 15분 유휴 후 잠들 수 있고 재시작 시 메모리 카운터가 초기화되지만, Google의 하루 20세션 한도가 최종 방어선입니다 → 429 시 자동 폴백)
- `/api/health?probe=live` 로 Render의 `GEMINI_API_KEY`로 실제 Live 세션·토큰이 발급되는지 진단할 수 있습니다(카운터 미증가, 토큰 전체 미노출).
- 대화 내용은 **서버에 저장하지 않습니다**(요청 처리 후 바로 사라짐). 학습 기록(별점·발화 수)은 **그 기기 브라우저(localStorage)**에만 남습니다.
- `ACCESS_PIN`을 설정하면 가족 외에는 수업을 시작할 수 없습니다.
- IP당 요청 수를 제한해 무료 API 할당량이 하루에 소진되는 것을 막습니다.

## 7. 알려진 제약

- **음성인식**은 Chrome·Edge·Safari(최신)에서 가장 잘 됩니다. 지원하지 않는 브라우저에서는 ⌨️ 직접 입력으로 대체됩니다.
- 선생님 목소리는 서버가 만든 **MP3**(`/api/tts`)로 재생하므로 기기에 중국어 음성을 설치하지 않아도 들립니다. 서버 TTS가 모두 실패할 때만 기기 `speechSynthesis`로 폴백합니다.
- 아이폰 **무음 모드**에서는 웹 오디오가 들리지 않을 수 있으니 벨소리 스위치를 켜고 음량을 확인해 주세요.
- **Gemini 모델이 막힐 때**: 배포 후 `https://<주소>/api/health?probe=1` 로 현재 응답 경로를, `?probe=gemini&timeout=8000` 으로 모델별 성공/지연(`probe.models`), `?probe=groq` 로 Groq 지연을 확인할 수 있습니다. 과부하/타임아웃 모델은 30분간 뒤로 미뤄지고, 실시간 대화는 Groq `openai/gpt-oss-120b`가 1순위라 Gemini가 느려도 수업은 끊기지 않습니다. Render 환경변수 `GEMINI_MODEL` 로 계정에서 열리는 다른 모델을 지정할 수 있습니다.
- **Groq 무료 한도**: `openai/gpt-oss-120b`는 무료 플랜에서 분당 10회 · 하루 100회 · 분당 8,000토큰 제한이 있습니다(2026-12 기준). 한도를 넘겨 429가 오면 서버가 자동으로 Gemini 폴백으로 넘어가니 수업은 이어집니다. 수업이 많을 때는 `reasoning_effort: low`와 짧은 프롬프트로 토큰을 아끼고 있습니다.
- 무료 플랜 서버는 잠들 수 있어 첫 접속이 느립니다.
- 마이크·카메라는 **HTTPS**(Render 주소)에서만 허용됩니다. `localhost`도 허용됩니다.
