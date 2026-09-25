# 가족 사진함

가족이 고른 사진만 올려 함께 보는 사진함이에요.
Supabase(데이터와 사진 저장)와 Vercel(웹사이트 호스팅)로 먼저 테스트하고, 나중에 집 미니PC로 옮길 수 있게 만들었어요.

- 구글 계정으로 로그인하고, 가족으로 등록된 이메일만 들어올 수 있어요.
- 사진을 올리면 찍은 날짜를 읽어서 행사 앨범(추석 등)이나 월별로 정리해요.
- 같은 사진을 두 번 올리면 건너뛰어요.
- 사진은 비공개 저장소에 들어가서 로그인한 가족만 볼 수 있어요.
- 빌드 과정이 없어요. 파일을 그대로 올리면 돼요.

## 파일 구성

| 파일 | 하는 일 |
|---|---|
| `index.html`, `style.css` | 화면 |
| `config.js` | **Supabase 주소와 키, 사진 저장 방식** ← 여기만 고치면 돼요 |
| `src/app.js` | 앱 동작 전체 |
| `src/exif.js` | 사진 속 촬영 날짜 읽기 |
| `src/image.js` | 사진 줄이기, 미리보기 만들기, 중복 확인 |
| `src/supabase.js` | Supabase 라이브러리 불러오기 |
| `supabase/schema.sql` | DB 테이블과 권한 규칙 |

---

## 1. Supabase 프로젝트 만들기 (5분)

1. [supabase.com](https://supabase.com)에 가입하고 **New project**를 누르세요.
   - Region은 **Northeast Asia (Seoul)**을 고르세요.
   - DB 비밀번호는 따로 적어 두세요. 나중에 미니PC로 옮길 때 필요해요.
2. 왼쪽 메뉴 **SQL Editor**를 열고 `supabase/schema.sql` 내용을 통째로 붙여 넣으세요.
3. 파일 맨 아래 이 부분을 **본인 구글 이메일과 이름**으로 바꾼 뒤 **Run**을 누르세요.
   ```sql
   values ('YOUR_EMAIL@gmail.com', '아빠', 'c1', true)
   ```
   이 사람이 관리자가 돼요. 나머지 가족은 앱의 설정 화면에서 추가해요.
4. **Project Settings → API**에서 두 값을 복사해 `config.js`에 넣으세요.
   - `Project URL` → `SUPABASE_URL`
   - `anon public` 키 → `SUPABASE_ANON_KEY`
   - ⚠️ `service_role` 키는 절대 넣지 마세요. 권한 규칙을 무시하는 관리자 키예요.

## 2. 구글 로그인 켜기 (10분)

### Google Cloud 쪽
1. [Google Cloud Console](https://console.cloud.google.com)에서 새 프로젝트를 만드세요. 이름은 예를 들어 `family-photos`로 하면 돼요.
2. **API 및 서비스 → OAuth 동의 화면**
   - 사용자 유형: **외부**
   - 앱 이름, 지원 이메일을 입력하세요.
   - **테스트 사용자**에 가족 구글 이메일을 모두 추가하세요. 테스트 모드에서는 여기 등록된 사람만 로그인할 수 있어요. 가족용이라면 테스트 모드 그대로 써도 돼요.
3. **사용자 인증 정보 → 사용자 인증 정보 만들기 → OAuth 클라이언트 ID**
   - 애플리케이션 유형: **웹 애플리케이션**
   - 승인된 리디렉션 URI에 아래 주소를 넣으세요.
     ```
     https://<내 프로젝트>.supabase.co/auth/v1/callback
     ```
     이 주소는 Supabase의 **Authentication → Sign In / Providers → Google** 화면에도 나와 있어요.
   - 만들어진 **클라이언트 ID**와 **클라이언트 보안 비밀번호**를 복사하세요.

### Supabase 쪽
1. **Authentication → Sign In / Providers → Google**을 켜고, 위에서 복사한 ID와 비밀번호를 넣으세요.
2. **Authentication → URL Configuration**에서 주소를 넣으세요.
   - **Site URL**: 배포한 주소 (예: `https://family-photos.vercel.app`). 배포 전이면 일단 `http://localhost:5500`
   - **Redirect URLs**에 추가:
     - `http://localhost:5500/**` (내 컴퓨터에서 테스트용)
     - `https://family-photos.vercel.app/**` (배포 주소)
     - `https://*-내vercel계정.vercel.app/**` (Vercel 미리보기 주소를 쓸 경우)

## 3. 내 컴퓨터에서 먼저 확인

폴더에서 아래 둘 중 하나를 실행하고 `http://localhost:5500`을 여세요.

```bash
python3 -m http.server 5500
# 또는
npx serve -l 5500 .
```

`index.html`을 더블클릭해서 열면 동작하지 않아요. 브라우저 보안 때문에 꼭 위처럼 주소로 열어야 해요.

## 4. Vercel에 올리기

**방법 A: GitHub 연결 (추천)**
1. 이 폴더를 GitHub 저장소(비공개 추천)에 올리세요.
2. Vercel → **Add New → Project** → 저장소를 고르세요.
3. 설정은 아래처럼 하세요.
   - Framework Preset: **Other**
   - Build Command: 비워 두기
   - Output Directory: 비워 두기 (루트 그대로)
4. **Deploy**를 누르면 끝이에요. 이후 GitHub에 올릴 때마다 자동으로 다시 배포돼요.

**방법 B: 명령어 한 줄**
```bash
npx vercel --prod
```

배포 주소가 정해지면 2단계의 Site URL과 Redirect URLs에 그 주소를 꼭 넣어 주세요.
빠뜨리면 로그인한 뒤 엉뚱한 주소로 돌아가요.

## 5. 가족 초대

1. 관리자 계정으로 로그인한 뒤 **설정 → 가족 추가**를 누르세요.
2. 이름, 구글 이메일, 색을 넣으세요.
3. 같은 이메일을 Google Cloud의 **테스트 사용자**에도 추가하세요. 테스트 모드일 때만 필요해요.
4. 가족에게 사이트 주소를 보내면 돼요. 휴대폰 브라우저에서 **홈 화면에 추가**를 하면 앱처럼 쓸 수 있어요.

---

## 무료 요금제에서 알아 둘 점

Supabase 무료 요금제 기준이에요 (2026년 9월 [가격 페이지](https://supabase.com/pricing) 확인).

| 항목 | 한도 | 이 앱에서는 |
|---|---|---|
| 파일 저장 공간 | 1GB | 줄인 사진 한 장이 보통 0.4~0.8MB라서 **1,500~2,000장** 정도 |
| 전송량 (egress) | 한 달 5GB | 사진을 볼 때마다 쓰여요. 목록에는 작은 미리보기만 보여서 아껴 써요 |
| 파일 하나 크기 | 50MB | 줄인 사진은 문제없어요. 원본 동영상은 안 돼요 |
| 쉬는 프로젝트 | **1주일 동안 안 쓰면 일시정지** | 대시보드에서 다시 켜면 돼요. 사진은 지워지지 않아요 |

- 앱의 **올리기 → 저장 공간**에서 얼마나 썼는지 볼 수 있어요.
- 더 필요하면 Pro 요금제가 월 25달러에 100GB예요. 하지만 미니PC로 옮길 계획이라면 굳이 필요 없어요.

### 사진 저장 방식 (`config.js`)

```js
KEEP_ORIGINAL: false,  // false: 긴 쪽 2048px JPG로 줄여서 저장 (무료 요금제용)
MAX_EDGE: 2048,
```

미니PC로 옮긴 뒤에는 `KEEP_ORIGINAL: true`로 바꾸면 원본 그대로 저장돼요.
미리보기(480px)는 어느 쪽이든 따로 만들어요.

### 아이폰 사진 (HEIC)

- **아이폰 사파리**에서 올리면 아이폰이 JPG로 바꿔서 넘겨줘서 잘 올라가요.
- **크롬(PC)**에서 HEIC 파일을 직접 고르면 "열 수 없는 형식"으로 건너뛰어요. 사진을 JPG로 내보낸 뒤 올려 주세요.

---

## 나중에 미니PC로 옮기기

Supabase는 오픈소스라서 미니PC에 그대로 설치할 수 있어요. **앱 코드는 그대로 두고 `config.js` 주소만 바꾸면 돼요.**

1. **미니PC에 Supabase 설치**: Docker로 공식 self-hosting 구성을 올려요 ([안내](https://supabase.com/docs/guides/self-hosting/docker)).
2. **DB 옮기기**: 미니PC의 Supabase에서 `schema.sql`을 실행한 뒤, 클라우드 DB의 데이터만 내려받아 넣어요.
   ```bash
   pg_dump "<클라우드 DB 주소>" --data-only --schema=public > data.sql
   psql "<미니PC DB 주소>" < data.sql
   ```
3. **사진 파일 옮기기**: `photos` 버킷의 파일을 같은 경로 그대로 복사해요. 경로가 DB에 저장돼 있어서 경로만 같으면 돼요. (옮길 때 스크립트를 따로 만들어 드릴게요.)
4. **웹사이트**: 이 폴더를 미니PC에서 그대로 띄우거나(Caddy, nginx 등), Vercel에 둔 채 `config.js` 주소만 미니PC로 바꿔도 돼요.
5. **밖에서 접속 + 구글 로그인**: 구글 로그인은 `https` 주소가 있어야 해요. **Cloudflare Tunnel**로 도메인을 연결하면 공유기 포트를 열지 않고도 `https`가 생겨요.
6. `config.js`에서 `KEEP_ORIGINAL: true`, `STORAGE_LIMIT_GB`는 디스크 크기에 맞게 바꿔요.

> 집 안에서 `http://192.168.x.x`로 열어도 사진 올리기와 중복 확인이 동작하도록 만들어 두었어요. 다만 구글 로그인 때문에 실제로는 https 주소로 쓰는 걸 추천해요.

---

## 권한 규칙 요약

| | 등록 안 된 사람 | 가족 | 관리자 |
|---|---|---|---|
| 사진 보기 · 올리기 | ✕ | ○ | ○ |
| 사진 지우기 · 장소 고치기 | ✕ | 내 사진만 (설정에서 '가족 누구나'로 변경 가능) | 같음 |
| 앨범 · 행사 기준 · 공통 설정 | ✕ | ○ | ○ |
| 가족 추가 · 수정 · 빼기 | ✕ | ✕ | ○ |

이 규칙은 앱 화면이 아니라 **DB 자체**에 걸려 있어요. 누가 앱을 고쳐서 요청을 보내도 막혀요.
