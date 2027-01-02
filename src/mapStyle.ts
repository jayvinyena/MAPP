import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';

export const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

/** Left out because they compete with the route: road numbers, one-way arrows, land use tints, 3D buildings. */
const HIDDEN = /shield|one_way|hatching|natural_earth|residential|hospital|school|building-3d/;

interface Palette {
  land: string; green: string; water: string; building: string; casing: string; rail: string; road: string;
  place: string; name: string; halo: string;
  /** Everything else, which keeps its own colour when left out. */
  otherFill?: string; otherLine?: string; otherText?: string;
}

const LIGHT: Palette = {
  land: '#f3f3ef', green: '#dcead7', water: '#bcd9ea', building: '#e9e8e2', casing: '#dddcd5', rail: '#d4d4ce', road: '#ffffff',
  place: '#4f5b57', name: '#717b76', halo: '#ffffff',
};
const DARK: Palette = {
  land: '#1b2422', green: '#21332a', water: '#14303f', building: '#232d2a', casing: '#1b2422', rail: '#2c3835', road: '#34423e',
  place: '#c3cfcb', name: '#8b9a95', halo: '#1b2422',
  otherFill: '#202a27', otherLine: '#465450', otherText: '#7fa3b5',
};

/** The colour of a flat or line layer, or null to keep the original. */
function colorOf(id: string, c: Palette): string | null {
  if (id === 'park' || /wood|grass/.test(id)) return c.green;
  if (id === 'water' || /^waterway/.test(id)) return c.water;
  if (id === 'building') return c.building;
  if (/casing/.test(id)) return c.casing;
  if (/rail/.test(id)) return c.rail;
  if (/^(road|tunnel|bridge)_/.test(id)) return c.road;
  return null;
}

/** Quiets the base map so that the route is the strongest thing on it. */
export function quietStyle(style: StyleSpecification, dark = false): StyleSpecification {
  const c = dark ? DARK : LIGHT;
  const layers = style.layers
    .filter((layer) => !HIDDEN.test(layer.id))
    .map((layer): LayerSpecification => {
      if (layer.type === 'background') return { ...layer, paint: { 'background-color': c.land } };
      if (layer.type === 'symbol') {
        const color = /^(highway-name|poi)/.test(layer.id) ? c.name : layer.id.startsWith('label') ? c.place : c.otherText;
        if (!color) return layer;
        return { ...layer, paint: { ...layer.paint, 'text-color': color, 'text-halo-color': c.halo } };
      }
      const color = colorOf(layer.id, c) ?? (layer.type === 'line' ? c.otherLine : c.otherFill);
      if (!color) return layer;
      if (layer.type === 'line') return { ...layer, paint: { ...layer.paint, 'line-color': color } };
      // Patterned fills ignore their colour, and the patterns are drawn for a light map.
      if (dark && layer.type === 'fill') {
        const { 'fill-pattern': _, ...paint } = layer.paint ?? {};
        return { ...layer, paint: { ...paint, 'fill-color': color } };
      }
      if (layer.type === 'fill' && !layer.paint?.['fill-pattern']) {
        return { ...layer, paint: { ...layer.paint, 'fill-color': color } };
      }
      return layer;
    });
  return { ...style, layers };
}
