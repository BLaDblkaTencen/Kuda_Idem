import { useCallback, useEffect, useRef, useState } from 'react';
import { votingSummary } from '../voting';
import { api, ApiError } from '../api';
import { haptic, openExternal, telegramUserId } from '../telegram';
import { pendingInvite } from '../pending-invite';
import { useShare } from '../share';
import type { Trip as TripData } from '../types';
import { Avatar, BottomBar, navigate, Notice, plural, priceLabel, Spinner, useSingleFlight, useToast } from '../ui';

// Как часто экран спрашивает сервер о чужих изменениях (ответы, голоса).
// Свои действия обновляют экран сразу, без ожидания.
const POLL_MS = 10_000;

/** Загружает вылазку и обновляет её, пока друзья отвечают и голосуют. */
function useTrip(id: string) {
  const [trip, updateTrip] = useState<TripData | null>(null);
  const [error, setError] = useState<{ message: string; notFound: boolean } | null>(null);
  // Запоздалый ответ фонового опроса не должен возвращать старые голоса.
  const pending = useRef<Promise<TripData> | null>(null);
  const setTrip = useCallback((next: TripData) => {
    pending.current = null;
    updateTrip(next);
    setError(null);
  }, []);

  const reload = useCallback(async (refresh = false) => {
    const request = api.getTrip(id, refresh);
    pending.current = request;
    try {
      const next = await request;
      if (request !== pending.current) return null;
      updateTrip(next);
      setError(null);
      return next;
    } catch (e) {
      if (request !== pending.current) return null;
      setError({
        message: e instanceof ApiError ? e.message : 'Не удалось загрузить вылазку',
        notFound: e instanceof ApiError && e.code === 'not_found',
      });
      return null;
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, [id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (trip?.status === 'decided' || trip?.status === 'expired' || error?.notFound) return;
    const t = window.setInterval(() => {
      if (!pending.current && document.visibilityState === 'visible') void reload(true);
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [reload, trip?.status, error?.notFound]);

  // Время до старта считает сервер. Не полагаемся на точность часов телефона.
  useEffect(() => {
    if (!trip || trip.status === 'decided' || trip.status === 'expired') return;
    if (trip.remainingMs == null || trip.remainingMs > POLL_MS) return;
    const timer = window.setTimeout(() => void reload(true), trip.remainingMs);
    return () => window.clearTimeout(timer);
  }, [trip, reload]);

  return { trip, setTrip, error, reload };
}

export function Trip({ tripId, freshInvite }: { tripId: string; freshInvite: boolean }) {
  const { trip, setTrip, error, reload } = useTrip(tripId);
  // При позднем входе по приглашению даём заполнить обычную анкету.
  // После «Назад» повторно её не открываем.
  useEffect(() => {
    if (freshInvite && trip?.status === 'voting' && !trip.isOrganizer && !trip.myAnswer && !trip.myVote) {
      navigate({ name: 'survey', id: tripId });
    }
  }, [freshInvite, trip, tripId]);
  useEffect(() => {
    if (telegramUserId && trip?.isOrganizer && trip.status !== 'collecting') {
      try {
        pendingInvite(localStorage, telegramUserId).clear(tripId);
      } catch { /* Хранилище недоступно. */ }
    }
  }, [tripId, trip?.isOrganizer, trip?.status]);

  const expired = trip?.status === 'expired';
  if (expired || error?.notFound) {
    return (
      <Notice
        title={expired ? 'Время встречи уже наступило' : 'Вылазка не найдена'}
        text={expired ? 'Место не выбрали. Можно собрать новую вылазку.' : 'Проверьте ссылку или соберите свою.'}
        action="Собрать вылазку"
        onClick={() => navigate({ name: 'create' })}
      />
    );
  }
  if (!trip) {
    return error ? (
      <div className="card center">
        <p>{error.message}</p>
        <button className="btn secondary" onClick={() => void reload()}>
          Попробовать ещё раз
        </button>
      </div>
    ) : (
      <Spinner />
    );
  }

  return (
    <>
      {/* В итоге дата есть в билете — шапку не дублируем. */}
      {trip.status !== 'decided' && (
        <header className="stack">
          <p className="muted">
            {trip.isOrganizer ? 'Вы собираете вылазку' : `${trip.organizer?.firstName ?? 'Друг'} собирает вылазку`}
          </p>
          <h1 className="title">{capitalize(trip.startsAtLabel)}</h1>
        </header>
      )}
      {trip.status === 'collecting' && <Collecting trip={trip} setTrip={setTrip} reload={reload} />}
      {trip.status === 'voting' && (
        <Voting key={trip.round} trip={trip} setTrip={setTrip} reload={reload} />
      )}
      {trip.status === 'decided' && <Decided trip={trip} />}
    </>
  );
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type StepProps = { trip: TripData; setTrip: (t: TripData) => void };

// ---------- 1. Сбор ответов ----------

function Collecting({ trip, setTrip, reload }: StepProps & { reload: () => Promise<TripData | null> }) {
  const share = useShare();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const n = trip.participants.length;

  const once = useSingleFlight();
  const suggest = () => once(async () => {
    setBusy(true);
    try {
      setTrip(await api.suggest(trip.id, trip.round));
      haptic.success();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'expired') await reload();
      haptic.error();
      toast(e instanceof ApiError ? e.message : 'Не получилось подобрать места');
    } finally {
      setBusy(false);
    }
  });

  return (
    <>
      {trip.isOrganizer && (
        <div className="card accent">
          <h2 className="place-name">Позовите друзей</h2>
          <p className="muted">Отправьте приглашение в общий чат — каждый ответит на 3 вопроса.</p>
          <button className="btn secondary" onClick={() => void share(trip, 'invite')}>
            Отправить в чат
          </button>
        </div>
      )}

      <section>
        <h2 className="section-title">
          Ответили — {n} {plural(n, 'человек', 'человека', 'человек')}
        </h2>
        <div className="card">
          {n === 0 ? (
            <p className="muted">Пока никто. Ответы появятся здесь сами.</p>
          ) : (
            <div className="people">
              {trip.participants.map((p) => (
                <div className="row" key={p.id}>
                  <Avatar person={p} />
                  <span style={{ flex: 1 }}>{p.firstName}</span>
                  {p.id === trip.organizer?.id && <span className="badge">организатор</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section>
        <h2 className="section-title">Ваша анкета</h2>
        <div className="card">
          {trip.myAnswer ? (
            <div className="row between">
              <span>Ответ сохранён ✓</span>
              <button className="link-btn" onClick={() => navigate({ name: 'survey', id: trip.id })}>
                Изменить
              </button>
            </div>
          ) : (
            <>
              <p>Ответьте на 3 коротких вопроса.</p>
              <button className="btn secondary" onClick={() => navigate({ name: 'survey', id: trip.id })}>
                Заполнить анкету
              </button>
            </>
          )}
        </div>
      </section>

      {trip.isOrganizer ? (
        <BottomBar hint={trip.round > 0 ? 'Подходящих мест не осталось. Проверьте пожелания' :
          n === 0 ? 'Сначала заполните свою анкету' : 'Не обязательно ждать всех — можно начать сейчас'}>
          <button className="btn" disabled={n === 0 || busy} onClick={suggest}>
            {busy ? 'Подбираем…' : 'Подобрать места'}
          </button>
        </BottomBar>
      ) : trip.myAnswer ? (
        <BottomBar>
          <p className="hint">Ждём, пока {trip.organizer?.firstName ?? 'организатор'} запустит подбор</p>
        </BottomBar>
      ) : (
        <BottomBar>
          <button className="btn" onClick={() => navigate({ name: 'survey', id: trip.id })}>
            Заполнить анкету
          </button>
        </BottomBar>
      )}
    </>
  );
}

// ---------- 2. Голосование ----------

function Voting({ trip, setTrip, reload }: StepProps & { reload: () => Promise<TripData | null> }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const { voted, people, choices, reason } = votingSummary(trip.participants, trip.suggestions);
  const selectable = choosing ? choices : null;
  useEffect(() => {
    if (!reason) setChoosing(false);
  }, [reason]);

  const once = useSingleFlight();
  const run = (key: string, action: () => Promise<TripData>) => once(async () => {
    if (trip.needsSurvey && key !== 'more') {
      navigate({ name: 'survey', id: trip.id });
      return;
    }
    setBusy(key);
    try {
      setTrip(await action());
      setChoosing(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'survey_required') {
        navigate({ name: 'survey', id: trip.id });
      } else if (e instanceof ApiError && (e.code === 'tie' || e.code === 'no_votes')) {
        const latest = await reload();
        if (!latest) {
          toast('Не удалось обновить голоса. Попробуйте ещё раз');
        } else if (latest.status === 'voting' && latest.round === trip.round &&
          votingSummary(latest.participants, latest.suggestions).choices) {
          setChoosing(true);
        }
      } else {
        if (e instanceof ApiError && ['bad_place', 'round_changed', 'expired', 'not_voting'].includes(e.code)) {
          setChoosing(false);
          await reload();
        }
        haptic.error();
        toast(e instanceof ApiError ? e.message : 'Что-то пошло не так');
      }
    } finally {
      setBusy(null);
    }
  });

  return (
    <>
      <div className="row between">
        <h2 className="place-name">{!selectable ? 'Голосуем' :
          reason === 'no_votes' ? 'Пока никто не проголосовал' : 'Ничья! Решающий голос за вами'}</h2>
        {!selectable && trip.suggestions.length > 0 && (
          <span className="hint">
            проголосовали {voted} из {people}
          </span>
        )}
      </div>
      {selectable && <p className="muted">{reason === 'no_votes'
        ? 'Выберите любое место или вернитесь к голосованию.'
        : 'Выберите одно из лидирующих мест.'}</p>}
      {!trip.suggestions.length && <p className="muted">{trip.isOrganizer
        ? 'Эти места больше не подходят. Нажмите «Другие варианты».'
        : 'Эти места больше не подходят. Ждём новый подбор от организатора.'}</p>}

      {trip.suggestions.map(({ place, voters }) => {
        const mine = trip.myVote === place.id;
        const canPick = selectable?.includes(place.id);
        return (
          <article key={place.id} className={`card vote-card${mine ? ' accent' : ''}`}>
            <div className="vote-head">
              <div className="place-icon" aria-hidden>
                <span>{place.icon}</span>
              </div>
              <div className="vote-title">
                <h3 className="place-name">{place.title}</h3>
                <span className="place-meta">
                  {place.districtLabel}
                  {place.isTestData && ' · тестовое место'}
                </span>
              </div>
              {/* У бесплатных мест цену заменяет метка «бесплатно». */}
              {!place.isFree && <span className="price">{priceLabel(place.avgCheck)}</span>}
            </div>
            {place.description && <p className="vote-desc">{place.description}</p>}
            <PlaceTags tags={place.tags} />
            <div className="row between">
              <div className="voters">
                {voters.length > 0 && (
                  <div className="avatar-stack">
                    {voters.slice(0, 4).map((v) => (
                      <Avatar key={v.id} person={v} />
                    ))}
                  </div>
                )}
                <span className="hint">
                  {voters.length} {plural(voters.length, 'голос', 'голоса', 'голосов')}
                </span>
              </div>
              <div className="row" style={{ gap: 14 }}>
                <button className="link-btn" onClick={() => openExternal(place.mapsUrl)}>
                  Карта
                </button>
                {selectable ? (
                  canPick && (
                    <button className="pill on" disabled={!!busy} onClick={() => void run(`pick${place.id}`, () => api.finish(trip.id, trip.round, place.id))}>
                      Идём сюда
                    </button>
                  )
                ) : (
                  <button
                    className={`pill${mine ? ' on' : ''}`}
                    disabled={!!busy}
                    aria-pressed={mine}
                    onClick={() => {
                      haptic.tap();
                      void run(`vote${place.id}`, () => api.vote(trip.id, place.id));
                    }}
                  >
                    {trip.needsSurvey ? 'К анкете' : mine ? '✓ Ваш голос' : 'Голосую'}
                  </button>
                )}
              </div>
            </div>
          </article>
        );
      })}

      {trip.isOrganizer && selectable && (
        <button className="link-btn center" disabled={!!busy} onClick={() => setChoosing(false)}>
          Вернуться к голосованию
        </button>
      )}
      {trip.isOrganizer && !selectable && (
        <button className="link-btn center" disabled={!!busy} onClick={() => void run('more', () => api.suggest(trip.id, trip.round))}>
          {busy === 'more' ? 'Ищем…' : 'Другие варианты'}
        </button>
      )}

      {trip.suggestions.length > 0 && (trip.isOrganizer ? (
        !selectable && (
          <BottomBar hint={voted === 0 ? 'Пока никто не проголосовал — выбор будет за вами' : undefined}>
            <button className="btn" disabled={!!busy} onClick={() => void run('finish', () => api.finish(trip.id, trip.round))}>
              {trip.needsSurvey ? 'Заполнить анкету' : busy === 'finish' ? 'Подводим итог…' : 'Завершить голосование'}
            </button>
          </BottomBar>
        )
      ) : (
        <BottomBar>
          <p className="hint">
            {trip.myVote ? 'Голос учтён. ' : ''}
            {trip.organizer?.firstName ?? 'Организатор'} завершит голосование
          </p>
        </BottomBar>
      ))}
    </>
  );
}

// ---------- 3. Итог ----------

// Дата и время встречи по Севастополю для билета: «Пт, 20 ноября» и «19:00».
const ticketDate = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', weekday: 'short', day: 'numeric', month: 'long' });
const ticketTime = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** «Маша», «Маша и Петя», «Маша, Петя и Дима» */
function namesList(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`;
}

function Decided({ trip }: { trip: TripData }) {
  const share = useShare();
  const place = trip.chosenPlace;
  if (!place) return null;

  const when = new Date(trip.startsAt);
  const date = capitalize(ticketDate.format(when).replace('.', ''));
  // У парков и бульваров адрес совпадает с названием — тогда в «Где» пишем район.
  const sameAddress = place.address.toLowerCase() === place.name.toLowerCase();
  const people = trip.participants;

  return (
    <>
      <p className="section-title">Решено ✓</p>

      {/* Билет: место и метки сверху, линия отреза, внизу «Когда» и «Где». */}
      <div className="ticket">
        <div className="ticket-top">
          <div className="vote-head">
            <div className="place-icon" aria-hidden>
              <span>{place.icon}</span>
            </div>
            <div className="vote-title">
              <h2 className="place-name">{place.title}</h2>
              {/* Район — либо здесь, либо в «Где» (у парков, где адреса нет), но не дважды. */}
              {(!sameAddress || !place.isFree) && (
                <span className="place-meta">
                  {!sameAddress && place.districtLabel}
                  {!sameAddress && !place.isFree && ' · '}
                  {!place.isFree && <span className="nowrap">{priceLabel(place.avgCheck)}</span>}
                </span>
              )}
            </div>
          </div>
          <PlaceTags tags={place.tags} />
        </div>
        <div className="ticket-cut" aria-hidden />
        <div className="ticket-bottom">
          <div>
            <small>Когда</small>
            <b>{date}</b>
            <span className="place-meta">в {ticketTime.format(when)}</span>
          </div>
          <div>
            <small>Где</small>
            <b>{sameAddress ? place.districtLabel : place.address}</b>
          </div>
        </div>
      </div>

      {people.length > 0 && (
        <div className="row going">
          <div className="avatar-stack">
            {people.slice(0, 5).map((p) => (
              <Avatar key={p.id} person={p} />
            ))}
          </div>
          <span className="muted">
            {people.length === 1 ? 'Идёт' : 'Идут'} {namesList(people.map((p) => p.firstName))}
          </span>
        </div>
      )}

      {place.description && <p className="muted ticket-desc">{place.description}</p>}

      <BottomBar>
        <button className="btn secondary" onClick={() => void share(trip, 'result')}>
          Отправить итог в чат
        </button>
        <button
          className="btn"
          onClick={() => {
            void api.event(trip.id, 'route_opened').catch(() => {});
            openExternal(place.mapsUrl);
          }}
        >
          Построить маршрут
        </button>
      </BottomBar>
    </>
  );
}

/** Метки места: «бесплатно», «18+», особенности, часы в день встречи. Серые, в цветах темы. */
function PlaceTags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <div className="place-tags">
      {tags.map((t) => (
        <span key={t} className="place-tag">
          {t}
        </span>
      ))}
    </div>
  );
}
