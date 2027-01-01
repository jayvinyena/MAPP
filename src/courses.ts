import type { Mode } from './route';
import { newId, type Route } from './store';

export interface CourseStop {
  name: string;
  lat: number;
  lng: number;
  /** How to travel on to the next stop. */
  mode: Mode;
}

/** A course published by a tourism authority, with every stop checked by hand. */
export interface Course {
  id: string;
  region: string;
  name: string;
  publisher: string;
  url: string;
  /** Date shown on the source page, or null when it shows none. */
  published: string | null;
  stops: CourseStop[];
  /** Stops of the original course left out here, and why. */
  skipped?: string;
  /** True when the source itself says the course is walked. */
  walkStated: boolean;
}

/** The day the sources, positions and walking routes below were checked. */
export const CHECKED_ON = '2027-01-01';

const walk = (name: string, lat: number, lng: number): CourseStop => ({ name, lat, lng, mode: 'walk' });
const transit = (name: string, lat: number, lng: number): CourseStop => ({ name, lat, lng, mode: 'transit' });

// Names and order come from the source page, positions from OpenStreetMap.
export const COURSES: readonly Course[] = [
  {
    id: 'seoul-first',
    region: '서울',
    name: '왕초보 서울 코스 2일차',
    publisher: '비짓서울',
    url: 'https://korean.visitseoul.net/mvp/%EC%99%95%EC%B4%88%EB%B3%B4%EB%A5%BC%EC%9C%84%ED%95%9C%EC%84%9C%EC%9A%B82%EB%B0%953%EC%9D%BC%EC%BD%94%EC%8A%A4/KON034735',
    published: '2026-08-21',
    walkStated: false,
    stops: [
      walk('광화문광장', 37.5727839, 126.9768558),
      walk('경복궁', 37.579754, 126.9766818),
      walk('인사동', 37.5735237, 126.9855961),
      transit('삼청동', 37.58964, 126.98112),
      walk('광장시장', 37.570189, 126.9994995),
      transit('동대문디자인플라자(DDP)', 37.5670686, 127.009899),
      walk('남산케이블카', 37.5566855, 126.9841189),
      walk('N서울타워', 37.55127, 126.9882805),
    ],
    skipped: '마지막 한강공원은 어느 공원인지 나와 있지 않아 뺐습니다.',
  },
  {
    id: 'gyeongju-core',
    region: '경주',
    name: '경주 시내권 핵심 1일차',
    publisher: '경주문화관광',
    url: 'https://gyeongju.go.kr/tour/page.do?mnu_uid=4722&',
    published: '2023-02',
    walkStated: true,
    stops: [
      walk('국립경주박물관', 35.8289946, 129.2279662),
      walk('월정교', 35.8292567, 129.2181368),
      walk('첨성대', 35.834704, 129.2189849),
      walk('대릉원', 35.8389483, 129.2119324),
      walk('동궁과 월지', 35.8347003, 129.2264375),
    ],
  },
  {
    id: 'jeonju-heritage',
    region: '전주',
    name: '전주 문화유산 코스',
    publisher: '전주한옥마을',
    url: 'https://hanok.jeonju.go.kr/contents/heritage',
    published: null,
    walkStated: false,
    stops: [
      walk('풍패지관', 35.8185194, 127.1453005),
      walk('전라감영', 35.8161966, 127.1456884),
      walk('풍남문', 35.8134862, 127.1474371),
      walk('전동성당', 35.8133263, 127.1494581),
      walk('경기전', 35.8156565, 127.1497961),
      walk('오목대', 35.8140428, 127.1541542),
    ],
  },
  {
    id: 'tokyo-asakusa-ueno',
    region: '도쿄',
    name: '아사쿠사와 우에노',
    publisher: 'GO TOKYO',
    url: 'https://www.gotokyo.org/en/story/walks-and-tours/best-of-tokyo/index.html',
    published: '2026-11-16',
    walkStated: true,
    stops: [
      walk('센소지', 35.7134032, 139.7955265),
      walk('나카미세도리', 35.711133, 139.7963735),
      walk('홋피 거리', 35.713762, 139.7942208),
      walk('갓파바시 도구 거리', 35.7142517, 139.7888894),
      walk('아메요코 시장', 35.7100241, 139.7745414),
    ],
  },
  {
    id: 'tokyo-harajuku-shibuya',
    region: '도쿄',
    name: '요요기, 하라주쿠, 시부야',
    publisher: 'GO TOKYO',
    url: 'https://www.gotokyo.org/en/story/walks-and-tours/best-of-tokyo/index.html',
    published: '2026-11-16',
    walkStated: true,
    stops: [
      walk('요요기 공원', 35.6714052, 139.6951716),
      walk('메이지 신궁', 35.6748417, 139.6996266),
      walk('다케시타 거리', 35.6716529, 139.7029291),
      walk('캣 스트리트', 35.6658625, 139.7051482),
      walk('미야시타 공원', 35.6619267, 139.7018023),
      walk('시부야 스크램블 교차로', 35.6594951, 139.7004982),
      walk('시부야 스카이', 35.6583792, 139.7022161),
    ],
  },
  {
    id: 'kyoto-higashiyama',
    region: '교토',
    name: '히가시야마 아침 산책',
    publisher: '교토시 관광협회',
    url: 'https://kyoto.travel/en/itineraries/higashiyama-at-dawn/',
    published: '2026-03-10',
    walkStated: true,
    stops: [
      walk('기요미즈데라', 34.994303, 135.7844389),
      walk('산넨자카와 니넨자카', 34.9965655, 135.7809818),
      walk('야사카 신사', 35.0036027, 135.7782611),
    ],
    skipped: '중간의 마에다 커피 고다이지점은 지도에서 위치를 확인하지 못해 뺐습니다.',
  },
  {
    id: 'kyoto-fushimi',
    region: '교토',
    name: '후시미 이나리에서 도후쿠지까지',
    publisher: '교토시 관광협회',
    url: 'https://kyoto.travel/en/itineraries/fushimi-inari-tofukuji-hike/',
    published: '2026-11-20',
    walkStated: true,
    stops: [
      walk('후시미 이나리 신사', 34.967173, 135.7733546),
      walk('요쓰쓰지', 34.9690927, 135.7814186),
      walk('센뉴지', 34.9784527, 135.7795322),
      walk('이마쿠마노 관음사', 34.9798442, 135.7811323),
      walk('도후쿠지', 34.9771706, 135.7745754),
    ],
    skipped:
      '고젠다니, 교토 트레일, 쓰루기 신사는 위치를 확인하지 못해 뺐습니다. 원래 코스는 산길로 2~3시간이며 앱의 경로와 다를 수 있습니다.',
  },
  {
    id: 'kyoto-arashiyama',
    region: '교토',
    name: '사가 아라시야마의 숨은 절 6곳',
    publisher: '교토시 관광협회',
    url: 'https://kyoto.travel/en/itineraries/6-hidden-spots-to-visit-in-the-saga-arashiyama-area/',
    published: '2026-01-19',
    walkStated: true,
    stops: [
      walk('다이카쿠지', 35.0286821, 135.6794838),
      walk('조잣코지', 35.0196917, 135.6686463),
      walk('니손인', 35.0215552, 135.6678367),
      walk('기오지', 35.0235169, 135.6668006),
      walk('아다시노 넨부쓰지', 35.026916, 135.664627),
      walk('오타기 넨부쓰지', 35.0311595, 135.6612344),
    ],
  },
  {
    id: 'osaka-minami',
    region: '오사카',
    name: '오사카 미나미 산책',
    publisher: '오사카 관광국',
    url: 'https://osaka-info.jp/en/modelcourse/minami',
    published: null,
    walkStated: true,
    stops: [
      walk('아메리카무라', 34.672085, 135.4979465),
      walk('신사이바시스지 상점가', 34.6719459, 135.5013498),
      walk('도톤보리', 34.6687239, 135.503184),
      walk('난바 그랜드 가게쓰', 34.6649644, 135.5036986),
    ],
    skipped: '음식점 3곳은 지도에서 해당 지점인지 확인하지 못해 뺐습니다.',
  },
];

/** A fresh, editable route made from a course. */
export function courseRoute(course: Course): Route {
  return {
    id: newId(),
    name: course.name,
    stops: course.stops.map((s) => ({ ...s, id: newId() })),
  };
}
