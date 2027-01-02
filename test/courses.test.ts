import { describe, expect, it } from 'vitest';
import { COURSES, courseRoute } from '../src/courses';
import { isInKorea } from '../src/route';

describe('recommended courses', () => {
  it('have unique ids', () => {
    expect(new Set(COURSES.map((c) => c.id)).size).toBe(COURSES.length);
  });

  it.each(COURSES.map((c) => [c.id, c] as const))('%s has a source and plausible stops', (_, course) => {
    expect(course.url).toMatch(/^https:\/\//);
    expect(course.published ?? '2026').toMatch(/^\d{4}(-\d\d){0,2}$/);
    expect(course.checked).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(course.stops.length).toBeGreaterThanOrEqual(3);
    for (const stop of course.stops) expect(isInKorea(stop)).toBe(course.country === '한국');
    course.stops.slice(0, -1).forEach((a, i) => {
      const b = course.stops[i + 1];
      const km = Math.hypot((b.lat - a.lat) * 111, (b.lng - a.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));
      expect(km).toBeGreaterThan(0.07);
      expect(km).toBeLessThan(a.mode === 'walk' ? 2 : 15);
    });
  });

  it('makes an independent route each time', () => {
    const [a, b] = [courseRoute(COURSES[0]), courseRoute(COURSES[0])];
    a.stops.pop();
    expect(b.stops).toHaveLength(COURSES[0].stops.length);
    expect(a.id).not.toBe(b.id);
    expect(a.stops[0].id).not.toBe(b.stops[0].id);
  });
});
