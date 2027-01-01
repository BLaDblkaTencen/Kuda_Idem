import { expect, it } from 'vitest';
import { votingSummary } from './voting';

const member = (id: number) => ({ id });
const option = (id: number, ...votes: number[]) => ({ place: { id }, voters: votes.map(member) });

it('считает ответивших и проголосовавших без анкеты по одному разу', () => {
  const answers = [member(2), member(3)];
  expect(votingSummary(answers, [option(10, 1, 2)])).toMatchObject({ voted: 2, people: 3 });
  expect(votingSummary(answers, [option(10, 1, 2), option(20, 3)])).toMatchObject({ voted: 3, people: 3 });
});

it('пересчитывает лидеров при смене голоса и снимает ничью при появлении победителя', () => {
  const tie = (...options: ReturnType<typeof option>[]) => votingSummary([], options).choices;
  expect(votingSummary([], [option(10, 1), option(20, 2)]).reason).toBe('tie');
  expect(tie(option(10, 1), option(20, 2), option(30))).toEqual([10, 20]);
  expect(tie(option(10), option(20, 2), option(30, 1))).toEqual([20, 30]);
  expect(tie(option(10), option(20, 2), option(30, 1, 3))).toBeNull();
});

it('без голосов оставляет все варианты для выбора организатором', () => {
  expect(votingSummary([member(2)], [option(10), option(20)])).toEqual({
    voted: 0, people: 1, choices: [10, 20], reason: 'no_votes',
  });
  expect(votingSummary([], [option(10)]).choices).toBeNull();
});
