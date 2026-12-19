# 📈 투자 현황판 — 웹 대시보드

Pickle 앱을 열지 않고도 집 PC·휴대폰 브라우저에서 `투자 현황판`을 열어 실시간 시세를 확인할 수 있도록 만든 개인용 웹 대시보드입니다.

- **프론트엔드**: 정적 HTML/CSS/JS (`index.html`) — Vercel·Netlify 루트 `/`에서 서빙
- **백엔드**: Vercel Serverless Functions (`api/load.js`, `api/quotes.js`) 및 Netlify Functions (`netlify/functions/load.js`, `netlify/functions/quotes.js`) — npm 의존성 0개, Node.js 18+ 내장 `fetch` 사용
- **저장소**: Public (`John-Choi218/investment-dashboard`)
- **비밀번호 잠금**: 없음 — 링크를 아는 사람이면 열 수 있으므로 주소 공유에 주의하세요. 검색엔진에는 `noindex` 헤더가 적용됩니다.

## 폴더 구조

```text
investment-dashboard-web/
├── index.html           # 대시보드 화면 (기존 미니앱 index.html을 단독 실행용으로 조정)
├── api/
│   ├── load.js          # GET /api/load   — 초기 시세 로드 (Vercel)
│   └── quotes.js        # GET /api/quotes — 새로고침 시세 (Vercel)
├── netlify.toml         # Netlify 빌드·리다이렉트(/api/* → /.netlify/functions/*)·헤더 설정
├── netlify/functions/
│   ├── load.js          # GET /api/load   — 초기 시세 로드 (Netlify Functions v1)
│   └── quotes.js        # GET /api/quotes — 새로고침 시세 (Netlify Functions v1)
├── lib/
│   └── quotes.js        # 네이버·야후 시세 조회, 폴백, 인메모리 캐시
├── test/
│   └── quotes.test.js   # 로컬 스모크 테스트 (node --test)
├── package.json
├── vercel.json
└── .gitignore
```

## 실시간 시세 API

`GET /api/load`, `GET /api/quotes` 모두 아래 8개 필드를 담은 JSON을 반환합니다.

| 필드 | 의미 | 출처 |
|---|---|---|
| `kschdPx`, `kschdPrev` | K-SCHD(458730) 현재가·전일종가 | 네이버증권 실시간 API, 실패 시 Yahoo `458730.KS` |
| `schdPx`, `schdPrev` | SCHD 현재가·전일종가 | Yahoo Finance `SCHD` |
| `tqqqPx`, `tqqqPrev` | TQQQ 현재가·전일종가 | Yahoo Finance `TQQQ` |
| `fx`, `fxPrev` | USD/KRW 환율·전일종가 | Yahoo Finance `KRW=X` |

- 원본 `app.py`와 같은 계산식과 기본값(`DEFAULTS`)을 사용합니다.
- 상승/하락 방향과 변동폭으로 전일종가를 계산하고, 일부 조회가 실패하면 이전 성공 값·기본값으로 폴백합니다.
- Vercel 응답 헤더는 `Cache-Control: public, s-maxage=15, stale-while-revalidate=30`, Netlify 응답 헤더는 `Cache-Control: public, max-age=15`로 15초 동안 캐시를 재사용합니다.
- Netlify Functions는 `netlify.toml`의 리다이렉트로 `/api/load`·`/api/quotes` 요청을 각각 `/.netlify/functions/load`·`/.netlify/functions/quotes`로 전달받습니다.

## Vercel 배포 방법 (약 2분)

1. https://vercel.com/new 접속 → **Import Git Repository**에서 `John-Choi218/investment-dashboard` 선택
   (목록에 안 보이면 Vercel의 GitHub 앱 권한에서 해당 저장소 접근을 허용해 주세요.)
2. 프로젝트 설정:
   - **Framework Preset**: `Other`
   - **Root Directory**: `./`
   - **Build Command**: 비워 둠 (Override 활성화 후 빈 값)
   - **Output Directory**: 비워 둠 (루트 디렉터리 서빙)
   - **Environment Variables**: 없음
3. **Deploy** 클릭 → 1~2분 뒤 `https://investment-dashboard-xxxx.vercel.app` 주소가 생성됩니다.
4. 생성된 주소를 PC·휴대폰 브라우저에서 열면 `/api/load`로 실시간 시세를 불러옵니다. **시세 새로고침** 버튼은 `/api/quotes`를 호출합니다.

## Netlify 배포 방법 (약 2분)

1. https://app.netlify.com/start 접속 → **GitHub** 선택 → `John-Choi218/investment-dashboard` 저장소 선택
   (목록에 안 보이면 Netlify의 GitHub 앱 권한에서 해당 저장소 접근을 허용해 주세요.)
2. 별도 설정 없이 **Deploy** 클릭 — 저장소의 `netlify.toml`이 자동으로 적용됩니다.
   - **Publish directory**: `.`
   - **Functions directory**: `netlify/functions`
   - **Build command**: 없음 (정적 파일 그대로 배포)
   - **Environment Variables**: 없음
3. 1~2분 뒤 `https://<사이트이름>.netlify.app` 주소가 생성됩니다.
4. 생성된 주소를 PC·휴대폰 브라우저에서 열면 `/api/load`로 실시간 시세를 불러옵니다. **시세 새로고침** 버튼은 `/api/quotes`를 호출합니다.

## 로컬에서 테스트

Node.js 18 이상이 필요합니다. 외부 패키지는 설치할 필요 없습니다.

```bash
npm test
```

테스트는 네이버 상승/하락 계산, Yahoo 폴백, 전체 8개 필드 응답, 일부 실패 시 기본값 폴백, `/api/load`·`/api/quotes` 핸들러의 200 응답과 캐시 헤더, Netlify Functions 핸들러의 200 응답·오류 시 500·비GET 405 응답을 확인합니다.

## 참고

- 기본 보유 수량·투자 원금은 `investment.xlsx` 마지막 기록(K-SCHD 7,221주, SCHD 2,052주, TQQQ 537주, 원금 181,508,416원)을 기준으로 합니다.
- 화면에서 `수량·원금 수정`으로 바꾼 값은 기기의 브라우저 `localStorage`에만 저장되므로 PC와 휴대폰 값은 서로 별개입니다.
- 원본 미니앱 소스 `mini-apps/investment-dashboard/`는 수정하지 않았습니다.
- 배당금·과거 평가액·자금 출처 메모는 기존 미니앱에 들어 있던 정적 기록을 그대로 옮겼습니다.
