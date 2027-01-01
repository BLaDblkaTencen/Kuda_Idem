import { GrammyError, HttpError } from 'grammy';
import { afterEach, expect, it, vi } from 'vitest';
import { launchKeyboard, retryTelegram } from './bot.js';

afterEach(() => { vi.useRealTimers(); });

function failure(code: number, seconds?: number) {
  return new GrammyError('test', {
    ok: false, error_code: code, description: 'test', parameters: { retry_after: seconds },
  }, 'sendMessage', {});
}

it('в группе открывает Mini App по ссылке, в личке сохраняет кнопку приложения', () => {
  const button = (privateChat: boolean, shortName = '', id = '') =>
    launchKeyboard(privateChat, 'example_bot', 'https://example.test', shortName, id).inline_keyboard[0]![0];
  expect(button(false)).toEqual({ text: 'Собрать вылазку', url: 'https://t.me/example_bot?startapp' });
  expect(button(false, 'app', 'test-1')).toMatchObject({ url: 'https://t.me/example_bot/app?startapp=test-1' });
  expect(button(true, '', 'test-2')).toMatchObject({ web_app: { url: 'https://example.test/?trip=test-2' } });
  expect(button(true)).toMatchObject({ web_app: { url: 'https://example.test' } });
});

it('при 429 ждёт указанный срок и повторяет только неудачную отправку', async () => {
  vi.useFakeTimers();
  const sent = vi.fn().mockResolvedValue('ok');
  const limited = vi.fn().mockRejectedValueOnce(failure(429, 4)).mockResolvedValue('ok');
  const result = Promise.all([retryTelegram(sent), retryTelegram(limited)]);
  await vi.advanceTimersByTimeAsync(3999);
  expect(limited).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toEqual(['ok', 'ok']);
  expect(limited).toHaveBeenCalledTimes(2);
  expect(sent).toHaveBeenCalledTimes(1);
});

it('повторяет при сбое сети и ошибке сервера, но не бесконечно', async () => {
  vi.useFakeTimers();
  const send = vi.fn().mockRejectedValueOnce(new HttpError('offline', new Error())).mockRejectedValue(failure(503));
  const done = expect(retryTelegram(send)).rejects.toMatchObject({ error_code: 503 });
  await vi.runAllTimersAsync();
  await done;
  expect(send).toHaveBeenCalledTimes(3);
});

it.each([400, 403, 429])('не повторяет постоянную ошибку или длинную паузу (%i)', async (code) => {
  const err = failure(code, 60);
  const send = vi.fn().mockRejectedValue(err);
  await expect(retryTelegram(send)).rejects.toBe(err);
  expect(send).toHaveBeenCalledTimes(1);
});
