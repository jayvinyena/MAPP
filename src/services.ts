import type { LatLng, RoutedMode, RouteResult } from './route';

/** Runs jobs one at a time, starting at most one per interval. */
export function createQueue(intervalMs: number) {
  let tail: Promise<unknown> = Promise.resolve();
  let last = -Infinity;
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(async () => {
      const wait = last + intervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      return job();
    });
    tail = run.catch(() => undefined);
    return run;
  };
}

// Both public servers ask for at most one request per second.
const routing = createQueue(1100);
const geocoding = createQueue(1100);

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const PROFILE: Record<RoutedMode, string> = { walk: 'routed-foot', car: 'routed-car' };

/** `wanted` is checked when the job's turn comes, so dropped legs cost no request. */
export function fetchRoute(
  mode: RoutedMode,
  from: LatLng,
  to: LatLng,
  wanted: () => boolean,
): Promise<RouteResult | null> {
  return routing(async () => {
    if (!wanted()) return null;
    const data = await getJson(
      `https://routing.openstreetmap.de/${PROFILE[mode]}/route/v1/driving/` +
        `${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`,
    );
    const route = data.routes?.[0];
    if (data.code !== 'Ok' || !route) throw new Error(data.code ?? 'NoRoute');
    return { distance: route.distance, duration: route.duration, path: route.geometry.coordinates };
  });
}

export interface Place extends LatLng {
  name: string;
  detail: string;
}

const NOMINATIM = 'https://nominatim.openstreetmap.org';

export function searchPlaces(query: string): Promise<Place[]> {
  return geocoding(async () => {
    const q = new URLSearchParams({ q: query, format: 'jsonv2', limit: '6', 'accept-language': 'ko' });
    const rows: any[] = await getJson(`${NOMINATIM}/search?${q}`);
    return rows.map((r) => ({
      name: r.name || r.display_name.split(',')[0],
      detail: r.display_name,
      lat: Number(r.lat),
      lng: Number(r.lon),
    }));
  });
}

export function reverseName({ lat, lng }: LatLng): Promise<string | null> {
  return geocoding(async () => {
    const q = new URLSearchParams({
      lat: String(lat),
      lon: String(lng),
      format: 'jsonv2',
      zoom: '18',
      'accept-language': 'ko',
    });
    const r = await getJson(`${NOMINATIM}/reverse?${q}`);
    return r.name || r.display_name?.split(',').slice(0, 2).join(',').trim() || null;
  });
}
