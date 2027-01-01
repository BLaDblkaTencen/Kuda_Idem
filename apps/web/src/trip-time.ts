const DAYS_AHEAD = 7;
const MIN_LEAD_MS = 15 * 60_000; // встречу нельзя назначить «через 5 минут»

// Даты и время считаем по Севастополю, где бы ни находился телефон.
const cityDateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' });
const cityHourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', hour: '2-digit', hourCycle: 'h23' });
// Дата дня (без времени) хранится как полночь UTC — так день недели не «съезжает» из-за часового пояса.
const weekdayShort = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', weekday: 'short' });
type Day = { iso: string; weekday: string; date: number };

function cityDays(now: number): Day[] {
  const base = Date.parse(`${cityDateFmt.format(now)}T00:00:00Z`);
  return Array.from({ length: DAYS_AHEAD }, (_, i) => {
    const d = new Date(base + i * 86_400_000);
    const weekday = weekdayShort.format(d).replace('.', '');
    return { iso: d.toISOString().slice(0, 10), weekday: weekday.charAt(0).toUpperCase() + weekday.slice(1), date: d.getUTCDate() };
  });
}

export const toStartsAt = (day: string, time: string) => `${day}T${time}:00+03:00`;
export function timeWarning(day: string, time: string, now = Date.now()) {
  const remaining = Date.parse(toStartsAt(day, time)) - now;
  if (remaining <= 0) return 'Это время уже прошло — выберите другое';
  if (remaining < MIN_LEAD_MS) return 'До встречи должно оставаться хотя бы 15 минут';
}

/** Время по умолчанию: 19:00, а если уже поздно — ближайший целый час. */
function defaultWhen(days: Day[], now: number) {
  const today = days[0]!.iso;
  const earliest = now + MIN_LEAD_MS;
  if (earliest <= Date.parse(toStartsAt(today, '19:00'))) return { day: today, time: '19:00' };
  // После 23:45 запас в 15 минут переносит нас на следующие сутки.
  if (cityDateFmt.format(earliest) !== today) return { day: days[1]!.iso, time: '19:00' };
  const nextHour = Number(cityHourFmt.format(earliest)) + 1;
  if (nextHour <= 23) return { day: today, time: `${String(nextHour).padStart(2, '0')}:00` };
  return { day: days[1]!.iso, time: '19:00' };
}

export function tripSchedule(now = Date.now()) {
  const days = cityDays(now);
  return { days, initial: defaultWhen(days, now) };
}
