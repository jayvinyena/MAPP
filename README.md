# MAPP

목적지를 찍어 잇고 이동 거리와 시간을 재며, 여러 노선을 저장해 비교하는 모바일 웹앱입니다. 유료 서비스를 쓰지 않으며, AI 제안을 쓸 때만 본인의 무료 Gemini 키가 필요합니다.

## 실행

```sh
npm install
npm run dev      # 개발 서버
npm test         # 테스트
npm run build    # dist/에 배포용 파일 생성
```

## 사용하는 무료 서비스

| 기능 | 서비스 | 지켜야 할 점 |
|---|---|---|
| 지도 | [OpenFreeMap](https://openfreemap.org) | 출처 표시 |
| 도보·차량 경로 | [FOSSGIS OSRM](https://routing.openstreetmap.de/about.html) | 초당 1건 이하, 출처와 지도 오류 신고 링크 표시 |
| 대중교통 경로 | [Transitous](https://transitous.org/api/) | 비상업 오픈소스 앱만 사용 가능, [자료 출처](https://transitous.org/sources/) 표시, 하루 약 720건을 넘으면 사전 협의 |
| 장소 검색 | [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) | 초당 1건 이하, 자동완성 금지 |
| 장소 검색 보조 | [한국어 위키백과](https://www.mediawiki.org/wiki/API:Etiquette) | 검색 버튼을 눌렀을 때만 요청, 결과에 출처 표시 |
| AI 제안(선택) | [Gemini API 무료 등급](https://ai.google.dev/gemini-api/docs/pricing) | 입력이 구글 서비스 개선에 쓰임 |
| 길안내 | 네이버 지도 앱(국내), 구글 지도(해외) 열기 | 없음 |

장소 검색은 Nominatim과 한국어 위키백과에 함께 묻습니다. 지도 데이터에 한국어 이름이 없는 해외 장소(예: 시부야역)를 위키백과가 채웁니다. Nominatim이 요청을 거절하면 1초 간격으로 두 번까지 다시 묻습니다.

지도는 OpenFreeMap의 liberty 스타일에서 도로 색과 도로 번호를 덜어 내 씁니다(`src/mapStyle.ts`). 아이콘은 [Lucide](https://lucide.dev)(ISC)의 그림입니다(`src/icons.ts`).

추천 코스의 그림은 `src/shape.ts`가 장소 좌표만으로 그립니다.

구간을 누르면 도보, 대중교통, 차량을 모두 계산해 견줍니다. 누르지 않은 구간은 고른 이동 수단만 요청해 무료 서비스의 한도를 지킵니다.

**길안내**의 전체 노선 열기는 링크만 씁니다. [네이버](https://guide.ncloud-docs.com/docs/application-maps-url-scheme-vpc)는 7곳, [구글](https://developers.google.com/maps/documentation/urls/get-started)은 11곳(휴대폰 브라우저는 5곳)까지 한 링크에 담고, 넘으면 나눕니다. 링크 하나에 이동 수단은 하나이고, 대중교통은 두 앱 모두 여러 곳을 잇지 못합니다([구글 도움말](https://support.google.com/maps/answer/144339)). 그래서 길안내 화면은 어느 노선이든 코스 전체(대중교통이 있으면 도보나 차량 길)와 구간별 길안내 두 부분으로 둡니다. 컴퓨터에서는 네이버 지도 웹을 여는데, 이 주소는 네이버가 공개한 형식이 아니라 예고 없이 바뀔 수 있습니다(`src/route.ts`의 `naverWebUrl`). 지도 앱이 계산한 값은 가져올 수 없어 MAPP의 거리와 시간은 예상치로 보여 줍니다.

차량 시간에는 교통 상황이 반영되지 않습니다.

대중교통은 다음 평일 오전 10시 무렵(현지) 시간표에서 가장 빠른 경로를 씁니다. 첫 차를 기다리는 시간은 빼고, 환승 대기는 넣습니다. 탑승 거리는 노선을 따라 잰 값이고, 자료의 버스 노선 선이 잘못되었으면 정류장 사이를 이어 잽니다. 제주처럼 시간표 자료가 없는 곳은 경로가 나오지 않습니다.

노선은 사용하는 브라우저(localStorage)에만 저장됩니다. 브라우저 데이터를 지우면 함께 사라집니다.

## 다른 기기로 보내기

"다른 기기로 보내기"를 누르면 노선이 담긴 링크와 QR 코드가 나옵니다. 노선은 링크의 `#` 뒤에 압축해 넣습니다. 브라우저는 이 부분을 서버로 보내지 않으므로 서버나 로그인이 필요 없고, 링크를 가진 사람만 노선을 볼 수 있습니다.

자동 동기화가 아니라 보낸 시점의 복사본입니다. 같은 노선을 다시 보내면 받는 기기에서 바꿀지 둘 다 남길지 고릅니다. 이미 보낸 링크가 계속 열려야 하므로 `src/share.ts`의 형식을 바꿀 때는 `VERSION`을 올리고 이전 형식도 읽게 합니다.

## 추천 코스

`src/courses.ts`에 관광청과 지자체가 공개한 코스를 담아 둡니다. 장소 이름과 순서는 출처를 따르고, 설명문과 사진은 옮기지 않습니다. 이 저장소의 라이선스는 출처 페이지의 내용에는 적용되지 않습니다.

코스를 추가할 때는 다음을 확인하고 `checked`에 확인한 날을 적습니다.

1. 공공기관 페이지가 방문 순서를 알려주는지
2. 모든 장소가 OpenStreetMap에서 정확히 찾아지는지. 못 찾은 곳은 빼고 `skipped`에 적습니다.
3. 구간마다 도보 경로가 나오고 직선거리와 크게 다르지 않은지
4. 출처의 이용 조건. 홈페이지 내용을 허락 없이 쓰지 못하게 한 곳은 새로 담지 않습니다. 한국관광공사처럼 공공누리로 공개한 곳은 출처를 표시합니다.

## AI 제안

사용자가 앱 화면에서 본인의 Gemini 키를 넣으면 브라우저가 구글에 직접 요청합니다. 키는 localStorage에만 저장되며 코드나 저장소, 빌드 환경에 넣지 않습니다.

AI가 제안한 장소는 Nominatim에서 찾은 위치만 씁니다. 찾지 못했거나 AI가 말한 위치에서 5km 넘게 떨어진 곳은 빼고 사용자에게 알립니다.

## 앱 소개와 업데이트 내역

`docs/app-hub/`에 앱 소개, 사용 방법, 업데이트 내역과 화면 사진을 둡니다. 앱 허브가 이 폴더를 읽어 보여 주고, 바뀌면 새 버전으로 알립니다. 사용자가 느끼는 변경은 `mapp.app.json`의 `description_md`에 있는 `## 업데이트` 맨 위에 날짜와 함께 적습니다. 업데이트 내역은 여기에만 적습니다.

아이콘은 `public/icon.svg`가 원본이고, PNG는 같은 그림을 크기별로 뽑은 것입니다.

## 배포 (Cloudflare Workers)

1. Cloudflare 대시보드의 Workers & Pages에서 Create application을 누르고 GitHub의 이 저장소를 연결합니다.
2. 이름은 `mapp`으로 둡니다. `wrangler.jsonc`의 `name`과 다르면 빌드가 실패합니다.
3. Build command는 `npm run build`, Deploy command는 기본값 `npx wrangler deploy`로 둡니다.

이후 main에 병합할 때마다 자동으로 배포됩니다. 배포된 주소는 아는 사람이면 누구나 열 수 있지만, 노선은 각자의 브라우저에만 저장됩니다.

## 라이선스

[MIT](LICENSE). Transitous는 오픈소스 앱만 쓸 수 있으므로 저장소를 비공개로 되돌리려면 대중교통 계산을 먼저 빼야 합니다.
