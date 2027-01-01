import { expect, it } from 'vitest';
import { timeWarning, toStartsAt, tripSchedule } from './trip-time';

it('различает прошедшее время и слишком близкое начало, в том числе через полночь', () => {
  const now = Date.parse('2026-12-31T23:55:00+03:00');
  expect(timeWarning('2026-12-31', '23:54', now)).toContain('прошло');
  expect(timeWarning('2027-01-01', '00:05', now)).toContain('15 минут');
  expect(timeWarning('2027-01-01', '00:10', now)).toBeUndefined();
});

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
