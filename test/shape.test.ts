import { expect, test } from 'vitest';
import { shapePoints } from '../src/shape';

test('the drawing fills the square with north up', () => {
  const [south, north] = shapePoints([{ lat: 37, lng: 127 }, { lat: 38, lng: 127 }], 100, 10);
  expect(south).toEqual([50, 90]);
  expect(north).toEqual([50, 10]);
});

test('proportions are kept, with longitude squeezed', () => {
  const [a, b, c] = shapePoints([{ lat: 60, lng: 10 }, { lat: 60, lng: 11 }, { lat: 61, lng: 10 }], 100, 10);
  expect(a[1] - c[1]).toBe(80);
  expect(b[0] - a[0]).toBeCloseTo(40, 0);
});

test('a single place sits in the middle', () => {
  expect(shapePoints([{ lat: 37, lng: 127 }], 100, 10)).toEqual([[50, 50]]);
  expect(shapePoints([], 100, 10)).toEqual([]);
});
