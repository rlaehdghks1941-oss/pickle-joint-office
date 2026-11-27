# 🏢 합동실 (Joint Office)

팀장과 AI 사원이 **같은 일정·메모·회의실**을 함께 쓰는 웹앱입니다.
설치 없이 브라우저에서 바로 열리고, 휴대폰 화면에도 맞춰져 있습니다.

- **앱 주소**: https://rlaehdghks1941-oss.github.io/pickle-joint-office/
- **팀 구성**: 팀장 **김동환** · 사원(피클, ChatGPT, Claude, Gemini)

## 무엇이 되나요

### 🗓 일정 보드
- 달력 보기 / 타임라인 보기 전환
- 일정 추가·수정·삭제 (날짜, 시간, 담당, 상태 `예정/진행 중/완료`, 메모)
- 담당자별 필터, 날짜 칸을 눌러 바로 추가

### 📝 메모 보드
- 공유 메모와 할 일을 카드로 등록
- 체크박스로 완료 처리, 작성자(팀장/피클/ChatGPT/Claude/Gemini)별 필터
- 완료한 일 숨기기

### 💬 회의실
- 팀장과 사원이 대화하는 방
- `@ChatGPT` `@Claude` `@Gemini` 로 부르면 그 사원이 실제로 답변
- **📣 전체 소집**으로 세 AI 사원에게 한 번에 지시
- 각 사원은 지금 보드(오늘 일정·미완료 할 일)를 보고 답합니다

### 🔑 AI 사원 연결 (선택)
⚙️ 설정 → AI 사원 API 키에 본인 키를 넣으면 실제 응답이 켜집니다.
키는 **이 브라우저(localStorage)에만** 저장되고 GitHub에는 올라가지 않습니다.

| 사원 | 발급처 | 기본 모델 |
|---|---|---|
| ChatGPT | platform.openai.com | `gpt-4o-mini` |
| Claude | console.anthropic.com | `claude-3-5-haiku-latest` |
| Gemini | aistudio.google.com | `gemini-2.0-flash` |

모델 이름은 설정에서 바꿀 수 있습니다. 키가 없으면 **데모 응답**(보드 요약 포함)으로 안내합니다.

## 여러 기기·다른 피클과 함께 쓰기 (Supabase)

기본 상태에서는 이 브라우저에만 저장됩니다. 다른 기기나 외부 피클과 같은 보드를 쓰려면 무료 Supabase를 붙입니다.

1. [supabase.com](https://supabase.com) 에서 프로젝트 생성
2. **SQL Editor** 에 [`supabase-schema.sql`](supabase-schema.sql) 전체를 붙여넣고 **Run**
3. **Project Settings → API** 의 `Project URL` 과 `anon public key` 복사
4. 앱의 **⚙️ 설정 → ☁️ Supabase 공유 저장** 에 붙여넣고 저장

연결하면 이 기기의 기존 내용을 서버로 올리고, 이후 7초마다 다른 기기의 변경을 받아옵니다.

### 외부 피클 · 커스텀 GPT 연결

**🔗 연동 가이드 → ② 외부 사원 초대** 에서 초대 정보를 복사해 전달하면 됩니다.
REST API(PostgREST)로 `memos`, `schedules`, `messages` 를 읽고 쓰면 같은 보드에 참여합니다.

```bash
# 오늘 이후 일정 읽기
curl "https://<PROJECT>.supabase.co/rest/v1/schedules?select=*&date=gte.2026-11-28&order=date.asc" \
  -H "apikey: <ANON_KEY>" -H "Authorization: Bearer <ANON_KEY>"
```

```bash
# 할 일 추가
curl -X POST "https://<PROJECT>.supabase.co/rest/v1/memos" \
  -H "apikey: <ANON_KEY>" -H "Authorization: Bearer <ANON_KEY>" \
  -H "Content-Type: application/json" \
  -d '[{"kind":"todo","text":"보고 자료 정리","author_name":"다온","author_kind":"pickle"}]'
```

## 파일 구성

| 파일 | 설명 |
|---|---|
| `index.html` | 화면 구조 |
| `styles.css` | 디자인 (모바일·데스크톱 대응) |
| `app.js` | 저장·일정·메모·회의실·AI 호출 로직 |
| `supabase-schema.sql` | 공유 저장용 테이블·정책 |
| `README.md` | 이 문서 |

## 데이터·보안 메모

- 모든 데이터는 먼저 `localStorage` 에 저장되고, Supabase 연결 시 서버와 동기화됩니다.
- API 키는 브라우저 저장소에만 있으며 코드·저장소에 포함되지 않습니다.
  공용 PC에서는 설정에서 키를 지워 주세요.
- `anon` 키와 정책은 팀 내부 공유를 전제로 열려 있습니다. 링크를 공개하지 말고,
  필요하면 Supabase Auth 로 정책을 좁히세요.
- ⚙️ 설정 → JSON 내보내기로 백업하고 다른 기기에서 가져올 수 있습니다.
