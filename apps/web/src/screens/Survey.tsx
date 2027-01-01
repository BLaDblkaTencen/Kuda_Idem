import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { askWriteAccess, haptic, showBackButton } from '../telegram';
import type { Answer, Dictionaries } from '../types';
import { BottomBar, Chip, navigate, Spinner, useSingleFlight, useToast } from '../ui';

let dictCache: Dictionaries | null = null;

export function Survey({ tripId }: { tripId: string }) {
  const [dict, setDict] = useState<Dictionaries | null>(dictCache);
  const [answer, setAnswer] = useState<Answer>({ budget: null, moods: [], districts: [], constraints: [] });
  const [budgetChosen, setBudgetChosen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [round, setRound] = useState<number>();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const back = () => navigate({ name: 'trip', id: tripId });
  useEffect(() => showBackButton(back), [tripId]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    Promise.all([dictCache ?? api.dictionaries(), api.getTrip(tripId)])
      .then(([d, trip]) => {
        if (cancelled) return;
        dictCache = d;
        setDict(d);
        if (trip.status === 'expired' || trip.status === 'decided' || (trip.status === 'voting' && trip.myAnswer)) return back();
        if (trip.remainingMs != null && trip.remainingMs <= 2_147_483_647) {
          timer = window.setTimeout(back, trip.remainingMs);
        }
        if (trip.status === 'voting') setRound(trip.round);
        if (trip.myAnswer) {
          setAnswer(trip.myAnswer);
          setBudgetChosen(true);
        }
        setLoaded(true);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Не удалось загрузить анкету'));
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tripId]);

  const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);

  const once = useSingleFlight();
  const submit = () => once(async () => {
    setBusy(true);
    setError(null);
    try {
      await api.answer(tripId, answer, round);
      haptic.success();
      await askWriteAccess(); // чтобы бот прислал карточку с итогом
      back();
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'closed' || e.code === 'expired')) {
        toast(e.message);
        return back();
      }
      haptic.error();
      setError(e instanceof ApiError ? e.message : 'Не удалось сохранить ответ');
      setBusy(false);
    }
  });

  if (error && !loaded) return <p className="error-box center">{error}</p>;
  if (!dict || !loaded) return <Spinner />;

  return (
    <>
      <header className="stack">
        <h1 className="title">Ваши пожелания</h1>
        <p className="subtitle">{round
          ? 'Голосование уже идёт. Сразу проверим, подходят ли места под ваши условия. Если мест не останется, все смогут изменить ответы.'
          : '3 коротких вопроса. Остальные не увидят ваши ответы — только общий подбор.'}</p>
      </header>

      <section>
        <h2 className="section-title">Бюджет на человека</h2>
        <div className="card">
          <div className="chips" role="group" aria-label="Бюджет">
            {dict.budgets.map((b) => (
              <Chip
                key={String(b.value)}
                selected={budgetChosen && answer.budget === b.value}
                onClick={() => {
                  setBudgetChosen(true);
                  setAnswer({ ...answer, budget: b.value });
                }}
              >
                {b.label}
              </Chip>
            ))}
          </div>
        </div>
      </section>

      <section>
        <h2 className="section-title">Настроение · можно несколько</h2>
        <div className="card">
          <div className="chips" role="group" aria-label="Настроение">
            {dict.moods.map((m) => (
              <Chip key={m.key} selected={answer.moods.includes(m.key)} onClick={() => setAnswer({ ...answer, moods: toggle(answer.moods, m.key) })}>
                {m.label}
              </Chip>
            ))}
          </div>
          {answer.moods.length === 0 && <p className="hint">Ничего не выбрано — значит, всё равно</p>}
        </div>
      </section>

      <section>
        <h2 className="section-title">Удобные районы · можно несколько</h2>
        <div className="card">
          <div className="chips" role="group" aria-label="Районы">
            <Chip selected={answer.districts.length === 0} onClick={() => setAnswer({ ...answer, districts: [] })}>
              любой район
            </Chip>
            {dict.districts.map((d) => (
              <Chip
                key={d.key}
                selected={answer.districts.includes(d.key)}
                onClick={() => setAnswer({ ...answer, districts: toggle(answer.districts, d.key) })}
              >
                {d.label}
              </Chip>
            ))}
          </div>
        </div>
      </section>

      <section>
        <h2 className="section-title">Важно учесть · если есть</h2>
        <div className="card">
          <div className="chips" role="group" aria-label="Ограничения">
            {dict.constraints.map((c) => (
              <Chip
                key={c.key}
                selected={answer.constraints.includes(c.key)}
                onClick={() => setAnswer({ ...answer, constraints: toggle(answer.constraints, c.key) })}
              >
                {c.label}
              </Chip>
            ))}
          </div>
        </div>
      </section>

      {error && <p className="error-box">{error}</p>}

      <BottomBar hint={budgetChosen ? undefined : 'Выберите бюджет — это единственный обязательный вопрос'}>
        <button className="btn" disabled={!budgetChosen || busy} onClick={submit}>
          {busy ? 'Сохраняем…' : 'Готово'}
        </button>
      </BottomBar>
    </>
  );
}
