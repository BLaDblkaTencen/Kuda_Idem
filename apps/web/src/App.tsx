import { useEffect, useState } from 'react';
import { DEV_USERS, devMode, getDevUser, setDevUser } from './api';
import { CreateTrip } from './screens/CreateTrip';
import { Survey } from './screens/Survey';
import { Trip } from './screens/Trip';
import { startParam, telegramUserId } from './telegram';
import { pendingInvite } from './pending-invite';
import { navigate, parseRoute, ToastProvider, type Route } from './ui';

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
    // Открыли по ссылке-приглашению t.me/...?startapp=<id> — сразу на вылазку.
    if (startParam && !window.location.hash.startsWith('#/trip/')) {
      navigate({ name: 'trip', id: startParam });
      return { name: 'trip', id: startParam };
    }
    return routeFromLocation();
  });
  const [freshInvite, setFreshInvite] = useState(Boolean(startParam && route.name === 'trip'));
  // Смена тестового пользователя перерисовывает экран с нуля.
  const [devUserId, setDevUserId] = useState(() => getDevUser().id);
  useEffect(() => {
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
