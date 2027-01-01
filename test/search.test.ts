import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergePlaces, readArticles, type Place } from '../src/search';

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
    const result = services.searchEverywhere(query).then(names, (e: Error) => e.message);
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
    expect(await search('신주쿠역')).toBe('HTTP 429');
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('works with one server down, but never reports a failure as no results', async () => {
    wiki = refuse;
    expect(await search()).toEqual(['오사카성']);
    map = () => json([]);
    expect(await search('없는 곳')).toBe('Failed to fetch');
    wiki = () => json({});
    expect(await search('없는 곳')).toEqual([]);
  });
});
