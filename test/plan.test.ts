import { describe, expect, it } from 'vitest';
import {
  addToDay,
  arrivals,
  dayCount,
  formatClock,
  formatDate,
  joinDay,
  rememberPlan,
  splitDay,
  startDayAt,
  stayAt,
  tidy,
} from '../src/plan';
import { legKey, totals, type LegState, type Stop } from '../src/route';
import { usedLegKeys, type Route } from '../src/store';

const stop = (id: string, day = 0): Stop => ({ id, name: id, lat: id.charCodeAt(0) / 10, lng: 127, mode: 'walk', ...(day && { day }) });
const route = (days: string[], starts?: number[]): Route => ({
  id: 'r',
  name: 'r',
  stops: days.flatMap((ids, day) => [...ids].map((id) => stop(id, day))),
  ...(starts && { starts }),
});
const days = (r: Route) =>
  Array.from({ length: dayCount(r.stops) }, (_, d) => r.stops.filter((s) => (s.day ?? 0) === d).map((s) => s.id).join(''));
const find = (r: Route, id: string) => r.stops.find((s) => s.id === id)!;
const measured = (stops: Stop[], minutes: number) =>
  new Map<string, LegState>(
    stops.slice(0, -1).map((s, i) => [legKey('walk', s, stops[i + 1]), { status: 'done', route: { distance: 100, duration: minutes * 60, path: null } }]),
  );

describe('days', () => {
  it('splits a day and joins it again', () => {
    const r = route(['abcd', 'ef'], [540, 600]);
    splitDay(r, find(r, 'c'));
    expect(days(r)).toEqual(['ab', 'cd', 'ef']);
    expect(r.starts).toEqual([540, 540, 600]);
    joinDay(r, 1);
    expect(days(r)).toEqual(['abcd', 'ef']);
    expect(r.starts).toEqual([540, 600]);
  });

  it('adds to the end of a day, or to a new one', () => {
    const r = route(['ab', 'c'], [540, 600]);
    addToDay(r, stop('x'), 0);
    addToDay(r, stop('y'), 2);
    expect(days(r)).toEqual(['abx', 'c', 'y']);
    expect(r.starts).toEqual([540, 600, 600]);
  });

  it('starts a day somewhere else', () => {
    const r = route(['ab', 'c'], [540, 600]);
    startDayAt(r, stop('x'), 1);
    startDayAt(r, stop('y'), 2);
    expect(days(r)).toEqual(['ab', 'xc', 'y']);
    expect(r.starts).toEqual([540, 600, 600]);
  });

  it('closes the gap when a day empties, and can bring it back', () => {
    const r = route(['a', 'b', 'c'], [540, 600, 660]);
    const undo = rememberPlan(r);
    r.stops.splice(1, 1);
    tidy(r);
    expect(days(r)).toEqual(['a', 'c']);
    expect(r.starts).toEqual([540, 660]);
    addToDay(r, stop('z'), 1);
    undo();
    expect(days(r)).toEqual(['a', 'bz', 'c']);
    expect(r.starts).toEqual([540, 600, 660]);
  });

  it('does not travel between the last stop of a day and the first of the next', () => {
    const r = route(['ab', 'cd']);
    expect(usedLegKeys([r]).size).toBe(2);
    expect(totals(r.stops, measured(r.stops, 10))).toMatchObject({ counted: 2, missing: 0, duration: 1200 });
  });
});

describe('times', () => {
  it('adds stays and travel, rounded as shown', () => {
    const { stops } = route(['abc']);
    expect(arrivals(stops, 540, measured(stops, 10.4))).toEqual([540, 550, 620]);
    stops[0].stay = 30;
    stops[1].stay = 0;
    expect(arrivals(stops, 540, measured(stops, 10.4))).toEqual([540, 580, 590]);
  });

  it('stops at a leg that is not measured', () => {
    const { stops } = route(['abc']);
    expect(arrivals(stops, 540, measured(stops.slice(0, 2), 10))).toEqual([540, 550, null]);
  });

  it('assumes a stay only between the first and the last', () => {
    const { stops } = route(['abc']);
    expect(stops.map((_, i) => stayAt(stops, i))).toEqual([0, 60, 0]);
  });

  it.each([
    [0, '오전 12:00'],
    [605, '오전 10:05'],
    [720, '오후 12:00'],
    [1439, '오후 11:59'],
    [1500, '다음 날 오전 1:00'],
  ])('writes %i minutes as %s', (minutes, text) => expect(formatClock(minutes)).toBe(text));

  it('dates each day, over the end of a month', () => {
    expect(formatDate('2027-02-28', 0)).toBe('2/28 (일)');
    expect(formatDate('2027-02-28', 1)).toBe('3/1 (월)');
  });
});
