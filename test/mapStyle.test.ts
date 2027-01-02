import type { StyleSpecification } from 'maplibre-gl';
import { expect, test } from 'vitest';
import { quietStyle } from '../src/mapStyle';

const style = {
  version: 8,
  sources: { s: { type: 'vector' } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#fff' } },
    { id: 'road_motorway', type: 'line', source: 's', 'source-layer': 'r', paint: { 'line-color': '#fc8', 'line-width': 3 } },
    { id: 'road_motorway_casing', type: 'line', source: 's', 'source-layer': 'r', paint: { 'line-color': '#e9ac77' } },
    { id: 'road_shield_us', type: 'symbol', source: 's', 'source-layer': 'r' },
    { id: 'boundary_2', type: 'line', source: 's', 'source-layer': 'b', paint: { 'line-color': '#123456' } },
    { id: 'landcover_wood', type: 'fill', source: 's', 'source-layer': 'l', paint: { 'fill-pattern': 'wood' } },
  ],
} as StyleSpecification;

test('roads lose their colour but keep their width', () => {
  const road = quietStyle(style).layers.find((l) => l.id === 'road_motorway')!;
  expect(road.paint).toEqual({ 'line-color': '#ffffff', 'line-width': 3 });
});

test('road numbers are left out and unknown layers stay as they are', () => {
  const layers = quietStyle(style).layers;
  expect(layers.map((l) => l.id)).not.toContain('road_shield_us');
  expect(layers.find((l) => l.id === 'boundary_2')).toBe(style.layers[4]);
  expect(layers.find((l) => l.id === 'landcover_wood')).toBe(style.layers[5]);
});

test('the original style is not changed', () => {
  const before = structuredClone(style);
  quietStyle(style);
  expect(style).toEqual(before);
});

test('a dark map leaves nothing light', () => {
  const layers = quietStyle(style, true).layers;
  const paint = (id: string) => layers.find((l) => l.id === id)!.paint;
  expect(paint('background')).toEqual({ 'background-color': '#1b2422' });
  expect(paint('road_motorway')).toEqual({ 'line-color': '#34423e', 'line-width': 3 });
  expect(paint('boundary_2')).toEqual({ 'line-color': '#465450' });
  expect(paint('landcover_wood')).toEqual({ 'fill-color': '#21332a' });
});
