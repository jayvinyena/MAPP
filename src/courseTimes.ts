/**
 * Minutes of travel in each recommended course, as the app itself works them out. They are kept here so that
 * the list needs no requests. Open a course in the app and copy its figures when its stops change.
 */
export const COURSE_MINUTES: Record<string, { walk: number; transit: number }> = {
  'seoul-first': { walk: 93, transit: 37 },
  'gyeongju-core': { walk: 70, transit: 0 },
  'jeonju-heritage': { walk: 30, transit: 0 },
  'busan-nampo': { walk: 18, transit: 0 },
  'daegu-modern': { walk: 26, transit: 0 },
  'incheon-openport': { walk: 20, transit: 0 },
  'gwangju-yangnim': { walk: 19, transit: 0 },
  'daejeon-old-town': { walk: 15, transit: 18 },
  'ulsan-forest-sea': { walk: 20, transit: 72 },
  'suwon-hwaseong': { walk: 35, transit: 0 },
  'gangneung-old-sea': { walk: 18, transit: 61 },
  'jeju-old-town': { walk: 14, transit: 0 },
  'tokyo-asakusa-ueno': { walk: 46, transit: 0 },
  'tokyo-harajuku-shibuya': { walk: 69, transit: 0 },
  'kyoto-higashiyama': { walk: 23, transit: 0 },
  'kyoto-fushimi': { walk: 63, transit: 0 },
  'kyoto-arashiyama': { walk: 65, transit: 0 },
  'osaka-minami': { walk: 18, transit: 0 },
  'nagoya-center': { walk: 6, transit: 32 },
  'fukuoka-hakata': { walk: 35, transit: 0 },
  'sapporo-center': { walk: 49, transit: 33 },
  'hiroshima-first': { walk: 46, transit: 0 },
  'nagasaki-walk': { walk: 75, transit: 0 },
};
