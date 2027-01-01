import type { LatLng, Mode } from './route';
import type { Place } from './services';

/** Has a free tier. Called straight from the browser with the user's own key. */
const MODEL = 'gemini-3.5-flash-lite';
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
const KEY_STORAGE = 'mapp.gemini-key';
const MAX_PLACES = 8;
/** A search hit further than this from where the AI puts the place is another place of the same name. */
const MAX_OFF_METRES = 5000;

export type SuggestKind = 'route' | 'places';

export interface AiPlace extends LatLng {
  name: string;
  /** Name in the local language, for the map search. */
  localName: string;
  city: string;
  reason: string;
  mode: Mode;
}

export interface Suggestion {
  title: string;
  places: AiPlace[];
}

export class AiError extends Error {
  constructor(readonly kind: 'key' | 'quota' | 'busy' | 'region' | 'network' | 'answer') {
    super(kind);
  }
}

// ---- Key: kept in this browser only ----

export function readKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

/** False when the browser blocks storage. */
export function writeKey(key: string): boolean {
  try {
    if (key) localStorage.setItem(KEY_STORAGE, key);
    else localStorage.removeItem(KEY_STORAGE);
    return true;
  } catch {
    return false;
  }
}

// ---- Request ----

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '노선 이름. 한국어 20자 이내' },
    places: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_PLACES,
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '한국어 장소 이름' },
          localName: { type: 'string', description: '현지 언어로 쓴 공식 장소 이름. 도시 이름은 빼기' },
          city: { type: 'string', description: '현지 언어로 쓴 도시 이름' },
          lat: { type: 'number' },
          lng: { type: 'number' },
          reason: { type: 'string', description: '추천 이유. 한국어 한 문장' },
          modeToNext: { type: 'string', enum: ['walk', 'transit', 'car'] },
        },
        required: ['name', 'localName', 'city', 'lat', 'lng', 'reason', 'modeToNext'],
      },
    },
  },
  required: ['title', 'places'],
};

export function buildPrompt(kind: SuggestKind, wish: string, current: readonly string[]): string {
  const task =
    kind === 'route'
      ? `여행 노선 하나를 방문 순서대로 제안하세요. 장소는 ${MAX_PLACES}곳 이하로 하고, 되돌아가는 길이 적게 순서를 정하세요.`
      : '아래 노선에 더하기 좋은 장소를 5곳 이하로 제안하세요. 이미 있는 장소는 빼고, 노선에서 가까운 곳을 고르세요.';
  return [
    task,
    '실제로 있고 지도에서 이름으로 찾을 수 있는 장소만 고르세요. 확실하지 않으면 빼세요.',
    '이동은 도보(walk)와 대중교통(transit)을 우선하고, 차량(car)은 요청이 있거나 다른 방법이 없을 때만 쓰세요.',
    '운영 시간, 요금, 휴무일은 단정하지 마세요.',
    ...(kind === 'places' ? [`현재 노선: ${current.join(' → ')}`] : []),
    `요청: ${wish || '특별한 조건 없음'}`,
  ].join('\n');
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Reads the model's answer, dropping any place that is not usable. */
export function parseSuggestion(raw: string): Suggestion {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new AiError('answer');
  }
  const places: AiPlace[] = (Array.isArray(data?.places) ? data.places : [])
    .slice(0, MAX_PLACES)
    .map((p: any) => ({
      name: text(p?.name, 60),
      localName: text(p?.localName, 80) || text(p?.name, 60),
      city: text(p?.city, 40),
      lat: p?.lat,
      lng: p?.lng,
      reason: text(p?.reason, 200),
      mode: ['walk', 'transit', 'car'].includes(p?.modeToNext) ? p.modeToNext : 'walk',
    }))
    .filter((p: AiPlace) => p.name && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (!places.length) throw new AiError('answer');
  return { title: text(data.title, 40) || 'AI 제안 노선', places };
}

export async function suggest(key: string, prompt: string, signal: AbortSignal): Promise<Suggestion> {
  let res: Response;
  let body: any;
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SCHEMA },
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    });
    body = await res.json().catch(() => null);
  } catch (e) {
    if (signal.aborted) throw e;
    throw new AiError('network');
  }
  if (!res.ok) throw new AiError(errorKind(res.status, JSON.stringify(body?.error ?? '')));
  const candidate = body?.candidates?.[0];
  const parts: any[] = candidate?.content?.parts ?? [];
  if (candidate?.finishReason !== 'STOP') throw new AiError('answer');
  return parseSuggestion(parts.filter((p) => !p.thought).map((p) => p.text ?? '').join(''));
}

export function errorKind(status: number, detail: string): AiError['kind'] {
  if (status === 429) return 'quota';
  if (/API_KEY|API key/i.test(detail) || status === 401 || status === 403) return 'key';
  if (/location is not supported/i.test(detail)) return 'region';
  return status >= 500 ? 'busy' : 'answer';
}

// ---- Checking places against the map ----

export function metresBetween(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(h));
}

export type Located = { status: 'found'; place: Place } | { status: 'missing' } | { status: 'failed' };

/** Finds where a suggested place really is. 'failed' means the search itself did not work. */
export async function locate(
  place: AiPlace,
  search: (query: string) => Promise<Place[]>,
  signal: AbortSignal,
): Promise<Located> {
  let failed = false;
  for (const query of new Set([`${place.localName}, ${place.city}`, place.localName])) {
    let hits: Place[] | null = null;
    // The free search server refuses some requests, so try twice.
    for (let attempt = 0; attempt < 2 && !hits; attempt++) {
      signal.throwIfAborted();
      hits = await search(query).catch(() => null);
    }
    if (!hits) {
      failed = true;
      continue;
    }
    // Hits come best match first, so take the first near one, not the nearest.
    const hit = hits.find((h) => metresBetween(h, place) <= MAX_OFF_METRES);
    if (hit) return { status: 'found', place: hit };
  }
  return { status: failed ? 'failed' : 'missing' };
}
