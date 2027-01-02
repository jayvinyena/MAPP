import { metresBetween, type LatLng, type RouteResult } from './route';

/** Ten in the morning on the next weekday, going by the sun rather than by the official time zone. */
export function departureTime(from: LatLng, now = new Date()): string {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() + 1);
  day.setUTCHours(10 - Math.round(from.lng / 15));
  return day.toISOString();
}

/** Google's polyline format, as [lng, lat] pairs. */
export function decodeLine(text: string, precision: number): Line {
  const points: Line = [];
  const scale = 10 ** precision;
  let at = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let value = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = text.charCodeAt(at++) - 63;
      value |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (at < text.length) {
    lat += next();
    lng += next();
    points.push([lng / scale, lat / scale]);
  }
  return points;
}

type Line = [number, number][];

function measure(path: Line): number {
  const at = ([lng, lat]: [number, number]): LatLng => ({ lat, lng });
  return path.slice(1).reduce((sum, p, i) => sum + metresBetween(at(path[i]), at(p)), 0);
}

/** Korean buses are labelled TRAM in the data. */
const ON_STREETS = ['BUS', 'COACH', 'TRAM'];
/** Good street lines are at most this much longer than going straight from stop to stop. */
const MAX_DETOUR = 1.3;

/** Rides come without a distance, so it is measured along the line on the map. */
function readLeg(leg: any): { distance: number; path: Line; rough: boolean } {
  const line = decodeLine(leg.legGeometry?.points ?? '', leg.legGeometry?.precision ?? 6);
  const stops: Line = [leg.from, ...(leg.intermediateStops ?? []), leg.to].map((p) => [p.lon, p.lat]);
  // Changes of train have no line. Some bus lines in Seoul run on past the stop and back,
  // which made one 5 km ride 24 km long, so those go from stop to stop instead.
  const broken = ON_STREETS.includes(leg.mode) && measure(line) > MAX_DETOUR * measure(stops);
  const path = line.length < 2 || broken ? stops : line;
  // Many lines come without their shape, as one point for each stop.
  const rough = path === stops || (leg.mode !== 'WALK' && line.length <= stops.length);
  return { distance: leg.distance ?? measure(path), path, rough };
}

function lineName(leg: any): string {
  const name: string = leg.routeShortName || leg.displayName || leg.routeLongName || '이름 없는 노선';
  return /^[\d-]+$/.test(name) ? `${name}번` : name;
}

/** The quickest trip in the answer, with fewer changes breaking ties. Null when there is none. */
export function readTrip(data: any): RouteResult | null {
  const trips: any[] = [...(data.itineraries ?? [])].sort((a, b) => a.duration - b.duration || a.transfers - b.transfers);
  // Very close places have no ride worth taking, only a walk.
  const trip = trips[0] ?? data.direct?.[0];
  if (!trip?.legs?.length) return null;
  const legs = trip.legs.map(readLeg);
  return {
    distance: legs.reduce((sum: number, l: { distance: number }) => sum + l.distance, 0),
    duration: trip.duration,
    path: legs.flatMap((l: { path: Line }) => l.path),
    lines: trip.legs.filter((l: any) => l.mode !== 'WALK').map(lineName),
    ...(legs.some((l: { rough: boolean }) => l.rough) && {
      // Each part starts where the last one ended, so that the line has no gaps.
      parts: legs.map(({ path, rough }: { path: Line; rough: boolean }, i: number) => ({
        path: [...legs.slice(0, i).slice(-1).map((l: { path: Line }) => l.path.at(-1)!), ...path],
        rough,
      })),
    }),
  };
}
