import type { Mode, Stop } from './route';
import { newId, type Book, type Route } from './store';

/**
 * Routes travel inside the link, after the `#`. Browsers never send that part to a server,
 * so nothing is uploaded and only someone holding the link can read them.
 */
const PREFIX = '#r=';
const VERSION = 1;
/** Order is part of the link format. Only ever add to the end. */
const MODES: readonly Mode[] = ['walk', 'transit', 'car'];
/** Longer links make a QR code too fine to scan from a screen. */
const QR_MAX = 1200;

type PackedStop = [name: string, lat: number, lng: number, mode: number];

// Six decimals is what legKey uses, so both devices agree on which legs are measured.
const round = (n: number) => Number(n.toFixed(6));

const packStop = (s: Stop): PackedStop => [s.name, round(s.lat), round(s.lng), MODES.indexOf(s.mode)];

async function pipe(bytes: Uint8Array<ArrayBuffer>, through: GenericTransformStream): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(through)).arrayBuffer());
}

export async function makeLink(base: string, routes: readonly Route[]): Promise<string> {
  const data = [VERSION, routes.map((r) => [r.id, r.name, r.stops.map(packStop)])];
  const packed = await pipe(new TextEncoder().encode(JSON.stringify(data)), new CompressionStream('deflate-raw'));
  let binary = '';
  for (const byte of packed) binary += String.fromCharCode(byte);
  return base + PREFIX + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const fitsQr = (link: string) => link.length <= QR_MAX;

function unpackStop(raw: unknown): Stop {
  const [name, lat, lng, mode] = raw as PackedStop;
  // The comparisons are also false for NaN and missing values.
  if (typeof name !== 'string' || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180) || !MODES[mode]) {
    throw new Error('bad stop');
  }
  return { id: newId(), name, lat: Number(lat), lng: Number(lng), mode: MODES[mode] };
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
    if (version !== VERSION || !routes.length) return null;
    return routes.map(([id, name, stops]: [unknown, unknown, unknown[]]): Route => {
      if (typeof name !== 'string') throw new Error('bad route');
      return {
        id: typeof id === 'string' && /^[\w-]{1,60}$/.test(id) ? id : newId(),
        name,
        stops: stops.map(unpackStop),
      };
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
  const content = (r: Route) => JSON.stringify([r.name, r.stops.map(packStop)]);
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
