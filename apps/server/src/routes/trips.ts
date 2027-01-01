import { Hono, type Context } from 'hono';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import { db, transaction, type Tx } from '../db/client.js';
import { places, trips, tripAnswers, tripSuggestions, users, votes, type Place, type Trip } from '../db/schema.js';
import {
  BUDGET_OPTIONS,
  CONSTRAINT_KEYS,
  CONSTRAINTS,
  DISTRICT_KEYS,
  MOOD_KEYS,
  type Constraint,
  type District,
  type Mood,
} from '../domain/constants.js';
import { formatTripDate, yandexMapsLink } from '../domain/format.js';
import { groupFilter, matchPlaces, type MatchAnswer } from '../matching/match.js';
import { requireUser } from '../http/auth.js';
import { fail, INVALID_JSON, readJson, type AppEnv } from '../http/types.js';
import { track } from '../analytics.js';
import { prepareShareMessage, sendToUsers, tripLink, type BotMessage } from '../bot.js';
import { config } from '../config.js';
import { resultCardText, websiteUrl } from '../domain/result-card.js';
import { placeGoTo } from '../domain/place-name.js';
import { placeCard } from './places.js';

const MAX_DAYS_AHEAD = 30;

function expired(trip: Trip): boolean {
  return trip.status !== 'decided' && trip.startsAt.getTime() <= Date.now();
}

const expiredError = (c: Context) => fail(c, 409, 'expired', 'Время встречи уже наступило');

const createTripBody = z.object({
  startsAt: z.iso.datetime({ offset: true }),
  requestId: z.uuid().optional(), // старые клиенты не присылают ключ повтора
});

const answerBody = z.object({
  round: z.number().int().positive().optional(),
  budget: z
    .number()
    .int()
    .refine((b) => (BUDGET_OPTIONS as readonly number[]).includes(b), 'Недопустимый бюджет')
    .nullable(),
  moods: z.array(z.enum(MOOD_KEYS as [Mood, ...Mood[]])).max(MOOD_KEYS.length),
  districts: z.array(z.enum(DISTRICT_KEYS as [District, ...District[]])).max(DISTRICT_KEYS.length).optional(),
  // Старый формат (один район): его ещё может прислать приложение, открытое до обновления.
  district: z.enum(DISTRICT_KEYS as [District, ...District[]]).nullable().optional(),
  constraints: z.array(z.enum(CONSTRAINT_KEYS as [Constraint, ...Constraint[]])).max(CONSTRAINT_KEYS.length),
});

const voteBody = z.object({ placeId: z.number().int().positive() });
const roundBody = z.object({ round: z.number().int().nonnegative().optional() });
const finishBody = roundBody.extend({ placeId: z.number().int().positive().optional() });
const eventBody = z.object({ name: z.enum(['route_opened']) });
const tripId = z.string().min(1).max(32).regex(/^[\w-]+$/);

/** Тело запроса по схеме; null — если тело испорчено или не подходит. */
async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  const raw = await readJson(c);
  if (raw === INVALID_JSON) return null;
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

async function loadTrip(id: string): Promise<Trip | undefined> {
  if (!tripId.safeParse(id).success) return undefined;
  return db.query.trips.findFirst({ where: eq(trips.id, id) });
}

// Все четыре изменения вылазки сначала блокируют одну и ту же строку.
// После ожидания читаем актуальные ответы и голоса внутри этой же транзакции.
async function withLockedTrip<T>(c: Context, id: string, work: (tx: Tx, trip: Trip) => Promise<T>) {
  if (!tripId.safeParse(id).success) return undefined;
  return transaction(async (tx) => {
    const [trip] = await tx.select().from(trips).where(eq(trips.id, id)).for('update');
    if (!trip) return undefined;
    // Проверяем после ожидания блокировки: за это время встреча могла начаться.
    if (expired(trip)) return { error: expiredError(c) };
    return work(tx, trip);
  });
}

async function currentSuggestions(trip: Trip, connection: Pick<Tx, 'select'> = db) {
  return connection
    .select({ suggestion: tripSuggestions, place: places })
    .from(tripSuggestions)
    .innerJoin(places, eq(places.id, tripSuggestions.placeId))
    .where(and(eq(tripSuggestions.tripId, trip.id), eq(tripSuggestions.round, trip.round)))
    .orderBy(tripSuggestions.rank);
}

async function voteTally(tx: Tx, tripId: string): Promise<Map<number, number>> {
  const rows = await tx.select().from(votes).where(eq(votes.tripId, tripId));
  const tally = new Map<number, number>();
  for (const v of rows) tally.set(v.placeId, (tally.get(v.placeId) ?? 0) + 1);
  return tally;
}

const person = (u: typeof users.$inferSelect) => ({ id: u.id, firstName: u.firstName, photoUrl: u.photoUrl });

function ageSensitive(place: Place) {
  return CONSTRAINTS.under_18.forbids.some((feature) => place.features.includes(feature));
}

function strictFilter(answers: MatchAnswer[], startsAt: Date) {
  const allowed = groupFilter(answers, startsAt);
  return ({ place }: { place: Place }) => place.isActive && allowed(place);
}

async function votingOptions(tx: Tx, trip: Trip, userId: number) {
  const answers = await tx.select().from(tripAnswers).where(eq(tripAnswers.tripId, trip.id));
  const options = (await currentSuggestions(trip, tx)).filter(strictFilter(answers, trip.startsAt));
  const needsSurvey = !answers.some((a) => a.userId === userId) && options.some(({ place }) => ageSensitive(place));
  return { options, needsSurvey };
}

function participants<T extends { id: number }>(answered: T[], voted: T[]): T[] {
  return [...new Map([...answered, ...voted].map((u) => [u.id, u])).values()];
}

/** Всё, что нужно экрану вылазки, одним ответом. */
async function tripView(trip: Trip, userId: number) {
  const info = {
    id: trip.id,
    round: trip.round,
    startsAt: trip.startsAt.toISOString(),
    startsAtLabel: formatTripDate(trip.startsAt),
    isOrganizer: trip.organizerId === userId,
  };
  if (expired(trip)) {
    return {
      ...info, status: 'expired', remainingMs: 0, participants: [], suggestions: [],
      needsSurvey: false, myAnswer: null, myVote: null, chosenPlace: null, link: null,
    };
  }
  const [organizer, answers, current, votesInDb, chosen, link] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, trip.organizerId) }),
    db
      .select({ answer: tripAnswers, user: users })
      .from(tripAnswers)
      .innerJoin(users, eq(users.id, tripAnswers.userId))
      .where(eq(tripAnswers.tripId, trip.id)),
    currentSuggestions(trip),
    db
      .select({ placeId: votes.placeId, user: users })
      .from(votes)
      .innerJoin(users, eq(users.id, votes.userId))
      .where(eq(votes.tripId, trip.id)),
    trip.chosenPlaceId ? db.query.places.findFirst({ where: eq(places.id, trip.chosenPlaceId) }) : undefined,
    tripLink(trip.id),
  ]);

  const mine = answers.find((a) => a.user.id === userId)?.answer;
  const suggestions = trip.status === 'voting'
    ? current.filter(strictFilter(answers.map((a) => a.answer), trip.startsAt))
    : current;
  const allVotes = votesInDb.filter((v) => suggestions.some((s) => s.place.id === v.placeId));
  return {
    ...info,
    status: trip.status,
    remainingMs: Math.max(0, trip.startsAt.getTime() - Date.now()),
    organizer: organizer && person(organizer),
    participants: participants(answers.map((a) => person(a.user)), allVotes.map((v) => person(v.user))),
    needsSurvey: trip.status === 'voting' && !mine && suggestions.some(({ place }) => ageSensitive(place)),
    myAnswer: mine
      ? { budget: mine.budget, moods: mine.moods, districts: mine.districts, constraints: mine.constraints }
      : null,
    suggestions: suggestions.map((s) => {
      const voters = allVotes.filter((v) => v.placeId === s.place.id).map((v) => person(v.user));
      return { place: placeCard(s.place, trip.startsAt), voters };
    }),
    myVote: allVotes.find((v) => v.user.id === userId)?.placeId ?? null,
    chosenPlace: chosen ? placeCard(chosen, trip.startsAt) : null,
    link,
  };
}

export const tripRoutes = new Hono<AppEnv>();
tripRoutes.use('*', requireUser);

// 1. Организатор создаёт вылазку.
tripRoutes.post('/', async (c) => {
  const user = c.get('user');
  const body = await parseBody(c, createTripBody);
  if (!body) return fail(c, 400, 'bad_request', 'Укажите дату и время встречи');
  const startsAt = new Date(body.startsAt);
  const now = Date.now();
  if (startsAt.getTime() <= now || startsAt.getTime() > now + MAX_DAYS_AHEAD * 86_400_000) {
    return fail(c, 400, 'bad_date', `Дата должна быть в ближайшие ${MAX_DAYS_AHEAD} дней`);
  }
  const { requestId } = body;
  const [trip] = await db.insert(trips).values({ id: nanoid(10), organizerId: user.id, startsAt, requestId })
    .onConflictDoNothing({ target: [trips.organizerId, trips.requestId] }).returning();
  if (!trip) {
    const previous = requestId && await db.query.trips.findFirst({
      where: and(eq(trips.organizerId, user.id), eq(trips.requestId, requestId)),
    });
    if (!previous || previous.startsAt.getTime() !== startsAt.getTime()) {
      return fail(c, 409, 'request_conflict', 'Для этой попытки уже выбрано другое время');
    }
    return c.json(await tripView(previous, user.id));
  }
  await track('trip_created', { userId: user.id, tripId: trip.id });
  return c.json(await tripView(trip, user.id), 201);
});

// Экран вылазки.
tripRoutes.get('/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const trip = await loadTrip(id);
  if (!trip) return fail(c, 404, 'not_found', 'Вылазка не найдена');
  if (c.req.query('refresh') !== '1' && !expired(trip) && trip.organizerId !== user.id) {
    await track('trip_opened', { userId: user.id, tripId: id });
  }
  return c.json(await tripView(trip, user.id));
});

function sameChoices(a: string[], b: string[]) {
  // В новой анкете b дубли уже убраны. В старой они ещё могут встречаться.
  return a.length === b.length && b.every((value) => a.includes(value));
}

// Все варианты недействительны. Сохраняем анкеты и меняем номер раунда,
// чтобы запоздавшие запросы с экрана голосования не запустили подбор заново.
async function reopenSurvey(tx: Tx, trip: Trip) {
  await tx.delete(votes).where(eq(votes.tripId, trip.id));
  await tx.delete(tripSuggestions).where(eq(tripSuggestions.tripId, trip.id));
  const [updated] = await tx.update(trips).set({ status: 'collecting', round: trip.round + 1 })
    .where(eq(trips.id, trip.id)).returning();
  return updated!;
}

// Опоздавший заполняет анкету один раз. Сохраняем подходящие места и голоса,
// пересматриваем только то, что нарушает строгие условия.
async function applyLateAnswer(tx: Tx, trip: Trip) {
  const answers = await tx.select().from(tripAnswers).where(eq(tripAnswers.tripId, trip.id));
  const allowed = strictFilter(answers, trip.startsAt);
  const current = await currentSuggestions(trip, tx);
  const rejected = current.filter((s) => !allowed(s));
  if (!rejected.length) return;
  const ids = rejected.map(({ place }) => place.id);
  const kept = current.filter(allowed);
  const shown = await tx.select({ id: tripSuggestions.placeId }).from(tripSuggestions)
    .where(eq(tripSuggestions.tripId, trip.id));
  const pool = await tx.select().from(places).where(eq(places.isActive, true));
  // Если все безопасные места уже показывали раньше, лучше вернуть их,
  // чем оставить компанию с пустым голосованием.
  const pick = (excludePlaceIds: number[]) => matchPlaces({
    places: pool, answers, startsAt: trip.startsAt, excludePlaceIds,
    retainedTypes: kept.map(({ place }) => place.type),
    count: 5 - kept.length,
  });
  let replacements = pick(shown.map((s) => s.id));
  if (!kept.length && !replacements.length) {
    replacements = pick([]);
    if (!replacements.length) return reopenSurvey(tx, trip);
    await tx.delete(tripSuggestions).where(and(eq(tripSuggestions.tripId, trip.id),
      inArray(tripSuggestions.placeId, replacements.map((r) => r.placeId))));
  }
  await tx.delete(votes).where(and(eq(votes.tripId, trip.id), inArray(votes.placeId, ids)));
  await tx.delete(tripSuggestions).where(and(eq(tripSuggestions.tripId, trip.id), inArray(tripSuggestions.placeId, ids)));
  if (replacements.length) {
    await tx.insert(tripSuggestions).values(replacements.map((r, i) => ({
      tripId: trip.id, round: trip.round, placeId: r.placeId, rank: i + 1 + Math.max(0, ...kept.map((k) => k.suggestion.rank)),
      explanation: r.explanation,
    })));
  }
}

// 3. Участник отвечает на анкету (можно менять до запуска подбора).
tripRoutes.put('/:id/answer', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await parseBody(c, answerBody);
  if (!body) return fail(c, 400, 'bad_request', 'Проверьте ответы анкеты');
  const result = await withLockedTrip(c, id, async (tx, trip) => {
    const [previous] = await tx.select().from(tripAnswers)
      .where(and(eq(tripAnswers.tripId, id), eq(tripAnswers.userId, user.id)));
    if (trip.status === 'decided' || (trip.status === 'voting' && previous)) {
      return { error: fail(c, 409, 'closed', 'Изменить ответ уже нельзя — вернитесь к вылазке') };
    }
    if ((trip.status === 'voting' || body.round !== undefined) && body.round !== trip.round) {
      return { error: fail(c, 409, 'closed', 'Подборка изменилась. Откройте анкету заново') };
    }
    const { district, districts, budget, moods, constraints } = body;
    const values = {
      budget,
      moods: [...new Set(moods)],
      constraints: [...new Set(constraints)],
      districts: [...new Set(districts ?? (district ? [district] : []))],
      updatedAt: new Date(),
    };
    if (previous && previous.budget === budget && sameChoices(previous.moods, values.moods) &&
      sameChoices(previous.districts, values.districts) && sameChoices(previous.constraints, values.constraints)) {
      return { trip };
    }
    await tx
      .insert(tripAnswers)
      .values({ tripId: id, userId: user.id, ...values })
      .onConflictDoUpdate({ target: [tripAnswers.tripId, tripAnswers.userId], set: values });
    const reopened = trip.status === 'voting' ? await applyLateAnswer(tx, trip) : undefined;
    return { trip: reopened ?? trip, event: previous ? 'answer_updated' : 'answer_submitted' } as const;
  });
  if (!result) return fail(c, 404, 'not_found', 'Вылазка не найдена');
  if (result.error) return result.error;
  if (result.event) await track(result.event, { userId: user.id, tripId: id });
  return c.json(await tripView(result.trip, user.id));
});

// 4–5. Организатор запускает подбор (повторный вызов = «другие варианты»).
tripRoutes.post('/:id/suggest', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await parseBody(c, roundBody);
  if (!body) return fail(c, 400, 'bad_request', 'Некорректный запрос');
  // Старые клиенты не присылают номер раунда с экрана.
  const expected = body.round ?? (await loadTrip(id))?.round;
  const result = await withLockedTrip(c, id, async (tx, trip) => {
    if (trip.organizerId !== user.id) return { error: fail(c, 403, 'forbidden', 'Подбор запускает организатор') };
    if (trip.status === 'decided') return { error: fail(c, 409, 'decided', 'Место уже выбрано') };

    if (expected !== trip.round) return { trip };

    const answers = await tx.select().from(tripAnswers).where(eq(tripAnswers.tripId, id));
    if (answers.length === 0) return { error: fail(c, 409, 'no_answers', 'Сначала заполните анкету') };

    // Убираем незавершённые подборки, оставшиеся после сбоя старой версии.
    await tx.delete(tripSuggestions).where(and(eq(tripSuggestions.tripId, id), gt(tripSuggestions.round, trip.round)));
    const shown = await tx
      .select({ placeId: tripSuggestions.placeId })
      .from(tripSuggestions)
      .where(eq(tripSuggestions.tripId, id));
    const allPlaces = await tx.select().from(places).where(eq(places.isActive, true));
    const results = matchPlaces({
      places: allPlaces,
      answers,
      startsAt: trip.startsAt,
      excludePlaceIds: shown.map((s) => s.placeId),
    });
    if (results.length === 0) {
      const voting = trip.status === 'voting';
      // После обновления каталога или правил все места старого раунда могли стать недоступны.
      if (voting && !(await currentSuggestions(trip, tx)).some(strictFilter(answers, trip.startsAt))) {
        return { trip: await reopenSurvey(tx, trip) };
      }
      const message = voting
        ? 'Других подходящих мест нет. Текущие варианты и голоса сохранены'
        : 'Нет мест под выбранное настроение, бюджет и условия. Попробуйте изменить ответы';
      return { error: fail(c, 409, voting ? 'nothing_left' : 'no_matches', message) };
    }

    const round = trip.round + 1;
    await tx.insert(tripSuggestions).values(
      results.map((r, rank) => ({ tripId: id, placeId: r.placeId, round, rank, explanation: r.explanation })),
    );
    await tx.delete(votes).where(eq(votes.tripId, id));
    const [updated] = await tx.update(trips).set({ round, status: 'voting' }).where(eq(trips.id, id)).returning();
    return { trip: updated!, results, answerCount: answers.length };
  });
  if (!result) return fail(c, 404, 'not_found', 'Вылазка не найдена');
  if (result.error) return result.error;
  if (!result.results) return c.json(await tripView(result.trip, user.id));
  const { results, answerCount, trip: { round } } = result;
  await track(round === 1 ? 'suggestions_generated' : 'more_options_requested', {
    userId: user.id,
    tripId: id,
    props: { round, answers: answerCount, placeIds: results.map((r) => r.placeId) },
  });
  return c.json(await tripView(result.trip, user.id));
});

// 6. Голосование: один голос на участника, можно переголосовать.
tripRoutes.post('/:id/vote', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await parseBody(c, voteBody);
  if (!body) return fail(c, 400, 'bad_request', 'Выберите место');
  const result = await withLockedTrip(c, id, async (tx, trip) => {
    if (trip.status !== 'voting') return { error: fail(c, 409, 'not_voting', 'Сейчас голосование не идёт') };

    const { options, needsSurvey } = await votingOptions(tx, trip, user.id);
    if (!options.some((o) => o.place.id === body.placeId)) {
      return { error: fail(c, 400, 'bad_place', 'Этого места нет среди вариантов') };
    }
    if (needsSurvey) {
      return { error: fail(c, 409, 'survey_required', 'Сначала заполните анкету, чтобы мы учли ограничения') };
    }
    await tx
      .insert(votes)
      .values({ tripId: id, userId: user.id, placeId: body.placeId })
      .onConflictDoUpdate({ target: [votes.tripId, votes.userId], set: { placeId: body.placeId, createdAt: new Date() } });
    return { trip };
  });
  if (!result) return fail(c, 404, 'not_found', 'Вылазка не найдена');
  if (result.error) return result.error;
  await track('vote_cast', { userId: user.id, tripId: id, props: { placeId: body.placeId } });
  return c.json(await tripView(result.trip, user.id));
});

// 7. Организатор завершает голосование. При ничьей выбирает сам.
tripRoutes.post('/:id/finish', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await parseBody(c, finishBody);
  if (!body) return fail(c, 400, 'bad_request', 'Некорректный запрос');
  const result = await withLockedTrip(c, id, async (tx, trip) => {
    if (trip.organizerId !== user.id) return { error: fail(c, 403, 'forbidden', 'Завершает организатор') };
    // Повторное нажатие после завершения — просто показываем итог, без ошибки и без новой рассылки.
    if (trip.status === 'decided') return { trip };
    if (trip.status !== 'voting') return { error: fail(c, 409, 'not_voting', 'Сейчас голосование не идёт') };

    if (body.round !== undefined && body.round !== trip.round) {
      return { error: fail(c, 409, 'round_changed', 'Подборка изменилась — проверьте новые варианты') };
    }
    const { options: suggestions, needsSurvey } = await votingOptions(tx, trip, user.id);
    if (!suggestions.length) {
      return { error: fail(c, 409, 'nothing_left', 'Подборка устарела. Нажмите «Другие варианты»') };
    }
    if (needsSurvey) {
      return { error: fail(c, 409, 'survey_required', 'Сначала заполните анкету, чтобы мы учли ограничения') };
    }
    const options = suggestions.map((o) => o.place.id);
    const tally = await voteTally(tx, id);
    // Считаем только голоса за текущую подборку.
    const max = Math.max(0, ...options.map((p) => tally.get(p) ?? 0));
    const leaders = max > 0 ? options.filter((p) => (tally.get(p) ?? 0) === max) : options;

    let chosenId: number;
    if (body.placeId !== undefined) {
      if (!leaders.includes(body.placeId)) {
        return { error: fail(c, 400, 'bad_place', 'Выбрать можно только из лидеров голосования') };
      }
      chosenId = body.placeId;
    } else if (leaders.length === 1) {
      chosenId = leaders[0]!;
    } else if (max === 0) {
      return { error: fail(c, 409, 'no_votes', 'Пока нет голосов — выберите место сами', { leaders }) };
    } else {
      return { error: fail(c, 409, 'tie', 'Ничья — выберите место сами', { leaders }) };
    }

    const [updated] = await tx
      .update(trips)
      .set({ status: 'decided', chosenPlaceId: chosenId, decidedAt: new Date() })
      .where(eq(trips.id, id))
      .returning();
    const by = max > 0 && leaders.length === 1 ? 'vote' : 'organizer';
    return { trip: updated!, decision: { placeId: chosenId, round: trip.round, by } };
  });
  if (!result) return fail(c, 404, 'not_found', 'Вылазка не найдена');
  if (result.error) return result.error;
  if (result.decision) {
    await track('place_chosen', { userId: user.id, tripId: id, props: result.decision });
    inBackground(c, sendResultCards(result.trip));
  }
  return c.json(await tripView(result.trip, user.id));
});

/** На Cloudflare работа после ответа держится через waitUntil, в Node процесс и так продолжает жить. */
function inBackground(c: Context, task: Promise<unknown>): void {
  const safe = task.catch((err) => console.error('Фоновая задача упала:', err));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // Node.js: executionCtx нет — промис доработает сам.
  }
}

/** Карточка итога в личный чат с ботом — организатору и всем, кто ответил на анкету или голосовал. */
async function sendResultCards(trip: Trip): Promise<void> {
  if (!trip.chosenPlaceId) return;
  const [place, answered, voted] = await Promise.all([
    db.query.places.findFirst({ where: eq(places.id, trip.chosenPlaceId) }),
    db
      .select({ id: users.id, firstName: users.firstName })
      .from(tripAnswers)
      .innerJoin(users, eq(users.id, tripAnswers.userId))
      .where(eq(tripAnswers.tripId, trip.id)),
    db.select({ id: users.id, firstName: users.firstName }).from(votes)
      .innerJoin(users, eq(users.id, votes.userId)).where(eq(votes.tripId, trip.id)),
  ]);
  if (!place) return;
  const people = participants(answered, voted);
  const recipients = [...new Set([trip.organizerId, ...people.map((p) => p.id)])];
  const buttons: BotMessage['buttons'] = [{ text: 'Маршрут', url: yandexMapsLink(place) }];
  const site = websiteUrl(place.website);
  if (site) buttons.push({ text: 'Сайт места', url: site });
  const messages: BotMessage[] = [
    { html: resultCardText({ place, startsAt: trip.startsAt, participants: people.map((a) => a.firstName) }), buttons },
  ];
  if (config.WEB_APP_URL.startsWith('https://')) {
    messages.push({
      html: 'Хорошо вам провести время! 🙌\nКогда захочется снова куда-нибудь выбраться — соберите новую вылазку.',
      prompt: true, // в чате остаётся только последнее такое сообщение
      buttons: [{ text: 'Собрать новую вылазку', webApp: config.WEB_APP_URL }],
    });
  }
  const result = await sendToUsers(recipients, messages);
  await track('result_card_sent', { userId: trip.organizerId, tripId: trip.id, props: result });
}

// 2. Сообщение-приглашение для отправки в чат друзей.
tripRoutes.post('/:id/share/invite', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const trip = await loadTrip(id);
  if (!trip) return fail(c, 404, 'not_found', 'Вылазка не найдена');
  if (expired(trip)) return expiredError(c);
  if (trip.status === 'decided') return fail(c, 409, 'decided', 'Место уже выбрано');
  const link = await tripLink(id);
  if (!link) return fail(c, 503, 'bot_disabled', 'Бот не подключён');
  const messageId = await prepareShareMessage(user.id, {
    title: 'Приглашение на вылазку',
    text: `${user.firstName} собирает вылазку: ${formatTripDate(trip.startsAt)}.\nОтветь за 30 секунд — подберём место, которое подойдёт всем.`,
    buttons: [{ text: 'Участвовать', url: link }],
  });
  return c.json({ preparedMessageId: messageId });
});

// 7. Итог для отправки в чат.
tripRoutes.post('/:id/share/result', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const trip = await loadTrip(id);
  if (!trip || !trip.chosenPlaceId) return fail(c, 409, 'not_decided', 'Место ещё не выбрано');
  const place = (await db.query.places.findFirst({ where: eq(places.id, trip.chosenPlaceId) })) as Place;
  const link = await tripLink(id);
  if (!link) return fail(c, 503, 'bot_disabled', 'Бот не подключён');
  const goTo = placeGoTo(place); // «в пиццерию «Челентано»», «на Приморский бульвар»
  const messageId = await prepareShareMessage(user.id, {
    title: `Идём ${goTo}`,
    text: `Идём ${goTo}!\n${formatTripDate(trip.startsAt)}\n${place.address}`,
    buttons: [
      { text: 'Маршрут', url: yandexMapsLink(place) },
      { text: 'Открыть вылазку', url: link },
    ],
  });
  return c.json({ preparedMessageId: messageId });
});

// События, которые знает только клиент (например, открытие маршрута).
tripRoutes.post('/:id/events', async (c) => {
  const user = c.get('user');
  const body = await parseBody(c, eventBody);
  if (!body) return fail(c, 400, 'bad_request', 'Неизвестное событие');
  await track(body.name, { userId: user.id, tripId: c.req.param('id') });
  return c.body(null, 204);
});
