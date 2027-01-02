import type { LatLng, Mode, RouteResult } from './route';
import { dropRepeats, kindOf, mergePlaces, readArticles, shortAddress, type Place } from './search';
import { departureTime, readTrip } from './transit';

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

// The routing and geocoding servers ask for at most one request per second.
const routing = createQueue(1100);
const geocoding = createQueue(1100);
// Transitous sets no rate, but asks to be told about more than some 720 requests a day.
const timetables = createQueue(1100);

/** The server answered, and there is no way to travel between the two places. */
export class NoRouteError extends Error {}

class HttpError extends Error {
  constructor(
    readonly status: number,
    /** How long the server asks clients to wait. Null when it does not say. */
    readonly retryAfterMs: number | null,
  ) {
    super(`HTTP ${status}`);
  }
}

async function getJson(url: string, timeoutMs = 20_000): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const seconds = Number.parseInt(res.headers.get('retry-after') ?? '', 10);
    throw new HttpError(res.status, Number.isNaN(seconds) ? null : seconds * 1000);
  }
  return res.json();
}

const PROFILE: Record<Exclude<Mode, 'transit'>, string> = { walk: 'routed-foot', car: 'routed-car' };

/** `wanted` is checked when the job's turn comes, so dropped legs cost no request. */
export function fetchRoute(
  mode: Mode,
  from: LatLng,
  to: LatLng,
  wanted: () => boolean,
): Promise<RouteResult | null> {
  if (mode === 'transit') return fetchTrip(from, to, wanted);
  return routing(async () => {
    if (!wanted()) return null;
    const data = await getJson(
      `https://routing.openstreetmap.de/${PROFILE[mode]}/route/v1/driving/` +
        `${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`,
    ).catch((e) => {
      // OSRM answers 400 when the places are not connected.
      throw e instanceof HttpError && e.status === 400 ? new NoRouteError() : e;
    });
    const route = data.routes?.[0];
    if (data.code !== 'Ok' || !route) throw new NoRouteError();
    return { distance: route.distance, duration: route.duration, path: route.geometry.coordinates };
  });
}

/** Timetables from Transitous, for open-source, non-commercial apps only: https://transitous.org/api/ */
function fetchTrip(from: LatLng, to: LatLng, wanted: () => boolean): Promise<RouteResult | null> {
  return timetables(async () => {
    if (!wanted()) return null;
    const q = new URLSearchParams({
      fromPlace: `${from.lat},${from.lng}`,
      toPlace: `${to.lat},${to.lng}`,
      time: departureTime(from),
      // The first ten to leave, as trips with long walks would crowd quicker ones out of the usual five.
      numItineraries: '10',
      maxItineraries: '10',
      // In seconds. The server walks 15 minutes to a stop by default. When no stop is that near, as at
      // the Sapporo beer museum, it goes round by far-off cities instead.
      maxPreTransitTime: '1800',
      maxPostTransitTime: '1800',
      // Long walks are asked for too, to drop rides that are slower than walking.
      maxDirectTime: '5400',
      detailedTransfers: 'false',
      language: 'ko',
    });
    const trip = readTrip(await getJson(`https://api.transitous.org/api/v6/plan?${q}`));
    if (!trip) throw new NoRouteError();
    return trip;
  });
}

const NOMINATIM = 'https://nominatim.openstreetmap.org';

const ATTEMPTS = 3;

/**
 * Nominatim's front server turns some requests away at random and asks for an immediate retry.
 * That reply has no CORS header, so the browser reports it as a TypeError, like a dropped connection.
 * Other failures (time-outs, rate limits) are not retried. Each attempt waits its turn in the queue.
 */
async function askNominatim(path: string): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await geocoding(() => getJson(NOMINATIM + path));
    } catch (e) {
      if (!(e instanceof TypeError) || attempt === ATTEMPTS) throw e;
    }
  }
}

/** Keeps answers until the page closes, as both services ask clients not to repeat queries. */
function remember<T>(ask: (query: string) => Promise<T>) {
  const answers = new Map<string, T>();
  return async (query: string): Promise<T> => {
    const known = answers.get(query);
    if (known) return known;
    const answer = await ask(query);
    answers.set(query, answer);
    return answer;
  };
}

/** Searches the map data only. */
export const searchPlaces = remember(async (query): Promise<Place[]> => {
  const q = new URLSearchParams({ q: query, format: 'jsonv2', limit: '10', extratags: '1', addressdetails: '1', 'accept-language': 'ko' });
  const rows: any[] = await askNominatim(`/search?${q}`);
  const places = rows.map((r): Place => ({
    // Some places hold several spellings, as in "오사카성;오사카 성".
    name: (r.name || r.display_name.split(',')[0]).split(';')[0],
    detail: shortAddress(r),
    lat: Number(r.lat),
    lng: Number(r.lon),
    kind: kindOf(r),
  }));
  return dropRepeats(places);
});

const LONGEST_WAIT_MS = 3000;

/** Korean Wikipedia knows places abroad by Korean names that the map data lacks. */
const searchArticles = remember(async (query) => {
  const q = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    origin: '*',
    generator: 'search',
    gsrsearch: query,
    gsrlimit: '8',
    prop: 'coordinates|description',
    colimit: 'max',
  });
  const ask = async () => readArticles(await getJson(`https://ko.wikipedia.org/w/api.php?${q}`, 6000));
  return ask().catch(async (e) => {
    // People sharing one address share one limit, so a short wait is often enough.
    if (!(e instanceof HttpError) || e.retryAfterMs === null || e.retryAfterMs > LONGEST_WAIT_MS) throw e;
    await new Promise((r) => setTimeout(r, e.retryAfterMs!));
    return ask();
  });
});

/**
 * Searches the map data and Wikipedia together. Fails when nothing was found and the map search did not answer.
 * `incomplete` tells that Wikipedia did not answer, so a place it knows may be missing.
 */
export async function searchEverywhere(query: string): Promise<{ places: Place[]; incomplete: boolean }> {
  const [mapped, articles] = await Promise.allSettled([searchPlaces(query), searchArticles(query)]);
  const places = mergePlaces(
    query,
    mapped.status === 'fulfilled' ? mapped.value : [],
    articles.status === 'fulfilled' ? articles.value : [],
  );
  if (!places.length && mapped.status === 'rejected') throw mapped.reason;
  return { places, incomplete: articles.status === 'rejected' };
}

export async function reverseName({ lat, lng }: LatLng): Promise<string | null> {
  const q = new URLSearchParams({
    lat: String(lat),
    lon: String(lng),
    format: 'jsonv2',
    zoom: '18',
    'accept-language': 'ko',
  });
  const r = await askNominatim(`/reverse?${q}`);
  return r.name || r.display_name?.split(',').slice(0, 2).join(',').trim() || null;
}
