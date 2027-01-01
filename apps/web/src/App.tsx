import { useEffect, useState } from 'react';
import { DEV_USERS, devMode, getDevUser, setDevUser } from './api';
import { CreateTrip } from './screens/CreateTrip';
import { Survey } from './screens/Survey';
import { Trip } from './screens/Trip';
import { inTelegram, startParam, telegramUserId } from './telegram';
import { telegramLink } from './launch';
import { pendingInvite } from './pending-invite';
import { navigate, Notice, parseRoute, ToastProvider, type Route } from './ui';

function routeFromLocation(): Route {
  if (telegramUserId && !window.location.hash.startsWith('#/')) {
    try {
      const id = pendingInvite(localStorage, telegramUserId).read();
      if (id) {
        navigate({ name: 'trip', id });
        return { name: 'trip', id };
      }
    } catch { /* В приватном режиме восстановление может быть недоступно. */ }
  }
  return parseRoute(window.location.hash);
}

export function App() {
  const [route, setRoute] = useState<Route>(() => {
    // Явное приглашение важнее старого маршрута и незавершённой отправки.
    if (startParam) return { name: 'trip', id: startParam };
    return routeFromLocation();
  });
  const [freshInvite, setFreshInvite] = useState(Boolean(startParam && route.name === 'trip'));
  // Смена тестового пользователя перерисовывает экран с нуля.
  const [devUserId, setDevUserId] = useState(() => getDevUser().id);
  useEffect(() => {
    if (startParam) {
      const url = new URL(window.location.href);
      url.searchParams.delete('trip');
      url.searchParams.delete('tgWebAppStartParam');
      url.hash = `/trip/${startParam}`;
      window.history.replaceState(window.history.state, '', url);
    }
    if (telegramUserId && route.name === 'trip' && !startParam) {
      try {
        pendingInvite(localStorage, telegramUserId).clear(route.id);
      } catch { /* Хранилище недоступно. */ }
    }
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = routeFromLocation();
      if (next.name !== 'trip') setFreshInvite(false);
      setRoute(next);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (!inTelegram && !devMode) {
    const url = telegramLink('id' in route ? route.id : undefined);
    return (
      <main className="app">
        <Notice
          title="Откройте «Куда идём?» в Telegram"
          text="Чтобы создать вылазку или присоединиться к друзьям, нужен вход через Telegram."
          action="Открыть в Telegram"
          onClick={() => window.location.assign(url)}
        />
      </main>
    );
  }

  const key = `${route.name}:${'id' in route ? route.id : ''}:${devUserId}`;

  return (
    <ToastProvider>
      <main className="app">
        {devMode && (
          <div className="dev-bar">
            <span>Разработка · вы:</span>
            {DEV_USERS.map((u) => (
              <button
                key={u.id}
                className="chip"
                aria-pressed={u.id === devUserId}
                onClick={() => {
                  setDevUser(u.id);
                  setDevUserId(u.id);
                }}
              >
                {u.name}
              </button>
            ))}
            {route.name !== 'create' && (
              <button className="link-btn" onClick={() => navigate({ name: 'create' })}>
                Новая вылазка
              </button>
            )}
          </div>
        )}
        {route.name === 'create' && <CreateTrip key={key} />}
        {route.name === 'trip' && <Trip key={key} tripId={route.id} freshInvite={freshInvite} />}
        {route.name === 'survey' && <Survey key={key} tripId={route.id} />}
      </main>
    </ToastProvider>
  );
}
