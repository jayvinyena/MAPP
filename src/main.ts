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
  difference,
  formatDistance,
  formatDuration,
  googleMapsUrl,
  legKey,
  naverMapUrl,
  totals,
  mapProvider,
  type LatLng,
  type Mode,
  type RoutedMode,
  type Stop,
  type Totals,
} from './route';
import {
  AiError,
  buildPrompt,
  locate,
  readKey,
  suggest,
  writeKey,
  type AiPlace,
  type SuggestKind,
} from './ai';
import { CHECKED_ON, COURSES, courseRoute, type Course } from './courses';
import { fetchRoute, reverseName, searchEverywhere, searchPlaces } from './services';
import {
  STORAGE_KEY,
  copyRoute,
  emptyRoute,
  moveStop,
  newId,
  parse,
  removeRoute,
  serialize,
  usedLegKeys,
  type Route,
} from './store';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const LINE_COLOR: Record<Mode, string> = { walk: '#d9480f', transit: '#6b7280', car: '#1c6dd0' };
const isAndroid = /Android/i.test(navigator.userAgent);
const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);

let { book, legs } = parse(readStorage());
/** The open route's stops. */
let stops: Stop[] = currentRoute().stops;
type View = 'route' | 'compare' | 'courses';
let view: View = 'route';
/** Something being looked at on the map, not saved yet. */
interface Preview {
  title: string;
  route: Route;
  /** False for loose places, which are not joined up. */
  joined: boolean;
  details: () => HTMLElement[];
}
let preview: Preview | null = null;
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
  if (preview) return toast('미리보기 중입니다. 목록으로 돌아간 뒤 지도에서 추가할 수 있습니다.');
  const at = { lat: e.lngLat.lat, lng: e.lngLat.wrap().lng };
  const stop = addStop({ ...at, name: '지도에서 찍은 위치' });
  reverseName(at)
    .then((name) => {
      if (name) {
        stop.name = name;
        save();
        render();
      }
    })
    .catch(() => undefined); // The placeholder name still works.
});

/** Legs without a measured route are drawn as a dashed straight line. */
function lineData(): FeatureCollection {
  const shown = preview && !preview.joined ? [] : shownRoute().stops;
  return {
    type: 'FeatureCollection',
    features: shown.slice(0, -1).map((from, i) => {
      const to = shown[i + 1];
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
  const shown = shownRoute().stops;
  if (shown.length === 1) map.easeTo({ center: [shown[0].lng, shown[0].lat], zoom: 14 });
  if (shown.length < 2) return;
  map.resize(); // The sheet may have just grown and shrunk the map.
  const bounds = new LngLatBounds();
  for (const s of shown) bounds.extend([s.lng, s.lat]);
  map.fitBounds(bounds, { padding: { top: 140, bottom: 40, left: 40, right: 40 }, maxZoom: 15, duration: 600 });
}

// ---- State ----

function readStorage(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // Storage is blocked. save() tells the user.
  }
}

let warned = false;
function save() {
  try {
    localStorage.setItem(STORAGE_KEY, serialize(book, legs));
  } catch {
    if (!warned) toast('이 브라우저에 노선을 저장하지 못했습니다.');
    warned = true;
  }
}

function currentRoute(): Route {
  return book.routes.find((r) => r.id === book.currentId)!;
}

/** The route on the map: the course being previewed, or else the open route. */
function shownRoute(): Route {
  return preview?.route ?? currentRoute();
}

function showView(next: View) {
  cancelAsk();
  view = next;
  preview = null;
  update();
  $('sheet').scrollTop = 0;
}

function showPreview(next: Preview) {
  preview = next;
  update();
  $('sheet').scrollTop = 0;
  fitStops();
}

function openRoute(id: string) {
  book.currentId = id;
  stops = currentRoute().stops;
  showView('route');
  fitStops();
}

function addStop(place: LatLng & { name: string }): Stop {
  const stop: Stop = {
    id: newId(),
    name: place.name,
    lat: place.lat,
    lng: place.lng,
    mode: stops.at(-1)?.mode ?? 'walk',
  };
  stops.push(stop);
  cancelAsk();
  view = 'route';
  preview = null;
  update();
  $('stops').lastElementChild?.scrollIntoView({ block: 'nearest' });
  return stop;
}

/** Call after any change to the routes. */
function update() {
  save();
  const shown = preview && !preview.joined ? [] : shownRoute().stops;
  for (let i = 0; i < shown.length - 1; i++) loadLeg(shown[i], shown[i + 1], true);
  if (view === 'compare') {
    for (const route of book.routes) {
      for (let i = 0; i < route.stops.length - 1; i++) loadLeg(route.stops[i], route.stops[i + 1], false);
    }
  }
  render();
}

const shapesLoading = new Set<string>();

/** Measures a leg, and with `shape` also fetches the line of one restored from storage. */
function loadLeg(from: Stop, to: Stop, shape: boolean) {
  if (from.mode === 'transit') return;
  const key = legKey(from.mode, from, to);
  const known = legs.get(key);
  if (known?.status === 'done') {
    if (!shape || known.route.path || shapesLoading.has(key)) return;
    shapesLoading.add(key);
  } else if (known) {
    return;
  } else {
    legs.set(key, { status: 'loading' });
  }
  fetchRoute(from.mode, from, to, () => usedLegKeys(known ? [shownRoute()] : [...book.routes, shownRoute()]).has(key))
    .then((route) => {
      if (route) legs.set(key, { status: 'done', route });
      else if (!known) legs.delete(key);
    })
    .catch(() => {
      // Saved numbers stay usable when only the line failed to load.
      if (!known) legs.set(key, { status: 'error' });
    })
    .finally(() => {
      shapesLoading.delete(key);
      save();
      render();
    });
}

// ---- Rendering ----

function render() {
  const name = $<HTMLInputElement>('route-name');
  if (document.activeElement !== name) name.value = currentRoute().name;
  name.hidden = view !== 'route';
  $('list-title').hidden = view === 'route';
  $('list-title').textContent = view === 'compare' ? '노선 비교' : preview ? preview.title : '추천';
  $('open-courses').hidden = view !== 'route';
  $('toggle').textContent = preview ? '목록' : view === 'route' ? `비교 (${book.routes.length})` : '닫기';
  $('toggle').setAttribute('aria-label', preview ? '추천 목록으로' : view === 'route' ? `노선 비교, ${book.routes.length}개` : '닫기');
  $('summary').hidden = preview ? !preview.joined : view !== 'route';
  $('ai').hidden = view !== 'courses' || !!preview;
  $('ai-places').hidden = !stops.length;
  $('stops').hidden = view !== 'route';
  $('routes').hidden = view === 'route';
  if (preview) {
    renderSummary(preview.route.stops);
    rebuild($('routes'), preview.details());
  } else if (view === 'compare') {
    renderRoutes();
  } else if (view === 'courses') {
    renderCourses();
  } else {
    renderSummary(stops);
    renderStops();
  }
  renderMarkers();
  map.getSource<GeoJSONSource>('legs')?.setData(lineData());
}

function renderTotal(t: Totals): HTMLElement {
  const line = el('p', 'total');
  if (t.counted) line.append(el('strong', '', formatDistance(t.distance)), ` · ${formatDuration(t.duration)}`);
  else line.textContent = t.missing ? '경로를 계산하지 못했거나 계산 중입니다' : '대중교통 노선';
  return line;
}

function renderSummary(stops: Stop[]) {
  const box = $('summary');
  if (stops.length < 2) {
    box.replaceChildren(
      el('p', 'total', stops.length ? '다음 목적지를 추가하세요' : '첫 목적지를 추가하세요'),
      el('p', 'note', '검색하거나 지도를 누르면 추가됩니다. 추천 코스로 시작해도 됩니다.'),
    );
    return;
  }
  const t = totals(stops, legs);
  box.replaceChildren(renderTotal(t));
  const notes: string[] = [];
  if (t.transit) notes.push(`대중교통 ${t.transit}구간은 합계에서 제외`);
  if (t.counted && t.missing) notes.push(`아직 반영되지 않은 구간 ${t.missing}개`);
  if (stops.some((s, i) => i < stops.length - 1 && s.mode === 'car')) notes.push('차량 시간은 교통 상황 미반영');
  if (notes.length) box.append(el('p', 'note', notes.join(' · ')));
}

function actionButton(label: string, key: string, onClick: () => void): HTMLButtonElement {
  const button = el('button', 'action', label);
  button.type = 'button';
  button.dataset.key = key;
  button.addEventListener('click', onClick);
  return button;
}

/** Rebuilds a container without losing keyboard focus. */
function rebuild(box: HTMLElement, children: HTMLElement[]) {
  const focused = document.activeElement?.getAttribute('data-key');
  box.replaceChildren(...children);
  if (focused) box.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus({ preventScroll: true });
}

function renderRoutes() {
  const base = totals(stops, legs);
  const cards = book.routes.map((route) => {
    const isOpen = route.id === book.currentId;
    const t = totals(route.stops, legs);
    const card = el('article', isOpen ? 'card open' : 'card');
    const title = el('h2', '', route.name);
    if (isOpen) title.append(el('span', 'badge', '열려 있음'));
    card.append(title);
    if (route.stops.length < 2) {
      card.append(el('p', 'note', route.stops.length ? '목적지 1곳' : '목적지 없음'));
    } else {
      card.append(renderTotal(t));
      const gap = isOpen ? null : difference(t, base);
      if (gap) card.append(el('p', 'gap', `열린 노선보다 ${describeGap(gap)}`));
      const parts = (['walk', 'car'] as const)
        .filter((m) => t.byMode[m].distance)
        .map((m) => `${MODE_LABEL[m]} ${formatDistance(t.byMode[m].distance)}, ${formatDuration(t.byMode[m].duration)}`);
      if (t.transit) parts.push(`대중교통 ${t.transit}구간 제외`);
      if (t.counted && t.missing) parts.push(`미반영 ${t.missing}구간`);
      if (parts.length) card.append(el('p', 'note', parts.join(' · ')));
      card.append(el('p', 'via', route.stops.map((s) => s.name).join(' → ')));
    }
    const actions = el('div', 'actions');
    const open = actionButton('열기', `open-${route.id}`, () => openRoute(route.id));
    open.classList.add('primary');
    const copy = actionButton('복제', `copy-${route.id}`, () => {
      const made = copyRoute(route);
      book.routes.splice(book.routes.indexOf(route) + 1, 0, made);
      openRoute(made.id);
    });
    const remove = actionButton('삭제', `delete-${route.id}`, () => deleteRoute(route));
    for (const b of [open, copy, remove]) b.setAttribute('aria-label', `${route.name} ${b.textContent}`);
    actions.append(open, copy, remove);
    card.append(actions);
    return card;
  });
  const add = actionButton('새 노선 만들기', 'new-route', () => {
    const blank = book.routes.find((r) => !r.stops.length);
    if (!blank) book.routes.push(emptyRoute(book.routes));
    openRoute((blank ?? book.routes.at(-1)!).id);
  });
  add.classList.add('wide');
  rebuild($('routes'), [...cards, add]);
}

function sourceNote(course: Course): HTMLElement {
  const note = el('p', 'note');
  const link = el('a', '', course.publisher);
  link.href = course.url;
  link.target = '_blank';
  link.rel = 'noopener';
  note.append('출처 ', link, ` (${course.published ?? '날짜 표시 없음'}) · ${CHECKED_ON} 확인`);
  return note;
}

function renderCourses() {
  const heading = el('h2', 'section', '공식 추천 코스');
  const intro = el('p', 'note', '관광청과 지자체가 공개한 코스입니다. 장소 위치와 도보 경로를 확인한 것만 담았습니다.');
  const cards = COURSES.map((course) => {
    const card = el('article', 'card');
    const title = el('h2', '', course.name);
    title.append(el('span', 'badge', course.region));
    const actions = el('div', 'actions');
    const open = actionButton('지도에서 보기', `course-${course.id}`, () => {
      const route = courseRoute(course);
      showPreview({ title: course.name, route, joined: true, details: () => courseDetails(course, route) });
    });
    open.classList.add('primary');
    open.setAttribute('aria-label', `${course.name} 지도에서 보기`);
    actions.append(open);
    card.append(title, el('p', 'via', course.stops.map((s) => s.name).join(' → ')), sourceNote(course), actions);
    return card;
  });
  rebuild($('routes'), [heading, intro, ...cards]);
}

/** The stops of an unsaved route. `extra` adds lines under a stop's name. */
function previewStops(route: Route, extra: (i: number) => HTMLElement[] = () => []): HTMLElement {
  const list = el('ol', 'preview-stops');
  route.stops.forEach((stop, i) => {
    const item = el('li', 'stop');
    const label = el('div', 'stop-label');
    label.append(el('b', '', stop.name), ...extra(i));
    item.append(el('span', 'number', String(i + 1)), label);
    list.append(item);
    const next = route.stops[i + 1];
    if (!next) return;
    const leg = el('li', 'leg');
    leg.append(el('span', 'leg-result', MODE_LABEL[stop.mode]));
    if (stop.mode !== 'transit') leg.append(renderLegResult(stop, stop.mode, next));
    list.append(leg);
  });
  return list;
}

function saveButton(route: Route): HTMLButtonElement {
  const save = actionButton('내 노선으로 저장', 'save-course', () => {
    // An unused empty route is replaced instead of left behind.
    const blank = book.routes.findIndex((r) => !r.stops.length);
    book.routes.splice(blank < 0 ? book.routes.length : blank, blank < 0 ? 0 : 1, route);
    openRoute(route.id);
    toast('내 노선으로 저장했습니다.');
  });
  save.classList.add('primary', 'wide');
  return save;
}

function courseDetails(course: Course, route: Route): HTMLElement[] {
  const notes = [sourceNote(course)];
  if (course.skipped) notes.push(el('p', 'note', course.skipped));
  if (!course.walkStated) notes.push(el('p', 'note', '출처에 이동 수단이 없어 거리를 보고 정했습니다. 저장한 뒤 바꿀 수 있습니다.'));
  notes.push(el('p', 'note', '운영 시간과 휴무는 출처에서 확인해 주세요.'));
  return [saveButton(route), ...notes, previewStops(route)];
}

function describeGap({ distance, duration }: { distance: number; duration: number }): string {
  const far = Math.abs(distance) < 50 ? '거리 비슷' : `${formatDistance(Math.abs(distance))} ${distance > 0 ? '김' : '짧음'}`;
  const slow = Math.abs(duration) < 30 ? '시간 비슷' : `${formatDuration(Math.abs(duration))} ${duration > 0 ? '더 걸림' : '덜 걸림'}`;
  return `${far}, ${slow}`;
}

function deleteRoute(route: Route) {
  const before = { routes: [...book.routes], currentId: book.currentId };
  book = removeRoute(book, route.id);
  stops = currentRoute().stops;
  update();
  toast(`${route.name} 노선을 삭제했습니다.`, {
    label: '되돌리기',
    run: () => {
      // Keep any route made since the delete.
      const added = book.routes.filter((r) => r.stops.length && !before.routes.includes(r));
      book = { routes: [...before.routes, ...added], currentId: before.currentId };
      stops = currentRoute().stops;
      update();
    },
  });
}

function renderStops() {
  const items = stops.map((stop, i) => {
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
    const up = moveButton(stop, i, -1);
    const down = moveButton(stop, i, 1);
    row.append(el('span', 'number', String(i + 1)), name);
    if (stops.length > 1) row.append(up, down);
    row.append(remove);
    item.append(row);
    if (i < stops.length - 1) item.append(renderLeg(stop, stops[i + 1]));
    return item;
  });
  rebuild($('stops'), items);
}

function moveButton(stop: Stop, index: number, step: -1 | 1): HTMLButtonElement {
  const button = el('button', 'move', step < 0 ? '↑' : '↓');
  button.type = 'button';
  button.dataset.key = `${step < 0 ? 'up' : 'down'}-${stop.id}`;
  button.setAttribute('aria-label', `${stop.name} ${step < 0 ? '위로' : '아래로'} 옮기기`);
  button.disabled = !stops[index + step];
  button.addEventListener('click', () => {
    moveStop(stops, index, index + step);
    update();
  });
  return button;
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
  leg.append(modes);
  if (from.mode !== 'transit') leg.append(renderLegResult(from, from.mode, to));
  leg.append(renderMapLink(from, to));
  return leg;
}

function renderLegResult(from: Stop, mode: RoutedMode, to: Stop): HTMLElement {
  const key = legKey(mode, from, to);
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

function renderMapLink(from: Stop, to: Stop): HTMLElement {
  if (mapProvider(from, to) === 'google') {
    const link = el('a', 'link', '구글 지도로 길안내');
    link.href = googleMapsUrl(from.mode, from, to);
    link.target = '_blank';
    link.rel = 'noopener';
    return link;
  }
  const link = el('a', 'link', '네이버 지도로 길안내');
  link.href = naverMapUrl(from.mode, from, to, location.origin, isAndroid);
  link.addEventListener('click', (e) => {
    if (!isAndroid && !isIOS) {
      e.preventDefault();
      toast('네이버 지도 앱이 있는 휴대폰에서 열 수 있습니다.');
    } else if (isIOS) {
      // iOS gives no signal when the app is missing, so offer the store if we are still visible.
      setTimeout(() => {
        if (!document.hidden) toast('열리지 않으면 네이버 지도 앱을 설치해 주세요.', {
          label: 'App Store 열기',
          href: 'https://apps.apple.com/kr/app/id311867728',
        });
      }, 1500);
    }
  });
  return link;
}

function renderMarkers() {
  while (markers.length) markers.pop()!.remove();
  shownRoute().stops.forEach((stop, i) => {
    const pin = el('div', 'pin', String(i + 1));
    markers.push(new Marker({ element: pin }).setLngLat([stop.lng, stop.lat]).addTo(map));
  });
}

let toastTimer = 0;
function toast(message: string, action?: { label: string } & ({ href: string } | { run: () => void })) {
  const box = $('toast');
  box.replaceChildren(message);
  if (action && 'href' in action) {
    const link = el('a', '', action.label);
    link.href = action.href;
    box.append(' ', link);
  } else if (action) {
    const button = el('button', '', action.label);
    button.type = 'button';
    button.addEventListener('click', () => {
      box.hidden = true;
      action.run();
    });
    box.append(' ', button);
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
    const places = await searchEverywhere(query);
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
          fitStops();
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

// ---- AI suggestions ----

let asking: AbortController | null = null;

function cancelAsk() {
  asking?.abort();
  asking = null;
  renderAsk('');
}

/** An empty status means nothing is running. */
function renderAsk(status: string, problem = '') {
  const hasKey = !!readKey();
  $('ai-key').hidden = hasKey;
  $('ai-ask').hidden = !hasKey;
  for (const id of ['ai-route', 'ai-places', 'ai-forget']) $<HTMLButtonElement>(id).disabled = !!asking;
  $('ai-cancel').hidden = !asking;
  $('ai-status').textContent = status || problem;
  $('ai-status').classList.toggle('problem', !!problem);
}

const AI_PROBLEM: Record<AiError['kind'], string> = {
  key: 'Gemini 키를 쓸 수 없습니다. 키를 지우고 다시 넣어 주세요.',
  quota: '무료 한도를 다 썼습니다. 잠시 뒤나 내일 다시 시도해 주세요.',
  busy: 'AI 서버가 혼잡합니다. 잠시 뒤 다시 시도해 주세요.',
  region: '지금 계신 지역에서는 Gemini를 쓸 수 없습니다.',
  network: 'AI 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.',
  answer: 'AI 답변을 읽지 못했습니다. 요청을 바꿔 다시 시도해 주세요.',
};

async function ask(kind: SuggestKind) {
  const wish = $<HTMLTextAreaElement>('ai-wish').value.trim();
  if (kind === 'route' && !wish) {
    renderAsk('', '어디로, 얼마나 여행할지 적어 주세요.');
    $('ai-wish').focus();
    return;
  }
  const run = new AbortController();
  asking = run;
  renderAsk('제안을 만드는 중');
  try {
    const answer = await suggest(readKey(), buildPrompt(kind, wish, stops.map((s) => s.name)), run.signal);
    const found: { place: AiPlace; at: LatLng; address: string }[] = [];
    const missing: string[] = [];
    const failed: string[] = [];
    for (const [i, place] of answer.places.entries()) {
      renderAsk(`지도에서 장소 확인 중 (${i + 1}/${answer.places.length})`);
      const result = await locate(place, searchPlaces, run.signal);
      run.signal.throwIfAborted();
      if (result.status === 'found') found.push({ place, at: result.place, address: result.place.detail });
      else (result.status === 'missing' ? missing : failed).push(place.name);
    }
    asking = null;
    const left: string[] = [];
    if (missing.length) left.push(`지도에서 찾지 못해 뺀 곳: ${missing.join(', ')}`);
    if (failed.length) left.push(`검색 서버 오류로 확인하지 못해 뺀 곳: ${failed.join(', ')}`);
    if (!found.length) return renderAsk('', left.join('. '));
    renderAsk('');
    const route: Route = {
      id: newId(),
      name: answer.title,
      stops: found.map(({ place, at }) => ({ id: newId(), name: place.name, lat: at.lat, lng: at.lng, mode: place.mode })),
    };
    const notes = [
      el('p', 'note', 'AI가 만든 제안입니다. 위치는 지도에서 확인했지만 설명은 틀릴 수 있고, 운영 시간은 따로 확인해야 합니다.'),
      ...left.map((line) => el('p', 'note', line)),
    ];
    const extra = (i: number) => [el('span', '', found[i].place.reason), el('small', '', found[i].address)];
    showPreview(
      kind === 'route'
        ? { title: route.name, route, joined: true, details: () => [saveButton(route), ...notes, previewStops(route, extra)] }
        : { title: '추가할 만한 장소', route, joined: false, details: () => [...notes, placeList(route, extra)] },
    );
  } catch (e) {
    if (run.signal.aborted) return; // cancelAsk already reset the form.
    asking = null;
    renderAsk('', AI_PROBLEM[e instanceof AiError ? e.kind : 'answer']);
  }
}

function placeList(route: Route, extra: (i: number) => HTMLElement[]): HTMLElement {
  const list = el('ol', 'preview-stops loose');
  route.stops.forEach((stop, i) => {
    const item = el('li', 'stop');
    const label = el('div', 'stop-label');
    label.append(el('b', '', stop.name), ...extra(i));
    const added = stops.includes(stop);
    const add = actionButton(added ? '추가됨' : '추가', `add-${stop.id}`, () => {
      stop.mode = stops.at(-1)?.mode ?? 'walk';
      stops.push(stop);
      update();
      toast(`${currentRoute().name} 끝에 추가했습니다.`);
    });
    add.disabled = added;
    add.setAttribute('aria-label', `${stop.name} ${add.textContent}`);
    item.append(el('span', 'number', String(i + 1)), label, add);
    list.append(item);
  });
  return list;
}

$<HTMLFormElement>('ai-key').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('ai-key-input');
  const key = input.value.trim();
  if (!key) return;
  const stored = writeKey(key);
  input.value = '';
  renderAsk('', stored ? '' : '이 브라우저에 키를 저장하지 못했습니다.');
});
$('ai-forget').addEventListener('click', () => {
  writeKey('');
  renderAsk('');
});
$<HTMLFormElement>('ai-ask').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!asking) ask('route');
});
$('ai-places').addEventListener('click', () => ask('places'));
$('ai-cancel').addEventListener('click', cancelAsk);

// ---- Route name and view switch ----

const nameInput = $<HTMLInputElement>('route-name');
nameInput.addEventListener('input', () => {
  const name = nameInput.value.trim();
  if (!name) return; // Keep the old name until a new one is typed.
  currentRoute().name = name;
  save();
});
nameInput.addEventListener('change', render);
nameInput.addEventListener('blur', render);
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) nameInput.blur();
});

$('toggle').addEventListener('click', () => {
  const wasPreview = !!preview;
  showView(wasPreview ? 'courses' : view === 'route' ? 'compare' : 'route');
  if (wasPreview || view === 'route') fitStops();
});
$('open-courses').addEventListener('click', () => showView('courses'));

renderAsk('');
update();
fitStops();
