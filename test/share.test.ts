import { expect, it } from 'vitest';
import { compareArrival, fitsQr, makeLink, readLink, receive } from '../src/share';
import type { Route } from '../src/store';

const BASE = 'https://mapp.example/';
const route = (id: string, name = id, count = 2): Route => ({
  id,
  name,
  stops: Array.from({ length: count }, (_, i) => ({
    id: `${id}-${i}`,
    name: `서울 명소 ${i + 1}번`,
    lat: 37.5796212345 + i * 0.0137,
    lng: 126.9770412345 - i * 0.0091,
    mode: (['walk', 'transit', 'car'] as const)[i % 3],
  })),
});
const book = () => ({ currentId: 'a', routes: [route('a'), route('b')] });
const packed = async (data: unknown) => {
  const stream = new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const code = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${BASE}#r=${code}`;
};

it('carries routes through a link', async () => {
  const sent = [route('a', '서울 하루 🏯', 3), route('b')];
  const link = await makeLink(BASE, sent);
  expect(link).toMatch(/^https:\/\/mapp\.example\/#r=[\w-]+$/);
  const got = (await readLink(`이 노선 봐줘 ${link} 어때?`))!;
  expect(got.map((r) => [r.id, r.name])).toEqual([['a', '서울 하루 🏯'], ['b', 'b']]);
  expect(got[0].stops.map((s) => s.mode)).toEqual(['walk', 'transit', 'car']);
  expect(got[0].stops[0]).toMatchObject({ name: '서울 명소 1번', lat: 37.579621, lng: 126.977041 });
});

it('fits an ordinary route in a QR code', async () => {
  expect(fitsQr(await makeLink(BASE, [route('a', '노선', 15)]))).toBe(true);
});

it('rejects damaged or unsafe links', async () => {
  const link = await makeLink(BASE, [route('a')]);
  expect(await readLink(link.slice(0, -12))).toBeNull();
  expect(await readLink(BASE)).toBeNull();
  expect(await readLink(`${BASE}#r=hello`)).toBeNull();
  expect(await readLink(await packed([3, [['a', 'a', []]]]))).toBeNull();
  expect(await readLink(await packed([1, []]))).toBeNull();
  expect(await readLink(await packed([1, [['a', 'a', [['x', 200, 0, 0]]]]]))).toBeNull();
  expect(await readLink(await packed([1, [['a', 'a', [['x', 1, 1, 9]]]]]))).toBeNull();
  const odd = await readLink(await packed([1, [['"]', 'a', [['x', 1, 1, 0]]]]]));
  expect(odd![0].id).not.toBe('"]');
});

it('knows whether a received route is new, changed or the same', async () => {
  const [same] = (await readLink(await makeLink(BASE, [route('a')])))!;
  expect(compareArrival(book(), same)).toBe('same');
  expect(compareArrival(book(), { ...same, name: '다른 이름' })).toBe('changed');
  expect(compareArrival(book(), route('z'))).toBe('new');
});

it('replaces a changed route or keeps both', () => {
  const before = book();
  const changed = route('b', 'b', 3);
  const replaced = receive(before, [changed], false);
  expect(replaced.routes.map((r) => [r.id, r.stops.length])).toEqual([['a', 2], ['b', 3]]);
  expect(replaced.currentId).toBe('b');

  const both = receive(before, [changed], true);
  expect(both.routes.map((r) => r.name)).toEqual(['a', 'b', 'b (받음)']);
  expect(both.currentId).toBe(both.routes[2].id);
  expect(before).toEqual(book());
});

it('adds new routes in place of unused empty ones and skips ones already here', () => {
  const start = { currentId: 'e', routes: [route('e', '노선 1', 0), route('a')] };
  const after = receive(start, [route('a'), route('z')], false);
  expect(after.routes.map((r) => r.id)).toEqual(['a', 'z']);
  expect(after.currentId).toBe('a');
});

it('carries days, times and memos, and leaves plain routes readable by older copies', async () => {
  const planned: Route = { ...route('a', 'a', 3), date: '2027-03-14', starts: [540, 600] };
  Object.assign(planned.stops[1], { stay: 0, memo: '예약 1234' });
  planned.stops[2].day = 1;
  const [got] = (await readLink(await makeLink(BASE, [planned])))!;
  expect(got).toMatchObject({ date: '2027-03-14', starts: [540, 600] });
  expect(got.stops[0]).not.toHaveProperty('stay');
  expect(got.stops[1]).toMatchObject({ stay: 0, memo: '예약 1234' });
  expect(got.stops[2].day).toBe(1);
  expect(compareArrival({ currentId: 'a', routes: [planned] }, got)).toBe('same');
  expect(compareArrival({ currentId: 'a', routes: [route('a', 'a', 3)] }, got)).toBe('changed');

  const plain = await makeLink(BASE, [route('a')]);
  expect(plain).toBe(await packed([1, [['a', 'a', route('a').stops.map((s, i) => [s.name, +s.lat.toFixed(6), +s.lng.toFixed(6), i])]]]));
});

it('ignores times and dates that make no sense', async () => {
  const [got] = (await readLink(await packed([2, [['a', 'a', [['x', 1, 1, 0, -2, 9999, 5]], 'soon', [99999]]]])))!;
  expect(got).not.toHaveProperty('date');
  expect(got).not.toHaveProperty('starts');
  expect(Object.keys(got.stops[0]).sort()).toEqual(['id', 'lat', 'lng', 'mode', 'name']);
});
