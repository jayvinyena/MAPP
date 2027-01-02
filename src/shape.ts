import type { LatLng } from './route';

/** Places the stops in a square of the given size, north up, keeping the route's proportions. */
export function shapePoints(stops: readonly LatLng[], size: number, margin: number): [number, number][] {
  if (!stops.length) return [];
  const squeeze = Math.cos((stops[0].lat * Math.PI) / 180); // A degree of longitude is shorter than one of latitude.
  const xs = stops.map((s) => s.lng * squeeze);
  const ys = stops.map((s) => -s.lat);
  const middle = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
  const span = (v: number[]) => Math.max(...v) - Math.min(...v);
  const scale = (size - 2 * margin) / (Math.max(span(xs), span(ys)) || 1);
  const place = (v: number, mid: number) => Math.round((size / 2 + (v - mid) * scale) * 10) / 10;
  return stops.map((_, i) => [place(xs[i], middle(xs)), place(ys[i], middle(ys))]);
}

/** A small drawing of a route. The first stop is green and the last orange. */
export function routeShape(stops: readonly LatLng[]): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'shape');
  svg.setAttribute('viewBox', '0 0 96 96');
  svg.setAttribute('aria-hidden', 'true');
  const add = (tag: string, attributes: Record<string, string | number>) => {
    const node = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    svg.append(node);
  };
  const points = shapePoints(stops, 96, 13);
  add('polyline', { points: points.map((p) => p.join()).join(' ') });
  for (const [cx, cy] of points.slice(1, -1)) add('circle', { cx, cy, r: 3.4 });
  // The ends go on top of stops that lie close to them.
  const [first, last] = [points[0], points.at(-1)!];
  add('circle', { cx: last[0], cy: last[1], r: 5.5, class: 'last' });
  add('circle', { cx: first[0], cy: first[1], r: 5.5, class: 'first' });
  return svg;
}
