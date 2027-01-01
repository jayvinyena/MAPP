# MAPP

목적지를 찍어 잇고 이동 거리와 시간을 재며, 여러 노선을 저장해 비교하는 모바일 웹앱입니다. API 키와 유료 서비스를 쓰지 않습니다.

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
| 장소 검색 | [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) | 초당 1건 이하, 자동완성 금지 |
| 대중교통 | 네이버 지도 앱(국내), 구글 지도(해외) 열기 | 거리와 시간은 합계에서 제외 |

차량 시간에는 교통 상황이 반영되지 않습니다.

노선은 사용하는 브라우저(localStorage)에만 저장됩니다. 브라우저 데이터를 지우면 함께 사라지고, 다른 기기와 공유되지 않습니다.
