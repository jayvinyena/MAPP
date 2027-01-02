import { MEMO_MAX, isDate, isStart, isStay, tidy } from './plan';
import { isLeg, legKey, type LegState, type Mode, type RouteResult, type Stop } from './route';

export interface Route {
  id: string;
  name: string;
  stops: Stop[];
  /** The first day, as 2027-03-14. */
  date?: string;
  /** When each day starts, in minutes after midnight. Left out until the user asks for times. */
  starts?: number[];
}

/** Every saved route. There is always at least one, and `currentId` names one of them. */
export interface Book {
  routes: Route[];
  currentId: string;
}

export const STORAGE_KEY = 'mapp.v1';
const MODES: readonly Mode[] = ['walk', 'transit', 'car'];

let counter = 0;
/** crypto.randomUUID is missing on plain http, which is how a phone opens a dev server. */
export function newId(): string {
  return `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyRoute(routes: readonly Route[]): Route {
  const used = routes.map((r) => Number(/^노선 (\d+)$/.exec(r.name)?.[1] ?? 0));
  return { id: newId(), name: `노선 ${Math.max(0, ...used) + 1}`, stops: [] };
}

export function copyRoute(route: Route): Route {
  return {
    ...route,
    id: newId(),
    name: `${route.name} 복사`,
    stops: route.stops.map((s) => ({ ...s, id: newId() })),
    ...(route.starts && { starts: [...route.starts] }),
  };
}

/** Removes a route and keeps the book valid. */
export function removeRoute(book: Book, id: string): Book {
  const at = book.routes.findIndex((r) => r.id === id);
  const routes = book.routes.filter((r) => r.id !== id);
  if (!routes.length) routes.push(emptyRoute([]));
  const currentId = book.currentId === id ? routes[Math.min(Math.max(at, 0), routes.length - 1)].id : book.currentId;
  return { routes, currentId };
}

export function moveStop(stops: Stop[], from: number, to: number): void {
  if (to < 0 || to >= stops.length) return;
  stops.splice(to, 0, ...stops.splice(from, 1));
}

/** Keys of every leg in these routes. */
export function usedLegKeys(routes: readonly Route[]): Set<string> {
  const keys = new Set<string>();
  for (const { stops } of routes) {
    for (let i = 0; i < stops.length - 1; i++) {
      if (isLeg(stops, i)) keys.add(legKey(stops[i].mode, stops[i], stops[i + 1]));
    }
  }
  return keys;
}

/** Raise this when transit is worked out differently, so that saved routes are measured again. */
const TRANSIT_VERSION = 2;

/** Saves distances but not line shapes, which would fill the browser's small storage. */
export function serialize(book: Book, legs: ReadonlyMap<string, LegState>): string {
  const measured: Record<string, [distance: number, duration: number, lines?: string[]]> = {};
  for (const key of usedLegKeys(book.routes)) {
    const leg = legs.get(key);
    if (leg?.status !== 'done') continue;
    const { distance, duration, lines } = leg.route;
    measured[key] = lines ? [distance, duration, lines] : [distance, duration];
  }
  return JSON.stringify({ ...book, legs: measured, transitVersion: TRANSIT_VERSION });
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseStop(raw: any): Stop | null {
  if (!isNumber(raw?.lat) || !isNumber(raw?.lng) || typeof raw.name !== 'string') return null;
  return {
    id: typeof raw.id === 'string' ? raw.id : newId(),
    name: raw.name,
    lat: raw.lat,
    lng: raw.lng,
    mode: MODES.includes(raw.mode) ? raw.mode : 'walk',
    ...(Number.isInteger(raw.day) && raw.day > 0 && { day: raw.day }),
    ...(isStay(raw.stay) && { stay: raw.stay }),
    ...(typeof raw.memo === 'string' && raw.memo && { memo: raw.memo.slice(0, MEMO_MAX) }),
  };
}

function parseRoute(raw: any): Route {
  const route: Route = { id: raw.id, name: raw.name, stops: raw.stops.map(parseStop).filter(Boolean) };
  if (isDate(raw.date)) route.date = raw.date;
  if (Array.isArray(raw.starts) && raw.starts.length && raw.starts.every(isStart)) route.starts = raw.starts;
  tidy(route);
  return route;
}

export function parse(text: string | null): { book: Book; legs: Map<string, LegState> } {
  const legs = new Map<string, LegState>();
  let raw: any = null;
  try {
    raw = JSON.parse(text ?? 'null');
  } catch {
    // Unreadable data is treated as none.
  }
  const routes: Route[] = (Array.isArray(raw?.routes) ? raw.routes : [])
    .filter((r: any) => typeof r?.id === 'string' && typeof r.name === 'string' && Array.isArray(r.stops))
    .map(parseRoute);
  if (!routes.length) routes.push(emptyRoute([]));
  for (const [key, value] of Object.entries(raw?.legs ?? {})) {
    if (key.startsWith('transit:') && raw.transitVersion !== TRANSIT_VERSION) continue;
    if (Array.isArray(value) && isNumber(value[0]) && isNumber(value[1])) {
      const route: RouteResult = { distance: value[0], duration: value[1], path: null };
      if (Array.isArray(value[2])) route.lines = value[2].filter((v) => typeof v === 'string');
      legs.set(key, { status: 'done', route });
    }
  }
  const currentId = routes.some((r) => r.id === raw?.currentId) ? raw.currentId : routes[0].id;
  return { book: { routes, currentId }, legs };
}
