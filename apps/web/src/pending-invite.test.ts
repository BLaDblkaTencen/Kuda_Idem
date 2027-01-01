import { expect, it } from 'vitest';
import { pendingInvite } from './pending-invite';

it('после отмены возвращает встречу только её создателю и не стирает более новую', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } as unknown as Storage;
  const user = pendingInvite(storage, 1);
  const later = new Date(Date.now() + 86400000).toISOString();
  user.remember('trip_1', later);
  expect(pendingInvite(storage, 2).read()).toBeUndefined();
  expect(pendingInvite(storage, 1).read()).toBe('trip_1');
  user.remember('trip_2', later);
  user.clear('trip_1');
  expect(user.read()).toBe('trip_2');
  user.clear('trip_2');
  expect(user.read()).toBeUndefined();
  user.remember('trip_3', new Date(Date.now() - 1).toISOString());
  expect(user.read()).toBeUndefined();
});
