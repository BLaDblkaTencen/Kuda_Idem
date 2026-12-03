import { createHash } from 'node:crypto';
import type { Api } from 'grammy';

// Как бот выглядит в Telegram: имя, описания и меню команд. Бот сам приводит себя к этим текстам
// при запуске — в @BotFather их вводить не нужно. Аватарку, картинку описания и «главное
// мини-приложение» Bot API менять не умеет — они настраиваются в @BotFather вручную.

export const BOT_NAME = 'Куда идём?';

/** В профиле бота и в превью ссылки на него. До 120 символов. */
export const BOT_SHORT_DESCRIPTION =
  'Соберите друзей и выберите, куда пойти в Севастополе: каждый ответит на 4 вопроса, а бот подберёт места для всех.';

function describeBot(surveyStep: string): string {
  return [
    'Помогаю компании быстро решить, куда пойти в Севастополе.',
    '',
    '1. Выберите день и время и отправьте приглашение в чат друзей.',
    `2. ${surveyStep}`,
    '3. Я подбираю 5 мест, которые подойдут всем, — вы голосуете.',
    '4. Итог приходит каждому в личку: место, время и маршрут.',
  ].join('\n');
}

/** В пустом чате с ботом, над кнопкой «Начать». До 512 символов. */
export const BOT_DESCRIPTION = describeBot('Каждый отвечает на 4 коротких вопроса: бюджет, настроение, район.');

/** Ответ на /help с подсказкой, как начать. */
export const HELP_TEXT = `${describeBot(
  'Каждый отвечает на 3 коротких вопроса о бюджете, настроении и удобных районах. Если есть ограничения, укажите их отдельно.',
)}\n\nЧтобы начать, нажмите «Собрать вылазку» или кнопку «Куда идём?» слева от поля ввода.`;

export const BOT_COMMANDS = [
  { command: 'start', description: 'Собрать вылазку' },
  { command: 'help', description: 'Как это работает' },
];

/** Отпечаток текстов профиля: если не менялся с прошлого запуска, Telegram можно не спрашивать. */
export const PROFILE_VERSION = createHash('sha256')
  .update(JSON.stringify([BOT_NAME, BOT_SHORT_DESCRIPTION, BOT_DESCRIPTION, BOT_COMMANDS]))
  .digest('hex')
  .slice(0, 16);

/**
 * Обновляет только то, что отличается: Telegram строго ограничивает частоту смены имени,
 * поэтому сначала читаем текущее значение. Ошибка здесь не мешает работе бота.
 */
export async function syncBotProfile(api: Api): Promise<string[]> {
  const changed: string[] = [];
  await Promise.all([
    api.getMyName().then(async ({ name }) => {
      if (name !== BOT_NAME) await api.setMyName(BOT_NAME).then(() => changed.push('имя'));
    }),
    api.getMyShortDescription().then(async ({ short_description }) => {
      if (short_description !== BOT_SHORT_DESCRIPTION) {
        await api.setMyShortDescription(BOT_SHORT_DESCRIPTION).then(() => changed.push('короткое описание'));
      }
    }),
    api.getMyDescription().then(async ({ description }) => {
      if (description !== BOT_DESCRIPTION) await api.setMyDescription(BOT_DESCRIPTION).then(() => changed.push('описание'));
    }),
    api.getMyCommands().then(async (current) => {
      const same =
        current.length === BOT_COMMANDS.length &&
        current.every((c, i) => c.command === BOT_COMMANDS[i]!.command && c.description === BOT_COMMANDS[i]!.description);
      if (!same) await api.setMyCommands(BOT_COMMANDS).then(() => changed.push('команды'));
    }),
  ]);
  return changed;
}
