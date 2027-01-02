import type { IconName } from './icons';
import { metresBetween, type LatLng } from './route';

export interface Place extends LatLng {
  name: string;
  detail: string;
  /** What sort of place it is, when known, to tell same-named places apart. */
  kind?: string;
}

/** Closer than this, two hits with the same name are the same place. */
const SAME_PLACE_METRES = 300;
const MAX_ARTICLES = 3;
/** A big station is mapped once per line, and those points lie this far apart at most. */
const SAME_STATION_METRES = 500;
const SAME_SPOT_METRES = 100;

const KIND: Record<string, string> = {
  'aeroway/aerodrome': '공항',
  'aeroway/terminal': '공항 터미널',
  'amenity/bus_station': '버스 터미널',
  'amenity/cafe': '카페',
  'amenity/bar': '술집',
  'amenity/fast_food': '음식점',
  'amenity/ferry_terminal': '여객선 터미널',
  'amenity/marketplace': '시장',
  'amenity/place_of_worship': '종교 시설',
  'amenity/pub': '술집',
  'amenity/restaurant': '음식점',
  'building/train_station': '역 건물',
  'highway/bus_stop': '버스 정류장',
  'historic/castle': '궁·성',
  'leisure/park': '공원',
  'natural/beach': '해변',
  'natural/peak': '산',
  'shop/bakery': '빵집',
  'shop/mall': '쇼핑몰',
  'tourism/aquarium': '수족관',
  'tourism/attraction': '관광지',
  'tourism/gallery': '미술관',
  'tourism/guest_house': '숙소',
  'tourism/hostel': '숙소',
  'tourism/hotel': '숙소',
  'tourism/museum': '박물관·미술관',
  'tourism/theme_park': '놀이공원',
  'tourism/viewpoint': '전망대',
  'tourism/zoo': '동물원',
};
const KIND_OF_GROUP: Record<string, string> = {
  boundary: '지역', highway: '도로', historic: '유적', place: '지역', shop: '가게',
};
const STATIONS = ['기차역', '지하철역', '경전철역'];

/** Names the kind of a Nominatim result. Undefined when there is no good word for it. */
export function kindOf(row: any): string | undefined {
  const { category, type, extratags: tags } = row;
  if (category === 'railway' && ['station', 'halt', 'stop'].includes(type)) {
    if (tags?.station === 'subway' || tags?.subway === 'yes') return '지하철역';
    return tags?.station === 'light_rail' ? '경전철역' : '기차역';
  }
  return KIND[`${category}/${type}`] ?? KIND_OF_GROUP[category];
}

const ICON: Partial<Record<IconName, string[]>> = {
  train: [...STATIONS, '역 건물'],
  transit: ['버스 터미널', '버스 정류장'],
  plane: ['공항', '공항 터미널'],
  cafe: ['카페', '빵집'],
  food: ['음식점', '술집'],
  bed: ['숙소'],
  shop: ['시장', '쇼핑몰', '가게'],
  nature: ['공원', '해변', '산', '동물원'],
  sight: ['궁·성', '유적', '관광지', '미술관', '박물관·미술관', '종교 시설', '전망대', '놀이공원', '수족관'],
};

export function iconOf(kind: string | undefined): IconName {
  return (Object.keys(ICON) as IconName[]).find((name) => ICON[name]!.includes(kind ?? '')) ?? 'pin';
}

/** The area and road of a Nominatim result, from large to small. Abroad it starts with the country. */
export function shortAddress(row: any): string {
  const a = row.address;
  if (!a) return row.display_name;
  const parts = [
    a.country_code === 'kr' ? '' : a.country,
    a.province ?? a.state,
    a.city ?? a.town ?? a.village ?? a.county,
    a.borough ?? a.city_district ?? a.district,
    a.road ?? a.suburb ?? a.quarter ?? a.neighbourhood,
  ];
  return [...new Set(parts.filter(Boolean))].join(' ') || row.display_name;
}

/** Keeps the best-ranked of results that are one place mapped several times. */
export function dropRepeats(places: Place[]): Place[] {
  const kept: Place[] = [];
  for (const p of places) {
    const near = p.kind && STATIONS.includes(p.kind) ? SAME_STATION_METRES : SAME_SPOT_METRES;
    if (!kept.some((k) => k.kind === p.kind && plain(k.name) === plain(p.name) && metresBetween(k, p) < near)) kept.push(p);
  }
  return kept;
}

/** Spaces are ignored, as Korean names are spelled both ways: "도쿄타워" and "도쿄 타워". */
const plain = (name: string) => name.replace(/\s/g, '').toLowerCase();
/** Drops the part that only tells articles apart, as in "타임스퀘어 (서울)". */
const withoutNote = (title: string) => title.replace(/\s*\([^)]*\)$/, '');

/** Reads a Wikipedia search answer, best match first, keeping only articles about a spot on the map. */
export function readArticles(data: any): Place[] {
  if (data?.error) throw new Error(data.error.code);
  const pages: any[] = data?.query?.pages ?? [];
  return pages
    .filter((p) => p.coordinates?.[0])
    .sort((a, b) => a.index - b.index)
    .map((p) => ({
      name: p.title,
      detail: [p.description, '위키백과'].filter(Boolean).join(' · '),
      lat: p.coordinates[0].lat,
      lng: p.coordinates[0].lon,
    }));
}

/** Joins both result lists, with exact name matches first. */
export function mergePlaces(query: string, mapped: Place[], articles: Place[]): Place[] {
  const wanted = plain(query);
  const named = articles.filter((a) => plain(a.name).includes(wanted));
  // Wikipedia also returns loosely related articles, so take its best guess only when there is nothing better.
  const useful = named.length || mapped.length ? named : articles.slice(0, 1);
  const added = useful
    .filter((a) => !mapped.some((m) => plain(m.name) === plain(withoutNote(a.name)) && metresBetween(m, a) < SAME_PLACE_METRES))
    .slice(0, MAX_ARTICLES);
  const exact = (p: Place) => plain(withoutNote(p.name)) === wanted;
  const all = [...mapped, ...added];
  return [...all.filter(exact), ...all.filter((p) => !exact(p))];
}
