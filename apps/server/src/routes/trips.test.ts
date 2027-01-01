import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { setDb, type Db } from '../db/client.js';
import { MIGRATIONS } from '../db/migrations.generated.js';
import * as schema from '../db/schema.js';

const pg = new PGlite();
const app = createApp();

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'pglite:memory');
  vi.stubEnv('BOT_TOKEN', '');
  vi.stubEnv('DEV_AUTH', 'true');
  vi.stubEnv('NODE_ENV', 'test');
  for (const migration of MIGRATIONS) {
    for (const statement of migration.statements) await pg.exec(statement);
  }
  const database = drizzle(pg, { schema });
  setDb(database as unknown as Db);
  await database.insert(schema.places).values(Array.from({ length: 20 }, (_, i) => ({
    name: 'Место ' + i,
    type: i % 2 ? 'cafe' : 'park',
    district: 'center',
    address: 'Центр',
    avgCheck: i < 8 ? 0 : 500,
    moods: i < 5 ? ['party'] : ['outdoor'],
    features: i < 2 ? ['adults_only'] : i === 2 ? ['age_unverified'] : i >= 8 ? ['vegetarian_menu'] : [],
  })));
}, 20000);

afterAll(async () => {
  await pg.close();
  vi.unstubAllEnvs();
});

async function request(path: string, body?: object, user = 1) {
  const res = await app.request('/api/trips' + path, {
    method: !body ? 'GET' : path.endsWith('/answer') ? 'PUT' : 'POST',
    headers: { host: 'localhost', 'x-dev-user-id': String(user), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

const answer = { budget: null, moods: [], constraints: [] };

it('одна попытка создания даёт одну вылазку, даже при одновременных запросах и повторе после обрыва', async () => {
  const startsAt = new Date(Date.now() + 86400000).toISOString();
  const body = { startsAt, requestId: crypto.randomUUID() };
  const results = await Promise.all([request('', body), request('', body)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
  const id = results[0]!.data.id;
  expect(results[1]!.data.id).toBe(id);
  expect((await request('', body)).data.id).toBe(id);
  const created = await pg.query("SELECT id FROM events WHERE trip_id = $1 AND name = 'trip_created'", [id]);
  expect(created.rows).toHaveLength(1);
  expect((await request('', { ...body, startsAt: new Date(Date.now() + 2 * 86400000).toISOString() })).status).toBe(409);
  const otherUser = await request('', body, 2);
  const otherAttempt = await request('', { startsAt, requestId: crypto.randomUUID() });
  for (const result of [otherUser, otherAttempt]) {
    expect(result.status).toBe(201);
    expect(result.data.id).not.toBe(id);
  }
});

it('считает первое открытие друга один раз, исключает организатора и фоновый опрос', async () => {
  const path = await create();
  await request(path);
  await request(path + '?refresh=1', undefined, 4);
  await Promise.all(Array.from({ length: 5 }, () => request(path, undefined, 2)));
  await request(path, undefined, 3);
  await request(path + '?refresh=1', undefined, 3);
  const opens = await pg.query("SELECT user_id::int AS uid FROM events WHERE trip_id = $1 AND name = 'trip_opened' ORDER BY uid", [path.slice(1)]);
  expect(opens.rows).toEqual([{ uid: 2 }, { uid: 3 }]);
});

it('считает первичную анкету и изменение отдельно, повторы пропускает, не копирует ответы в аналитику', async () => {
  const path = await create();
  const initial = { ...answer, districts: ['center', 'ostryaki'], constraints: ['vegetarian'] };
  const save = (body: object) => request(path + '/answer', body, 2);
  await Promise.all([save(initial), save(initial)]);
  await save({ ...initial, districts: ['ostryaki', 'center'] });
  await save({ ...initial, budget: 500 });
  const events = await pg.query("SELECT name, props FROM events WHERE trip_id = $1 AND user_id = 2 ORDER BY id", [path.slice(1)]);
  expect(events.rows).toEqual([{ name: 'answer_submitted', props: {} }, { name: 'answer_updated', props: {} }]);
});

it('при нуле голосов организатор может выбрать любое место, при ничьей только лидера', async () => {
  const path = await create();
  await request(path + '/answer', answer, 2);
  const first = (await request(path + '/suggest', {})).data;
  const ids = first.suggestions.map((s: { place: { id: number } }) => s.place.id);
  const finish = () => request(path + '/finish', { round: 1 });
  expect(await finish()).toMatchObject({ status: 409, data: { error: 'no_votes', leaders: ids } });
  await request(path + '/vote', { placeId: ids[0] });
  await request(path + '/vote', { placeId: ids[1] }, 2);
  expect(await finish()).toMatchObject({ status: 409, data: { error: 'tie', leaders: ids.slice(0, 2) } });
  expect((await request(path + '/finish', { round: 1, placeId: ids[2] })).data.error).toBe('bad_place');
  const second = await create();
  const placeId = (await request(second + '/suggest', {})).data.suggestions[3].place.id;
  expect((await request(second + '/finish', { round: 1, placeId })).data.chosenPlace.id).toBe(placeId);
});

async function create() {
  const { status, data } = await request('', { startsAt: new Date(Date.now() + 86400000).toISOString() });
  expect(status).toBe(201);
  const path = '/' + data.id;
  expect((await request(path + '/answer', answer)).status).toBe(200);
  return path;
}

it('пока подходящих мест нет, ответы можно изменить. При исчерпании вариантов голос сохраняется', async () => {
  const path = await create();
  await request(path + '/answer', { ...answer, moods: ['play'] });
  expect(await request(path + '/suggest', {})).toMatchObject({ status: 409, data: { error: 'no_matches' } });
  expect((await request(path)).data).toMatchObject({ status: 'collecting', round: 0 });
  await request(path + '/answer', { ...answer, moods: ['party'] });
  const first = (await request(path + '/suggest', {})).data;
  expect(first.suggestions).toHaveLength(5);
  const placeId = first.suggestions[0].place.id;
  await request(path + '/vote', { placeId });
  expect((await request(path + '/suggest', { round: 1 })).data.error).toBe('nothing_left');
  expect((await request(path)).data).toMatchObject({ status: 'voting', round: 1, myVote: placeId });
});

it('при позднем ответе заменяет места без нужного меню и не принимает старые голоса', async () => {
  const path = await create();
  const first = (await request(path + '/suggest', {})).data;
  const placeId = first.suggestions[0].place.id;
  await request(path + '/vote', { placeId });
  const late = await request(path + '/answer', { ...answer, constraints: ['vegetarian'], round: 1 }, 2);
  expect(late.data.suggestions).toHaveLength(5);
  for (const s of late.data.suggestions) expect(s.place.features).toContain('есть вегетарианское меню');
  expect((await request(path + '/vote', { placeId })).data.error).toBe('bad_place');
  expect((await request(path + '/finish', { round: 1, placeId })).data.error).toBe('bad_place');
});

it('несовместимые ответы возвращают компанию к анкетам без потери пожеланий', async () => {
  const path = await create();
  await request(path + '/answer', { ...answer, budget: 0 });
  await request(path + '/suggest', {});
  const late = await request(path + '/answer', { ...answer, constraints: ['vegetarian'], round: 1 }, 2);
  expect(late.data).toMatchObject({ status: 'collecting', myAnswer: { constraints: ['vegetarian'] } });
  expect(late.data.participants).toHaveLength(2);
  expect((await request(path)).data.myAnswer.budget).toBe(0);
  expect((await request(path + '/finish', { round: 1 })).status).toBe(409);
  await request(path + '/answer', { ...answer, budget: 500 });
  expect((await request(path + '/suggest', { round: late.data.round })).data.status).toBe('voting');
});

it('старая подборка без подходящих мест не блокирует возвращение к анкетам', async () => {
  const path = await create();
  const first = (await request(path + '/suggest', {})).data;
  const placeId = first.suggestions[0].place.id;
  await request(path + '/vote', { placeId });
  // Старая версия могла выдать места без совпадений по настроению.
  await pg.query("UPDATE trip_answers SET moods = ARRAY['play'] WHERE trip_id = $1", [first.id]);
  expect((await request(path)).data.suggestions).toEqual([]);
  expect((await request(path + '/finish', { round: 1 })).status).toBe(409);
  const next = await request(path + '/suggest', { round: 1 });
  expect(next.data).toMatchObject({ status: 'collecting', myVote: null, myAnswer: { moods: ['play'] } });
  expect((await request(path + '/answer', { ...answer, round: 1 }, 2)).data.error).toBe('closed');
  expect((await request(path + '/answer', answer)).status).toBe(200);
  expect((await request(path + '/suggest', { round: 1 })).data.status).toBe('collecting');
  expect((await request(path + '/suggest', { round: next.data.round })).data.status).toBe('voting');
});

it('нельзя создать вылазку в прошлом', async () => {
  expect((await request('', { startsAt: new Date(Date.now() - 60000).toISOString() })).data.error).toBe('bad_date');
});

it.each(['collecting', 'voting', 'decided'])('ровно в момент старта закрывает действия, сохраняет итог (%s)', async (status) => {
  const path = await create();
  let placeId = 1;
  if (status !== 'collecting') {
    const first = (await request(path + '/suggest', {})).data;
    placeId = first.suggestions[0].place.id;
    await request(path + '/vote', { placeId });
  }
  if (status === 'decided') await request(path + '/finish', { round: 1 });
  const startsAt = Date.parse((await request(path)).data.startsAt);
  const now = vi.spyOn(Date, 'now').mockReturnValue(startsAt - 1);
  try {
    expect((await request(path)).data.status).toBe(status);
    now.mockReturnValue(startsAt);
    const view = (await request(path)).data;
    expect(view.remainingMs).toBe(0);
    if (status === 'decided') {
      expect(view.status).toBe('decided');
      expect(view.chosenPlace.id).toBe(placeId);
      expect((await request(path + '/share/invite', {})).data.error).toBe('decided');
      return;
    }
    expect(view).toMatchObject({ status: 'expired', participants: [], suggestions: [], myAnswer: null, link: null });
    for (const [action, body] of Object.entries({
      answer, suggest: {}, vote: { placeId }, finish: {}, 'share/invite': {},
    })) {
      expect(await request(path + '/' + action, body)).toMatchObject({ status: 409, data: { error: 'expired' } });
    }
    now.mockReturnValue(startsAt + 4 * 3600000);
    expect((await request(path + '/suggest', {})).data.error).toBe('expired');
  } finally {
    now.mockRestore();
  }
});

it('опоздавший заполняет анкету, безопасные голоса остаются, недопустимые не побеждают', async () => {
  const path = await create();
  await request(path + '/answer', answer, 2);
  const first = (await request(path + '/suggest', {})).data;
  const restricted = first.suggestions[0].place.id;
  const safe = first.suggestions[4].place.id;
  expect((await request(path, undefined, 3)).data.needsSurvey).toBe(true);
  expect((await request(path + '/vote', { placeId: restricted }, 3)).data.error).toBe('survey_required');
  await request(path + '/vote', { placeId: restricted });
  await request(path + '/vote', { placeId: safe }, 2);
  const late = { ...answer, round: 1, constraints: ['under_18'] };
  const result = await request(path + '/answer', late, 3);
  expect(result.status).toBe(200);
  expect(result.data.suggestions).toHaveLength(5);
  for (const { place } of result.data.suggestions) {
    expect(place.tags).not.toContain('18+');
    expect(place.tags).not.toContain('возраст уточнить');
  }
  expect((await request(path)).data.myVote).toBeNull();
  expect((await request(path, undefined, 2)).data.myVote).toBe(safe);
  expect((await request(path + '/answer', { ...answer, round: 1 }, 3)).status).toBe(409);
  expect((await request(path + '/vote', { placeId: restricted }, 3)).status).toBe(400);
  expect((await request(path + '/finish', { round: 1 })).data.chosenPlace.id).toBe(safe);
});

it('после последней бесплатной подборки остаются текущие места и голоса', async () => {
  const path = await create();
  await request(path + '/answer', { ...answer, budget: 0 });
  await request(path + '/suggest', { round: 0 });
  const next = (await request(path + '/suggest', { round: 1 })).data;
  expect(next.suggestions).toHaveLength(3);
  const placeId = next.suggestions[0].place.id;
  await request(path + '/vote', { placeId });
  expect((await request(path + '/suggest', { round: 2 })).data.error).toBe('nothing_left');
  expect((await request(path)).data).toMatchObject({ round: 2, myVote: placeId });
});

it('в билете учитывает и голоса без анкеты, и анкеты без голоса, без дублей', async () => {
  const path = await create();
  await request(path + '/answer', { ...answer, constraints: ['under_18'] }, 2);
  const first = (await request(path + '/suggest', {})).data;
  const placeId = first.suggestions[0].place.id;
  for (const user of [1, 3, 4]) {
    expect((await request(path + '/vote', { placeId }, user)).status).toBe(200);
  }
  const result = (await request(path + '/finish', { round: 1 })).data;
  expect(result.participants.map((p: { id: number }) => p.id).sort()).toEqual([1, 2, 3, 4]);
});

it('одновременный ответ либо учтён в подборке, либо явно отклонён', async () => {
  const path = await create();
  const [submitted, picked] = await Promise.all([
    request(path + '/answer', { ...answer, constraints: ['under_18'] }, 2),
    request(path + '/suggest', { round: 0 }),
  ]);
  expect(picked.data.suggestions).toHaveLength(5);
  if (submitted.status === 200) {
    expect(picked.data.participants).toHaveLength(2);
    for (const { place } of picked.data.suggestions) expect(place.features).not.toContain('только 18+');
  } else {
    expect(submitted).toMatchObject({ status: 409, data: { error: 'closed' } });
    expect(picked.data.participants).toHaveLength(1);
  }
  expect((await request(path + '/answer', answer, 3)).status).toBe(409);
});

it('повтор запроса новых вариантов не стирает уже принятый голос нового раунда', async () => {
  const path = await create();
  const first = (await request(path + '/suggest', {})).data;
  const old = first.suggestions[0].place.id;
  await request(path + '/vote', { placeId: old });
  const next = () => request(path + '/suggest', { round: 1 });
  const [a, b] = await Promise.all([next(), next()]);
  expect([a.data.round, b.data.round]).toEqual([2, 2]);
  expect(a.data.myVote).toBeNull();
  const placeId = a.data.suggestions[0].place.id;
  expect((await request(path + '/vote', { placeId })).data.myVote).toBe(placeId);
  expect((await next()).data.myVote).toBe(placeId);
  expect((await request(path + '/vote', { placeId: old })).status).toBe(400);
  expect((await request(path)).data.myVote).toBe(placeId);
});

it('завершение с другого устройства не переносит победителя из старого раунда', async () => {
  const path = await create();
  const first = (await request(path + '/suggest', {})).data;
  const placeId = first.suggestions[0].place.id;
  await request(path + '/vote', { placeId });
  const next = (await request(path + '/suggest', { round: 1 })).data;
  await request(path + '/vote', { placeId: next.suggestions[0].place.id });
  expect(await request(path + '/finish', { round: 1 })).toMatchObject({
    status: 409, data: { error: 'round_changed' },
  });
  expect((await request(path)).data).toMatchObject({ status: 'voting', round: 2, chosenPlace: null });
});

it('при сбое переключения раунда сохраняются старые голоса, повтор даёт ровно пять мест', async () => {
  const path = await create();
  const first = (await request(path + '/suggest', {})).data;
  const placeId = first.suggestions[0].place.id;
  await request(path + '/vote', { placeId });
  await pg.exec(`
    CREATE FUNCTION interrupt_round() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'test interruption'; END $$;
    CREATE TRIGGER interrupt BEFORE UPDATE OF round ON trips
    FOR EACH ROW EXECUTE FUNCTION interrupt_round();
  `);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect((await request(path + '/suggest', { round: 1 })).status).toBe(500);
    expect(String(log.mock.calls[0]?.[0])).toContain('update "trips"');
  } finally {
    log.mockRestore();
    await pg.exec('DROP TRIGGER interrupt ON trips; DROP FUNCTION interrupt_round()');
  }
  expect((await request(path)).data).toMatchObject({ round: 1, myVote: placeId });
  const rows = await pg.query('SELECT * FROM trip_suggestions WHERE trip_id = $1 AND round = 2', [first.id]);
  expect(rows.rows).toHaveLength(0);
  const retry = await request(path + '/suggest', { round: 1 });
  expect(retry.data.round).toBe(2);
  expect(retry.data.suggestions).toHaveLength(5);
});
