import type { FeatureCollection } from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import {
  AttributionControl,
  GeolocateControl,
  LngLatBounds,
  Map as MapView,
  Marker,
  setWorkerUrl,
  type GeoJSONSource,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  MODE_LABEL,
  formatDistance,
  formatDuration,
  googleTransitUrl,
  legKey,
  naverTransitUrl,
  totals,
  transitProvider,
  type LatLng,
  type LegState,
  type Mode,
  type Stop,
} from './route';
import { fetchRoute, reverseName, searchPlaces } from './services';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const LINE_COLOR: Record<Mode, string> = { walk: '#d9480f', transit: '#6b7280', car: '#1c6dd0' };
const isAndroid = /Android/i.test(navigator.userAgent);
const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);

const stops: Stop[] = [];
const legs = new Map<string, LegState>();
const markers: Marker[] = [];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

// ---- Map ----

// The bundler moves the library's files, so it can't find its own worker.
setWorkerUrl(workerUrl);

const map = new MapView({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [126.978, 37.5665],
  zoom: 11,
  attributionControl: false,
});
map.addControl(
  new AttributionControl({
    compact: true,
    customAttribution:
      '경로: <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">OSRM·FOSSGIS</a>' +
      ' · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">지도 오류 신고</a>',
  }),
  'top-left',
);
map.addControl(new GeolocateControl({ positionOptions: { enableHighAccuracy: true } }), 'bottom-right');

map.on('style.load', () => {
  for (const layer of map.getStyle().layers) {
    if (layer.type !== 'symbol') continue;
    if (JSON.stringify(layer.layout?.['text-field'] ?? '').includes('name')) {
      map.setLayoutProperty(layer.id, 'text-field', ['coalesce', ['get', 'name:ko'], ['get', 'name']]);
    }
  }
  map.addSource('legs', { type: 'geojson', data: lineData() });
  map.addLayer({
    id: 'legs-solid',
    type: 'line',
    source: 'legs',
    filter: ['==', ['get', 'dashed'], false],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 5 },
  });
  map.addLayer({
    id: 'legs-dashed',
    type: 'line',
    source: 'legs',
    filter: ['==', ['get', 'dashed'], true],
    paint: { 'line-color': ['get', 'color'], 'line-width': 3, 'line-dasharray': [2, 2] },
  });
});

map.on('click', (e) => {
  const at = { lat: e.lngLat.lat, lng: e.lngLat.wrap().lng };
  const stop = addStop({ ...at, name: '지도에서 찍은 위치' });
  reverseName(at)
    .then((name) => {
      if (name) {
        stop.name = name;
        render();
      }
    })
    .catch(() => undefined); // The placeholder name still works.
});

/** Legs without a measured route are drawn as a dashed straight line. */
function lineData(): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: stops.slice(0, -1).map((from, i) => {
      const to = stops[i + 1];
      const leg = from.mode === 'transit' ? undefined : legs.get(legKey(from.mode, from, to));
      const path = leg?.status === 'done' ? leg.route.path : null;
      return {
        type: 'Feature',
        properties: { color: LINE_COLOR[from.mode], dashed: !path },
        geometry: {
          type: 'LineString',
          coordinates: path ?? [
            [from.lng, from.lat],
            [to.lng, to.lat],
          ],
        },
      };
    }),
  };
}

function fitStops() {
  if (stops.length < 2) return;
  map.resize(); // The sheet may have just grown and shrunk the map.
  const bounds = new LngLatBounds();
  for (const s of stops) bounds.extend([s.lng, s.lat]);
  map.fitBounds(bounds, { padding: { top: 140, bottom: 40, left: 40, right: 40 }, maxZoom: 15, duration: 600 });
}

// ---- State ----

function addStop(place: LatLng & { name: string }): Stop {
  const stop: Stop = {
    id: crypto.randomUUID(),
    name: place.name,
    lat: place.lat,
    lng: place.lng,
    mode: stops.at(-1)?.mode ?? 'walk',
  };
  stops.push(stop);
  update();
  $('stops').lastElementChild?.scrollIntoView({ block: 'nearest' });
  return stop;
}

function update() {
  for (let i = 0; i < stops.length - 1; i++) loadLeg(stops[i], stops[i + 1]);
  render();
}

function isWanted(key: string): boolean {
  return stops.some((s, i) => i < stops.length - 1 && s.mode !== 'transit' && legKey(s.mode, s, stops[i + 1]) === key);
}

function loadLeg(from: Stop, to: Stop) {
  if (from.mode === 'transit') return;
  const key = legKey(from.mode, from, to);
  if (legs.has(key)) return;
  legs.set(key, { status: 'loading' });
  fetchRoute(from.mode, from, to, () => isWanted(key))
    .then((route) => {
      if (route) legs.set(key, { status: 'done', route });
      else legs.delete(key);
    })
    .catch(() => legs.set(key, { status: 'error' }))
    .finally(render);
}

// ---- Rendering ----

function render() {
  renderSummary();
  renderStops();
  renderMarkers();
  map.getSource<GeoJSONSource>('legs')?.setData(lineData());
}

function renderSummary() {
  const box = $('summary');
  box.replaceChildren();
  if (stops.length < 2) {
    box.append(
      el('h1', '', stops.length ? '다음 목적지를 추가하세요' : '첫 목적지를 추가하세요'),
      el('p', '', '검색하거나 지도를 누르면 추가됩니다.'),
    );
    return;
  }
  const t = totals(stops, legs);
  const line = el('h1');
  if (t.counted) line.append(el('strong', '', formatDistance(t.distance)), ` · ${formatDuration(t.duration)}`);
  else line.textContent = t.missing ? '경로를 계산하지 못했거나 계산 중입니다' : '대중교통 노선';
  box.append(line);
  const notes: string[] = [];
  if (t.transit) notes.push(`대중교통 ${t.transit}구간은 합계에서 제외`);
  if (t.counted && t.missing) notes.push(`아직 반영되지 않은 구간 ${t.missing}개`);
  if (stops.some((s, i) => i < stops.length - 1 && s.mode === 'car')) notes.push('차량 시간은 교통 상황 미반영');
  if (notes.length) box.append(el('p', '', notes.join(' · ')));
}

function renderStops() {
  const focused = document.activeElement?.getAttribute('data-key');
  const list = $('stops');
  list.replaceChildren();
  stops.forEach((stop, i) => {
    const item = el('li');
    const row = el('div', 'stop');
    const name = el('button', 'stop-name', stop.name);
    name.type = 'button';
    name.dataset.key = `go-${stop.id}`;
    name.addEventListener('click', () => map.easeTo({ center: [stop.lng, stop.lat], zoom: Math.max(map.getZoom(), 14) }));
    const remove = el('button', 'remove', '삭제');
    remove.type = 'button';
    remove.setAttribute('aria-label', `${stop.name} 삭제`);
    remove.addEventListener('click', () => {
      stops.splice(stops.indexOf(stop), 1);
      update();
    });
    row.append(el('span', 'number', String(i + 1)), name, remove);
    item.append(row);
    if (i < stops.length - 1) item.append(renderLeg(stop, stops[i + 1]));
    list.append(item);
  });
  if (focused) list.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus({ preventScroll: true });
}

function renderLeg(from: Stop, to: Stop): HTMLElement {
  const leg = el('div', 'leg');
  const modes = el('div', 'modes');
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', `${from.name}에서 ${to.name}까지 이동 수단`);
  for (const mode of ['walk', 'transit', 'car'] as const) {
    const button = el('button', '', MODE_LABEL[mode]);
    button.type = 'button';
    button.dataset.key = `${mode}-${from.id}`;
    button.setAttribute('aria-pressed', String(from.mode === mode));
    button.addEventListener('click', () => {
      from.mode = mode;
      update();
    });
    modes.append(button);
  }
  leg.append(modes, renderLegResult(from, to));
  return leg;
}

function renderLegResult(from: Stop, to: Stop): HTMLElement {
  if (from.mode === 'transit') return renderTransitLink(from, to);
  const key = legKey(from.mode, from, to);
  const state = legs.get(key);
  if (state?.status === 'done') {
    return el('span', 'leg-result', `${formatDistance(state.route.distance)} · ${formatDuration(state.route.duration)}`);
  }
  if (state?.status === 'error') {
    const retry = el('button', 'link', '경로 없음, 다시 시도');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      legs.delete(key);
      update();
    });
    return retry;
  }
  return el('span', 'leg-result pending', '계산 중');
}

function renderTransitLink(from: Stop, to: Stop): HTMLElement {
  if (transitProvider(from, to) === 'google') {
    const link = el('a', 'link', '구글 지도에서 보기');
    link.href = googleTransitUrl(from, to);
    link.target = '_blank';
    link.rel = 'noopener';
    return link;
  }
  const link = el('a', 'link', '네이버 지도에서 보기');
  link.href = naverTransitUrl(from, to, location.origin, isAndroid);
  link.addEventListener('click', (e) => {
    if (!isAndroid && !isIOS) {
      e.preventDefault();
      toast('네이버 지도 앱이 있는 휴대폰에서 열 수 있습니다.');
    } else if (isIOS) {
      // iOS gives no signal when the app is missing, so offer the store if we are still visible.
      setTimeout(() => {
        if (!document.hidden) toast('열리지 않으면 네이버 지도 앱을 설치해 주세요.', 'https://apps.apple.com/kr/app/id311867728');
      }, 1500);
    }
  });
  return link;
}

function renderMarkers() {
  while (markers.length) markers.pop()!.remove();
  stops.forEach((stop, i) => {
    const pin = el('div', 'pin', String(i + 1));
    markers.push(new Marker({ element: pin }).setLngLat([stop.lng, stop.lat]).addTo(map));
  });
}

let toastTimer = 0;
function toast(message: string, href?: string) {
  const box = $('toast');
  box.replaceChildren(message);
  if (href) {
    const link = el('a', '', 'App Store 열기');
    link.href = href;
    box.append(' ', link);
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (box.hidden = true), 5000);
}

// ---- Search (on submit only: Nominatim forbids autocomplete) ----

let searchId = 0;
$<HTMLFormElement>('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('query');
  const query = input.value.trim();
  if (!query) return;
  const id = ++searchId;
  showResults([el('li', 'note', '검색 중')]);
  try {
    const places = await searchPlaces(query);
    if (id !== searchId) return;
    if (!places.length) return showResults([el('li', 'note', '결과가 없습니다. 해외 장소는 영어나 현지어로 찾아보세요.')]);
    showResults(
      places.map((place) => {
        const item = el('li');
        const button = el('button');
        button.type = 'button';
        button.append(el('b', '', place.name), el('small', '', place.detail));
        button.addEventListener('click', () => {
          addStop(place);
          input.value = '';
          input.blur();
          closeResults();
          if (stops.length > 1) fitStops();
          else map.easeTo({ center: [place.lng, place.lat], zoom: 14 });
        });
        item.append(button);
        return item;
      }),
    );
  } catch {
    if (id === searchId) showResults([el('li', 'note', '검색하지 못했습니다. 잠시 후 다시 시도해 주세요.')]);
  }
});

function showResults(items: HTMLElement[]) {
  $('results').replaceChildren(...items);
  $('results').hidden = false;
}

function closeResults() {
  searchId++;
  $('results').hidden = true;
}

$('query').addEventListener('input', closeResults);
document.addEventListener('pointerdown', (e) => {
  if (!$('search').contains(e.target as Node)) closeResults();
});

render();
