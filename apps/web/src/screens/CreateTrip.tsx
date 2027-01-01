import { timeWarning, toStartsAt, tripSchedule } from '../trip-time';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, getDevUser } from '../api';
import { createAttempt } from '../create-attempt';
import { useShare } from '../share';
import { haptic, telegramUserId } from '../telegram';
import { pendingInvite } from '../pending-invite';
import { BottomBar, navigate, useSingleFlight } from '../ui';

const QUICK_TIMES = ['18:00', '19:00', '20:00', '21:00', '22:00'];
const dateLong = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

/** «Пятница, 20 ноября» */
function dayLabel(iso: string): string {
  const s = dateLong.format(new Date(`${iso}T00:00:00Z`));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Только цифры, не больше двух. Если в заполненное поле дописали цифру — начинаем заново с неё. */
const digits = (s: string) => {
  const d = s.replace(/\D/g, '');
  return d.length > 2 ? d.slice(-1) : d;
};
const pad = (v: string) => (v.length === 1 ? `0${v}` : v);

export function CreateTrip() {
  const { days, initial } = useMemo(tripSchedule, []);
  const [day, setDay] = useState(initial.day);
  const [hh, setHh] = useState(initial.time.slice(0, 2));
  const [mm, setMm] = useState(initial.time.slice(3));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const minutesRef = useRef<HTMLInputElement>(null);
  const share = useShare();
  const once = useSingleFlight();
  const [attempt] = useState(() => createAttempt(telegramUserId ?? getDevUser().id));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const complete = hh.length === 2 && mm.length === 2 && Number(hh) <= 23 && Number(mm) <= 59;
  const time = `${hh}:${mm}`;
  const warning = complete ? timeWarning(day, time, now) : undefined;

  function onHours(raw: string) {
    let v = digits(raw);
    if (v.length === 1 && Number(v) > 2) v = `0${v}`; // «7» → 07, сразу к минутам
    setHh(v);
    if (v.length === 2) minutesRef.current?.focus();
  }

  function onMinutes(raw: string) {
    let v = digits(raw);
    if (v.length === 1 && Number(v) > 5) v = `0${v}`;
    setMm(v);
  }

  function pickQuick(t: string) {
    haptic.select();
    setHh(t.slice(0, 2));
    setMm(t.slice(3));
  }

  const create = () => once(async () => {
    if (timeWarning(day, time)) return setNow(Date.now());
    setBusy(true);
    setError(null);
    try {
      const startsAt = toStartsAt(day, time);
      const trip = await api.createTrip(startsAt, attempt.forTime(startsAt));
      attempt.done();
      try {
        if (telegramUserId) pendingInvite(localStorage, telegramUserId).remember(trip.id, trip.startsAt);
      } catch { /* Хранилище в браузере может быть недоступно. */ }
      // Переходим сразу, даже если Telegram не вызовет callback при отмене.
      navigate({ name: 'trip', id: trip.id });
      haptic.success();
      if (trip.status === 'collecting') await share(trip, 'invite');
    } catch (e) {
      haptic.error();
      setError(e instanceof ApiError ? e.message : 'Не получилось создать вылазку');
      setBusy(false);
    }
  });

  const filled = hh.length === 2 && mm.length === 2;
  const hint = !filled
    ? 'Впишите время, например 19:30'
    : !complete
      ? 'Такого времени нет — часы от 00 до 23, минуты от 00 до 59'
      : warning;

  return (
    <>
      <header className="stack">
        <h1 className="title">Новая вылазка</h1>
        <p className="subtitle">Так приглашение увидят друзья в чате</p>
      </header>

      <div className="invite-plate" aria-live="polite">
        <small>Собираемся:</small>
        <b>
          {dayLabel(day)} · {complete ? time : '—:—'}
        </b>
      </div>

      <section>
        <h2 className="section-title">День</h2>
        <div className="day-strip" role="group" aria-label="День">
          {days.map((d) => (
            <button
              key={d.iso}
              type="button"
              className="day-cell"
              aria-pressed={d.iso === day}
              aria-label={dayLabel(d.iso)}
              onClick={() => {
                haptic.select();
                setDay(d.iso);
              }}
            >
              <small>{d.weekday}</small>
              <b>{d.date}</b>
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2 className="section-title">Время</h2>
        <div className="card time-card">
          <div className="time-inputs">
            <input
              className="time-field"
              inputMode="numeric"
              autoComplete="off"
              aria-label="Часы"
              placeholder="чч"
              value={hh}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => onHours(e.currentTarget.value)}
              onBlur={() => setHh(pad)} // функцией: при автопереходе к минутам hh здесь ещё старое
            />
            <span className="time-colon">:</span>
            <input
              ref={minutesRef}
              className="time-field"
              inputMode="numeric"
              autoComplete="off"
              aria-label="Минуты"
              placeholder="мм"
              value={mm}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => onMinutes(e.currentTarget.value)}
              onBlur={() => setMm(pad)}
            />
          </div>
        </div>
        <div className="quick-times" role="group" aria-label="Быстрый выбор времени">
          {QUICK_TIMES.map((t) => (
            <button key={t} type="button" className="chip" aria-pressed={complete && t === time} disabled={!!timeWarning(day, t, now)} onClick={() => pickQuick(t)}>
              {t}
            </button>
          ))}
        </div>
      </section>

      {error && <p className="error-box">{error}</p>}

      <BottomBar hint={hint}>
        <button className="btn" disabled={busy || !complete || !!warning} onClick={create}>
          {busy ? 'Создаём…' : 'Отправить приглашение'}
        </button>
      </BottomBar>
    </>
  );
}
