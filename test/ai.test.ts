import { describe, expect, it, vi } from 'vitest';
import { AiError, buildPrompt, errorKind, locate, parseSuggestion, type AiPlace } from '../src/ai';
import { metresBetween } from '../src/route';
import type { Place } from '../src/search';

const raw = { name: '금각사', localName: '金閣寺', city: '京都市', lat: 35.039, lng: 135.729, reason: '유명합니다.', modeToNext: 'transit' };
const place: AiPlace = { ...raw, mode: 'transit' };
const hit = (lat: number, lng: number): Place => ({ name: '金閣寺', detail: '교토', lat, lng });
const live = new AbortController().signal;

describe('reading the answer', () => {
  it('keeps usable places and drops the rest', () => {
    const s = parseSuggestion(JSON.stringify({ title: '교토', places: [raw, { ...raw, lat: 'x' }, null, { ...raw, name: '' }, { ...raw, modeToNext: 'fly' }] }));
    expect(s.title).toBe('교토');
    expect(s.places.map((p) => p.mode)).toEqual(['transit', 'walk']);
  });

  it.each(['', 'sorry', '{}', '{"places":[]}'])('rejects %j', (text) => {
    expect(() => parseSuggestion(text)).toThrow(AiError);
  });

  it('tells error causes apart', () => {
    expect(errorKind(400, '{"reason":"API_KEY_INVALID"}')).toBe('key');
    expect(errorKind(403, '')).toBe('key');
    expect(errorKind(429, 'API key quota')).toBe('quota');
    expect(errorKind(400, 'User location is not supported for the API use.')).toBe('region');
    expect(errorKind(503, '')).toBe('busy');
  });
});

describe('prompt', () => {
  it('sends the current route only when asking for places', () => {
    expect(buildPrompt('route', '교토', ['집'])).not.toContain('집');
    expect(buildPrompt('places', '', ['경복궁', '인사동'])).toContain('경복궁 → 인사동');
  });
});

describe('locating places', () => {
  it('measures distance', () => {
    expect(metresBetween({ lat: 37, lng: 127 }, { lat: 38, lng: 127 })).toBeCloseTo(111_195, -2);
  });

  it('skips a same-named place elsewhere', async () => {
    const search = vi.fn(async () => [hit(33.5, 130.4), hit(35.0394, 135.7292)]);
    expect(await locate(place, search, live)).toEqual({ status: 'found', place: hit(35.0394, 135.7292) });
    expect(search).toHaveBeenCalledWith('金閣寺, 京都市');
  });

  it('tries the name alone, then reports the place as missing', async () => {
    const search = vi.fn(async () => [] as Place[]);
    expect(await locate(place, search, live)).toEqual({ status: 'missing' });
    expect(search.mock.calls).toEqual([['金閣寺, 京都市'], ['金閣寺']]);
  });

  it('tries the name alone after a failed search and says when it could not check', async () => {
    const once = vi.fn(async () => [hit(35.039, 135.729)]).mockRejectedValueOnce(new Error('HTTP 503'));
    expect((await locate(place, once, live)).status).toBe('found');
    const never = vi.fn(async (): Promise<Place[]> => { throw new Error('HTTP 503'); });
    expect(await locate(place, never, live)).toEqual({ status: 'failed' });
  });

  it('stops when cancelled', async () => {
    await expect(locate(place, async () => [], AbortSignal.abort())).rejects.toThrow();
  });
});
