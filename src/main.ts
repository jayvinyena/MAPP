import type { FeatureCollection } from 'geojson';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import {
  AttributionControl,
  GeolocateControl,
  LngLatBounds,
  Map as MapView,
  Marker,
  Popup,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  MODE_LABEL,
  difference,
  formatDistance,
  formatDuration,
  googleMapsUrl,
  isLeg,
  dayOf,
  legKey,
  naverMapUrl,
  naverWebUrl,
  totals,
  mapProvider,
  metresBetween,
  wholeIn,
  type LatLng,
  type MapPart,
  type Mode,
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
import {
  FIRST_START,
  MEMO_MAX,
  STAYS,
  addToDay,
  arrivals,
  dayCount,
  formatClock,
  formatDate,
  isDate,
  joinDay,
  rememberPlan,
  splitDay,
  stayAt,
  startDayAt,
  stopsOn,
  tidy,
} from './plan';
import { COURSES, courseRoute, type Course } from './courses';
import { COURSE_MINUTES } from './courseTimes';
import { icon, type IconName } from './icons';
import { MAP_STYLE, quietStyle } from './mapStyle';
import { NoRouteError, fetchRoute, reverseName, searchEverywhere, searchPlaces } from './services';
import { iconOf } from './search';
import { routeShape } from './shape';
import { compareArrival, fitsQr, hasLink, makeLink, readLink, receive } from './share';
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
  type Book,
  type Route,
} from './store';
import { TRIP_KEY, compassHeading, isNear, leftTo, parseTrip, type Place, type Trip } from './trip';
import { encode } from 'uqr';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const darkMode = matchMedia('(prefers-color-scheme: dark)');
const LINE_COLORS: Record<'light' | 'dark', Record<Mode, string>> = {
  light: { walk: '#e8590c', transit: '#2563c9', car: '#7048b6' },
  dark: { walk: '#ff9d6b', transit: '#8fb6ff', car: '#c3a8f5' },
};
const lineColor = (mode: Mode) => LINE_COLORS[darkMode.matches ? 'dark' : 'light'][mode];
const isAndroid = /Android/i.test(navigator.userAgent);
const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
const isPhone = isAndroid || isIOS;

let { book, legs } = parse(readStorage());
/** The open route's stops. */
let stops: Stop[] = currentRoute().stops;
type View = 'route' | 'compare' | 'courses' | 'share' | 'directions' | 'trip';
let view: View = 'route';
/** Something being looked at on the map, not saved yet. */
interface Preview {
  title: string;
  route: Route;
  /** False for loose places, which are not joined up. */
  joined: boolean;
  details: () => HTMLElement[];
  /** True for routes that came in a link. They were not opened from the 추천 list. */
  received?: boolean;
  /** True for what the AI suggested, which goes back to its form. */
  fromAi?: boolean;
}
let preview: Preview | null = null;
/** The day on screen, from 0. One past the last is a new day that gets its first stop next. */
let day = 0;
/** Whether the date and start time are being set. */
let planOpen = false;
/** The stop whose stay and memo are showing. */
let openStop: string | null = null;
/** The stop whose way to the next one is being chosen. */
let openLeg: string | null = null;
/** Whether the list shows its delete and reorder controls. */
let editing = false;
/** A stop is being dragged, so the list must not be rebuilt under the finger. */
let dragging = false;
/** Which half of the 추천 view is open. */
let suggestTab: 'courses' | 'ai' = 'courses';
/** What the share view is sending. */
let outgoing: { title: string; link: string; memos: boolean } | null = null;
const markers: Marker[] = [];
const HEIGHTS = ['low', 'mid', 'full'] as const;
type Height = (typeof HEIGHTS)[number];
/** How tall the list is, on phones. */
let height: Height = 'mid';
/** The day being travelled. It outlives the page, as phones drop pages in the background. */
let trip: Trip | null = null;
/** Where the user is, while the map is tracking it. */
let here: Place | null = null;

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
  style: MAP_STYLE,
  transformStyle: (_previous, next) => quietStyle(next, darkMode.matches),
  center: [126.978, 37.5665],
  zoom: 11,
  attributionControl: false,
});
map.addControl(
  new AttributionControl({
    compact: true,
    customAttribution:
      '<a href="https://github.com/jayvinyena/MAPP" target="_blank" rel="noopener">MAPP 소스·문의</a>' +
      ' · 대중교통: <a href="https://transitous.org/sources/" target="_blank" rel="noopener">Transitous</a>' +
      ' · 경로: <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">OSRM·FOSSGIS</a>' +
      ' · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">지도 오류 신고</a>',
  }),
  'top-left',
);
const attribution = map.getContainer().querySelector('.maplibregl-ctrl-attrib')!;
// On phones the credits open over the map. They stay a tap away after everyone had time to see them.
setTimeout(() => attribution.classList.remove('maplibregl-compact-show'), 5000);

const geolocate = new GeolocateControl({
  positionOptions: { enableHighAccuracy: true },
  trackUserLocation: true,
  // Otherwise every step would undo the zoom the user chose.
  zoomToUserAccuracy: false,
  fitBoundsOptions: { linear: true, duration: 800 },
});
map.addControl(geolocate, 'bottom-right');
const LOCATION_DENIED = '위치 권한이 꺼져 있습니다. 브라우저의 사이트 설정에서 위치를 허용해 주세요.';
const LOCATION_FAILED = '현재 위치를 찾지 못했습니다. 잠시 후 다시 시도해 주세요.';
/** `loose` shows the position but leaves the map where the user dragged it. */
let tracking: 'off' | 'following' | 'loose' = 'off';
/** The map moves in close once, and then keeps the zoom. */
let closeIn = false;
let locationWarned = false;
/** Runs while the position is lost. */
let losing = 0;

geolocate.on('trackuserlocationstart', () => {
  closeIn = tracking === 'off';
  tracking = 'following';
  locationWarned = false;
  // Here because iPhones only ask for the compass during a tap.
  startCompass();
  showProgress();
});
// The library sends this for a dragged map too, and then says that the focus was lost.
let ending = 0;
geolocate.on('trackuserlocationend', () => (ending = window.setTimeout(stopTracking)));
geolocate.on('userlocationlostfocus', () => {
  clearTimeout(ending);
  tracking = 'loose';
});
geolocate.on('geolocate', ({ coords }) => {
  here = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy };
  clearTimeout(losing);
  losing = 0;
  if (closeIn) {
    closeIn = false;
    map.easeTo({ center: [here.lng, here.lat], zoom: Math.max(map.getZoom(), 16) }, { geolocateSource: true });
  }
  // Without a compass, the way someone walks is the best guess.
  if (!compassWorks) turnArrow(coords.heading !== null && (coords.speed ?? 0) > 0.5 ? coords.heading : null);
  else turnArrow(facing);
  leaveFirstStop();
  showProgress();
});
geolocate.on('error', (e) => {
  if (e.code === 1) {
    stopTracking();
    return toast(LOCATION_DENIED);
  }
  // Phones lose the position for a moment now and then, so the last one holds for a while.
  if (here) {
    losing ||= window.setTimeout(() => {
      here = null;
      turnArrow(null);
      showProgress();
    }, 30_000);
    return;
  }
  // Tunnels bring one error after another.
  if (!locationWarned) toast(LOCATION_FAILED);
  locationWarned = true;
});

function stopTracking() {
  tracking = 'off';
  here = null;
  clearTimeout(losing);
  losing = 0;
  compassWorks = false;
  facing = null;
  for (const name of COMPASS_EVENTS) removeEventListener(name, readCompass as EventListener);
  turnArrow(null);
  showProgress();
}

/** Turns tracking off as the button on the map would. A loose map has to follow again first. */
function endTracking() {
  if (tracking === 'loose') geolocate.trigger();
  if (tracking === 'following') geolocate.trigger();
}

// ---- Which way the phone points ----

/** Android tells north only in the first. iPhones put it into the second. */
const COMPASS_EVENTS = ['deviceorientationabsolute', 'deviceorientation'];
let compassWorks = false;
let facing: number | null = null;
const arrowShape = el('div', 'facing');
const arrow = new Marker({ element: arrowShape, rotationAlignment: 'map', pitchAlignment: 'map' });
let arrowShown = false;

async function startCompass() {
  if (typeof DeviceOrientationEvent === 'undefined') return;
  const { requestPermission } = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
  try {
    if (requestPermission && (await requestPermission.call(DeviceOrientationEvent)) !== 'granted') return;
  } catch {
    return; // Not asked during a tap. The position works without it.
  }
  if (tracking === 'off') return;
  for (const name of COMPASS_EVENTS) addEventListener(name, readCompass as EventListener);
}

function readCompass(e: DeviceOrientationEvent & { webkitCompassHeading?: number }) {
  let heading = e.webkitCompassHeading;
  if (heading === undefined) {
    // Other readings count from wherever the phone was at first.
    if (!e.absolute || e.alpha === null || e.beta === null || e.gamma === null) return;
    heading = compassHeading(e.alpha, e.beta, e.gamma);
  }
  if (heading < 0) return; // An iPhone that needs to be calibrated.
  compassWorks = true;
  facing = (heading + (screen.orientation?.angle ?? 0)) % 360;
  turnArrow(facing);
}

function turnArrow(heading: number | null) {
  const show = heading !== null && here !== null;
  if (show) arrow.setRotation(heading).setLngLat([here!.lng, here!.lat]);
  if (show !== arrowShown) {
    if (show) arrow.addTo(map);
    else arrow.remove();
  }
  arrowShown = show;
}

// The library disables the button once permission is denied. Style.css lets those clicks through to its box.
map.getContainer().querySelector('.maplibregl-ctrl-geolocate')!.parentElement!.addEventListener('click', (e) => {
  if ((e.currentTarget as HTMLElement).querySelector(':disabled')) toast(LOCATION_DENIED);
});

/** The legs beside the chosen one step back. */
const OPACITY: ExpressionSpecification = ['case', ['get', 'faded'], 0.3, 1];

/** Whether the map has come through. Until then there is only a blank. */
let mapLoaded = false;
let mapTries = 0;

/** Tries again by hand, as setStyle waits for the last style to load before it asks for a new one. */
async function loadMap() {
  $('map-problem').hidden = true;
  try {
    const response = await fetch(MAP_STYLE);
    if (!response.ok) throw new Error(response.statusText);
    map.setStyle(quietStyle(await response.json(), darkMode.matches), { diff: false, transformStyle: undefined });
  } catch {
    mapFailed();
  }
}

function mapFailed() {
  if (mapTries++ === 0) setTimeout(loadMap, 2000);
  else $('map-problem').hidden = false;
}

map.on('error', (e) => {
  // Single tiles fail now and then, and the map asks for them again by itself.
  if (!mapLoaded && !('tile' in e)) mapFailed();
});
map.on('sourcedata', (e) => {
  if (e.sourceId !== 'openmaptiles' || e.sourceDataType !== 'metadata') return;
  mapLoaded = true;
  $('map-problem').hidden = true;
});
$('map-retry').addEventListener('click', loadMap);
darkMode.addEventListener('change', loadMap);
window.addEventListener('online', () => {
  if (!mapLoaded) loadMap();
});

map.on('style.load', () => {
  for (const layer of map.getStyle().layers) {
    if (layer.type !== 'symbol') continue;
    if (JSON.stringify(layer.layout?.['text-field'] ?? '').includes('name')) {
      map.setLayoutProperty(layer.id, 'text-field', ['coalesce', ['get', 'name:ko'], ['get', 'name']]);
    }
  }
  map.addSource('legs', { type: 'geojson', data: lineData() });
  // A white edge keeps the route readable where legs cross.
  map.addLayer({
    id: 'legs-edge',
    type: 'line',
    source: 'legs',
    filter: ['==', ['get', 'dashed'], false],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': darkMode.matches ? '#1b2422' : '#ffffff', 'line-width': 8, 'line-opacity': OPACITY },
  });
  map.addLayer({
    id: 'legs-solid',
    type: 'line',
    source: 'legs',
    filter: ['==', ['get', 'dashed'], false],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 5, 'line-opacity': OPACITY },
  });
  map.addLayer({
    id: 'legs-dashed',
    type: 'line',
    source: 'legs',
    filter: ['==', ['get', 'dashed'], true],
    paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-dasharray': [1.5, 1], 'line-opacity': OPACITY },
  });
});

map.on('click', (e) => {
  if (preview) return toast('미리보기 중입니다. 목록으로 돌아간 뒤 지도에서 추가할 수 있습니다.');
  const at = { lat: e.lngLat.lat, lng: e.lngLat.wrap().lng };
  askToAdd(at);
});

let popup: Popup | null = null;

/** Shows what was tapped. Only the button adds it, as a stray tap must not change the route. */
function askToAdd(at: LatLng) {
  popup?.remove();
  let name = '지도에서 찍은 위치';
  let stop: Stop | null = null;
  const title = el('b', '', '장소 이름 찾는 중');
  const add = actionButton('목적지로 추가', 'add-point', () => {
    stop = addStop({ ...at, name });
  });
  add.classList.add('primary');
  const box = el('div', 'tapped');
  box.append(title, add);
  popup = new Popup({ maxWidth: '260px', focusAfterOpen: false }).setLngLat([at.lng, at.lat]).setDOMContent(box).addTo(map);
  reverseName(at)
    .then((found) => {
      if (found) name = found;
      if (found && stop) {
        stop.name = found;
        save();
        render();
      }
    })
    .catch(() => undefined) // The placeholder name still works.
    .finally(() => (title.textContent = name));
}

/** Points out the list row of a tapped pin. */
function showStop(index: number) {
  popup?.remove();
  const rows = document.querySelectorAll<HTMLElement>(preview ? '#routes .stop' : '#stops .stop');
  const row = rows[index];
  if (height === 'low') setHeight('mid');
  if (!row || (!preview && view !== 'route')) return toast(shownStops()[index].name);
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  row.classList.remove('found');
  void row.offsetWidth; // Restarts the animation.
  row.classList.add('found');
}

/** Legs without a measured route, and rides whose way is not known, are drawn as dashed straight lines. */
function lineData(): FeatureCollection {
  const shown = preview && !preview.joined ? [] : shownStops();
  return {
    type: 'FeatureCollection',
    features: shown.flatMap((from, i) => {
      if (!isLeg(shown, i)) return [];
      const to = shown[i + 1];
      const leg = legs.get(legKey(from.mode, from, to));
      const route = leg?.status === 'done' && leg.route.path ? leg.route : null;
      const parts = route
        ? route.parts ?? [{ path: route.path!, rough: false }]
        : [{ path: [[from.lng, from.lat], [to.lng, to.lat]], rough: true }];
      const going = tripStop();
      const faded = !preview && (view === 'trip' && going ? to !== going : !!openLeg && openLeg !== from.id);
      return parts.map(({ path, rough }) => ({
        type: 'Feature' as const,
        properties: { color: lineColor(from.mode), dashed: rough, faded },
        geometry: { type: 'LineString' as const, coordinates: path },
      }));
    }),
  };
}

let unfitted = false;

function fitStops(shown: LatLng[] = shownStops()) {
  if (shown.length === 1) map.easeTo({ center: [shown[0].lng, shown[0].lat], zoom: 14 });
  if (shown.length < 2) return;
  map.resize(); // The sheet may have just grown and shrunk the map.
  const bounds = new LngLatBounds();
  for (const s of shown) bounds.extend([s.lng, s.lat]);
  // Keeps pins clear of the search box and the credits under it.
  const box = map.getContainer().getBoundingClientRect();
  const credits = attribution.getBoundingClientRect();
  const clear = credits.top < box.top + box.height / 2 ? credits : $('search').getBoundingClientRect();
  const top = Math.max(0, clear.bottom - box.top) + 24;
  // A tall list leaves too little map. It is done once the list is lowered.
  unfitted = top + 44 >= box.height;
  if (unfitted) return;
  map.fitBounds(bounds, { padding: { top, bottom: 44, left: 40, right: 40 }, maxZoom: 15, duration: 600 });
}

// ---- State ----

function readStorage(key = STORAGE_KEY): string | null {
  try {
    return localStorage.getItem(key);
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

/** The stops of the day on screen. */
function dayStops(): Stop[] {
  return stopsOn(stops, day);
}

/** What the map shows: all of something previewed, or else one day of the open route. */
function shownStops(): Stop[] {
  return preview ? preview.route.stops : dayStops();
}

/** Call after the open route became another one. */
function readRoute() {
  stops = currentRoute().stops;
  day = 0;
  planOpen = false;
}

/** The stop after this one on the same day. */
function nextOf(stop: Stop | undefined): Stop | undefined {
  const at = stop ? stops.indexOf(stop) : -1;
  return at >= 0 && isLeg(stops, at) ? stops[at + 1] : undefined;
}

// ---- Back button: lists are one step into the history, what opens from them two, and an AI suggestion three ----

let depth: number = history.state?.depth ?? 0;

function syncHistory() {
  const inAi = view === 'courses' && suggestTab === 'ai';
  const wanted = preview ? (preview.received ? 1 : preview.fromAi ? 3 : 2) : view === 'route' ? 0 : inAi ? 2 : 1;
  if (wanted < depth) {
    history.go(wanted - depth);
  } else if (wanted > depth) {
    const url = location.href;
    // Going back from a received route must not open its link again.
    if (depth === 0) clearHash();
    for (let d = depth + 1; d <= wanted; d++) history.pushState({ depth: d }, '', url);
  }
  depth = wanted;
}

window.addEventListener('popstate', (e) => {
  const now: number = e.state?.depth ?? 0;
  if (now === depth) return;
  const goingUp = now < depth;
  depth = now;
  if (hasLink(location.hash) && !e.state) return; // A link was just opened here. The hashchange event handles it.
  if (goingUp && now) {
    suggestTab = now === 2 ? 'ai' : 'courses';
    showView('courses');
  } else {
    showView('route');
  }
});

function showView(next: View) {
  popup?.remove();
  cancelAsk();
  clearHash();
  if (height === 'low' && next !== 'route') setHeight('mid');
  view = next;
  preview = null;
  openLeg = null;
  openStop = null;
  editing = false;
  menuFor = null;
  syncHistory();
  update();
  $('sheet').scrollTop = 0;
}

function showPreview(next: Preview) {
  popup?.remove();
  preview = next;
  openLeg = null;
  editing = false;
  expand(false);
  syncHistory();
  update();
  $('sheet').scrollTop = 0;
  fitStops();
}

function openRoute(id: string) {
  book.currentId = id;
  readRoute();
  showView('route');
  expand(false);
  fitStops();
}

function addStop(place: LatLng & { name: string }): Stop {
  const stop: Stop = {
    id: newId(),
    name: place.name,
    lat: place.lat,
    lng: place.lng,
    mode: dayStops().at(-1)?.mode ?? 'walk',
  };
  const route = currentRoute();
  addToDay(route, stop, day);
  showView('route');
  $('stops').lastElementChild?.scrollIntoView({ block: 'nearest' });
  toast(dayCount(stops) > 1 ? `${dayOf(stop) + 1}일차에 추가했습니다.` : '목적지를 추가했습니다.', { label: '되돌리기', run: () => dropStop(route, stop) });
  return stop;
}

function dropStop(route: Route, stop: Stop) {
  const at = route.stops.indexOf(stop);
  if (at < 0) return;
  route.stops.splice(at, 1);
  tidy(route);
  update();
}

/** Call after any change to the routes. */
function update() {
  day = Math.min(day, stops.length ? dayCount(stops) : 0);
  save();
  const shown = preview && !preview.joined ? [] : shownStops();
  shown.forEach((from, i) => isLeg(shown, i) && loadLeg(from, shown[i + 1], true));
  if (view === 'compare') {
    for (const route of book.routes) {
      route.stops.forEach((from, i) => isLeg(route.stops, i) && loadLeg(from, route.stops[i + 1], false));
    }
  }
  const from = stops.find((s) => s.id === openLeg);
  const to = nextOf(from);
  if (from && to) for (const mode of MODES) loadLeg({ ...from, mode }, to, false);
  render();
}

const MODES = ['walk', 'transit', 'car'] as const;

/** Legs someone still wants: those of the given routes, and every way to travel the open leg. */
function wantedKeys(routes: Route[]): Set<string> {
  const keys = usedLegKeys(routes);
  const from = stops.find((s) => s.id === openLeg);
  const to = nextOf(from);
  if (from && to) for (const mode of MODES) keys.add(legKey(mode, from, to));
  return keys;
}

const shapesLoading = new Set<string>();

/** Measures a leg, and with `shape` also fetches the line of one restored from storage. */
function loadLeg(from: Stop, to: Stop, shape: boolean) {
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
  fetchRoute(from.mode, from, to, () => wantedKeys(known ? [shownRoute()] : [...book.routes, shownRoute()]).has(key))
    .then((route) => {
      if (route) legs.set(key, { status: 'done', route });
      else if (!known) legs.delete(key);
    })
    .catch((e) => {
      // Saved numbers stay usable when only the line failed to load.
      if (!known) legs.set(key, { status: 'error', noRoute: e instanceof NoRouteError });
    })
    .finally(() => {
      shapesLoading.delete(key);
      save();
      render();
    });
}

// ---- Rendering ----

const TABS = ['route', 'courses', 'compare'] as const;
const VIEW_TITLE: Record<View, string> = { trip: '여행 중', route: '', compare: '내 노선', courses: '추천 코스', share: '다른 기기로 보내기', directions: '지도 앱으로 길안내' };

function render() {
  const name = $<HTMLInputElement>('route-name');
  if (document.activeElement !== name) name.value = currentRoute().name;
  name.hidden = view !== 'route';
  $('list-title').hidden = view === 'route';
  $('list-title').textContent = preview ? preview.title : VIEW_TITLE[view];
  if (view === 'directions' && dayCount(stops) > 1) $('list-title').textContent += ` · ${day + 1}일차`;
  const inAi = view === 'courses' && !preview && suggestTab === 'ai';
  if (inAi) $('list-title').textContent = 'AI에게 제안받기';
  const inList = inAi || (!!preview && !preview.received);
  const isPage = !preview && !inAi && (view === 'courses' || view === 'compare');
  document.body.classList.toggle('page', isPage || inAi);
  $('toggle').hidden = view === 'route' || isPage;
  $('toggle').textContent = inList ? '목록' : view === 'trip' ? '여행 종료' : '닫기';
  $('search').hidden = view === 'trip';
  document.body.classList.toggle('travelling', view === 'trip');
  if (inList) $('toggle').setAttribute('aria-label', '추천 목록으로');
  else $('toggle').removeAttribute('aria-label');
  const tab = view === 'courses' && !preview?.received ? 'courses' : view === 'compare' ? 'compare' : 'route';
  for (const id of TABS) {
    if (id === tab) $(`tab-${id}`).setAttribute('aria-current', 'page');
    else $(`tab-${id}`).removeAttribute('aria-current');
  }
  rebuild($('bar-extra'), isPage ? [view === 'courses' ? countryChoice() : newRouteButton()] : []);
  $('summary').hidden = preview ? !preview.joined : view !== 'route';
  $('ai').hidden = !inAi;
  $('start').hidden = view !== 'route' || !!stops.length;
  $('ai-places').hidden = !stops.length;
  $('stops').hidden = view !== 'route';
  $('from-here').hidden = view !== 'route' || (dayStops().length > 1 && !editing);
  renderInstall();
  $('send').hidden = view !== 'route' || !stops.length;
  $('edit').hidden = view !== 'route' || !dayStops().length;
  renderDays();
  $('edit').textContent = editing ? '완료' : '편집';
  $('edit').setAttribute('aria-pressed', String(editing));
  $('fine-print').hidden = view !== 'route';
  $('routes').hidden = view === 'route' || inAi;
  if (preview) {
    renderSummary(preview.route.stops);
    rebuild($('routes'), [...preview.details(), ...(preview.joined ? finePrint(preview.route.stops) : [])]);
  } else if (view === 'compare') {
    renderRoutes();
  } else if (view === 'courses') {
    renderCourses();
  } else if (view === 'share') {
    renderShare();
  } else if (view === 'directions') {
    renderDirections();
  } else if (view === 'trip') {
    renderTrip();
  } else {
    renderSummary(dayStops(), currentRoute().starts?.[day]);
    renderStops();
    rebuild($('fine-print'), finePrint(dayStops()));
  }
  renderMarkers();
  map.getSource<GeoJSONSource>('legs')?.setData(lineData());
}

function renderTotal(t: Totals): HTMLElement {
  const line = el('p', 'total');
  if (t.counted) line.append(el('strong', '', formatDuration(t.duration)), ` ${formatDistance(t.distance)}`);
  else if (t.missing > t.noRoute + t.failed) line.textContent = '경로를 계산하는 중입니다';
  else line.textContent = t.failed ? '경로 서버에 연결하지 못했습니다' : '이 이동 수단으로 가는 경로가 없습니다';
  return line;
}

/** `start` is when the day begins, if times are wanted. */
function renderSummary(stops: Stop[], start?: number) {
  const box = $('summary');
  if (stops.length < 2) {
    box.replaceChildren(
      el('p', 'total', stops.length ? '다음 목적지를 추가하세요' : day && !preview ? `${day + 1}일차에 어디로 갈까요?` : '어디로 떠나세요?'),
      el('p', 'note', '장소를 검색하거나 지도에서 원하는 곳을 누르세요.'),
    );
    return;
  }
  const t = totals(stops, legs);
  const head = el('div', 'total-row');
  const total = renderTotal(t);
  if (t.counted) total.append(` · ${stops.length}곳`);
  const notes = t.counted ? missingNotes(t) : [];
  let first: HTMLElement = total;
  if (start !== undefined && t.counted) {
    const end = arrivals(stops, start, legs).at(-1);
    const leave = end == null ? null : end + stayAt(stops, stops.length - 1);
    first = el('p', 'total times');
    first.append(el('strong', '', leave === null ? `${formatClock(start)} 시작` : `${formatClock(start)} ~ ${formatClock(leave)}`));
    total.className = 'travel';
    total.prepend('이동 ');
    if (leave !== null && leave >= 24 * 60) notes.push('자정을 넘기는 일정입니다. 장소를 줄이거나 날짜를 나눠 보세요.');
  }
  head.append(first);
  if (!preview) {
    const go = actionButton('길안내', 'directions', () => {
      wholeMode = null;
      showView('directions');
    });
    go.classList.add('primary', 'go');
    go.prepend(icon('navigation', 17));
    head.append(go);
  }
  const used = MODES.filter((mode) => t.byMode[mode].duration);
  const legend = el('div', 'legend');
  for (const mode of used) {
    const label = el('span', mode, `${MODE_LABEL[mode]} ${formatDuration(t.byMode[mode].duration)}`);
    label.prepend(icon(mode, 15));
    legend.append(label);
  }
  rebuild(box, [head, ...(first === total ? [] : [total]), ...(used.length ? [splitBar(t), legend] : []), ...(notes.length ? [el('p', 'note', notes.join(' · '))] : []), ...(preview || editing ? [] : [tripButton()])]);
}

/** What the numbers rest on. It sits under the list, as it matters less than the route. */
function finePrint(stops: Stop[]): HTMLElement[] {
  if (stops.length < 2) return [];
  const uses = (mode: Mode) => stops.some((s, i) => i < stops.length - 1 && s.mode === mode);
  const lines: HTMLElement[] = [el('p', 'note', '거리와 시간은 예상치입니다. 실제 값은 지도 앱에서 확인하세요.')];
  if (uses('car')) lines.push(el('p', 'note', '차량 시간에는 교통 상황이 반영되지 않습니다.'));
  if (uses('transit')) lines.push(transitNote());
  const isRough = (s: Stop, i: number) => {
    const leg = isLeg(stops, i) && legs.get(legKey(s.mode, s, stops[i + 1]));
    return leg && leg.status === 'done' && leg.route.parts;
  };
  if (stops.some(isRough)) lines.push(el('p', 'note', '지도의 점선은 실제 길이 아니라 정류장 사이를 곧게 이은 선입니다.'));
  return lines;
}

/** Why the total leaves legs out. */
function missingNotes(t: Totals): string[] {
  const loading = t.missing - t.noRoute - t.failed;
  return [
    ...(loading ? [`계산 중인 구간 ${loading}개`] : []),
    ...(t.noRoute ? [`경로가 없어 뺀 구간 ${t.noRoute}개`] : []),
    ...(t.failed ? [`연결 오류로 뺀 구간 ${t.failed}개`] : []),
  ];
}

function transitNote(): HTMLElement {
  const note = el('p', 'note', '대중교통은 평일 오전 시간표 기준이라 실제와 다를 수 있습니다. 자료: ');
  const link = el('a', '', 'Transitous');
  link.href = 'https://transitous.org/sources/';
  link.target = '_blank';
  link.rel = 'noopener';
  note.append(link);
  return note;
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

/** The route whose actions are showing. */
let menuFor: string | null = null;

function newRouteButton(): HTMLButtonElement {
  const button = actionButton('새 노선', 'new-route', () => {
    const blank = book.routes.find((r) => !r.stops.length);
    if (!blank) book.routes.push(emptyRoute(book.routes));
    openRoute((blank ?? book.routes.at(-1)!).id);
  });
  button.classList.add('primary', 'with-icon');
  button.prepend(icon('plus', 18));
  return button;
}

function renderRoutes() {
  const all = new Map(book.routes.map((route) => [route, totals(route.stops, legs)]));
  const complete = [...all.values()].filter((t) => t.counted && !t.missing);
  const fastest = complete.length > 1 ? Math.min(...complete.map((t) => t.duration)) : null;
  const longest = Math.max(...[...all.values()].map((t) => t.duration));
  const cards = book.routes.map((route) => routeCard(route, all.get(route)!, longest, fastest));
  const filled = book.routes.filter((r) => r.stops.length);
  const sendAll = actionButton(`노선 ${filled.length}개 모두 보내기`, 'send-all', () => openShare(filled));
  sendAll.classList.add('wide');
  sendAll.hidden = filled.length < 2;
  rebuild($('routes'), [...cards, sendAll, pasteForm]);
}

function routeCard(route: Route, t: Totals, longest: number, fastest: number | null): HTMLElement {
  const isOpen = route.id === book.currentId;
  const card = el('article', 'route-card');
  const open = el('button', 'route-open');
  open.type = 'button';
  open.dataset.key = `open-${route.id}`;
  open.addEventListener('click', () => openRoute(route.id));
  const title = el('span', 'route-title');
  title.append(el('b', '', route.name));
  if (isOpen) title.append(el('span', 'badge', '보는 중'));
  if (t.duration === fastest && !t.missing) title.append(el('span', 'badge', '가장 빠름'));
  open.append(title);
  if (route.stops.length < 2) {
    open.append(el('span', 'note', route.stops.length ? '목적지 1곳' : '목적지 없음'));
  } else {
    const total = renderTotal(t);
    if (t.counted) {
      total.append(` · ${route.stops.length}곳`);
      if (dayCount(route.stops) > 1) total.append(` · ${dayCount(route.stops)}일`);
      const bar = splitBar(t);
      bar.style.width = `${(t.duration / longest) * 100}%`;
      open.append(total, bar);
    } else {
      open.append(total);
    }
    const gap = isOpen ? null : difference(t, totals(stops, legs));
    const parts = MODES.filter((m) => t.byMode[m].distance).map((m) => `${MODE_LABEL[m]} ${formatDuration(t.byMode[m].duration)}`);
    if (t.counted) parts.push(...missingNotes(t));
    if (parts.length) open.append(el('span', 'note', parts.join(' · ')));
    if (gap) open.append(el('span', 'gap', `보는 노선보다 ${describeGap(gap)}`));
    open.append(el('span', 'via', `${route.stops[0].name} → ${route.stops.at(-1)!.name}`));
  }
  const more = iconButton('more', `${route.name} 더보기`, `more-${route.id}`);
  const showing = menuFor === route.id;
  more.setAttribute('aria-expanded', String(showing));
  more.addEventListener('click', () => {
    menuFor = showing ? null : route.id;
    render();
  });
  card.append(open, more);
  if (!showing) return card;

  const copy = actionButton('복제', `copy-${route.id}`, () => {
    const made = copyRoute(route);
    book.routes.splice(book.routes.indexOf(route) + 1, 0, made);
    openRoute(made.id);
  });
  const remove = actionButton('삭제', `delete-${route.id}`, () => deleteRoute(route));
  const send = actionButton('보내기', `send-${route.id}`, () => openShare([route]));
  send.disabled = !route.stops.length;
  const actions = el('div', 'actions');
  for (const b of [send, copy, remove]) b.setAttribute('aria-label', `${route.name} ${b.textContent}`);
  actions.append(send, copy, remove);
  card.append(actions);
  return card;
}

/** How the time divides over the ways of travelling. */
function splitBar(t: Totals): HTMLElement {
  const split = el('div', 'split');
  for (const mode of MODES) {
    if (!t.byMode[mode].duration) continue;
    const part = el('i', mode);
    part.style.flexGrow = String(t.byMode[mode].duration);
    split.append(part);
  }
  return split;
}

function sourceNote(course: Course): HTMLElement {
  const note = el('p', 'note');
  const link = el('a', '', course.publisher);
  link.href = course.url;
  link.target = '_blank';
  link.rel = 'noopener';
  note.append('출처 ', link, ` (${course.published ?? '날짜 표시 없음'}) · ${course.checked} 확인`);
  return note;
}

/** What the course list shows. An empty region means the whole country. */
let courseFilter: { country: Course['country']; region: string } = { country: '한국', region: '' };

/** A row of buttons of which one is on. */
function choices(label: string, options: string[], current: string, onPick: (option: string) => void): HTMLElement {
  const row = el('div', 'choices');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  for (const option of options) {
    const button = actionButton(option, `pick-${option}`, () => onPick(option));
    button.setAttribute('aria-pressed', String(option === current));
    row.append(button);
  }
  return row;
}

function countryChoice(): HTMLElement {
  const row = choices('나라', [...new Set(COURSES.map((c) => c.country))], courseFilter.country, (picked) => {
    courseFilter = { country: picked as Course['country'], region: '' };
    update();
    $('routes').querySelector('.regions')!.scrollLeft = 0;
  });
  row.classList.add('segmented');
  return row;
}

function regionChoice(): HTMLElement {
  const { country, region } = courseFilter;
  const regions = [...new Set(COURSES.filter((c) => c.country === country).map((c) => c.region))];
  const all = '전체';
  const row = choices('지역', [all, ...regions], region || all, (picked) => {
    courseFilter = { country, region: picked === all ? '' : picked };
    update();
  });
  row.classList.add('regions');
  return row;
}

function previewCourse(course: Course) {
  const route = courseRoute(course);
  showPreview({ title: course.name, route, joined: true, details: () => courseDetails(course, route) });
}

/** How long the travelling takes, worked out beforehand so that the list asks the servers nothing. */
function courseTime(course: Course, isCard: boolean): HTMLElement {
  const { walk, transit } = COURSE_MINUTES[course.id];
  const total = `약 ${formatDuration((walk + transit) * 60)}`;
  const line = el('span', 'course-time');
  if (isCard) line.append(el('b', '', `이동 ${total}`));
  else {
    const walked = el('span', 'walk', `도보 ${transit ? formatDuration(walk * 60) : total}`);
    walked.prepend(icon('walk', 14));
    line.append(...(transit ? [el('b', '', total)] : []), walked);
  }
  return line;
}

/** A course as one button with a drawing of its route. */
function courseButton(course: Course, isCard: boolean): HTMLButtonElement {
  const button = el('button', isCard ? 'course-card' : 'course');
  button.type = 'button';
  button.dataset.key = `course-${course.id}`;
  button.addEventListener('click', () => {
    view = 'courses';
    suggestTab = 'courses';
    previewCourse(course);
  });
  const label = el('span', 'course-label');
  label.append(
    el('b', '', course.name),
    ...(isCard ? [] : [el('span', 'course-ends', `${course.stops[0].name} → ${course.stops.at(-1)!.name}`)]),
    el('small', '', `${course.region} · ${course.stops.length}곳${isCard ? '' : ` · ${course.publisher}`}`),
    courseTime(course, isCard),
  );
  button.append(routeShape(course.stops), label);
  return button;
}

function renderCourses() {
  const ask = el('button', 'ask-ai');
  ask.type = 'button';
  ask.dataset.key = 'ask-ai';
  const label = el('span');
  label.append(el('b', '', '원하는 여행을 적어 제안받기'), el('small', '', 'AI가 장소와 순서를 짜 줍니다'));
  ask.append(icon('sparkles', 22), label, icon('right', 18));
  ask.addEventListener('click', () => {
    suggestTab = 'ai';
    showView('courses');
  });
  const shown = COURSES.filter(
    (c) => c.country === courseFilter.country && (!courseFilter.region || c.region === courseFilter.region),
  );
  const regions = regionChoice();
  // Every render builds the row anew, so carry over how far it was scrolled.
  const scrolled = $('routes').querySelector('.regions')?.scrollLeft ?? 0;
  rebuild($('routes'), [
    ask,
    regions,
    ...shown.map((course) => {
      const row = courseButton(course, false);
      row.append(icon('right', 18));
      return row;
    }),
    el('p', 'note', '관광청과 지자체가 공개한 코스입니다. 장소 위치와 도보 경로를 확인한 것만 담았습니다.'),
  ]);
  regions.scrollLeft = scrolled;
}

/** The stops of an unsaved route. `extra` adds lines under a stop's name. */
function previewStops(route: Route, extra: (i: number) => HTMLElement[] = () => []): HTMLElement {
  const list = el('ol', 'preview-stops');
  const days = dayCount(route.stops);
  const times = route.starts?.flatMap((start, d) => arrivals(stopsOn(route.stops, d), start, legs));
  route.stops.forEach((stop, i) => {
    if (days > 1 && (i === 0 || !isLeg(route.stops, i - 1))) {
      const date = route.date ? ` · ${formatDate(route.date, dayOf(stop))}` : '';
      list.append(el('li', 'day-title', `${dayOf(stop) + 1}일차${date}`));
    }
    const item = el('li', 'stop');
    const label = el('div', 'stop-label');
    const time = times?.[i];
    label.append(
      el('b', '', stop.name),
      ...(time == null ? [] : [el('small', '', formatClock(time))]),
      ...(stop.memo ? [el('span', 'memo', stop.memo)] : []),
      ...extra(i),
    );
    item.append(el('span', isEnd(route.stops, i) ? 'number last' : 'number', String(i + 1)), label);
    list.append(item);
    if (!isLeg(route.stops, i)) return;
    const next = route.stops[i + 1];
    const leg = el('li', `leg ${stop.mode}`);
    leg.append(...legLine(stop, next));
    const retry = retryButton(stop, next);
    if (retry) leg.append(retry);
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
  if (!course.walkStated) notes.push(el('p', 'note', '출처에 도보나 대중교통 안내가 없어 거리를 보고 정했습니다. 저장한 뒤 바꿀 수 있습니다.'));
  notes.push(el('p', 'note', '운영 시간과 휴무는 출처에서 확인해 주세요.'));
  return [saveButton(route), previewStops(route), ...notes];
}

function describeGap({ distance, duration }: { distance: number; duration: number }): string {
  const far = Math.abs(distance) < 50 ? '거리 비슷' : `${formatDistance(Math.abs(distance))} ${distance > 0 ? '김' : '짧음'}`;
  const slow = Math.abs(duration) < 30 ? '시간 비슷' : `${formatDuration(Math.abs(duration))} ${duration > 0 ? '더 걸림' : '덜 걸림'}`;
  return `${far}, ${slow}`;
}

function deleteRoute(route: Route) {
  const before = { routes: [...book.routes], currentId: book.currentId };
  book = removeRoute(book, route.id);
  readRoute();
  update();
  toast(`${route.name} 노선을 삭제했습니다.`, {
    label: '되돌리기',
    run: () => {
      // Keep any route made since the delete.
      const added = book.routes.filter((r) => r.stops.length && !before.routes.includes(r));
      book = { routes: [...before.routes, ...added], currentId: before.currentId };
      readRoute();
      update();
    },
  });
}

function renderStops() {
  if (dragging || isTyping($('stops'))) return;
  const list = $('stops');
  list.classList.toggle('editing', editing);
  const shown = dayStops();
  const start = currentRoute().starts?.[day];
  const times = start === undefined ? null : arrivals(shown, start, legs);
  const items = shown.map((stop, i) => {
    const item = el('li');
    const row = el('div', 'stop');
    const open = openStop === stop.id;
    const name = el('button', 'stop-name');
    const label = el('span', 'stop-text', stop.name);
    if (stop.memo && !open && !editing) label.append(el('span', 'memo', stop.memo));
    name.append(label);
    name.type = 'button';
    name.dataset.key = `go-${stop.id}`;
    if (!editing) {
      if (times) name.append(timeLabel(shown, i, times[i]));
      name.append(icon('down', 17));
      name.setAttribute('aria-expanded', String(open));
    }
    name.addEventListener('click', () => {
      map.easeTo({ center: [stop.lng, stop.lat], zoom: Math.max(map.getZoom(), 14) });
      if (editing) return;
      openStop = open ? null : stop.id;
      openLeg = null;
      render();
      if (!open) $('stops').querySelector('.stop-detail')?.closest('li')?.scrollIntoView({ block: 'start' });
    });
    row.append(el('span', isEnd(shown, i) ? 'number last' : 'number', String(i + 1)), name);
    if (editing) {
      row.append(removeButton(stop));
      if (shown.length > 1) row.append(dragButton(stop, i, item));
    }
    item.append(row);
    if (open && !editing) item.append(stopDetail(shown, i));
    if (!editing && shown[i + 1]) item.append(renderLeg(stop, shown[i + 1]));
    return item;
  });
  rebuild(list, items);
}

/** When a stop is reached and how long the stay is. */
function timeLabel(shown: Stop[], i: number, arrival: number | null): HTMLElement {
  const box = el('span', 'stop-time');
  const stay = stayAt(shown, i);
  const detail = stay ? `${formatDuration(stay * 60)} 머묾` : i === 0 ? '출발' : i === shown.length - 1 ? '도착' : '들르기만';
  box.append(el('b', '', arrival === null ? '--:--' : formatClock(arrival)), el('small', '', detail));
  return box;
}

/** What can be set for one stop: the stay, the day and a memo. */
function stopDetail(shown: Stop[], i: number): HTMLElement {
  const stop = shown[i];
  const route = currentRoute();
  const box = el('div', 'stop-detail');
  const field = (title: string, control: HTMLElement) => {
    const line = el('div', 'detail-line');
    line.append(el('span', '', title), control);
    box.append(line);
  };

  const stay = stayAt(shown, i);
  const stepper = el('div', 'stepper');
  const step = (name: 'minus' | 'plus', label: string, to: number | undefined) => {
    const button = iconButton(name, `${stop.name} 머무는 시간 ${label}`, `${name}-${stop.id}`);
    button.disabled = to === undefined;
    button.addEventListener('click', () => {
      stop.stay = to;
      // The stay only shows in the times, so asking for one asks for the other.
      route.starts ??= Array(dayCount(stops)).fill(FIRST_START);
      update();
    });
    return button;
  };
  stepper.append(
    step('minus', '줄이기', STAYS.filter((m) => m < stay).at(-1)),
    el('b', '', stay ? formatDuration(stay * 60) : '없음'),
    step('plus', '늘리기', STAYS.find((m) => m > stay)),
  );
  field('머무는 시간', stepper);

  const days = dayCount(stops);
  if (days > 1) {
    const options = Array.from({ length: days }, (_, d): [string, string] => [String(d), `${d + 1}일차`]);
    const picker = segmented(`${stop.name} 날짜`, options, String(day), (picked) => {
      if (Number(picked) === day) return;
      const undo = rememberPlan(route);
      route.stops.splice(route.stops.indexOf(stop), 1);
      addToDay(route, stop, Number(picked));
      openStop = null;
      update();
      fitStops();
      toast(`${stop.name}: ${Number(picked) + 1}일차로 옮겼습니다.`, { label: '되돌리기', run: () => bringBack(undo) });
    });
    picker.classList.add('scrolls');
    field('날짜', picker);
  }

  const memo = el('textarea');
  memo.dataset.key = `memo-${stop.id}`;
  memo.rows = 2;
  memo.maxLength = MEMO_MAX;
  memo.value = stop.memo ?? '';
  memo.placeholder = '메모: 예약 번호, 입장료, 쉬는 날';
  memo.setAttribute('aria-label', `${stop.name} 메모`);
  memo.addEventListener('input', () => {
    if (memo.value.trim()) stop.memo = memo.value;
    else delete stop.memo;
    save();
  });
  box.append(memo);

  if (i > 0) {
    const split = actionButton('여기부터 다음 날로 나누기', `split-${stop.id}`, () => {
      const undo = rememberPlan(route);
      splitDay(route, stop);
      goToDay(day + 1);
      toast(`${stop.name}부터 ${day + 1}일차로 나눴습니다.`, { label: '되돌리기', run: () => bringBack(undo) });
    });
    split.classList.add('wide');
    box.append(split);
  }
  return box;
}

function bringBack(undo: () => void) {
  undo();
  update();
  fitStops();
}

function goToDay(next: number) {
  day = next;
  openLeg = null;
  openStop = null;
  update();
  $('sheet').scrollTop = 0;
  fitStops();
}

/** The day whose button was last scrolled into view. */
let shownDay = 0;

/** The days of the route, and what sets the date and the start time. */
function renderDays() {
  const box = $('days');
  const route = currentRoute();
  const days = dayCount(stops);
  const shown = dayStops();
  box.hidden = view !== 'route' || !!preview || (stops.length < 2 && day === 0);
  if (box.hidden || isTyping(box)) return;
  const row = el('div', 'day-row');
  const chip = (text: string, key: string, onClick: () => void, name?: IconName) => {
    const button = actionButton(text, key, onClick);
    button.classList.add('chip');
    if (name) button.prepend(icon(name, 16));
    row.append(button);
    return button;
  };
  for (let d = 0; d < Math.max(days, day + 1); d++) {
    const date = route.date ? ` ${formatDate(route.date, d)}` : '';
    chip(`${d + 1}일차${date}`, `day-${d}`, () => goToDay(d)).setAttribute('aria-pressed', String(d === day));
  }
  if (day < days) chip('날짜', 'day-add', () => goToDay(days), 'plus').setAttribute('aria-label', '날짜 추가');
  if (shown.length) {
    const start = route.starts?.[day];
    const label = start === undefined ? '도착 시각 보기' : `${formatClock(start)} 시작`;
    chip(label, 'plan', () => {
      planOpen = !planOpen;
      route.starts ??= Array(days).fill(FIRST_START);
      update();
    }, 'clock').setAttribute('aria-expanded', String(planOpen));
  }
  // Every render builds the row anew, so carry over how far it was scrolled.
  const scrolled = box.querySelector('.day-row')?.scrollLeft ?? 0;
  rebuild(box, planOpen && shown.length ? [row, planForm(route)] : [row]);
  row.scrollLeft = scrolled;
  if (shownDay !== day) {
    shownDay = day;
    row.querySelector<HTMLElement>('[aria-pressed="true"]')!.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
}

function planForm(route: Route): HTMLElement {
  const form = el('div', 'plan');
  const input = (type: 'date' | 'time', title: string, value: string, onPick: (value: string) => void) => {
    const label = el('label', 'detail-line');
    const control = el('input');
    control.type = type;
    control.value = value;
    control.dataset.key = `plan-${type}`;
    control.addEventListener('change', () => {
      onPick(control.value);
      update();
    });
    label.append(el('span', '', title), control);
    form.append(label);
  };
  const start = route.starts?.[day];
  if (start !== undefined) {
    const clock = [Math.floor(start / 60), start % 60].map((n) => String(n).padStart(2, '0')).join(':');
    input('time', dayCount(stops) > 1 ? `${day + 1}일차 시작` : '시작 시각', clock, (value) => {
      const [hours, minutes] = value.split(':').map(Number);
      if (value && route.starts) route.starts[day] = hours * 60 + minutes;
    });
  }
  input('date', '여행 첫날', route.date ?? '', (value) => {
    if (isDate(value)) route.date = value;
    else delete route.date;
  });
  const actions = el('div', 'actions');
  if (start !== undefined) {
    actions.append(actionButton('시각 숨기기', 'plan-clear', () => {
      delete route.starts;
      planOpen = false;
      update();
    }));
  }
  if (day > 0) {
    actions.append(actionButton(`${day}일차와 합치기`, 'plan-join', () => {
      const undo = rememberPlan(route);
      const joined = day;
      joinDay(route, joined);
      planOpen = false;
      goToDay(joined - 1);
      toast(`${joined + 1}일차를 ${joined}일차와 합쳤습니다.`, { label: '되돌리기', run: () => bringBack(undo) });
    }));
  }
  form.append(el('p', 'note', '머무는 시간은 정하지 않으면 1시간으로 봅니다. 장소를 누르면 바꿀 수 있습니다.'), actions);
  return form;
}

/** A box someone is typing in must not be rebuilt under them. It catches up once they leave it. */
let behind = false;
function isTyping(box: HTMLElement): boolean {
  const field = document.activeElement;
  const typing = !!field?.matches('input, textarea') && box.contains(field);
  if (typing) behind = true;
  return typing;
}
for (const id of ['days', 'stops']) {
  $(id).addEventListener('focusout', () => {
    // Waits for the tap that ended the typing to reach its button.
    setTimeout(() => {
      if (!behind) return;
      behind = false;
      render();
    }, 300);
  });
}

function iconButton(name: IconName, label: string, key: string): HTMLButtonElement {
  const button = el('button', `icon-button ${name}`);
  button.type = 'button';
  button.dataset.key = key;
  button.setAttribute('aria-label', label);
  button.append(icon(name));
  return button;
}

function removeButton(stop: Stop): HTMLButtonElement {
  const button = iconButton('trash', `${stop.name} 삭제`, `remove-${stop.id}`);
  button.addEventListener('click', () => {
    const route = currentRoute();
    const undo = rememberPlan(route);
    dropStop(route, stop);
    toast(`${stop.name} 삭제함`, {
      label: '되돌리기',
      run: () => {
        undo();
        update();
      },
    });
  });
  return button;
}

/** Moves a stop by dragging, or with the arrow keys. */
function dragButton(stop: Stop, index: number, item: HTMLElement): HTMLButtonElement {
  const button = iconButton('grip', `${stop.name} 순서 바꾸기. 끌거나 위아래 화살표 키를 누르세요.`, `drag-${stop.id}`);
  button.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    const swapped = dayStops()[index + step];
    if (!swapped) return;
    moveStop(stops, stops.indexOf(stop), stops.indexOf(swapped));
    update();
  });
  button.addEventListener('pointerdown', (e) => {
    if (e.button || dragging) return;
    const sheet = $('sheet');
    const rows = [...$('stops').children] as HTMLElement[];
    const height = item.getBoundingClientRect().height;
    const from = e.clientY + sheet.scrollTop;
    let target = index;
    dragging = true;
    button.setPointerCapture(e.pointerId);
    item.classList.add('dragged');
    const move = (e: PointerEvent) => {
      const box = sheet.getBoundingClientRect();
      if (e.clientY > box.bottom - 50) sheet.scrollTop += 10;
      if (e.clientY < box.top + 84) sheet.scrollTop -= 10;
      const by = e.clientY + sheet.scrollTop - from;
      target = Math.min(rows.length - 1, Math.max(0, index + Math.round(by / height)));
      rows.forEach((row, i) => {
        const shift = i > index && i <= target ? -height : i < index && i >= target ? height : 0;
        row.style.transform = `translateY(${row === item ? by : shift}px)`;
      });
    };
    const end = (e: PointerEvent) => {
      button.removeEventListener('pointermove', move);
      button.removeEventListener('pointerup', end);
      button.removeEventListener('pointercancel', end);
      dragging = false;
      if (e.type === 'pointerup' && target !== index) {
        // The list may have changed while the finger was down.
        const at = stops.indexOf(stop);
        const shown = dayStops();
        if (at >= 0) moveStop(stops, at, stops.indexOf(shown[Math.min(target, shown.length - 1)]));
      }
      update();
    };
    button.addEventListener('pointermove', move);
    button.addEventListener('pointerup', end);
    button.addEventListener('pointercancel', end);
  });
  return button;
}

function renderLeg(from: Stop, to: Stop): HTMLElement {
  const open = openLeg === from.id;
  const leg = el('div', `leg ${from.mode}`);
  const head = el('button', 'leg-head');
  head.type = 'button';
  head.dataset.key = `leg-${from.id}`;
  head.setAttribute('aria-expanded', String(open));
  head.append(...legLine(from, to), icon('down', 17));
  head.addEventListener('click', () => {
    openLeg = open ? null : from.id;
    openStop = null;
    update();
    if (!open) fitStops([from, to]);
    // At once, as a smooth scroll ends when the times arrive and the list is rebuilt.
    if (!open) document.querySelector('.leg-options')?.closest('.leg')?.scrollIntoView({ block: 'nearest' });
  });
  leg.append(head);
  const retry = retryButton(from, to);
  if (retry) leg.append(retry);
  if (!open) return leg;

  const options = el('div', 'leg-options');
  options.setAttribute('role', 'group');
  options.setAttribute('aria-label', `${from.name}에서 ${to.name}까지 이동 수단`);
  for (const mode of MODES) {
    const state = legs.get(legKey(mode, from, to));
    const button = el('button', mode);
    button.type = 'button';
    button.dataset.key = `${mode}-${from.id}`;
    button.setAttribute('aria-pressed', String(from.mode === mode));
    const [time, distance] =
      state?.status === 'done'
        ? [formatDuration(state.route.duration), ` ${formatDistance(state.route.distance)}`]
        : [state?.status !== 'error' ? '계산 중' : state.noRoute ? '경로 없음' : '연결 오류', ''];
    button.append(icon(mode), el('b', '', time), el('small', '', MODE_LABEL[mode] + distance));
    button.addEventListener('click', () => {
      // Choosing a way that failed to load asks the server again.
      if (state?.status === 'error' && !state.noRoute) legs.delete(legKey(mode, from, to));
      from.mode = mode;
      update();
    });
    options.append(button);
  }
  const provider = mapProvider(from, to);
  const link = mapLink({ provider, mode: from.mode, stops: [from, to] }, `이 구간 ${MAP_NAME[provider]}로 길안내`, 'action wide');
  link.prepend(icon('navigation', 17));
  link.dataset.key = `map-${from.id}`;
  leg.append(options, link);
  return leg;
}

/** How a leg is travelled and how long it takes. */
function legLine(from: Stop, to: Stop): (Element | string)[] {
  const state = legs.get(legKey(from.mode, from, to));
  const text = el('span', 'leg-result');
  if (state?.status === 'done') {
    const { distance, duration, lines } = state.route;
    text.append(el('b', '', formatDuration(duration)), ` · ${formatDistance(distance)}`);
    if (lines) text.append(` · ${lines.length ? lines.join(' → ') : '걸어가는 편이 빠름'}`);
  } else if (state?.status === 'error') {
    text.textContent = state.noRoute ? '경로 없음. 다른 이동 수단을 골라 보세요.' : '연결 오류';
  } else {
    text.textContent = '계산 중';
  }
  const mark = icon(from.mode, 17);
  mark.removeAttribute('aria-hidden');
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', MODE_LABEL[from.mode]);
  return [mark, text];
}

function retryButton(from: Stop, to: Stop): HTMLElement | null {
  const key = legKey(from.mode, from, to);
  const state = legs.get(key);
  if (state?.status !== 'error' || state.noRoute) return null;
  const retry = el('button', 'link', '다시 시도');
  retry.type = 'button';
  retry.addEventListener('click', () => {
    legs.delete(key);
    update();
  });
  return retry;
}

const MAP_NAME: Record<MapPart['provider'], string> = { naver: '네이버 지도', google: '구글 지도' };

/** Which half of the directions view is open. */
let directionsBy: 'whole' | 'legs' = 'whole';
/** How the course is drawn whole, once picked. It never touches the modes picked for each leg. */
let wholeMode: 'walk' | 'car' | null = null;

/** Buttons side by side, one of them pressed. */
function segmented<T extends string>(label: string, options: [T, string][], current: T, onPick: (option: T) => void): HTMLElement {
  const box = el('div', 'segmented even');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', label);
  for (const [option, text] of options) {
    const button = actionButton(text, `${label}-${option}`, () => onPick(option));
    button.setAttribute('aria-pressed', String(option === current));
    box.append(button);
  }
  return box;
}

/**
 * The course seen whole, or leg by leg, as the user picks. Neither map app joins transit legs, so the
 * whole view is drawn on foot or by car.
 */
function renderDirections() {
  const stops = dayStops();
  const row = (part: Omit<MapPart, 'start'>, title: string, detail: Element | string, key: string) => {
    const link = mapLink(part, '', 'part');
    link.dataset.key = key;
    const mark = el('span', `part-icon ${part.mode}`);
    mark.append(icon(part.mode));
    const label = el('span', 'part-label');
    const small = el('small');
    small.append(detail);
    label.append(el('b', '', title), small);
    link.append(mark, label, icon('right', 18));
    return link;
  };
  const children: HTMLElement[] = [];
  // With two stops the one leg is the whole course.
  const by = stops.length > 2 ? directionsBy : 'legs';
  if (stops.length > 2) {
    children.push(
      segmented('길안내 방식', [['whole', '한 번에 보기'], ['legs', '구간별로 보기']], by, (picked) => {
        directionsBy = picked;
        render();
      }),
    );
  }
  if (by === 'whole') {
    const travelled = stops.slice(0, -1).map((stop) => stop.mode);
    const count = (mode: Mode) => travelled.filter((m) => m === mode).length;
    const mode = wholeMode ?? (count('car') > count('walk') ? 'car' : 'walk');
    const parts = wholeIn(mode, stops, isPhone);
    children.push(
      el('p', 'note', `코스 전체를 이동 수단 하나로 이어서 봅니다.${travelled.includes('transit') ? ' 지도 앱은 대중교통으로 여러 곳을 잇지 못해 도보와 차량만 고를 수 있습니다.' : ''}`),
      segmented('전체 이동 수단', [['walk', '도보'], ['car', '차량']], mode, (picked) => {
        wholeMode = picked;
        render();
      }),
      ...parts.map((part, i) =>
        row(
          part,
          '코스 전체 열기' + (parts.length > 1 ? ` ${i + 1}/${parts.length}` : ''),
          `${part.start + 1}~${part.start + part.stops.length}번 장소 · ${MAP_NAME[part.provider]}`,
          `whole-${part.start}`,
        ),
      ),
    );
  } else {
    const apps = new Set(stops.slice(0, -1).map((from, i) => MAP_NAME[mapProvider(from, stops[i + 1])]));
    const app = apps.size === 1 ? [...apps][0] : '지도 앱';
    children.push(el('p', 'note', `구간을 누르면 ${app}${app === '지도 앱' ? '이' : '가'} 열립니다. 구간마다 이동 수단을 바꿀 수 있고, 노선에도 반영됩니다.`));
    stops.slice(0, -1).forEach((from, i) => {
      const to = stops[i + 1];
      const provider = mapProvider(from, to);
      const box = el('div', 'part-leg');
      box.append(
        row(
          { provider, mode: from.mode, stops: [from, to] },
          `${i + 1} ${from.name} → ${i + 2} ${to.name}`,
          legLine(from, to)[1],
          `leg-${from.id}`,
        ),
        segmented(`${i + 1}번에서 ${i + 2}번까지 이동 수단`, MODES.map((mode) => [mode, MODE_LABEL[mode]]), from.mode, (picked) => {
          from.mode = picked;
          update();
        }),
      );
      children.push(box);
    });
  }
  rebuild($('routes'), [...children, ...finePrint(stops)]);
}

function mapLink({ provider, mode, stops }: Omit<MapPart, 'start'>, label: string, className: string): HTMLAnchorElement {
  const link = el('a', className, label);
  if (provider === 'google') {
    link.href = googleMapsUrl(mode, stops);
    link.target = '_blank';
    link.rel = 'noopener';
    return link;
  }
  if (!isPhone) {
    link.href = naverWebUrl(mode, stops);
    link.target = '_blank';
    link.rel = 'noopener';
    return link;
  }
  link.href = naverMapUrl(mode, stops, location.origin, isAndroid);
  if (isIOS) {
    link.addEventListener('click', () => {
      // iOS gives no signal when the app is missing, so offer the store if we are still visible.
      setTimeout(() => {
        if (!document.hidden) toast('열리지 않으면 네이버 지도 앱을 설치해 주세요.', {
          label: 'App Store 열기',
          href: 'https://apps.apple.com/kr/app/id311867728',
        });
      }, 1500);
    });
  }
  return link;
}

// ---- Travelling ----

/** The stop people are on the way to, if the open route is being travelled. */
function tripStop(): Stop | undefined {
  return trip?.routeId === currentRoute().id ? stops.find((s) => s.id === trip!.stopId) : undefined;
}

function setTrip(next: Trip | null) {
  trip = next;
  try {
    if (trip) localStorage.setItem(TRIP_KEY, JSON.stringify(trip));
    else localStorage.removeItem(TRIP_KEY);
  } catch {
    // The trip then lasts as long as the page.
  }
}

/** Only the first position after the start may move the trip on by itself. */
let justStarted = false;
/** Whether the trip turned tracking on, and so turns it off. */
let tripTracks = false;

function tripButton(): HTMLButtonElement {
  const going = tripStop();
  const goesOn = !!going && dayOf(going) === day;
  const button = actionButton(goesOn ? '여행 계속하기' : day || dayCount(stops) > 1 ? `${day + 1}일차 여행 시작` : '여행 시작', 'trip', () => {
    if (!goesOn) {
      setTrip({ routeId: currentRoute().id, stopId: dayStops()[0].id, at: Date.now() });
      justStarted = true;
    }
    openTrip();
    if (tracking === 'off') {
      tripTracks = true;
      geolocate.trigger();
    } else if (here) leaveFirstStop();
  });
  button.classList.add('wide', 'start-trip');
  button.prepend(icon('locate', 17));
  return button;
}

function openTrip() {
  day = dayOf(tripStop()!);
  showView('trip');
  expand(false);
  fitLeg();
}

/** Shows the way to the next stop: from the user once they are known, or else from the stop before. */
function fitLeg() {
  const going = tripStop();
  if (!going) return;
  const before = dayStops()[dayStops().indexOf(going) - 1];
  const from = here ?? before;
  fitStops(from ? [from, going] : [going]);
}

function goTo(stop: Stop) {
  setTrip({ routeId: currentRoute().id, stopId: stop.id, at: Date.now() });
  justStarted = false;
  update();
  $('sheet').scrollTop = 0;
}

/** Someone who starts at the first place is already on the way to the second. */
function leaveFirstStop() {
  if (!justStarted || !here) return;
  justStarted = false;
  const [first, second] = dayStops();
  if (tripStop() !== first || !second || metresBetween(first, here) > 200 + Math.min(here.accuracy, 100)) return;
  goTo(second);
  toast(`${first.name}에서 출발합니다.`, { label: '되돌리기', run: () => goTo(first) });
}

function endTrip(message: string) {
  const before = trip;
  setTrip(null);
  if (tripTracks) endTracking();
  tripTracks = false;
  showView('route');
  fitStops();
  toast(message, {
    label: '되돌리기',
    run: () => {
      if (!before || !book.routes.some((r) => r.id === before.routeId && r.stops.some((s) => s.id === before.stopId))) return;
      if (book.currentId !== before.routeId) {
        book.currentId = before.routeId;
        readRoute();
      }
      setTrip(before);
      openTrip();
      if (tracking === 'off') {
        tripTracks = true;
        geolocate.trigger();
      }
    },
  });
}

/** Writes what changes with every step. The buttons stay, as one rebuilt under a finger misses the tap. */
let showProgress = () => {};
setInterval(() => showProgress(), 30_000); // The arrival time moves while people stand still.

function renderTrip() {
  const going = tripStop();
  if (!going) {
    // The stop was removed.
    showProgress = () => {};
    $('list-title').textContent = '여행 중';
    return rebuild($('routes'), [el('p', 'note', '가던 장소가 노선에서 빠졌습니다. 여행을 종료하고 다시 시작해 주세요.')]);
  }
  const shown = dayStops();
  const i = shown.indexOf(going);
  const before = shown[i - 1];
  const next = shown[i + 1];
  const mode = before?.mode ?? going.mode;
  const start = currentRoute().starts?.[day];
  const planned = start === undefined ? null : arrivals(shown, start, legs)[i];
  $('list-title').textContent = `${shown.length}곳 중 ${i + 1}번째로 가는 중`;

  const name = el('button', 'trip-name', going.name);
  name.type = 'button';
  name.dataset.key = 'trip-name';
  name.setAttribute('aria-label', `${going.name}, 지도에서 보기`);
  name.addEventListener('click', fitLeg);
  const left = el('p', 'trip-left');
  const arrival = el('p', 'trip-arrival');
  const hint = el('p', 'note');
  const locateMe = actionButton('내 위치 켜기', 'trip-locate', () => {
    tripTracks = true;
    geolocate.trigger();
  });
  locateMe.classList.add('wide');
  const linkBox = el('div');
  const linkText = el('span');
  const link = mapLink({ provider: mapProvider(before ?? going, going), mode, stops: [before ?? going, going] }, '', 'action');
  link.dataset.key = 'trip-map';
  link.append(icon('navigation', 17), linkText);
  linkBox.append(link);
  const arrived = actionButton('도착했어요', 'trip-arrived', () => {
    if (!next) return endTrip(`${day + 1}일차 일정을 마쳤습니다.`);
    goTo(next);
    if (tracking !== 'following') fitLeg();
    toast(`${going.name}에 도착했습니다. 다음은 ${next.name}입니다.`, { label: '되돌리기', run: () => goTo(going) });
  });
  const buttons = el('div', 'trip-buttons');
  buttons.append(linkBox, arrived);

  const list = el('ol', 'trip-stops');
  shown.forEach((stop, at) => {
    const item = el('li', at < i ? 'past' : '');
    const button = el('button', 'trip-stop');
    button.type = 'button';
    button.dataset.key = `trip-${stop.id}`;
    if (stop === going) button.setAttribute('aria-current', 'step');
    const mark = el('span', isEnd(shown, at) ? 'number last' : 'number', at < i ? '' : String(at + 1));
    if (at < i) mark.append(icon('check', 16));
    button.append(mark, el('span', 'stop-text', stop.name));
    button.append(el('small', '', at < i ? '지남' : stop === going ? '가는 중' : ''));
    button.addEventListener('click', () => {
      if (stop === going) return fitLeg();
      goTo(stop);
      if (tracking !== 'following') fitLeg();
      toast(`다음 목적지: ${stop.name}`, { label: '되돌리기', run: () => goTo(going) });
    });
    item.append(button);
    list.append(item);
  });

  showProgress = () => {
    if (view !== 'trip' || tripStop() !== going) return;
    const state = before && legs.get(legKey(before.mode, before, going));
    const leg = state?.status === 'done' ? state.route : null;
    const now = here && leftTo(going, here, mode, leg);
    const near = !!here && isNear(going, here);
    left.className = `trip-left ${before ? mode : ''}`;
    let duration: number | null = null;
    hint.textContent = '';
    if (now) {
      duration = now.duration;
      left.replaceChildren(el('small', '', now.straight ? '직선거리' : '남은 거리'), el('b', '', formatDistance(now.distance)));
      if (near) left.append(el('span', '', '거의 다 왔습니다'));
      else if (duration !== null) left.append(el('span', '', `${MODE_LABEL[mode]} ${formatDuration(duration)}`));
      else if (!now.straight && leg) left.append(el('span', '', `대중교통 전체 ${formatDuration(leg.duration)}`));
      if (now.straight && leg?.path && !near) hint.textContent = '정한 경로에서 벗어나 있어 직선거리로 보여 줍니다.';
      if (here!.accuracy > 200) hint.textContent = `위치가 약 ${formatDistance(here!.accuracy)}까지 틀릴 수 있습니다.`;
    } else {
      duration = leg?.duration ?? null;
      left.replaceChildren(...(leg ? [el('b', '', formatDistance(leg.distance)), el('span', '', `${MODE_LABEL[mode]} ${formatDuration(leg.duration)}`)] : []));
      if (tracking !== 'off') hint.textContent = '내 위치를 찾는 중입니다.';
      else hint.textContent = '내 위치를 켜면 남은 거리가 나옵니다. 위치는 이 기기 안에서만 계산합니다.';
    }
    locateMe.hidden = tracking !== 'off';
    const clock = new Date();
    const times = [
      ...(duration === null || near ? [] : [`지금 가면 ${formatClock(clock.getHours() * 60 + clock.getMinutes() + Math.max(1, Math.round(duration / 60)))} 도착`]),
      ...(planned === null ? [] : [`일정은 ${formatClock(planned)}`]),
    ];
    arrival.textContent = times.join(' · ');
    arrival.hidden = !times.length;
    hint.hidden = !hint.textContent;
    const from = here ? { ...going, ...here, name: '내 위치' } : before;
    linkBox.hidden = !from;
    if (from) {
      const provider = mapProvider(from, going);
      const fresh = mapLink({ provider, mode, stops: [from, going] }, '', '');
      link.href = fresh.href;
      link.target = fresh.target;
      link.rel = fresh.rel;
      linkText.textContent = `${MAP_NAME[provider]}로 길안내`;
    }
    // Close by, arriving is the next thing to do.
    link.classList.toggle('primary', !near);
    arrived.classList.toggle('primary', near || !from);
  };
  showProgress();
  rebuild($('routes'), [
    el('p', 'trip-label', '다음 목적지'),
    name,
    left,
    arrival,
    hint,
    ...(going.memo ? [el('p', 'trip-memo', going.memo)] : []),
    buttons,
    locateMe,
    el('h2', 'section', dayCount(stops) > 1 ? `${day + 1}일차 일정` : '일정'),
    el('p', 'note', '장소를 누르면 그곳을 다음 목적지로 바꿉니다.'),
    list,
  ]);
}

// ---- Starting from where the user is ----

function findMe(): Promise<Place> {
  if (here) return Promise.resolve(here);
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('No geolocation'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      reject,
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 },
    );
  });
}

$('from-here').prepend(icon('locate', 18));
$('from-here').addEventListener('click', async () => {
  const button = $<HTMLButtonElement>('from-here');
  const label = button.querySelector('span')!;
  const route = currentRoute();
  const onDay = day;
  button.disabled = true;
  label.textContent = '내 위치를 찾는 중';
  try {
    const at = await findMe();
    if (!book.routes.includes(route)) return;
    const stop: Stop = { id: newId(), name: '내 위치', lat: at.lat, lng: at.lng, mode: stopsOn(route.stops, onDay)[0]?.mode ?? 'walk' };
    startDayAt(route, stop, onDay);
    update();
    if (route === currentRoute() && view === 'route') fitStops();
    const rough = at.accuracy > 200 ? ` 위치가 약 ${formatDistance(at.accuracy)}까지 틀릴 수 있습니다.` : '';
    toast(`내 위치를 첫 출발지로 넣었습니다.${rough}`, { label: '되돌리기', run: () => dropStop(route, stop) });
    const name = await reverseName(at).catch(() => null);
    if (!name) return;
    stop.name = name;
    save();
    render();
  } catch (e) {
    toast((e as Partial<GeolocationPositionError>)?.code === 1 ? LOCATION_DENIED : LOCATION_FAILED);
  } finally {
    button.disabled = false;
    label.textContent = '내 위치에서 출발';
  }
});

/** Whether the route, or a day of it, ends here. */
const isEnd = (stops: readonly Stop[], i: number) => i > 0 && isLeg(stops, i - 1) && !isLeg(stops, i);

function renderMarkers() {
  while (markers.length) markers.pop()!.remove();
  shownStops().forEach((stop, i) => {
    const isLast = (!preview || preview.joined) && isEnd(shownStops(), i);
    const pin = el('button', isLast ? 'pin last' : 'pin', String(i + 1));
    if (view === 'trip' && stop.id === trip?.stopId) pin.classList.add('going');
    pin.type = 'button';
    pin.addEventListener('click', (e) => {
      e.stopPropagation(); // Otherwise the map takes it as a tap on the ground.
      showStop(i);
    });
    markers.push(new Marker({ element: pin }).setLngLat([stop.lng, stop.lat]).addTo(map));
    pin.setAttribute('aria-label', `${i + 1}번 ${stop.name}`);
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

$('search-go').append(icon('search'));

let searchId = 0;
$<HTMLFormElement>('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('query');
  const query = input.value.trim();
  if (!query) return;
  const id = ++searchId;
  showResults([el('li', 'note', '검색 중')]);
  try {
    const { places, incomplete } = await searchEverywhere(query);
    if (id !== searchId) return;
    if (!places.length) {
      const hint = '결과가 없습니다. 지점 이름을 빼거나, 해외 장소는 영어나 현지어로 찾아보세요.';
      return showResults([
        el('li', 'note', incomplete ? `${hint} 위키백과가 응답하지 않아 일부 장소가 빠졌을 수 있습니다.` : hint),
      ]);
    }
    const last = dayStops().at(-1);
    showResults([
      ...(last ? [el('li', 'note from', `거리는 ${last.name}에서 잰 직선거리입니다.`)] : []),
      ...places.map((place) => {
        const item = el('li');
        const button = el('button');
        button.type = 'button';
        const mark = el('span', 'result-icon');
        mark.append(icon(iconOf(place.kind), 18));
        const label = el('span', 'result-text');
        label.append(el('b', '', place.name), el('small', '', [place.kind, place.detail].filter(Boolean).join(' · ')));
        button.append(mark, label);
        if (last) button.append(el('span', 'result-far', formatDistance(metresBetween(last, place))));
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
    ]);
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
        ? { title: route.name, route, joined: true, fromAi: true, details: () => [saveButton(route), ...notes, previewStops(route, extra)] }
        : { title: '추가할 만한 장소', route, joined: false, fromAi: true, details: () => [...notes, placeList(route, extra)] },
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
      const route = currentRoute();
      stop.mode = dayStops().at(-1)?.mode ?? 'walk';
      addToDay(route, stop, day);
      update();
      toast(`${route.name}${dayCount(stops) > 1 ? ` ${dayOf(stop) + 1}일차` : ''} 끝에 추가했습니다.`, { label: '되돌리기', run: () => dropStop(route, stop) });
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

// ---- Sending routes to another device ----

async function openShare(routes: Route[]) {
  try {
    const link = await makeLink(location.origin + location.pathname, routes);
    outgoing = {
      title: routes.length > 1 ? `노선 ${routes.length}개` : routes[0].name,
      link,
      memos: routes.some((r) => r.stops.some((s) => s.memo)),
    };
    showView('share');
  } catch {
    toast('이 브라우저에서는 보낼 수 없습니다. 브라우저를 업데이트해 주세요.');
  }
}

function qrCode(text: string): HTMLElement {
  const { data, size } = encode(text, { ecc: 'L', border: 4 });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '노선이 담긴 QR 코드');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ''))).join(''));
  svg.append(path);
  const box = el('div', 'qr');
  box.append(svg);
  return box;
}

async function copyLink(link: string) {
  try {
    await navigator.clipboard.writeText(link);
    toast('링크를 복사했습니다.');
  } catch {
    toast('복사하지 못했습니다. 링크를 길게 눌러 직접 복사해 주세요.');
  }
}

function linkField(link: string): HTMLElement {
  const field = el('div', 'field');
  const input = el('input');
  input.readOnly = true;
  input.value = link;
  input.setAttribute('aria-label', '노선 링크');
  input.addEventListener('focus', () => input.select());
  field.append(input, actionButton('복사', 'copy-link', () => copyLink(link)));
  return field;
}

function renderShare() {
  const { title, link, memos } = outgoing!;
  const parts: HTMLElement[] = [el('h2', 'section', title)];
  if (fitsQr(link)) {
    parts.push(el('p', 'note', '휴대폰으로 보내려면 카메라로 QR 코드를 비추세요.'), qrCode(link));
  } else {
    parts.push(el('p', 'note', '내용이 많아 QR 코드에 담을 수 없습니다. 링크로 보내거나 노선을 하나씩 보내세요.'));
  }
  parts.push(el('p', 'note', '컴퓨터로 보내려면 링크를 메일이나 메신저로 나에게 보내 그 기기에서 여세요.'), linkField(link));
  if (navigator.share) {
    const send = actionButton('다른 앱으로 보내기', 'share-link', () => {
      navigator.share({ title: `MAPP ${title}`, url: link }).catch((e) => {
        if (e?.name !== 'AbortError') toast('보내지 못했습니다. 링크를 복사해 주세요.');
      });
    });
    send.classList.add('primary', 'wide');
    parts.push(send);
  }
  parts.push(
    el('p', 'note', '노선은 링크 안에만 담기고 서버에 올라가지 않습니다. 링크를 받은 사람은 이 노선을 볼 수 있습니다.'),
    el('p', 'note', '보낸 뒤에 고친 내용은 자동으로 전해지지 않습니다. 다시 보내면 받는 기기의 노선을 새 내용으로 바꿀 수 있습니다.'),
  );
  if (memos) parts.splice(1, 0, el('p', 'note warning', '장소에 적은 메모도 함께 보냅니다. 예약 번호처럼 남에게 보이면 안 되는 내용은 지우고 보내세요.'));
  rebuild($('routes'), parts);
}

/** Kept between renders so that a half-pasted link survives a distance arriving. */
const pasteForm = el('form');
{
  const input = el('input');
  input.setAttribute('aria-label', '받은 링크');
  input.placeholder = '받은 링크 붙여넣기';
  input.autocomplete = 'off';
  input.dataset.key = 'paste-link';
  const button = el('button', 'action', '열기');
  button.type = 'submit';
  const field = el('div', 'field');
  field.append(input, button);
  pasteForm.append(el('h2', 'section', '다른 기기에서 받기'), field);
  pasteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (input.value.trim() && (await openLink(input.value))) input.value = '';
  });
}

function clearHash() {
  if (hasLink(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
}

async function openLink(text: string): Promise<boolean> {
  const routes = await readLink(text);
  if (!routes) {
    toast('노선 링크를 읽지 못했습니다. 링크가 잘리지 않았는지 확인해 주세요.');
    return false;
  }
  const arrivals = routes.map((r) => compareArrival(book, r));
  if (arrivals.every((a) => a === 'same')) {
    openRoute(routes[0].id);
    toast('이 기기에 이미 같은 노선이 있습니다.');
    return true;
  }
  const only = routes.length === 1 ? routes[0] : null;
  view = 'courses';
  showPreview({
    title: '받은 노선',
    route: only ?? { id: newId(), name: '', stops: [] },
    joined: !!only,
    received: true,
    details: () => receivedDetails(routes, text),
  });
  return true;
}

function receivedDetails(routes: Route[], text: string): HTMLElement[] {
  const arrivals = routes.map((r) => compareArrival(book, r));
  const changed = arrivals.filter((a) => a === 'changed').length;
  const parts: HTMLElement[] = [];
  const accept = (label: string, keepBoth: boolean) => {
    const button = actionButton(label, `receive-${keepBoth}`, () => acceptRoutes(routes, keepBoth));
    button.classList.add('wide');
    return button;
  };
  if (changed) {
    parts.push(el('p', 'note', routes.length > 1
      ? `이 기기에 있는 노선 ${changed}개와 내용이 다릅니다.`
      : '이 기기에 있는 같은 노선과 내용이 다릅니다.'));
    parts.push(accept('받은 내용으로 바꾸기', false), accept('둘 다 남기기', true));
  } else {
    parts.push(accept('내 노선으로 저장', false));
  }
  parts[changed ? 1 : 0].classList.add('primary');
  if (routes.length === 1) {
    parts.push(el('h2', 'section', routes[0].name), previewStops(routes[0]));
  } else {
    const label = { new: '새 노선', changed: '내용 다름', same: '이미 있음' };
    routes.forEach((route, i) => {
      const card = el('article', 'card');
      const title = el('h2', '', route.name);
      title.append(el('span', 'badge', label[arrivals[i]]));
      card.append(title, el('p', 'via', route.stops.map((s) => s.name).join(' → ')));
      parts.push(card);
    });
  }
  // Messenger windows and iOS home screen apps each keep their own storage.
  parts.push(
    el('p', 'note', '저장하면 지금 이 화면을 연 브라우저에만 남습니다. 메신저 안의 창이거나 홈 화면 앱을 쓰신다면, 링크를 복사해 평소 쓰는 곳의 "내 노선" 화면에 붙여넣으세요.'),
    actionButton('링크 복사', 'copy-received', () =>
      copyLink(location.origin + location.pathname + /#r=[\w-]+/.exec(text)![0]),
    ),
  );
  return parts;
}

function acceptRoutes(routes: Route[], keepBoth: boolean) {
  const before: Book = { routes: [...book.routes], currentId: book.currentId };
  book = receive(book, routes, keepBoth);
  const received = new Set(book.routes.filter((r) => !before.routes.includes(r)));
  openRoute(book.currentId);
  toast('받은 노선을 저장했습니다.', {
    label: '되돌리기',
    run: () => {
      // Keep any route made since.
      const added = book.routes.filter((r) => r.stops.length && !before.routes.includes(r) && !received.has(r));
      book = { routes: [...before.routes, ...added], currentId: before.currentId };
      openRoute(book.currentId);
    },
  });
}

$('send').append(icon('share'));
$('send').addEventListener('click', () => openShare([currentRoute()]));

// ---- Adding the app to a phone's home screen ----

const INSTALL_HIDDEN = 'mapp.install-hidden';
/** Chrome's own install dialog, held until the button is pressed. Other browsers have none. */
let installDialog: (Event & { prompt: () => Promise<{ outcome: string }> }) | null = null;
let installHidden =
  !(isAndroid || isIOS) ||
  matchMedia('(display-mode: standalone)').matches ||
  'standalone' in navigator && navigator.standalone === true ||
  readInstallHidden();

function readInstallHidden(): boolean {
  try {
    return localStorage.getItem(INSTALL_HIDDEN) === '1';
  } catch {
    return false;
  }
}

function hideInstall() {
  installHidden = true;
  try {
    localStorage.setItem(INSTALL_HIDDEN, '1');
  } catch {
    // It comes back on the next visit, which does no harm.
  }
  render();
}

function renderInstall() {
  $('install').hidden = installHidden || view !== 'route' || !!preview;
  $('install-add').hidden = !installDialog;
  $('install-how').textContent = installDialog
    ? '앱처럼 아이콘을 눌러 바로 엽니다.'
    : isIOS
      ? 'Safari에서 공유 버튼을 누르고 "홈 화면에 추가"를 고르세요. 다른 앱 안의 화면이라면 먼저 Safari로 여세요.'
      : '브라우저 메뉴(⋮)에서 "홈 화면에 추가"나 "앱 설치"를 고르세요.';
  // On iOS the home screen app cannot see what Safari stored.
  $('install-move').hidden = !isIOS || !book.routes.some((r) => r.stops.length);
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installDialog = e as typeof installDialog;
  renderInstall();
});
window.addEventListener('appinstalled', hideInstall);
$('install-add').addEventListener('click', async () => {
  const dialog = installDialog;
  installDialog = null; // Each dialog opens once.
  await dialog?.prompt();
  renderInstall();
});
$('install-close').addEventListener('click', hideInstall);

// ---- Sheet height, on phones ----

const handle = $('handle');
const HEIGHT_LABEL: Record<Height, string> = { low: '낮게', mid: '중간', full: '크게' };

function setHeight(next: Height) {
  if (height === next) return;
  height = next;
  for (const h of HEIGHTS) document.body.classList.toggle(`sheet-${h}`, h === next);
  handle.setAttribute('aria-label', `목록 높이: ${HEIGHT_LABEL[next]}`);
  if (next === 'low') $('sheet').scrollTop = 0;
  if (next !== 'full' && unfitted) fitStops();
}

const expand = (on: boolean) => setHeight(on ? 'full' : 'mid');

/** Raises or lowers the list by some steps. */
function stepHeight(by: number) {
  setHeight(HEIGHTS[Math.min(2, Math.max(0, HEIGHTS.indexOf(height) + by))]);
}

{
  const SWIPE = 20;
  const header = $('sheet').querySelector('header')!;
  let from: number | null = null;
  let swiped = false;
  header.addEventListener('pointerdown', (e) => {
    from = e.clientY;
    swiped = false;
  });
  // A quick swipe leaves the header before its first move.
  addEventListener('pointermove', (e) => {
    if (from === null || swiped || Math.abs(e.clientY - from) < SWIPE) return;
    swiped = true;
    // A mouse has put the cursor in the name by now, and would go on selecting it.
    if (header.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    getSelection()?.removeAllRanges();
  });
  addEventListener('pointerup', (e) => {
    if (from !== null && swiped) {
      const by = from - e.clientY;
      stepHeight(Math.sign(by) * (Math.abs(by) > innerHeight * 0.4 ? 2 : 1));
    }
    from = null;
  });
  addEventListener('pointercancel', () => (from = null));
  header.addEventListener('click', (e) => {
    // A mouse also sends a click at the end of a swipe.
    if (swiped) e.stopPropagation();
    swiped = false;
  }, true);
  handle.addEventListener('click', () => setHeight(height === 'mid' ? 'full' : 'mid'));
  handle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    stepHeight(e.key === 'ArrowUp' ? 1 : -1);
  });
}

$('edit').addEventListener('click', () => {
  editing = !editing;
  openLeg = null;
  if (editing) expand(true);
  render();
  $('sheet').scrollTop = 0;
});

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
  if (view === 'trip') return endTrip('여행을 종료했습니다.');
  const wasPreview = !!preview;
  if (preview && !preview.received) return leavePreview();
  if (view === 'courses' && !preview) suggestTab = 'courses';
  showView(view === 'courses' && !preview ? 'courses' : 'route');
  if (wasPreview) fitStops();
});

function leavePreview() {
  suggestTab = preview?.fromAi ? 'ai' : 'courses';
  showView('courses');
  fitStops();
}

for (const tab of TABS) {
  const button = $(`tab-${tab}`);
  button.prepend(icon(({ route: 'pin', courses: 'compass', compare: 'bookmark' } as const)[tab], 22));
  button.addEventListener('click', () => {
    const wasPreview = !!preview;
    if (tab === 'courses') suggestTab = 'courses';
    showView(tab);
    if (wasPreview) fitStops();
  });
}

// The first screen shows a few courses, and a button to the rest.
$('start-courses').append(...COURSES.slice(0, 6).map((course) => courseButton(course, true)));
$('start-all').prepend(`추천 코스 ${COURSES.length}개 모두 보기`);
$('start-all').append(icon('right', 18));
$('start-all').addEventListener('click', () => {
  suggestTab = 'courses';
  showView('courses');
});

/** Goes on with a trip the phone had dropped. Asking for the position unprompted would be rude, so it must be allowed already. */
async function resumeTrip() {
  const left = parseTrip(readStorage(TRIP_KEY), Date.now());
  const route = book.routes.find((r) => r.id === left?.routeId);
  if (!left || !route?.stops.some((s) => s.id === left.stopId)) return;
  trip = left;
  if (hasLink(location.hash)) return; // The link is what was asked for.
  book.currentId = route.id;
  readRoute();
  openTrip();
  const allowed = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
  if (allowed?.state !== 'granted' || tracking !== 'off' || view !== 'trip') return;
  tripTracks = true;
  geolocate.trigger();
}

renderAsk('');
update();
fitStops();
resumeTrip();
const openHash = () => {
  if (hasLink(location.hash)) openLink(location.hash);
};
window.addEventListener('hashchange', openHash);
if (hasLink(location.hash)) openHash();
else syncHistory(); // A reload starts on the route, whatever was open before.
