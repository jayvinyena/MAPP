import { describe, expect, it } from 'vitest';
import { decodeLine, departureTime, readTrip } from '../src/transit';

describe('departureTime', () => {
  const friday = new Date('2027-01-01T15:00:00Z');
  it.each([
    ['서울', 126.98, '2027-01-04T02:00:00.000Z'],
    ['도쿄', 139.77, '2027-01-04T01:00:00.000Z'],
    ['파리', 2.34, '2027-01-04T10:00:00.000Z'],
    ['로스앤젤레스', -118.24, '2027-01-04T18:00:00.000Z'],
  ])('%s: a weekday morning', (_name, lng, expected) => expect(departureTime({ lat: 0, lng }, friday)).toBe(expected));

  it('is never today', () => {
    expect(departureTime({ lat: 0, lng: 0 }, new Date('2027-01-05T01:00:00Z'))).toBe('2027-01-06T10:00:00.000Z');
  });
});

it('decodes the reference polyline', () => {
  expect(decodeLine('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5)).toEqual([
    [-120.2, 38.5],
    [-120.95, 40.7],
    [-126.453, 43.252],
  ]);
});

describe('readTrip', () => {
  const at = (lat: number) => ({ lat, lon: 127 });
  const walk = { mode: 'WALK', distance: 300, from: at(37), to: at(37.001), legGeometry: { points: '', precision: 6 } };
  const ride = { mode: 'SUBWAY', routeShortName: '2호선', from: at(37.001), to: at(37.011), legGeometry: { points: '', precision: 6 } };
  const change = { ...walk, distance: undefined, from: at(37.011), to: at(37.011) };

  it('takes the quickest trip, then the one with fewer changes', () => {
    const trip = readTrip({
      itineraries: [
        { duration: 900, transfers: 0, legs: [ride] },
        { duration: 800, transfers: 1, legs: [walk, ride, change, { ...ride, routeShortName: 'B' }] },
        { duration: 800, transfers: 0, legs: [walk, { ...ride, routeShortName: '', displayName: 'KTX' }] },
      ],
    });
    expect(trip).toMatchObject({ duration: 800, lines: ['KTX'] });
    // 300 m stated for the walk, plus 0.01 degrees of latitude measured for the ride.
    expect(trip!.distance).toBeCloseTo(300 + 1112, 0);
    expect(trip!.path).toHaveLength(4);
  });

  it('ignores a bus line that wanders off, but trusts a railway’s', () => {
    // Out to the far point and back, over a stop-to-stop trip of 0.01 degrees.
    const wander = { ...ride, routeShortName: '8100', legGeometry: { points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', precision: 5 } };
    const read = (mode: string) => readTrip({ itineraries: [{ duration: 1, transfers: 0, legs: [{ ...wander, mode }] }] })!;
    expect(read('TRAM').distance).toBeCloseTo(1112, 0);
    expect(read('TRAM').lines).toEqual(['8100번']);
    expect(read('REGIONAL_RAIL').distance).toBeGreaterThan(100_000);
  });

  it('marks the parts that only join stops', () => {
    const known = { ...ride, mode: 'SUBWAY', legGeometry: { points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', precision: 5 } };
    const read = (legs: object[]) => readTrip({ itineraries: [{ duration: 1, transfers: 0, legs }] })!;
    expect(read([known, { ...known, mode: 'TRAM' }]).parts!.map((p) => p.rough)).toEqual([false, true]);
    expect(read([known])).not.toHaveProperty('parts');
  });

  it('falls back to walking, and to nothing', () => {
    expect(readTrip({ itineraries: [], direct: [{ duration: 200, legs: [walk] }] })).toMatchObject({ distance: 300, lines: [] });
    expect(readTrip({ itineraries: [], direct: [] })).toBeNull();
  });
});
