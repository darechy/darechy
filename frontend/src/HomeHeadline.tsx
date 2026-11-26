import { useEffect, useState } from 'react';

const slogans = {
  ru: ['Ясно и по шагам.', 'Документы под рукой.', 'С понятным планом.'],
  be: ['Ясна і па кроках.', 'Дакументы пад рукой.', 'З зразумелым планам.'],
};

export default function HomeHeadline({ be }: { be: boolean }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    let timers: number[] = [];
    const clear = () => timers.forEach(timer => window.clearTimeout(timer));
    const reset = () => {
      clear();
      setIndex(0);
      timers = preference.matches ? [] : [1, 2, 0].map((next, step) =>
        window.setTimeout(() => setIndex(next), (step + 1) * 1850),
      );
    };
    reset();
    preference.addEventListener('change', reset);
    return () => {
      clear();
      preference.removeEventListener('change', reset);
    };
  }, []);

  const lines = slogans[be ? 'be' : 'ru'];
  return <div className="home-headline">
    <div className="home-badges">
      <a className="home-college" href="https://mrk.bsuir.by/ru/">
        <img src="/mrk-logo.png" alt="" width="28" height="28" />
        {be ? 'Распрацавана ў МРК' : 'Разработано в МРК'}
      </a>
      <a className="home-release" href="#/chat">
        <img src="/veda-logo.svg" alt="" width="26" height="26" />
        {be ? 'Veda V4.2 выйшла!' : 'Veda V4.2 вышла!'}
      </a>
    </div>
    <h1 id="home-title" aria-label={be ? 'Дзяржпаслугі. Ясна і па кроках.' : 'Госуслуги. Ясно и по шагам.'}>
      {be ? 'Дзяржпаслугі.' : 'Госуслуги.'}
      <span className="home-slogans" aria-hidden="true">
        {lines.map((line, position) => <span key={line} className={position === index ? 'is-current' : undefined}>{line}</span>)}
      </span>
    </h1>
    <p>{be ? 'Знайдзіце паслугу або выберыце, што трэба аформіць.' : 'Найдите услугу или выберите, что нужно оформить.'}</p>
  </div>;
}
