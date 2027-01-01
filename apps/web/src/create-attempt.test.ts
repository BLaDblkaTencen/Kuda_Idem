import { afterEach, expect, it, vi } from 'vitest';
import { createAttempt } from './create-attempt';

afterEach(() => vi.unstubAllGlobals());

it('без хранилища повторяет попытку, меняет номер при смене времени и после успеха', () => {
  const attempt = createAttempt(1);
  const id = attempt.forTime('19:00');
  expect(attempt.forTime('19:00')).toBe(id);
  const next = attempt.forTime('20:00');
  expect(next).not.toBe(id);
  attempt.done();
  expect(attempt.forTime('20:00')).not.toBe(next);
});

it('помнит попытку после перезагрузки до получения ответа, отдельно для каждого пользователя', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  const id = createAttempt(1).forTime('19:00');
  expect(createAttempt(2).forTime('19:00')).not.toBe(id);
  const restored = createAttempt(1);
  expect(restored.forTime('19:00')).toBe(id);
  restored.done();
  expect(createAttempt(1).forTime('19:00')).not.toBe(id);
});
