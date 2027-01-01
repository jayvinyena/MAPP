import { metresBetween, type LatLng } from './route';

export interface Place extends LatLng {
  name: string;
  detail: string;
}

/** Closer than this, two hits with the same name are the same place. */
const SAME_PLACE_METRES = 300;
const MAX_ARTICLES = 3;

/** Spaces are ignored, as Korean names are spelled both ways: "도쿄타워" and "도쿄 타워". */
const plain = (name: string) => name.replace(/\s/g, '').toLowerCase();
/** Drops the part that only tells articles apart, as in "타임스퀘어 (서울)". */
const withoutNote = (title: string) => title.replace(/\s*\([^)]*\)$/, '');

/** Reads a Wikipedia search answer, best match first, keeping only articles about a spot on the map. */
export function readArticles(data: any): Place[] {
  if (data?.error) throw new Error(data.error.code);
  const pages: any[] = data?.query?.pages ?? [];
  return pages
    .filter((p) => p.coordinates?.[0])
    .sort((a, b) => a.index - b.index)
    .map((p) => ({
      name: p.title,
      detail: [p.description, '위키백과'].filter(Boolean).join(' · '),
      lat: p.coordinates[0].lat,
      lng: p.coordinates[0].lon,
    }));
}

/** Joins both result lists, with exact name matches first. */
export function mergePlaces(query: string, mapped: Place[], articles: Place[]): Place[] {
  const wanted = plain(query);
  const named = articles.filter((a) => plain(a.name).includes(wanted));
  // Wikipedia also returns loosely related articles, so take its best guess only when there is nothing better.
  const useful = named.length || mapped.length ? named : articles.slice(0, 1);
  const added = useful
    .filter((a) => !mapped.some((m) => plain(m.name) === plain(withoutNote(a.name)) && metresBetween(m, a) < SAME_PLACE_METRES))
    .slice(0, MAX_ARTICLES);
  const exact = (p: Place) => plain(withoutNote(p.name)) === wanted;
  const all = [...mapped, ...added];
  return [...all.filter(exact), ...all.filter((p) => !exact(p))];
}
