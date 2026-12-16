# 🎓 지윤 AI 화상 튜터 (jiyoon-ai-tutor)

**마이크로 말하면 AI 선생님이 바로 대답하는 영어·중국어 화상 회화 수업 웹앱**입니다.
20분 화상영어 수업을 대신할 수 있도록 실제 화상통화 화면처럼 만들었습니다.

- 선생님: **영어 Miss Lucy** 🇺🇸 / **중국어 샤오메이(小梅老师)** 🇨🇳
- 학생 프로필: 지윤 · 채영 · 태영 (이름 직접 입력도 가능)
- 난이도: 1단계(입문) ~ 5단계(고급)
- 수업: 어린이 A1 8개 · 성인 A2 8개 · 중국어 8개 · 자유 대화
- 실제 화상수업처럼: **20분 타이머**, **말할 때 파형**, **내 카메라 PiP**, 실시간 자막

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
| `GEMINI_MODEL` | ✕ | 기본 `gemini-3.5-flash-lite`. 실패하면 `gemini-3.8-flash` → `gemini-2.5-flash` → `gemini-flash-latest` 순으로 자동 재시도 |
| `GROQ_API_KEY` | △ | Gemini가 없거나 실패할 때 쓰는 무료 폴백 (`openai/gpt-oss-120b`) |
| `ACCESS_PIN` | ✕ | 가족 전용 PIN. 비우면 PIN 없이 열림, `off`도 비활성과 같음 |
| `RATE_LIMIT_MAX` | ✕ | IP당 10분에 허용할 대화 수 (기본 60) |
| `TRUST_PROXY` | ✕ | Render에서는 `1` 유지 |

---

## 2. 수업 사용법

1. **언어 → 학생 → 난이도 → 수업** 순서로 고르고 **수업 시작**을 누릅니다.
2. 선생님이 먼저 인사하고 질문합니다. (말할 때 파형이 움직여요)
3. **🎤 말하기**를 누르고 편하게 말합니다. 말하는 동안 **실시간 자막**이 아래에 뜹니다.
4. 다 말했으면 **전송**을 누릅니다. ← *전송을 눌러야만 AI에게 전달됩니다.*
5. 선생님이 칭찬 → 필요할 때만 부드러운 교정 → 다음 질문 순서로 대답합니다.

| 버튼 | 하는 일 |
| --- | --- |
| 🎤 **말하기** | 연속 음성인식 시작/정지 (쉬어도 끊기지 않고 계속 받아요) |
| **전송** | 인식된 문장을 AI 선생님께 보냄 |
| ⌨️ **입력** | 마이크가 안 될 때 키보드로 입력 (영어·중국어·한국어 모두 가능) |
| 💡 **힌트** | 예시 답을 **누를 때만** 보여 줌 (먼저 보이지 않아요) |
| 🐢 **0.85x** | 선생님 마지막 말을 천천히 다시 |
| 🔊 **다시** | 선생님 마지막 말을 보통 속도로 다시 |
| 📷 **PiP** | 내 카메라 켜기/끄기 (권한이 없으면 조용히 넘어갑니다) |
| ⏱ **타이머** | 누르면 20분 타이머 일시정지/재개 |
| ✕ | 수업 끝 → 별점과 오늘 기록 |

- 마이크가 **선생님 목소리를 듣지 않도록**, 전송하면 인식을 잠시 멈추고 선생님이 말을 마치면 다시 켜집니다.
- 선생님은 **레벨에 맞춰 짧게** 말합니다. 1~2단계는 3~7단어, 5단계는 자연스러운 속도.
- **따라 말하기 지시는 하지 않습니다.** 학생이 자기 말로 답하도록 질문으로 이끕니다.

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
npm run smoke              # 서버·정적 파일·응답 형식·PIN 동작 (29개 확인)
node scripts/llm-mock-test.mjs   # Gemini/Groq 연동·JSON 파싱·폴백 (31개 확인)
```

`/api/health?probe=1` 을 열면 **실제 키가 살아 있는지**까지 확인합니다(키 값은 노출되지 않음).

---

## 4. API

### `POST /api/chat`

```json
{
  "language": "en",
  "level": 3,
  "studentName": "지윤",
  "teacherName": "Miss Lucy",
  "lesson": { "title": "Free Talk", "subtitle": "자유 대화", "phrases": ["weekend"] },
  "history": [{ "role": "teacher", "text": "What did you do today?" }],
  "message": "I went to the market.",
  "hintUsed": false
}
```

응답:

```json
{
  "ok": true,
  "reply": "Nice work! You went to the market. What did you buy there?",
  "praise": "Nice work!",
  "correction": "",
  "followUpQuestion": "What did you buy there?",
  "hint": "I bought some fruit and vegetables. (과일과 채소를 샀어요.)",
  "source": "gemini:gemini-3.5-flash-lite",
  "degraded": false
}
```

### `GET /api/health`

서비스 상태, 키 설정 여부(`configured`), 사용 모델, PIN 사용 여부를 알려 줍니다. **키 값은 절대 내려가지 않습니다.**

---

## 5. 파일 구조

```
server.js                 Express 서버 · /api/chat · /api/health · PIN · 요청 제한
public/index.html         화상수업 화면 (선생님 초상 SVG, 타이머, PiP, 대화 패널)
public/app.js             음성인식·TTS·타이머·카메라·학습 기록
public/curriculum.js      선생님 페르소나 · 레벨 · 레슨 24개
public/styles.css         100dvh 모바일 화상통화 레이아웃
render.yaml               Render Blueprint
scripts/smoke-test.mjs    로컬 검증
scripts/llm-mock-test.mjs LLM 연동 계약 테스트 (키 불필요)
```

---

## 6. 개인정보 · 안전

- API 키는 **서버에만** 있고 브라우저로 내려가지 않습니다.
- 대화 내용은 **서버에 저장하지 않습니다**(요청 처리 후 바로 사라짐). 학습 기록(별점·발화 수)은 **그 기기 브라우저(localStorage)**에만 남습니다.
- `ACCESS_PIN`을 설정하면 가족 외에는 수업을 시작할 수 없습니다.
- IP당 요청 수를 제한해 무료 API 할당량이 하루에 소진되는 것을 막습니다.

## 7. 알려진 제약

- **음성인식**은 Chrome·Edge·Safari(최신)에서 가장 잘 됩니다. 지원하지 않는 브라우저에서는 ⌨️ 입력으로 대체됩니다.
- **중국어 음성**이 기기에 없으면 소리가 나오지 않을 수 있습니다. 아이폰은 `설정 > 손쉬운 사용 > 콘텐츠 말하기 > 음성`에서 중국어 음성을 내려받으세요.
- **Gemini 모델이 막힐 때**: 배포 후 `https://<주소>/api/health?probe=1` 을 열어 확인하세요. 모델이 "신규 사용자에게 제공되지 않음"으로 나오면 Render 환경변수 `GEMINI_MODEL` 을 계정에서 실제로 열리는 모델로 바꾸면 됩니다. (서버가 `gemini-3.5-flash-lite → gemini-3.8-flash → gemini-2.5-flash → gemini-flash-latest` 순서로 자동 재시도하고, 모두 실패하면 Groq로 넘어갑니다)
- 무료 플랜 서버는 잠들 수 있어 첫 접속이 느립니다.
- 마이크·카메라는 **HTTPS**(Render 주소)에서만 허용됩니다. `localhost`도 허용됩니다.
