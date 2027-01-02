import { MEMO_MAX, isDate, isStart, isStay, tidy } from './plan';
import { dayOf, type Mode, type Stop } from './route';
import { newId, type Book, type Route } from './store';

/**
 * Routes travel inside the link, after the `#`. Browsers never send that part to a server,
 * so nothing is uploaded and only someone holding the link can read them.
 */
const PREFIX = '#r=';
/** 2 added days, times and memos. Routes without them still go as 1, which every copy of the app can read. */
const VERSION = 2;
/** Order is part of the link format. Only ever add to the end. */
const MODES: readonly Mode[] = ['walk', 'transit', 'car'];
/** Longer links make a QR code too fine to scan from a screen. */
const QR_MAX = 1200;

type PackedStop = [name: string, lat: number, lng: number, mode: number, day?: number, stay?: number, memo?: string];
/** -1 and 0 stand for what was not chosen. */
type PackedRoute = [id: unknown, name: string, stops: PackedStop[], date?: string | 0, starts?: number[] | 0];

// Six decimals is what legKey uses, so both devices agree on which legs are measured.
const round = (n: number) => Number(n.toFixed(6));

function packStop(s: Stop): PackedStop {
  const place: [string, number, number, number] = [s.name, round(s.lat), round(s.lng), MODES.indexOf(s.mode)];
  return s.day || s.stay !== undefined || s.memo ? [...place, dayOf(s), s.stay ?? -1, s.memo ?? ''] : place;
}

function packRoute(r: Route): PackedRoute {
  const route: [string, string, PackedStop[]] = [r.id, r.name, r.stops.map(packStop)];
  return r.date || r.starts ? [...route, r.date ?? 0, r.starts ?? 0] : route;
}

const isPlanned = ([, , stops, ...plan]: PackedRoute) => plan.length > 0 || stops.some((s) => s.length > 4);

async function pipe(bytes: Uint8Array<ArrayBuffer>, through: GenericTransformStream): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(through)).arrayBuffer());
}

export async function makeLink(base: string, routes: readonly Route[]): Promise<string> {
  const packedRoutes = routes.map(packRoute);
  const data = [packedRoutes.some(isPlanned) ? VERSION : 1, packedRoutes];
  const packed = await pipe(new TextEncoder().encode(JSON.stringify(data)), new CompressionStream('deflate-raw'));
  let binary = '';
  for (const byte of packed) binary += String.fromCharCode(byte);
  return base + PREFIX + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const fitsQr = (link: string) => link.length <= QR_MAX;

function unpackStop(raw: unknown): Stop {
  const [name, lat, lng, mode, day = 0, stay = -1, memo = ''] = raw as PackedStop;
  // The comparisons are also false for NaN and missing values.
  if (typeof name !== 'string' || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180) || !MODES[mode]) {
    throw new Error('bad stop');
  }
  const stop: Stop = { id: newId(), name, lat: Number(lat), lng: Number(lng), mode: MODES[mode] };
  if (Number.isInteger(day) && day > 0) stop.day = day;
  if (isStay(stay)) stop.stay = stay;
  if (typeof memo === 'string' && memo) stop.memo = memo.slice(0, MEMO_MAX);
  return stop;
}

/** True when the text holds a shared route, readable or not. */
export const hasLink = (text: string) => text.includes(PREFIX);

/** Reads the routes from a link, or from a message containing one. Null when it is damaged. */
export async function readLink(text: string): Promise<Route[] | null> {
  const code = /#r=([\w-]+)/.exec(text)?.[1];
  if (!code) return null;
  try {
    const binary = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
    const packed = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const json = new TextDecoder().decode(await pipe(packed, new DecompressionStream('deflate-raw')));
    const [version, routes] = JSON.parse(json);
    if (!(version >= 1 && version <= VERSION) || !routes.length) return null;
    return routes.map(([id, name, stops, date, starts]: PackedRoute): Route => {
      if (typeof name !== 'string') throw new Error('bad route');
      const route: Route = {
        id: typeof id === 'string' && /^[\w-]{1,60}$/.test(id) ? id : newId(),
        name,
        stops: stops.map(unpackStop),
      };
      if (isDate(date)) route.date = date;
      if (Array.isArray(starts) && starts.length && starts.every(isStart)) route.starts = starts;
      tidy(route);
      return route;
    });
  } catch {
    return null;
  }
}

export type Arrival = 'new' | 'changed' | 'same';

/** How a received route compares with what this device already has. */
export function compareArrival(book: Book, route: Route): Arrival {
  const mine = book.routes.find((r) => r.id === route.id);
  if (!mine) return 'new';
  const content = (r: Route) => JSON.stringify(packRoute(r).slice(1));
  return content(mine) === content(route) ? 'same' : 'changed';
}

/**
 * Adds received routes and opens the first one. A route that differs from this device's version
 * replaces it, or is added beside it with `keepBoth`. The given book is left as it was.
 */
export function receive(book: Book, incoming: readonly Route[], keepBoth: boolean): Book {
  // Empty routes are only placeholders.
  const routes = book.routes.filter((r) => r.stops.length || incoming.some((i) => i.id === r.id));
  let currentId = '';
  for (const route of incoming) {
    const arrival = compareArrival(book, route);
    let id = route.id;
    if (arrival === 'new') {
      routes.push(route);
    } else if (arrival === 'changed') {
      const at = routes.findIndex((r) => r.id === route.id);
      if (keepBoth) {
        id = newId();
        routes.splice(at + 1, 0, { ...route, id, name: `${route.name} (받음)` });
      } else {
        routes[at] = route;
      }
    }
    currentId ||= id;
  }
  return { routes, currentId };
}
