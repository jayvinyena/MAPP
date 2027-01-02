import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  difference,
  formatDistance,
  formatDuration,
  googleMapsUrl,
  isInKorea,
  legKey,
  naverMapUrl,
  naverWebUrl,
  wholeIn,
  totals,
  mapParts,
  mapProvider,
  type LegState,
  type Stop,
} from '../src/route';
import { createQueue } from '../src/services';

const seoul = { lat: 37.5547, lng: 126.9707, name: '서울역' };
const gangnam = { lat: 37.4979, lng: 127.0276, name: '강남역 & 2번 출구' };
const tokyo = { lat: 35.6812, lng: 139.7671, name: '도쿄역' };

describe('isInKorea', () => {
  it.each([
    ['서울', 37.55, 126.97, true],
    ['제주', 33.45, 126.57, true],
    ['부산 해운대', 35.16, 129.16, true],
    ['독도', 37.24, 131.87, true],
    ['쓰시마', 34.2, 129.29, false],
    ['후쿠오카', 33.59, 130.4, false],
    ['도쿄', 35.68, 139.77, false],
  ])('%s', (_name, lat, lng, expected) => expect(isInKorea({ lat, lng })).toBe(expected));
});

describe('totals', () => {
  const stop = (p: typeof seoul, mode: Stop['mode']): Stop => ({ ...p, id: p.name, mode });
  const done = (distance: number, duration: number): LegState => ({
    status: 'done',
    route: { distance, duration, path: [] },
  });

  it('adds every kind of leg and ignores the last stop’s mode', () => {
    const stops = [stop(seoul, 'walk'), stop(gangnam, 'transit'), stop(tokyo, 'car'), stop(seoul, 'walk')];
    const legs = new Map([
      [legKey('walk', seoul, gangnam), done(1000, 600)],
      [legKey('transit', gangnam, tokyo), done(3000, 900)],
      [legKey('car', tokyo, seoul), done(500, 60)],
    ]);
    expect(totals(stops, legs)).toEqual({
      distance: 4500,
      duration: 1560,
      byMode: {
        walk: { distance: 1000, duration: 600 },
        transit: { distance: 3000, duration: 900 },
        car: { distance: 500, duration: 60 },
      },
      counted: 3,
      missing: 0,
      noRoute: 0,
      failed: 0,
    });
  });

  it('counts loading and failed legs as missing', () => {
    const stops = [stop(seoul, 'walk'), stop(gangnam, 'car'), stop(tokyo, 'walk')];
    const legs = new Map<string, LegState>([[legKey('walk', seoul, gangnam), { status: 'error', noRoute: true }]]);
    expect(totals(stops, legs)).toMatchObject({ distance: 0, counted: 0, missing: 2, noRoute: 1, failed: 0 });
  });

  it('compares only routes whose every leg is measured', () => {
    const legs = new Map([
      [legKey('walk', seoul, gangnam), done(1000, 600)],
      [legKey('car', seoul, gangnam), done(1200, 100)],
    ]);
    const walk = totals([stop(seoul, 'walk'), stop(gangnam, 'walk')], legs);
    const car = totals([stop(seoul, 'car'), stop(gangnam, 'walk')], legs);
    const unmeasured = totals([stop(seoul, 'walk'), stop(gangnam, 'transit'), stop(tokyo, 'walk')], legs);
    expect(difference(car, walk)).toEqual({ distance: 200, duration: -480 });
    expect(difference(unmeasured, walk)).toBeNull();
  });
});

it('formats distance and time', () => {
  expect(formatDistance(354)).toBe('350m');
  expect(formatDistance(996)).toBe('1.0km');
  expect(formatDistance(398_800)).toBe('399km');
  expect(formatDuration(10)).toBe('1분');
  expect(formatDuration(3600)).toBe('1시간');
  expect(formatDuration(3599 * 2)).toBe('2시간');
  expect(formatDuration(5400)).toBe('1시간 30분');
});

describe('map app links', () => {
  it('uses Naver only when both ends are in Korea', () => {
    expect(mapProvider(seoul, gangnam)).toBe('naver');
    expect(mapProvider(seoul, tokyo)).toBe('google');
    expect(mapProvider(tokyo, tokyo)).toBe('google');
  });

  it('builds the Google link', () => {
    const url = new URL(googleMapsUrl('transit', [seoul, tokyo]));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      api: '1',
      origin: '37.5547,126.9707',
      destination: '35.6812,139.7671',
      travelmode: 'transit',
    });
  });

  it('asks each app for the chosen mode', () => {
    const google = (['walk', 'car'] as const).map((m) => new URL(googleMapsUrl(m, [tokyo, tokyo])).searchParams.get('travelmode'));
    expect(google).toEqual(['walking', 'driving']);
    const naver = (['walk', 'car'] as const).map((m) => naverMapUrl(m, [seoul, gangnam], 'x', false).split('?')[0]);
    expect(naver).toEqual(['nmap://route/walk', 'nmap://route/car']);
  });

  it('builds the Naver links with escaped names', () => {
    const ios = naverMapUrl('transit', [seoul, gangnam], 'https://example.com', false);
    expect(ios.startsWith('nmap://route/public?slat=37.5547&slng=126.9707&')).toBe(true);
    expect(new URLSearchParams(ios.split('?')[1]).get('dname')).toBe('강남역 & 2번 출구');
    const android = naverMapUrl('transit', [seoul, gangnam], 'https://example.com', true);
    expect(android).toMatch(/^intent:\/\/route\/public\?.*#Intent;scheme=nmap;.*package=com\.nhn\.android\.nmap;end$/);
  });
});

describe('whole route links', () => {
  const route = (at: typeof seoul, modes: Stop['mode'][]): Stop[] =>
    modes.map((mode, i) => ({ ...at, lat: at.lat + i / 1000, id: String(i), name: `${i + 1}`, mode }));
  const shape = (stops: Stop[], phone = true) =>
    mapParts(stops, phone).map((p) => [p.provider, p.mode, p.start, p.stops.length]);
  const walks = (n: number) => Array<Stop['mode']>(n).fill('walk');

  it('keeps one way of travelling in one link up to each app\'s limit', () => {
    expect(shape(route(seoul, walks(7)))).toEqual([['naver', 'walk', 0, 7]]);
    expect(shape(route(seoul, walks(8)))).toEqual([['naver', 'walk', 0, 7], ['naver', 'walk', 6, 2]]);
    expect(shape(route(tokyo, walks(11)), false)).toEqual([['google', 'walk', 0, 11]]);
    expect(shape(route(tokyo, walks(6)))).toEqual([['google', 'walk', 0, 5], ['google', 'walk', 4, 2]]);
  });

  it('cuts where the mode or the map changes, and at every transit leg', () => {
    expect(shape(route(seoul, ['walk', 'walk', 'car', 'transit', 'transit', 'walk']))).toEqual([
      ['naver', 'walk', 0, 3],
      ['naver', 'car', 2, 2],
      ['naver', 'transit', 3, 2],
      ['naver', 'transit', 4, 2],
    ]);
    expect(shape([...route(seoul, walks(2)), ...route(tokyo, walks(2))])).toEqual([
      ['naver', 'walk', 0, 2],
      ['google', 'walk', 1, 3],
    ]);
    expect(mapParts(route(seoul, walks(1)), true)).toEqual([]);
  });

  it('opens a mixed route whole in one mode', () => {
    const mixed = route(seoul, ['walk', 'transit', 'car', 'walk']);
    expect(wholeIn('car', mixed, true).map((p) => [p.mode, p.stops.length])).toEqual([['car', 4]]);
    expect(mixed[0].mode).toBe('walk');
  });

  it('builds the address of Naver\'s website', () => {
    const [start, end, between, mode] = naverWebUrl('walk', [seoul, gangnam, { ...tokyo, name: 'a/b:c,d' }, seoul])
      .replace('https://map.naver.com/p/directions/', '')
      .split('/');
    expect(start).toBe(end);
    const [x, y, name] = start.split(',');
    // Seoul Station in EPSG:3857.
    expect(Math.abs(Number(x) - 14134313.7)).toBeLessThan(1);
    expect(Math.abs(Number(y) - 4516709.4)).toBeLessThan(1);
    expect(decodeURIComponent(name)).toBe('서울역');
    expect(between.split(':').map((p) => decodeURIComponent(p.split(',')[2]))).toEqual([gangnam.name, 'a b c d']);
    expect(mode).toBe('walk');
    expect(naverWebUrl('transit', [seoul, gangnam])).toMatch(/\/-\/transit$/);
  });

  it('puts the places between in order', () => {
    const google = new URL(googleMapsUrl('walk', [tokyo, seoul, gangnam, tokyo])).searchParams;
    expect(google.get('waypoints')).toBe('37.5547,126.9707|37.4979,127.0276');
    const naver = new URLSearchParams(naverMapUrl('car', [seoul, gangnam, tokyo, seoul], 'x', false).split('?')[1]);
    expect([naver.get('v1lat'), naver.get('v1lng'), naver.get('v1name')]).toEqual(['37.4979', '127.0276', gangnam.name]);
    expect([naver.get('v2name'), naver.get('v3lat'), naver.get('dname')]).toEqual(['도쿄역', null, '서울역']);
  });
});

describe('createQueue', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('spaces out jobs and keeps going after a failure', async () => {
    const queue = createQueue(1000);
    const started: number[] = [];
    const t0 = Date.now();
    const job = (fail: boolean) => async () => {
      started.push(Date.now() - t0);
      if (fail) throw new Error('x');
    };
    const first = queue(job(true)).catch(() => 'failed');
    const second = queue(job(false));
    await vi.advanceTimersByTimeAsync(1500);
    expect(await first).toBe('failed');
    await second;
    expect(started).toEqual([0, 1000]);
  });
});
