export type Mode = 'walk' | 'transit' | 'car';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Stop extends LatLng {
  id: string;
  name: string;
  /** How to travel from this stop to the next one. */
  mode: Mode;
  /** Which day of the trip, from 0. Left out on the first day. Stops are kept in day order. */
  day?: number;
  /** Minutes spent here, once chosen. */
  stay?: number;
  memo?: string;
}

export const dayOf = (stop: Stop) => stop.day ?? 0;

/** Whether the route goes from stop `i` to the next. Each day starts afresh. */
export const isLeg = (stops: readonly Stop[], i: number) => i + 1 < stops.length && dayOf(stops[i]) === dayOf(stops[i + 1]);

export interface RouteResult {
  /** metres */
  distance: number;
  /** seconds */
  duration: number;
  /** Null when only the numbers were restored from storage. */
  path: [number, number][] | null;
  /** The path cut where it changes between the real way and straight lines from stop to stop. Left out when all of it is real. */
  parts?: { path: [number, number][]; rough: boolean }[];
  /** Trains and buses taken, in order. Only on transit legs, and empty when walking is the way to go. */
  lines?: string[];
}

export type LegState =
  | { status: 'loading' }
  /** `noRoute` when the server found no way, and not when it could not be reached. */
  | { status: 'error'; noRoute: boolean }
  | { status: 'done'; route: RouteResult };

export const MODE_LABEL: Record<Mode, string> = { walk: '도보', transit: '대중교통', car: '차량' };

export function metresBetween(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(h));
}

/** Approximate bounds of South Korea, cutting out Tsushima and Kyushu. */
export function isInKorea({ lat, lng }: LatLng): boolean {
  if (lat < 33 || lat > 38.65 || lng < 124.5 || lng > 132) return false;
  return !(lng > 129.1 && lat < 34.9);
}

export function legKey(mode: Mode, from: LatLng, to: LatLng): string {
  const p = ({ lat, lng }: LatLng) => `${lng.toFixed(6)},${lat.toFixed(6)}`;
  return `${mode}:${p(from)};${p(to)}`;
}

export interface Totals {
  distance: number;
  duration: number;
  byMode: Record<Mode, { distance: number; duration: number }>;
  /** Legs counted in the totals. */
  counted: number;
  /** Legs still loading or failed. */
  missing: number;
  /** The missing legs that have no route, and those whose server could not be reached. */
  noRoute: number;
  failed: number;
}

export function totals(stops: Stop[], legs: ReadonlyMap<string, LegState>): Totals {
  const sum: Totals = {
    distance: 0,
    duration: 0,
    byMode: {
      walk: { distance: 0, duration: 0 },
      transit: { distance: 0, duration: 0 },
      car: { distance: 0, duration: 0 },
    },
    counted: 0,
    missing: 0,
    noRoute: 0,
    failed: 0,
  };
  for (let i = 0; i < stops.length - 1; i++) {
    if (!isLeg(stops, i)) continue;
    const { mode } = stops[i];
    const leg = legs.get(legKey(mode, stops[i], stops[i + 1]));
    if (leg?.status === 'done') {
      sum.distance += leg.route.distance;
      sum.duration += leg.route.duration;
      sum.byMode[mode].distance += leg.route.distance;
      sum.byMode[mode].duration += leg.route.duration;
      sum.counted++;
    } else {
      sum.missing++;
      if (leg?.status === 'error') sum[leg.noRoute ? 'noRoute' : 'failed']++;
    }
  }
  return sum;
}

/** The gap to another route, or null while either total is incomplete. */
export function difference(a: Totals, base: Totals): { distance: number; duration: number } | null {
  if (!a.counted || !base.counted || a.missing || base.missing) return null;
  // Subtract the rounded figures, so the gap matches the two totals on screen.
  const metres = (m: number) => (m < 995 ? Math.round(m / 10) * 10 : Math.round(m / 100) * 100);
  const wholeMinutes = (s: number) => Math.round(s / 60) * 60;
  return {
    distance: metres(a.distance) - metres(base.distance),
    duration: wholeMinutes(a.duration) - wholeMinutes(base.duration),
  };
}

export function formatDistance(metres: number): string {
  if (metres < 995) return `${Math.round(metres / 10) * 10}m`;
  const km = metres / 1000;
  return km < 99.95 ? `${km.toFixed(1)}km` : `${Math.round(km).toLocaleString('ko-KR')}km`;
}

export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}분`;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}

/** Naver covers Korea only, so any leg touching another country goes to Google. */
export function mapProvider(from: LatLng, to: LatLng): 'naver' | 'google' {
  return isInKorea(from) && isInKorea(to) ? 'naver' : 'google';
}

export interface MapPart {
  provider: 'naver' | 'google';
  mode: Mode;
  /** Index of the first stop in the whole route. */
  start: number;
  stops: Stop[];
}

/** Naver takes five waypoints. Google takes nine, but only three in a phone's browser. */
const maxStops = (provider: MapPart['provider'], phone: boolean) => (provider === 'naver' ? 7 : phone ? 5 : 11);

/**
 * Cuts a route into the fewest links that open it in order. A link holds one way of travelling, and
 * neither app documents waypoints for public transport, so those legs stay on their own.
 */
export function mapParts(stops: Stop[], phone: boolean): MapPart[] {
  const parts: MapPart[] = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const { mode } = stops[i];
    const provider = mapProvider(stops[i], stops[i + 1]);
    const last = parts.at(-1);
    if (
      last &&
      mode !== 'transit' &&
      last.mode === mode &&
      last.provider === provider &&
      last.stops.length < maxStops(provider, phone)
    ) {
      last.stops.push(stops[i + 1]);
    } else {
      parts.push({ provider, mode, start: i, stops: [stops[i], stops[i + 1]] });
    }
  }
  return parts;
}

/** The same places, all travelled one way, so that a mixed route can be seen whole. */
export function wholeIn(mode: Mode, stops: Stop[], phone: boolean): MapPart[] {
  return mapParts(stops.map((stop) => ({ ...stop, mode })), phone);
}

const GOOGLE_MODE: Record<Mode, string> = { walk: 'walking', transit: 'transit', car: 'driving' };

/** Directions through the places in order. */
export function googleMapsUrl(mode: Mode, places: LatLng[]): string {
  const at = ({ lat, lng }: LatLng) => `${lat},${lng}`;
  const between = places.slice(1, -1);
  const q = new URLSearchParams({
    api: '1',
    origin: at(places[0]),
    destination: at(places.at(-1)!),
    ...(between.length && { waypoints: between.map(at).join('|') }),
    travelmode: GOOGLE_MODE[mode],
  });
  return `https://www.google.com/maps/dir/?${q}`;
}

type Named = LatLng & { name: string };

const NAVER_MODE: Record<Mode, string> = { walk: 'walk', transit: 'public', car: 'car' };

/** Naver Map's app link through the places in order. Android needs the intent form, which falls back to the Play Store. */
export function naverMapUrl(mode: Mode, places: Named[], appName: string, android: boolean): string {
  const from = places[0];
  const to = places.at(-1)!;
  const between: Record<string, string | number>[] = places.slice(1, -1).map(({ lat, lng, name }, i) => ({
    [`v${i + 1}lat`]: lat,
    [`v${i + 1}lng`]: lng,
    [`v${i + 1}name`]: name,
  }));
  const path = `route/${NAVER_MODE[mode]}`;
  const query = Object.entries<string | number>({
    slat: from.lat,
    slng: from.lng,
    sname: from.name,
    ...Object.assign({}, ...between),
    dlat: to.lat,
    dlng: to.lng,
    dname: to.name,
    appname: appName,
  })
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return android
    ? `intent://${path}?${query}#Intent;scheme=nmap;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;package=com.nhn.android.nmap;end`
    : `nmap://${path}?${query}`;
}

const NAVER_WEB_MODE: Record<Mode, string> = { walk: 'walk', transit: 'transit', car: 'car' };

/**
 * Naver Map's website, for computers. Naver does not document this address, so it may change without notice.
 * It reads start/end/waypoints/mode, with places in Web Mercator metres and waypoints joined by colons.
 */
export function naverWebUrl(mode: Mode, places: Named[]): string {
  const half = 20037508.342789244;
  const point = ({ lat, lng, name }: Named) => {
    const x = (lng * half) / 180;
    const y = (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / Math.PI) * half;
    // These marks separate the address's own parts.
    return `${x.toFixed(2)},${y.toFixed(2)},${encodeURIComponent(name.replace(/[/:,]/g, ' '))},,`;
  };
  const between = places.slice(1, -1).map(point).join(':') || '-';
  return `https://map.naver.com/p/directions/${point(places[0])}/${point(places.at(-1)!)}/${between}/${NAVER_WEB_MODE[mode]}`;
}
