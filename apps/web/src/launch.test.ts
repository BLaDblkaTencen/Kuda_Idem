import { afterEach, expect, it, vi } from 'vitest';
import { launchTripId, telegramLink } from './launch';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('открывает вылазку из кнопки /start поверх старого маршрута и старого параметра Telegram', () => {
  expect(launchTripId('?trip=new_1-A', '#/trip/old', 'old')).toBe('new_1-A');
  expect(launchTripId('', '#/trip/old', 'new')).toBe('new');
  expect(launchTripId('?tgWebAppStartParam=new', '')).toBe('new');
  expect(launchTripId('', '#tgWebAppStartParam=new&tgWebAppVersion=8')).toBe('new');
  expect(launchTripId('?trip=../bad', '', 'bad/route')).toBeUndefined();
});

it('ссылка из браузера ведёт в Telegram с тем же номером встречи', () => {
  vi.stubEnv('VITE_BOT_USERNAME', 'example_bot');
  expect(telegramLink('a-B_12')).toBe('https://t.me/example_bot?startapp=a-B_12');
  expect(telegramLink()).toBe('https://t.me/example_bot?startapp');
});

it.each(['', '#/trip/test', '#/trip/test/answer'])('вне Telegram сразу объясняет, как войти (%s)', async (hash) => {
  vi.stubGlobal('window', { location: { hostname: 'example.test', search: '', hash } });
  const { App } = await import('./App');
  const html = renderToStaticMarkup(createElement(App));
  expect(html).toContain('Открыть в Telegram');
  expect(html).not.toContain('Отправить приглашение');
  expect(html).not.toContain('<input');
});
