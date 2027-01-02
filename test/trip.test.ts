import { describe, expect, it } from 'vitest';
import { compassHeading, isNear, leftTo, parseTrip, shareLeft } from '../src/trip';
import type { RouteResult } from '../src/route';

/** North for about 1,112 m, then east for about 883 m. */
const path: [number, number][] = [[127, 37.5], [127, 37.51], [127.01, 37.51]];
const leg: RouteResult = { distance: 2000, duration: 1500, path };
const end = { lat: 37.51, lng: 127.01 };
const at = (lat: number, lng: number, accuracy = 10) => ({ lat, lng, accuracy });

describe('what is left to the next stop', () => {
  it('goes along the line, round its corners', () => {
    expect(shareLeft(at(37.5, 127), path, 'walk')).toBeCloseTo(1);
    expect(shareLeft(at(37.505, 127), path, 'walk')).toBeCloseTo(0.721, 2);
    expect(shareLeft(at(37.51, 127.005), path, 'walk')).toBeCloseTo(0.221, 2);
    expect(shareLeft(at(37.51, 127.01), path, 'walk')).toBeCloseTo(0);
  });

  it('shrinks the distance and the time alike', () => {
    const left = leftTo(end, at(37.505, 127), 'walk', leg);
    expect(left.straight).toBe(false);
    expect(left.distance / 2000).toBeCloseTo(left.duration! / 1500);
  });

  it('gives the straight distance away from the line, and without one', () => {
    for (const left of [leftTo(end, at(37.505, 127.005), 'walk', leg), leftTo(end, at(37.505, 127.005), 'walk', null), leftTo(end, at(37.505, 127.005), 'walk', { ...leg, path: null })]) {
      expect(left).toMatchObject({ straight: true, duration: null });
      expect(left.distance).toBeCloseTo(709, -1);
    }
  });

  it('allows for a poor fix and for roughly drawn rides', () => {
    const beside = [37.505, 127.0015] as const; // About 132 m off.
    expect(shareLeft(at(...beside), path, 'walk')).toBeNull();
    expect(shareLeft(at(...beside, 90), path, 'walk')).not.toBeNull();
    expect(leftTo(end, at(...beside), 'transit', leg)).toMatchObject({ straight: false, duration: null });
  });

  it('knows when the stop is near', () => {
    expect(isNear(end, at(37.5103, 127.01))).toBe(true);
    expect(isNear(end, at(37.515, 127.01, 5000))).toBe(false);
  });
});

describe('the compass', () => {
  it('follows the top edge of a phone lying flat', () => {
    expect(compassHeading(0, 0, 0)).toBeCloseTo(0);
    expect(compassHeading(270, 0, 0)).toBeCloseTo(90);
    expect(compassHeading(270, 0, 25)).toBeCloseTo(90); // Rolled to the side.
  });
  it('follows the back of a phone held upright', () => {
    expect(compassHeading(270, 50, 0)).toBeCloseTo(90);
    expect(compassHeading(270, 89, 0)).toBeCloseTo(90);
    expect(compassHeading(180, 100, 0)).toBeCloseTo(180);
  });
});

describe('a trip left open', () => {
  const trip = { routeId: 'r', stopId: 's', at: 1000 };
  it('comes back the same day and not later', () => {
    expect(parseTrip(JSON.stringify(trip), 2000)).toEqual(trip);
    expect(parseTrip(JSON.stringify(trip), 1000 + 13 * 3600_000)).toBeNull();
  });
  it('ignores anything unreadable', () => {
    for (const text of [null, '{', '{}', '[]', '{"routeId":1}']) expect(parseTrip(text, 0)).toBeNull();
  });
});
