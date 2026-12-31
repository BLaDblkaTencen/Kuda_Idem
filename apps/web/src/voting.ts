type Member = { id: number };
type Option = { place: { id: number }; voters: Member[] };

export function votingSummary(participants: Member[], suggestions: Option[]) {
  // Анкета необязательна для голосования. Совпадения считаем один раз по Telegram ID.
  const voters = new Set(suggestions.flatMap((s) => s.voters.map((v) => v.id)));
  const people = new Set([...participants.map((p) => p.id), ...voters]);
  // Как на сервере, до первого голоса организатор может выбрать любое место.
  const max = Math.max(0, ...suggestions.map((s) => s.voters.length));
  const leaders = suggestions.filter((s) => s.voters.length === max).map((s) => s.place.id);
  return { voted: voters.size, people: people.size, tie: leaders.length > 1 ? leaders : null };
}
