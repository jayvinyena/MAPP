import { dayOf, legKey, type LegState, type Stop } from './route';
import type { Route } from './store';

/** Minutes at a place between the first and the last, until the user says otherwise. */
export const USUAL_STAY = 60;
/** What the stay buttons step through, in minutes. */
export const STAYS = [0, 10, 20, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480];
export const FIRST_START = 9 * 60;
export const MEMO_MAX = 500;
const DAY = 24 * 60;

export const isStart = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < DAY;
export const isStay = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= DAY;
export const isDate = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

export const dayCount = (stops: readonly Stop[]) => (stops.length ? dayOf(stops.at(-1)!) + 1 : 1);
export const stopsOn = (stops: readonly Stop[], day: number) => stops.filter((s) => dayOf(s) === day);

function setDay(stop: Stop, day: number) {
  if (day) stop.day = day;
  else delete stop.day;
}

/** Puts the stops in day order, closes the gaps left by emptied days, and keeps one start time for each day. */
export function tidy(route: Route): void {
  const { stops } = route;
  const days = [...new Set(stops.map(dayOf))].sort((a, b) => a - b);
  if (route.starts) {
    const old = route.starts;
    const startOf = (day: number) => old[day] ?? old.at(-1) ?? FIRST_START;
    route.starts = days.length ? days.map(startOf) : [startOf(0)];
  }
  stops.sort((a, b) => dayOf(a) - dayOf(b));
  for (const stop of stops) setDay(stop, days.indexOf(dayOf(stop)));
}

/** Adds a stop as the last one of a day. The day after the last is a new one. */
export function addToDay(route: Route, stop: Stop, day: number): void {
  setDay(stop, day);
  route.stops.push(stop);
  tidy(route);
}

/** Puts a stop before the others of a day. */
export function startDayAt(route: Route, stop: Stop, day: number): void {
  setDay(stop, day);
  route.stops.unshift(stop);
  tidy(route);
}

/** Makes this stop and the rest of its day a day of their own. */
export function splitDay(route: Route, stop: Stop): void {
  const day = dayOf(stop);
  const at = route.stops.indexOf(stop);
  route.stops.forEach((s, i) => {
    if (dayOf(s) > day || (dayOf(s) === day && i >= at)) setDay(s, dayOf(s) + 1);
  });
  route.starts?.splice(day + 1, 0, route.starts[day]);
  tidy(route);
}

/** Joins a day to the end of the one before it. */
export function joinDay(route: Route, day: number): void {
  for (const s of route.stops) if (dayOf(s) >= day) setDay(s, dayOf(s) - 1);
  route.starts?.splice(day, 1);
  tidy(route);
}

/** Remembers the order and the days, and returns what brings them back. Stops added since stay. */
export function rememberPlan(route: Route): () => void {
  const before = route.stops.map((stop) => [stop, dayOf(stop)] as const);
  const starts = route.starts && [...route.starts];
  return () => {
    const added = route.stops.filter((s) => !before.some(([stop]) => stop === s));
    for (const [stop, day] of before) setDay(stop, day);
    route.stops.splice(0, Infinity, ...before.map(([stop]) => stop), ...added);
    if (starts) route.starts = starts;
    else delete route.starts;
    tidy(route);
  };
}

/** Minutes at each stop of one day. People set out from the first and are done at the last. */
export function stayAt(stops: readonly Stop[], i: number): number {
  return stops[i].stay ?? (i === 0 || i === stops.length - 1 ? 0 : USUAL_STAY);
}

/** When each stop of one day is reached, in minutes after midnight. Null from the first unmeasured leg on. */
export function arrivals(stops: readonly Stop[], start: number, legs: ReadonlyMap<string, LegState>): (number | null)[] {
  let now: number | null = start;
  return stops.map((stop, i) => {
    const arrival = now;
    const next = stops[i + 1];
    const leg = next && legs.get(legKey(stop.mode, stop, next));
    // Rounded as on screen, so that the times add up for the reader.
    now = arrival === null || leg?.status !== 'done' ? null : arrival + stayAt(stops, i) + Math.max(1, Math.round(leg.route.duration / 60));
    return arrival;
  });
}

export function formatClock(minutes: number): string {
  const hour = Math.floor((minutes % DAY) / 60);
  const clock = `${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')}`;
  return minutes >= DAY ? `다음 날 ${clock}` : clock;
}

/** The date of a day of the trip, as 3/14 (토). */
export function formatDate(first: string, day: number): string {
  const date = new Date(Date.parse(first) + day * DAY * 60_000);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()} (${'일월화수목금토'[date.getUTCDay()]})`;
}

