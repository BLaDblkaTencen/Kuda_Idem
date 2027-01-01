// Повтор после обрыва связи (в том числе после перезагрузки вкладки)
// относится к той же попытке, пока организатор не изменил время.
export function createAttempt(userId: number) {
  const key = `create-attempt:${userId}`;
  let current: { startsAt: string; requestId: string } | undefined;
  return {
    forTime(startsAt: string): string {
      if (current?.startsAt === startsAt) return current.requestId;
      try {
        const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
        if (saved?.startsAt === startsAt && typeof saved.requestId === 'string' &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(saved.requestId)) {
          current = saved;
          return saved.requestId;
        }
      } catch { /* Хранилище недоступно — используем память вкладки. */ }
      current = { startsAt, requestId: crypto.randomUUID() };
      try { sessionStorage.setItem(key, JSON.stringify(current)); } catch { /* Остаётся в памяти. */ }
      return current.requestId;
    },
    done() {
      current = undefined;
      try { sessionStorage.removeItem(key); } catch { /* Хранилище недоступно. */ }
    },
  };
}
