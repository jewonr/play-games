# play games — 배포 가이드 (Neon + Render + GitHub Pages)

저장소 하나(`play-games`)로 세 곳에 배포합니다.

| 무엇 | 어디에 | 폴더 |
|---|---|---|
| 게임 포털·게임 파일 (프론트) | GitHub Pages | `web/` |
| 실시간 채팅·코인 서버 (백엔드) | Render | `server/` |
| 사용자·메시지 데이터 | Neon (PostgreSQL) | — |

## 폴더 구조
- `web/index.html` : 포털 메인 (게임 런처, playing coin 지갑, 채팅방)
- `web/pg-sdk.js` : 모든 게임에 공통 삽입된 코인 브리지 & 모바일 가상 패드 SDK
- `web/games/` : 게임 HTML 파일
- `server/` : Node.js + Socket.IO + Neon DB 백엔드
- `render.yaml` : Render 자동 설정 파일 (Blueprint)
- `.github/workflows/pages.yml` : `web/` 폴더를 GitHub Pages에 자동 배포

---

## 배포 순서

### 1. GitHub 저장소 올리기
이 폴더 전체를 `play-games` 저장소(공개)로 push 합니다.
저장소 **Settings → Pages → Source: GitHub Actions** 로 두면, `web/` 이 바뀔 때마다 자동 배포됩니다.
주소: `https://jewonr.github.io/play-games/`

### 2. Neon 데이터베이스 만들기
1. [neon.tech](https://neon.tech) 로그인 → 새 프로젝트 생성 (Region: 가까운 곳, 예: Singapore)
2. **Connect** → **Pooled connection** 켜고 연결 문자열(`postgresql://...?sslmode=require`) 복사
   - 테이블은 서버가 처음 켜질 때 자동으로 만듭니다.

### 3. Render 백엔드 배포
1. [render.com](https://render.com) 로그인 (GitHub 계정으로)
2. **New + → Blueprint** → `play-games` 저장소 선택 → `render.yaml` 이 자동으로 읽힘
3. `DATABASE_URL` 값을 묻는 칸에 2단계에서 복사한 Neon 주소 붙여넣기 → **Apply**
4. 배포가 끝나면 서버 주소(예: `https://play-games-server.onrender.com`)를 복사
   - 브라우저로 열어 `{"status":"ok", ...}` 가 보이면 성공

### 4. 프론트에 서버 주소 연결
`web/index.html` 의 `const SERVER_URL = '';` 에 3단계 주소를 넣고 commit·push 합니다.
```js
const SERVER_URL = 'https://play-games-server.onrender.com';
```
몇 분 뒤 GitHub Pages 주소로 PC·스마트폰에서 접속하면 채팅과 코인이 작동합니다.

## 참고
- Render 무료 플랜은 15분간 접속이 없으면 잠들고, 다음 접속 때 깨어나는 데 30초~1분 걸립니다.
- `.env` 파일은 저장소에 올리지 않습니다 (`.gitignore` 에 포함). 비밀번호가 담긴 DB 주소는 Render 환경변수에만 넣으세요.
- 이 서버는 별도 게임인 [털실 난투](https://github.com/jewonr/yarn-brawl)의 멀티플레이 방과 랭킹(`/yarn/...`)도 함께 맡고 있어요.
