import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropRepeats, iconOf, kindOf, mergePlaces, readArticles, shortAddress, type Place } from '../src/search';

const at = (name: string, lat = 0, lng = 0): Place => ({ name, detail: '', lat, lng });
const names = (places: Place[]) => places.map((p) => p.name);

describe('reading Wikipedia', () => {
  it('keeps articles with a position, best match first', () => {
    const pages = [
      { title: '시부야구', index: 2 },
      { title: '고자시부야역', index: 3, coordinates: [{ lat: 35.4, lon: 139.4 }] },
      { title: '시부야역', index: 1, description: '철도역', coordinates: [{ lat: 35.6, lon: 139.7 }] },
    ];
    expect(readArticles({ query: { pages } })).toEqual([
      { name: '시부야역', detail: '철도역 · 위키백과', lat: 35.6, lng: 139.7 },
      { name: '고자시부야역', detail: '위키백과', lat: 35.4, lng: 139.4 },
    ]);
  });

  it('reads an empty answer and rejects an error', () => {
    expect(readArticles({ batchcomplete: true })).toEqual([]);
    expect(() => readArticles({ error: { code: 'ratelimited' } })).toThrow('ratelimited');
  });
});

describe('telling same-named places apart', () => {
  it('names the kind of station', () => {
    const station = (extratags: object) => kindOf({ category: 'railway', type: 'station', extratags });
    expect(station({ station: 'subway' })).toBe('지하철역');
    expect(station({ station: 'train' })).toBe('기차역');
    expect(kindOf({ category: 'shop', type: 'shoes' })).toBe('가게');
    expect(kindOf({ category: 'man_made', type: 'tower' })).toBeUndefined();
  });

  it('joins a station mapped once per line, but keeps other kinds and branches', () => {
    const place = (kind: string, lat: number): Place => ({ ...at('서울역', lat, 126.97), kind });
    const found = [place('기차역', 37.5554), place('기차역', 37.5539), place('지하철역', 37.5561), place('지하철역', 37.5529), place('카페', 37.5554), place('카페', 37.5539)];
    expect(dropRepeats(found)).toEqual([found[0], found[2], found[4], found[5]]);
  });
});

describe('describing a place', () => {
  it('shortens the address, naming the country only abroad', () => {
    const palace = { road: '율곡로', suburb: '종로1·2·3·4가동', borough: '종로구', city: '서울특별시', country: '대한민국', country_code: 'kr' };
    expect(shortAddress({ address: palace })).toBe('서울특별시 종로구 율곡로');
    const cafe = { quarter: '美浜', town: '자탄초', county: '나카가미 군', province: '오키나와현', country: '일본', country_code: 'jp' };
    expect(shortAddress({ address: cafe })).toBe('일본 오키나와현 자탄초 美浜');
    expect(shortAddress({ display_name: '오사카' })).toBe('오사카');
    expect(shortAddress({ display_name: '어딘가', address: {} })).toBe('어딘가');
  });

  it('picks an icon, or a pin for anything else', () => {
    expect(iconOf('지하철역')).toBe('train');
    expect(iconOf('궁·성')).toBe('sight');
    expect(iconOf('도로')).toBe('pin');
    expect(iconOf(undefined)).toBe('pin');
  });
});

describe('merging', () => {
  it('puts exact names first, ignoring spaces', () => {
    expect(names(mergePlaces('왓포', [at('왓포 마사지')], [at('왓 포', 13.7, 100.4), at('왓 프라깨오', 13.8, 100.4)]))).toEqual(['왓 포', '왓포 마사지']);
  });

  it('drops an article about a place the map already found', () => {
    expect(mergePlaces('에펠탑', [at('에펠탑', 48.8584, 2.2945)], [at('에펠탑', 48.8583, 2.2944)])).toHaveLength(1);
    expect(mergePlaces('금각사', [at('금각사', 35.8, 128.5)], [at('금각사', 35.0, 135.7)])).toHaveLength(2);
  });

  it('uses a loose match only when nothing else was found', () => {
    expect(names(mergePlaces('금각사', [], [at('로쿠온지'), at('교토역')]))).toEqual(['로쿠온지']);
    expect(names(mergePlaces('금각사', [at('금각사')], [at('로쿠온지')]))).toEqual(['금각사']);
  });
});

describe('asking the servers', () => {
  const row = { name: '오사카성;오사카 성', display_name: '오사카', lat: '34.6', lon: '135.5' };
  const json = (body: unknown) => new Response(JSON.stringify(body));
  let map: () => Response;
  let wiki: () => Response;
  const fetched = vi.fn(async (url: string) => (url.includes('wikipedia') ? wiki() : map()));
  const mapCalls = () => fetched.mock.calls.filter(([url]) => url.includes('nominatim')).length;
  const refuse = () => { throw new TypeError('Failed to fetch'); };
  let services: typeof import('../src/services');

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetched);
    fetched.mockClear();
    map = () => json([row]);
    wiki = () => json({});
    vi.resetModules();
    services = await import('../src/services');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function search(query = '오사카성') {
    const result = services.searchEverywhere(query).then((r) => (r.incomplete ? [...names(r.places), '(일부)'] : names(r.places)), (e: Error) => e.message);
    await vi.runAllTimersAsync();
    return result;
  }

  it('retries a refused search and remembers the answer', async () => {
    let refusals = 2;
    map = () => (refusals-- > 0 ? refuse() : json([row]));
    expect(await search()).toEqual(['오사카성']);
    expect(mapCalls()).toBe(3);
    await search();
    expect(mapCalls()).toBe(3);
  });

  it('does not retry when told to slow down', async () => {
    map = () => new Response('', { status: 429 });
    expect(await search()).toBe('HTTP 429');
    expect(mapCalls()).toBe(1);
  });

  it('asks Wikipedia again after a short wait, but not after a long one', async () => {
    const article = { title: '시부야역', index: 1, coordinates: [{ lat: 35.6, lon: 139.7 }] };
    let busy = true;
    map = () => json([]);
    wiki = () => {
      if (!busy) return json({ query: { pages: [article] } });
      busy = false;
      return new Response('', { status: 429, headers: { 'retry-after': '1' } });
    };
    expect(await search('시부야역')).toEqual(['시부야역']);
    wiki = () => new Response('', { status: 429, headers: { 'retry-after': '40' } });
    fetched.mockClear();
    expect(await search('신주쿠역')).toEqual(['(일부)']);
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('works with one server down, but never reports a failure as no results', async () => {
    wiki = refuse;
    expect(await search()).toEqual(['오사카성', '(일부)']);
    map = refuse;
    wiki = () => json({});
    expect(await search('먼 곳')).toBe('Failed to fetch');
    map = () => json([]);
    wiki = refuse;
    expect(await search('없는 곳')).toEqual(['(일부)']);
    wiki = () => json({});
    expect(await search('없는 곳')).toEqual([]);
  });
});
