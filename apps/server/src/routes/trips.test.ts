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
    avgCheck: 0,
    features: i < 5 ? ['adults_only'] : [],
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
async function create() {
  const { status, data } = await request('', { startsAt: new Date(Date.now() + 86400000).toISOString() });
  expect(status).toBe(201);
  const path = '/' + data.id;
  expect((await request(path + '/answer', answer)).status).toBe(200);
  return path;
}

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
