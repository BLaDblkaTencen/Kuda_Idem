// Номер встречи нужен только для перехода. Вход по-прежнему проверяет сервер.
export function launchTripId(search: string, hash: string, startParam?: string) {
  const query = new URLSearchParams(search);
  const params = new URLSearchParams(hash.slice(1));
  const candidates = [
    query.get('trip'), // кнопка в ответ на /start <id>
    startParam, // приглашение startapp
    query.get('tgWebAppStartParam'),
    params.get('tgWebAppStartParam'),
  ];
  return candidates.find((id): id is string => !!id && /^[\w-]{1,32}$/.test(id));
}

export function telegramLink(id?: string) {
  const bot = import.meta.env.VITE_BOT_USERNAME || 'kuda_idem_today_bot';
  return `https://t.me/${bot}?startapp${id && /^[\w-]{1,32}$/.test(id) ? '=' + id : ''}`;
}
