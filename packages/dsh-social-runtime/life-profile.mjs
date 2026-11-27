const meals = Object.freeze([
  Object.freeze({ name: '早餐', minute: 480, duration: 25 }),
  Object.freeze({ name: '午饭', minute: 735, duration: 35 }),
  Object.freeze({ name: '晚饭', minute: 1110, duration: 40 }),
]);
const sleep = Object.freeze({ wake: 440, bed: 1425 });
const mealMood = Object.freeze({ boost: 0, variance: 0 });
const publication = Object.freeze({ mealLine: '吃饱了，今天也慢慢来。', signature: '给自己留一点时间' });

export const DEFAULT_LIFE_PROFILE = Object.freeze({
  timeZone: 'UTC', meals, sleep, food: '饭', mealMood, publication,
  destinations: Object.freeze([]),
});

export const isMealActivity = activity => meals.some(meal => meal.name === activity);

function safeLine(value, max) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}<>\\/]/u.test(value)) return '';
  const line = value.trim();
  return line.length <= max ? line : '';
}

function timeZone(value) {
  if (typeof value !== 'string' || !/^[A-Za-z_+\-]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(value) || value.length > 64) return '';
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value;
  } catch { return ''; }
}

const inRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const magnitude = (value, max) => Number.isFinite(value) && value >= 0 && value <= max ? value : 0;

export function validateLifeProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_LIFE_PROFILE;
  const mealRows = new Map();
  if (Array.isArray(raw.meals)) {
    for (const row of raw.meals.slice(0, 3)) {
      if (!isMealActivity(row?.name) || mealRows.has(row.name) || !inRange(row.minute, 0, 1439) || !inRange(row.duration, 5, 120)) continue;
      mealRows.set(row.name, Object.freeze({ name: row.name, minute: row.minute, duration: row.duration }));
    }
  }
  const configuredSleep = raw.sleep;
  const configuredMood = raw.mealMood;
  const destinations = new Map();
  if (Array.isArray(raw.destinations)) {
    for (const row of raw.destinations.slice(0, 32)) {
      const name = safeLine(row?.name, 24);
      if (!/^[\p{L}][\p{L}\p{M} .’'-]*$/u.test(name) || destinations.has(name)) continue;
      destinations.set(name, Object.freeze({
        name, timeZone: timeZone(row.timeZone) || undefined,
        weight: inRange(row.weight, 1, 100) && inRange(row.days, 1, 30) ? row.weight : 0,
        days: inRange(row.days, 1, 30) ? row.days : undefined,
      }));
    }
  }
  return Object.freeze({
    timeZone: timeZone(raw.timeZone) || DEFAULT_LIFE_PROFILE.timeZone,
    meals: Object.freeze(meals.map(meal => mealRows.get(meal.name) ?? meal)),
    sleep: configuredSleep && inRange(configuredSleep.wake, 0, 1439) && inRange(configuredSleep.bed, 0, 1439) && configuredSleep.wake !== configuredSleep.bed
      ? Object.freeze({ wake: configuredSleep.wake, bed: configuredSleep.bed }) : sleep,
    food: safeLine(raw.food, 24) || DEFAULT_LIFE_PROFILE.food,
    mealMood: Object.freeze({ boost: magnitude(configuredMood?.boost, .24), variance: magnitude(configuredMood?.variance, .04) }),
    publication: Object.freeze({ mealLine: safeLine(raw.publication?.mealLine, 100) || publication.mealLine, signature: safeLine(raw.publication?.signature, 70) || publication.signature }),
    destinations: Object.freeze([...destinations.values()]),
  });
}
