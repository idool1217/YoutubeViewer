# 유튜브 보관함

다시 보고 싶은 유튜브 영상 · 재생목록 · 채널 페이지를 **분류해서 저장**하고, 목록에서 누르면 **바로 재생**하는 웹 앱(PWA)입니다.
PC · Android 휴대폰 · 태블릿에서 같은 데이터를 씁니다. 데이터는 **내 GitHub 비공개 저장소**의 `youtube-library.json` 파일에 저장됩니다.

## 기능

- 주소 붙여넣기로 저장: 일반 영상, `youtu.be`, Shorts, 라이브, 재생목록, 채널/검색 페이지
- 제목 · 채널 · 썸네일 자동 입력
- 분류 만들기 · 이름 바꾸기 · 삭제 (삭제한 분류의 영상은 미분류로), PC에서는 카드를 분류로 끌어다 놓기
- 메모, 즐겨찾기, 시작 시간 지정, 검색(제목 · 채널 · 메모 · 분류), 정렬
- **이어보기**: 보던 위치를 기억해 다음에 그 자리부터 재생
- **최근 재생** 목록: 이전에 본 영상을 다시 찾기
- Android: YouTube 앱에서 **[공유] → 유튜브 보관함** 으로 바로 저장
- GitHub 저장소 동기화: 여러 기기에서 고쳐도 항목별로 합쳐지고, 저장할 때마다 변경 기록(커밋)이 남음
- 오프라인일 때도 기기에 저장해 두었다가 나중에 동기화
- JSON 내보내기 / 가져오기 (백업용)

## 구성

| 저장소 | 공개 여부 | 들어가는 것 |
|---|---|---|
| 앱 저장소 (예: `yt-library`) | 공개 (GitHub Pages) | `public` 폴더 안의 파일들 |
| 데이터 저장소 (예: `yt-library-data`) | **비공개** | `youtube-library.json` (앱이 자동으로 만듦) |

```
public/           ← 앱 전체 (이 폴더 안의 파일을 앱 저장소에 올림)
  index.html  app.js  style.css
  config.js       ← GitHub 사용자명 · 데이터 저장소 이름 (토큰은 넣지 않음)
  manifest.webmanifest  sw.js  icon*.png
server.js         ← PC 로컬 테스트용 서버
start.bat         ← 로컬 테스트 서버 실행 (Windows)
tools/make-icons.js
```

## 1. PC에서 바로 써 보기

`start.bat` 를 더블클릭 → `http://localhost:5317` 이 앱 창으로 열립니다.
동기화를 설정하기 전에는 이 브라우저에만 저장됩니다.

## 2. 데이터 저장소와 토큰 만들기 (한 번만)

1. GitHub 에서 **New repository** → 이름 예: `yt-library-data` → **Private** 선택 → **Create repository** (빈 저장소 그대로 두면 됩니다)
2. 토큰 만들기: 오른쪽 위 프로필 사진 → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
   - Token name: `유튜브 보관함`
   - Expiration: 원하는 기간 (최대 1년. 만료되면 새로 만들어 앱에 다시 붙여넣기)
   - Repository access: **Only select repositories** → `yt-library-data` **하나만** 선택
   - Permissions → Repository permissions → **Contents: Read and write** (나머지는 건드리지 않음)
   - **Generate token** → 표시된 `github_pat_...` 를 복사 (이 화면을 벗어나면 다시 볼 수 없음)
3. `public/config.js` 에 사용자명과 저장소 이름을 넣어 두면, 새 기기에서는 토큰만 붙여넣으면 됩니다.
   **토큰은 이 파일에 절대 넣지 마세요** (이 파일은 공개됩니다).

   ```js
   window.APP_CONFIG = {
     githubOwner: '내아이디',
     githubRepo: 'yt-library-data',
     githubPath: 'youtube-library.json',
   };
   ```

4. 앱 왼쪽 위 **GitHub 동기화 설정** → 토큰 붙여넣기 → **연결**. 휴대폰 · 태블릿에서도 각각 한 번씩 합니다.

토큰은 그 기기의 브라우저에만 저장됩니다. 기기를 잃어버리면 GitHub 토큰 화면에서 그 토큰을 **Delete** 하고 새로 만드세요.

## 3. 휴대폰 · 태블릿에서 쓰기 (GitHub Pages 에 올리기)

Android 에서 앱 설치 · 공유 받기를 하려면 HTTPS 주소가 필요합니다.

1. GitHub 에 **공개** 저장소(예: `yt-library`)를 만들고 **`public` 폴더 안의 파일들**을 저장소 최상위에 올립니다.
   (데이터 저장소와는 다른 저장소입니다. 이 저장소에는 개인 데이터가 들어가지 않습니다.)
2. 저장소 **Settings → Pages → Branch: `main` / `(root)`** → Save.
3. 1~2분 뒤 `https://<내아이디>.github.io/yt-library/` 로 열립니다.

### 짧은 주소 (`idool1217.github.io`)

GitHub Pages 주소는 대소문자를 구분해서 `/youtubeviewer/` 처럼 입력하면 404 가 납니다.
그래서 공개 저장소 `idool1217/idool1217.github.io` 에 `root-site/` 폴더의 파일을 올려 두었습니다.

- `idool1217.github.io` 만 입력해도 앱으로 이동
- `/youtubeviewer`, `/YOUTUBEVIEWER` 처럼 대소문자가 틀려도 앱으로 이동

`root-site/` 를 고치면 그 저장소에도 같이 올려야 합니다.

Android 에서:
1. Chrome 으로 **`idool1217.github.io`** 를 엽니다 (자동으로 앱 주소로 이동).
2. 메뉴(⋮) → **앱 설치** (또는 **홈 화면에 추가**).
3. 앱에서 **GitHub 동기화 설정** → 토큰 붙여넣기 → 연결.
4. 이제 YouTube 앱에서 영상 → **공유** → **유튜브 보관함** 을 고르면 저장되고 분류 선택 창이 뜹니다.

## 알아 둘 점

- 편집은 3초 정도 모아서 한 번에 GitHub 에 저장(커밋)됩니다. 재생 위치(이어보기)는 기기에 바로 저장되고, GitHub 에는 일시정지 · 닫기 · 앱 전환 때 올라갑니다.
- 앱을 열거나 다시 돌아올 때, 그리고 5분마다 다른 기기의 변경을 가져옵니다.
- 예전 상태로 되돌리기: 데이터 저장소의 `youtube-library.json` → **History** 에서 원하는 버전을 열어 내용을 파일로 저장한 뒤, 앱의 **가져오기** 로 넣으면 됩니다.
- 일부 영상은 영상 주인이 외부 재생을 막아 두어 앱 안에서 재생되지 않습니다. 이때는 **YouTube에서 보기** 버튼이 나옵니다.
- 채널 · 검색 페이지 같은 항목은 앱 안에서 재생할 수 없어 YouTube(앱)로 열립니다.
