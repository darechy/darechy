import { useContext, useEffect, useState } from 'react';

import { LangCtx } from './i18n';

const phrases = {
  ru: [
    'Думаю',
    'Шевелю извилинами',
    'Обдумываю ответ',
    'Бормочу про себя',
    'Собираю мысли',
    'Прикидываю, как объяснить проще',
    'Подбираю слова',
  ],
  be: [
    'Думаю',
    'Варушу звілінамі',
    'Абдумваю адказ',
    'Мармышу сабе пад нос',
    'Збіраю думкі',
    'Думаю, як патлумачыць прасцей',
    'Падбіраю словы',
  ],
};

export default function ThinkingStatus() {
  const { lang } = useContext(LangCtx);
  const [step, setStep] = useState(0);
  const options = phrases[lang];

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) setStep((prev) => (prev + 1) % options.length);
    }, 2300);
    return () => window.clearInterval(timer);
  }, [options]);

  return (
    <div className='msg msg-bot msg-thinking'>
      <span className='thinking-pulse' aria-hidden='true' />
      <span className='thinking-status-announcement' role='status'>{options[0]}…</span>
      <span aria-hidden='true'>{options[step]}…</span>
    </div>
  );
}
