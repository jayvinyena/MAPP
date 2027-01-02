import { describe, expect, it } from 'vitest';
import { legKey, type LegState, type Stop } from '../src/route';
import { copyRoute, emptyRoute, moveStop, parse, removeRoute, serialize, type Book } from '../src/store';

const stop = (id: string, lat: number, mode: Stop['mode'] = 'walk'): Stop => ({ id, name: id, lat, lng: 127, mode });
const book = (): Book => ({
  currentId: 'b',
  routes: [
    { id: 'a', name: '노선 1', stops: [stop('x', 37), stop('y', 37.1)] },
    { id: 'b', name: '부산', stops: [] },
    { id: 'c', name: '노선 4', stops: [] },
  ],
});

describe('saving and loading', () => {
  it('restores routes and distances, drops line shapes and unused legs', () => {
    const b = book();
    const [x, y] = b.routes[0].stops;
    const used = legKey('walk', x, y);
    b.routes[0].stops.push(stop('z', 37.2));
    b.routes[0].stops[1].mode = 'transit';
    const ride = legKey('transit', y, b.routes[0].stops[2]);
    const legs = new Map<string, LegState>([
      [used, { status: 'done', route: { distance: 10, duration: 5, path: [[1, 2]] } }],
      [ride, { status: 'done', route: { distance: 20, duration: 9, path: [], lines: ['2호선'] } }],
      [legKey('car', x, y), { status: 'done', route: { distance: 9, duration: 1, path: [] } }],
    ]);
    const loaded = parse(serialize(b, legs));
    expect(loaded.book).toEqual(b);
    expect([...loaded.legs]).toEqual([
      [used, { status: 'done', route: { distance: 10, duration: 5, path: null } }],
      [ride, { status: 'done', route: { distance: 20, duration: 9, path: null, lines: ['2호선'] } }],
    ]);
  });

  it('restores days, times and memos', () => {
    const b = book();
    Object.assign(b.routes[0], { date: '2027-03-14', starts: [540, 600] });
    Object.assign(b.routes[0].stops[0], { stay: 30, memo: '10시 예약' });
    b.routes[0].stops[1].day = 1;
    expect(parse(serialize(b, new Map())).book).toEqual(b);
  });

  it.each([null, '', '{bad', '[]', '{"routes":[]}', '{"routes":[{"id":1}],"legs":5}'])(
    'starts with one empty route for %j',
    (text) => {
      const { book: b, legs } = parse(text);
      expect(b.routes).toHaveLength(1);
      expect(b.currentId).toBe(b.routes[0].id);
      expect(legs.size).toBe(0);
    },
  );

  it('measures transit again when it was saved by an older version', () => {
    const b = book();
    const [x, y] = b.routes[0].stops;
    const text = JSON.stringify({ ...b, legs: { [legKey('walk', x, y)]: [10, 5], [legKey('transit', x, y)]: [220_000, 13_620, ['8894360번']] } });
    expect([...parse(text).legs.keys()]).toEqual([legKey('walk', x, y)]);
  });

  it('skips broken stops and repairs unknown modes', () => {
    const text = JSON.stringify({
      routes: [{ id: 'a', name: 'A', stops: [{ name: 'x', lat: 'no', lng: 1 }, { id: 's', name: 's', lat: 1, lng: 2, mode: 'boat' }] }],
      currentId: 'gone',
    });
    const { book: b } = parse(text);
    expect(b.currentId).toBe('a');
    expect(b.routes[0].stops).toEqual([{ id: 's', name: 's', lat: 1, lng: 2, mode: 'walk' }]);
  });
});

it('names a new route after the highest number', () => {
  expect(emptyRoute(book().routes).name).toBe('노선 5');
});

it('copies a route without sharing its stops', () => {
  const original = { ...book().routes[0], starts: [540] };
  const copy = copyRoute(original);
  copy.stops[0].mode = 'car';
  copy.starts![0] = 0;
  expect(original.stops[0].mode).toBe('walk');
  expect(original.starts).toEqual([540]);
  expect(copy.stops[0].id).not.toBe(original.stops[0].id);
});

it('removes routes and always leaves one open', () => {
  expect(removeRoute(book(), 'b').currentId).toBe('c');
  expect(removeRoute(book(), 'a').currentId).toBe('b');
  const last = removeRoute({ currentId: 'a', routes: [book().routes[0]] }, 'a');
  expect(last.routes).toHaveLength(1);
  expect(last.currentId).toBe(last.routes[0].id);
});

it('moves a stop and ignores moves past the ends', () => {
  const stops = [stop('1', 1), stop('2', 2), stop('3', 3)];
  moveStop(stops, 2, 1);
  expect(stops.map((s) => s.id)).toEqual(['1', '3', '2']);
  moveStop(stops, 0, -1);
  moveStop(stops, 2, 3);
  expect(stops.map((s) => s.id)).toEqual(['1', '3', '2']);
});
