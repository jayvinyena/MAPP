import { describe, expect, it } from 'vitest';
import { COURSES, courseRoute } from '../src/courses';
import { COURSE_MINUTES } from '../src/courseTimes';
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
    if (course.country === '태국') for (const { lat, lng } of course.stops) expect([lat > 5.6 && lat < 20.5, lng > 97.3 && lng < 105.7]).toEqual([true, true]);
    course.stops.slice(0, -1).forEach((a, i) => {
      const b = course.stops[i + 1];
      const km = Math.hypot((b.lat - a.lat) * 111, (b.lng - a.lng) * 111 * Math.cos((a.lat * Math.PI) / 180));
      expect(km).toBeGreaterThan(0.06);
      expect(km).toBeLessThan(a.mode === 'walk' ? 2 : 15);
    });
  });

  it('each have travel times, for the ways they are travelled', () => {
    expect(Object.keys(COURSE_MINUTES).sort()).toEqual(COURSES.map((c) => c.id).sort());
    for (const { id, stops } of COURSES) {
      const used = new Set(stops.slice(0, -1).map((s) => s.mode));
      expect([id, COURSE_MINUTES[id].walk > 0, COURSE_MINUTES[id].transit > 0]).toEqual([id, used.has('walk'), used.has('transit')]);
    }
  });

  it('makes an independent route each time', () => {
    const [a, b] = [courseRoute(COURSES[0]), courseRoute(COURSES[0])];
    a.stops.pop();
    expect(b.stops).toHaveLength(COURSES[0].stops.length);
    expect(a.id).not.toBe(b.id);
    expect(a.stops[0].id).not.toBe(b.stops[0].id);
  });
});
