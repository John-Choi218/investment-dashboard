# 📈 투자 현황판 — 웹 대시보드

Pickle 앱을 열지 않고도 집 PC·휴대폰 브라우저에서 `투자 현황판`을 열어 실시간 시세를 확인할 수 있도록 만든 개인용 웹 대시보드입니다.

- **프론트엔드**: 정적 HTML/CSS/JS (`index.html`) — Vercel·Netlify 루트 `/`에서 서빙
- **백엔드**: Vercel Serverless Functions (`api/load.js`, `api/quotes.js`) 및 Netlify Functions (`netlify/functions/load.js`, `netlify/functions/quotes.js`) — npm 의존성 0개, Node.js 18+ 내장 `fetch`·`zlib` 사용
- **실시간 시트 연동**: 환경 변수 `DRIVE_FILE_ID`에 구글 드라이브 `investment.xlsx` 파일 ID를 넣으면, `/api/load`·`/api/quotes`가 5초 캐시로 시트를 내려받아 포트폴리오 JSON을 함께 반환합니다.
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
│   ├── quotes.js        # 네이버·야후 시세 조회, 폴백, 인메모리 캐시
│   └── sheet.js         # 구글 드라이브 .xlsx 다운로드·ZIP/XML 파싱 (외부 의존성 0)
├── test/
│   ├── quotes.test.js   # 시세·API 테스트 (node --test)
│   ├── netlify.test.js  # Netlify Functions 테스트 (node --test)
│   ├── sheet.test.js    # .xlsx 파싱·Drive 연동 테스트 (node --test)
│   └── csv.test.js      # index.html 내장 CSV 파서 테스트 (node --test)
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

> **하나은행 실시간 환율 (프론트엔드)**: `index.html`은 구글 시트의 `GOOGLEFINANCE` 환율로 먼저 갱신한 뒤, 네이버 금융 환율 계산기 API(`u1=keb`, 하나은행 고시환율)를 5초 타임아웃으로 조회해 성공하면 현재 환율(`fx`)을 덮어씁니다. 실패 시에는 시트 환율로 폴백하며, 화면에는 `하나은행 환율 1,334.3원` 또는 `환율 1,334.3원`으로 출처가 표시됩니다.

- 원본 `app.py`와 같은 계산식과 기본값(`DEFAULTS`)을 사용합니다.
- 상승/하락 방향과 변동폭으로 전일종가를 계산하고, 일부 조회가 실패하면 이전 성공 값·기본값으로 폴백합니다.
- Vercel 응답 헤더는 `Cache-Control: public, s-maxage=5, stale-while-revalidate=10`, Netlify 응답 헤더는 `Cache-Control: public, max-age=5`로 5초 동안 캐시를 재사용합니다(시트 수정 내용이 새로고침에 바로 보이도록 짧게 유지).
- Netlify Functions는 `netlify.toml`의 리다이렉트로 `/api/load`·`/api/quotes` 요청을 각각 `/.netlify/functions/load`·`/.netlify/functions/quotes`로 전달받습니다.

## 실시간 구글 드라이브 시트 연동 (`DRIVE_FILE_ID`)

환경 변수 `DRIVE_FILE_ID`가 있으면 두 API 모두 시세와 함께 최신 `investment.xlsx`의 포트폴리오를 내려줍니다.

- 다운로드 주소: `https://drive.google.com/uc?export=download&id=${DRIVE_FILE_ID}` (약 8초 타임아웃, 리다이렉트 따라감)
- 파싱: Node 내장 `zlib`로 ZIP(중앙 디렉터리)을 읽고 `xl/workbook.xml`·`xl/_rels/workbook.xml.rels`·`xl/sharedStrings.xml`·`investment` 시트 XML에서 값을 추출합니다. npm 패키지는 쓰지 않습니다.
- 응답 필드(`portfolio`): `kschdQty`(G202), `schdQty`(G203), `tqqqQty`(G204), `totalPrincipal`(A2), `DAILY_INV`, `INV_SERIES`, `DAILY_PRIN`, `CUM_PRINCIPAL_SERIES`, `DAILY_EVAL`, `EVAL_SERIES`
- `DRIVE_FILE_ID`가 없거나, 파일이 공개되지 않았거나, 다운로드·파싱에 실패하면 `portfolio` 없이 기존 시세 JSON만 반환하고 화면은 `index.html`에 내장된 기본값으로 폴백합니다.
- 시트를 공유하려면 Google Drive에서 `investment.xlsx` → 공유 → 일반 액세스 → **링크가 있는 모든 사용자** → **뷰어**로 설정하세요. 파일 ID는 저장소에 적지 않고 호스트(Netlify/Vercel)의 환경 변수로만 넣습니다.

## Vercel 배포 방법 (약 2분)

1. https://vercel.com/new 접속 → **Import Git Repository**에서 `John-Choi218/investment-dashboard` 선택
   (목록에 안 보이면 Vercel의 GitHub 앱 권한에서 해당 저장소 접근을 허용해 주세요.)
2. 프로젝트 설정:
   - **Framework Preset**: `Other`
   - **Root Directory**: `./`
   - **Build Command**: 비워 둠 (Override 활성화 후 빈 값)
   - **Output Directory**: 비워 둠 (루트 디렉터리 서빙)
   - **Environment Variables** (선택, 실시간 시트 연동): `DRIVE_FILE_ID` = 구글 드라이브 `investment.xlsx` 파일 ID
3. **Deploy** 클릭 → 1~2분 뒤 `https://investment-dashboard-xxxx.vercel.app` 주소가 생성됩니다.
4. 생성된 주소를 PC·휴대폰 브라우저에서 열면 `/api/load`로 실시간 시세를 불러옵니다. **시세 새로고침** 버튼은 `/api/quotes`를 호출합니다.

## Netlify 배포 방법 (약 2분)

1. https://app.netlify.com/start 접속 → **GitHub** 선택 → `John-Choi218/investment-dashboard` 저장소 선택
   (목록에 안 보이면 Netlify의 GitHub 앱 권한에서 해당 저장소 접근을 허용해 주세요.)
2. 별도 설정 없이 **Deploy** 클릭 — 저장소의 `netlify.toml`이 자동으로 적용됩니다.
   - **Publish directory**: `.`
   - **Functions directory**: `netlify/functions`
   - **Build command**: 없음 (정적 파일 그대로 배포)
   - **Environment Variables** (선택, 실시간 시트 연동): `DRIVE_FILE_ID` = 구글 드라이브 `investment.xlsx` 파일 ID — 추가/변경 후 **Redeploy**
3. 1~2분 뒤 `https://<사이트이름>.netlify.app` 주소가 생성됩니다.
4. 생성된 주소를 PC·휴대폰 브라우저에서 열면 `/api/load`로 실시간 시세를 불러옵니다. **시세 새로고침** 버튼은 `/api/quotes`를 호출합니다.

## GitHub Pages 배포 (백엔드 없음)

저장소 루트를 그대로 GitHub Pages로 배포할 수 있습니다. `*.github.io` 주소에서는 `/api/*`를 호출하지 않고, 웹에 공개 게시된 구글 시트 CSV를 브라우저에서 직접 읽어 시세·보유 수량·원금·추이 시리즈를 갱신합니다(서버·환경 변수 불필요).

- 주소: https://john-choi218.github.io/investment-dashboard/
- 저장소 Settings → Pages → Source: `Deploy from a branch`, Branch: `main`, 폴더: `/(root)`
- 실시간 시트 원본(웹에 게시됨): `https://docs.google.com/spreadsheets/d/e/2PACX-1vQ2Hnk05dZY1k_JbPX813KOsoc3OMtor4z0JAhHc5Y-a5n9OMortllIpnPI3V7MmQ/pub?output=csv`
  - 1행 `N1:Q1`(현재가) · `S1:V1`(전일 종가) / 2행 `A2`(총 투자 원금) / 5행~(investment 기록) / 202~204행 `G`·`M`(현재 보유 블록)을 `index.html`에 내장된 RFC-4180 CSV 파서(`parsePublishedCsv`)가 읽습니다.
  - 시트를 수정한 뒤에는 Google Sheets에서 **파일 → 공유 → 웹에 게시**된 CSV가 갱신되어 있는지 확인하세요(게시본은 별도 복사본이라 원본 파일과 값이 다를 수 있습니다).
- Netlify/Vercel에서도 `/api/load`·`/api/quotes`가 실패하거나 `portfolio`가 없으면 같은 CSV로 자동 보완합니다.

## 로컬에서 테스트

Node.js 18 이상이 필요합니다. 외부 패키지는 설치할 필요 없습니다.

```bash
npm test
```

테스트는 네이버 상승/하락 계산, Yahoo 폴백, 전체 8개 필드 응답, 일부 실패 시 기본값 폴백, `/api/load`·`/api/quotes` 핸들러의 200 응답과 캐시 헤더, Netlify Functions 핸들러의 200 응답·오류 시 500·비GET 405 응답, `investment_latest.xlsx`의 보유 수량·원금·시리즈 파싱, `DRIVE_FILE_ID` 연동 응답, 그리고 `index.html` 내장 CSV 파서(`parseCsv`·`parseSheetNumber`·`parsePublishedCsv`)를 확인합니다.

## 참고

- 기본 보유 수량·투자 원금은 `investment.xlsx` 마지막 기록(K-SCHD 7,221주, SCHD 2,052주, TQQQ 567주, 원금 181,508,416원)을 기준으로 합니다.
- 화면에서 `수량·원금 수정`으로 바꾼 값은 기기의 브라우저 `localStorage`에만 저장되므로 PC와 휴대폰 값은 서로 별개입니다. `DRIVE_FILE_ID`를 설정하면 `/api/load`·`/api/quotes`가 돌려준 `portfolio`로 기본 수량·원금·추이 시리즈가 갱신됩니다(`엑셀 기준 복원`은 브라우저 저장값을 지웁니다).
- 원본 미니앱 소스 `mini-apps/investment-dashboard/`는 수정하지 않았습니다.
- 배당금·과거 평가액·자금 출처 메모는 기존 미니앱에 들어 있던 정적 기록을 그대로 옮겼습니다.
