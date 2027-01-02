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
/** Railways wind more: the Hakone mountain line is 1.5 times as long. Wrong ones in Japan start at 2.6. */
const MAX_RAIL_DETOUR = 2;

/** Rides come without a distance, so it is measured along the line on the map. */
function readLeg(leg: any): { distance: number; path: Line; rough: boolean } {
  const line = decodeLine(leg.legGeometry?.points ?? '', leg.legGeometry?.precision ?? 6);
  const stops: Line = [leg.from, ...(leg.intermediateStops ?? []), leg.to].map((p) => [p.lon, p.lat]);
  // Changes of train have no line. Some bus lines in Seoul run on past the stop and back,
  // which made one 5 km ride 24 km long, and a 2 km subway ride in Nagoya has a line of 15 km.
  // Those go from stop to stop instead.
  const most = ON_STREETS.includes(leg.mode) ? MAX_DETOUR : MAX_RAIL_DETOUR;
  const broken = leg.mode !== 'WALK' && measure(line) > most * measure(stops);
  const path = line.length < 2 || broken ? stops : line;
  // Many lines come without their shape, as one point for each stop.
  const rough = path === stops || (leg.mode !== 'WALK' && line.length <= stops.length);
  return { distance: leg.distance ?? measure(path), path, rough };
}

/** Operators in Japan whose trains come without a line name, as they are known in Korean. */
const OPERATORS: Record<string, string> = {
  札幌市交通局: '삿포로 지하철',
  仙台市交通局: '센다이 지하철',
  名古屋市交通局: '나고야 지하철',
  京都市交通局: '교토 지하철',
  神戸市交通局: '고베 지하철',
  福岡市交通局: '후쿠오카 지하철',
  'Osaka Metro': '오사카 메트로',
  長崎電気軌道: '나가사키 전차',
  京福電気鉄道: '란덴',
  京阪電気鉄道: '게이한 전철',
  近畿日本鉄道: '긴테쓰',
  阪神電気鉄道: '한신 전철',
  阪急電鉄: '한큐 전철',
  南海電気鉄道: '난카이 전철',
  名古屋鉄道: '메이테쓰',
  西日本鉄道: '니시테쓰',
  山陽電気鉄道: '산요 전철',
  東武鉄道: '도부 철도',
};

/** The data for Japan outside Tokyo makes each train its own route, named by a serial number such as 9662391. */
function isSerial(name: string, leg: any): boolean {
  return !ON_STREETS.includes(leg.mode) && /^\d{4,}$/.test(name) && String(leg.routeId).endsWith(`_${name}`);
}

function lineName(leg: any): string {
  const name: string = leg.routeShortName || leg.displayName || leg.routeLongName || '이름 없는 노선';
  if (isSerial(name, leg)) {
    // Stations come with their prefecture, as in 藤が丘(愛知県).
    const bound = (leg.headsign ?? '').replace(/\(.*\)$/, '');
    const operator = OPERATORS[leg.agencyName] ?? leg.agencyName;
    return [operator, bound && `${bound}행`].filter(Boolean).join(' ') || '이름 없는 노선';
  }
  // The Bangkok metro names its lines by colour alone.
  if (leg.agencyName?.includes('Bangkok Expressway and Metro')) return `MRT ${name}`;
  return /^[\d-]+$/.test(name) ? `${name}번` : name;
}

/** The quickest trip in the answer, on foot if that is quicker, with fewer changes breaking ties. Null when there is none. */
export function readTrip(data: any): RouteResult | null {
  const trips: any[] = [...(data.itineraries ?? [])].sort((a, b) => a.duration - b.duration || a.transfers - b.transfers);
  const onFoot = data.direct?.[0];
  const trip = trips[0] && !(onFoot?.duration < trips[0].duration) ? trips[0] : onFoot;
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
