import { expect, it } from 'vitest';
import { toStartsAt, tripSchedule } from './trip-time';

it.each([
  ['2026-12-31T18:44:00', '2026-12-31', '19:00'],
  ['2026-12-31T19:10:00', '2026-12-31', '20:00'],
  ['2026-12-31T22:44:00', '2026-12-31', '23:00'],
  ['2026-12-31T23:44:59', '2027-01-01', '19:00'],
  ['2026-12-31T23:45:00', '2027-01-01', '19:00'],
  ['2026-12-31T23:55:00', '2027-01-01', '19:00'],
  ['2026-12-31T23:59:59', '2027-01-01', '19:00'],
  ['2027-01-01T00:00:00', '2027-01-01', '19:00'],
])('в %s по Севастополю предлагает %s в %s', (local, day, time) => {
  const now = Date.parse(local + '+03:00');
  const { initial } = tripSchedule(now);
  expect(initial).toEqual({ day, time });
  expect(Date.parse(toStartsAt(initial.day, initial.time)) - now).toBeGreaterThanOrEqual(15 * 60_000);
});
