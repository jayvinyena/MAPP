import { metresBetween, type LatLng, type Mode, type RouteResult } from './route';

/** A day being travelled: the route and the stop people are on the way to. */
export interface Trip {
  routeId: string;
  stopId: string;
  /** When it last moved on, in milliseconds. */
  at: number;
}

export const TRIP_KEY = 'mapp.trip';
/** A trip left open this long is over, so the app starts on the route again. */
const TRIP_LASTS = 12 * 3600_000;

export function parseTrip(text: string | null, now: number): Trip | null {
  try {
    const raw = JSON.parse(text ?? 'null');
    if (typeof raw?.routeId !== 'string' || typeof raw.stopId !== 'string' || typeof raw.at !== 'number') return null;
    return now - raw.at < TRIP_LASTS ? { routeId: raw.routeId, stopId: raw.stopId, at: raw.at } : null;
  } catch {
    return null;
  }
}

export interface Place extends LatLng {
  /** How far off the position may be, in metres. */
  accuracy: number;
}

/** How far from the line still counts as on the way. Bus lines are often drawn straight from stop to stop. */
const OFF_ROUTE: Record<Mode, number> = { walk: 80, car: 120, transit: 400 };

/** The part of the line still ahead, from 0 to 1, or null when the place is not on the way. */
export function shareLeft(at: Place, path: readonly [number, number][], mode: Mode): number | null {
  // Flat metres around the place are exact enough for the piece of line next to it.
  const y = 111_195;
  const x = y * Math.cos((at.lat * Math.PI) / 180);
  let passed = 0;
  let nearest = Infinity;
  let passedAtNearest = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = [(path[i - 1][0] - at.lng) * x, (path[i - 1][1] - at.lat) * y];
    const [dx, dy] = [(path[i][0] - at.lng) * x - ax, (path[i][1] - at.lat) * y - ay];
    const length = Math.hypot(dx, dy);
    const along = length ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / length ** 2)) : 0;
    const off = Math.hypot(ax + along * dx, ay + along * dy);
    if (off < nearest) {
      nearest = off;
      passedAtNearest = passed + along * length;
    }
    passed += length;
  }
  if (!passed || nearest > OFF_ROUTE[mode] + Math.min(at.accuracy, 100)) return null;
  return 1 - passedAtNearest / passed;
}

export interface Left {
  /** metres */
  distance: number;
  /** seconds. Null where the distance says too little about the time. */
  duration: number | null;
  /** True when the distance is as the crow flies. */
  straight: boolean;
}

/** What is left to the next stop, along the leg when the place is on it. */
export function leftTo(stop: LatLng, at: Place, mode: Mode, leg: RouteResult | null): Left {
  const share = leg?.path ? shareLeft(at, leg.path, mode) : null;
  if (!leg || share === null) return { distance: metresBetween(at, stop), duration: null, straight: true };
  // Waiting and walking take most of a ride's time, so its distance does not tell how long is left.
  return { distance: leg.distance * share, duration: mode === 'transit' ? null : leg.duration * share, straight: false };
}

export const isNear = (stop: LatLng, at: Place) => metresBetween(at, stop) <= 60 + Math.min(at.accuracy, 60);

/**
 * Where a phone points, in degrees clockwise from north, from its turns in degrees. Lying flat that is
 * its top edge, and held upright its back, which is the way the person looks.
 */
export function compassHeading(alpha: number, beta: number, gamma: number): number {
  const rad = Math.PI / 180;
  const [sa, ca] = [Math.sin(alpha * rad), Math.cos(alpha * rad)];
  const [sb, cb] = [Math.sin(beta * rad), Math.cos(beta * rad)];
  const [sg, cg] = [Math.sin(gamma * rad), Math.cos(gamma * rad)];
  // The back only counts once the phone is raised. Flat, a small roll would swing it around.
  const raised = sb ** 2;
  const east = -cb * sa - raised * (ca * sg + cg * sa * sb);
  const north = cb * ca - raised * (sa * sg - ca * cg * sb);
  return (Math.atan2(east, north) / rad + 360) % 360;
}
