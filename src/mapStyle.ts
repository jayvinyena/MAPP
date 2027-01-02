import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';

export const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

/** Left out because they compete with the route: road numbers, one-way arrows, land use tints, 3D buildings. */
const HIDDEN = /shield|one_way|hatching|natural_earth|residential|hospital|school|building-3d/;

const LAND = '#f3f3ef';
const GREEN = '#dcead7';
const WATER = '#bcd9ea';

/** The colour of a flat or line layer, or null to keep the original. */
function colorOf(id: string): string | null {
  if (id === 'park' || /wood|grass/.test(id)) return GREEN;
  if (id === 'water' || /^waterway/.test(id)) return WATER;
  if (id === 'building') return '#e9e8e2';
  if (/casing/.test(id)) return '#dddcd5';
  if (/rail/.test(id)) return '#d4d4ce';
  if (/^(road|tunnel|bridge)_/.test(id)) return '#ffffff';
  return null;
}

/** Quiets the base map so that the route is the strongest thing on it. */
export function quietStyle(style: StyleSpecification): StyleSpecification {
  const layers = style.layers
    .filter((layer) => !HIDDEN.test(layer.id))
    .map((layer): LayerSpecification => {
      if (layer.type === 'background') return { ...layer, paint: { 'background-color': LAND } };
      if (layer.type === 'symbol') {
        if (!/^(label|highway-name|poi)/.test(layer.id)) return layer;
        const color = layer.id.startsWith('label') ? '#4f5b57' : '#717b76';
        return { ...layer, paint: { ...layer.paint, 'text-color': color, 'text-halo-color': '#ffffff' } };
      }
      const color = colorOf(layer.id);
      if (!color) return layer;
      if (layer.type === 'line') return { ...layer, paint: { ...layer.paint, 'line-color': color } };
      // Patterned fills ignore their colour.
      if (layer.type === 'fill' && !layer.paint?.['fill-pattern']) {
        return { ...layer, paint: { ...layer.paint, 'fill-color': color } };
      }
      return layer;
    });
  return { ...style, layers };
}
