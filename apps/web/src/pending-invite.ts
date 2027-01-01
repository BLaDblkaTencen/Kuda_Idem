// Telegram Web иногда перезагружает Mini App при закрытии окна отправки.
// Страхуем один повторный запуск. Не храним анкету или содержимое приглашения.
export function pendingInvite(storage: Storage, userId: number) {
  const key = `pending-invite:${userId}`;
  return {
    remember(id: string, startsAt: string) {
      storage.setItem(key, JSON.stringify({ id, until: Math.min(Date.parse(startsAt), Date.now() + 3600000) }));
    },
    read(): string | undefined {
      const saved = JSON.parse(storage.getItem(key) ?? 'null');
      if (saved && Date.now() < saved.until && typeof saved.id === 'string' && /^[\w-]{1,32}$/.test(saved.id)) {
        return saved.id;
      }
      storage.removeItem(key);
    },
    clear(id: string) {
      if (this.read() === id) storage.removeItem(key);
    },
  };
}
