import { Icon } from './icons';
import { useT } from './i18n';

export default function PortalWalkthrough() {
  const { lang } = useT();
  const be = lang === 'be';
  const t = (ru: string, bel: string) => be ? bel : ru;
  const steps = [
    { icon: 'search', title: t('Найдите свою услугу', 'Знайдзіце сваю паслугу'), description: t('Начните с того, что вам нужно оформить.', 'Пачніце з таго, што вам трэба аформіць.') },
    { icon: 'doc', title: t('Соберите документы', 'Збярыце дакументы'), description: t('Откройте список и отмечайте, что уже готово.', 'Адкрыйце спіс і адзначайце, што ўжо гатова.') },
    { icon: 'list', title: t('Следите за заявлением', 'Сачыце за заявай'), description: t('Попробуйте весь путь в демо-кабинете ДаРэчы.', 'Паспрабуйце ўвесь шлях у дэма-кабінеце ДаРэчы.') },
  ] as const;
  return <section className="portal-story" aria-labelledby="story-title">
    <div className="wrap story-stage">
      <div className="story-flanks" aria-hidden="true">
        {['left', 'right'].map(side => <svg key={side} className={`story-flank story-flank-${side}`} viewBox="0 0 420 360">
          {Array.from({ length: 13 }, (_, index) => <path key={index} d={`M-30 ${70 + index * 18} C95 ${-75 + index * 24}, 225 ${280 - index * 8}, 450 ${285 + index * 12}`} />)}
          <path className="story-flank-signal" pathLength={100} d="M-30 170 C95 60, 225 230, 450 330" />
        </svg>)}
      </div>
      <header className="story-head">
        <h2 id="story-title">{t('От вопроса до результата', 'Ад пытання да выніку')}</h2>
        <a href="#/cabinet">{t('Открыть демо-кабинет', 'Адкрыць дэма-кабінет')} <Icon name="arrow" size={18} /></a>
      </header>
      <div className="story-viewport">
        <div className="story-track">
          {steps.map((step, index) => <article key={step.icon} className="story-panel">
            <div className="story-copy">
              <span className="story-count">{index + 1} / {steps.length}</span>
              <h3>{step.title}</h3>
              <p>{step.description}</p>
            </div>
            <div className="story-interface">
              <div className="story-interface-head">
                <Icon name={step.icon} size={22} />
                {index === 0 ? t('Каталог услуг', 'Каталог паслуг') : index === 1 ? t('Мой список', 'Мой спіс') : t('Демо-кабинет', 'Дэма-кабінет')}
              </div>
              {index === 0 && <>
                <p className="story-query"><Icon name="search" size={18} /> {t('Родился ребёнок', 'Нарадзілася дзіця')}</p>
                <p className="story-row">{t('Регистрация рождения', 'Рэгістрацыя нараджэння')} <Icon name="arrow" size={18} /></p>
                <p className="story-row">{t('Пособие при рождении', 'Дапамога пры нараджэнні')} <Icon name="arrow" size={18} /></p>
              </>}
              {index === 1 && <>
                <p className="story-row is-done"><Icon name="check" size={18} /> {t('Документ, удостоверяющий личность', 'Дакумент, які сведчыць асобу')}</p>
                <p className="story-row is-done"><Icon name="check" size={18} /> {t('Заявление', 'Заява')}</p>
                <p className="story-row"><Icon name="doc" size={18} /> {t('Документы по выбранной услуге', 'Дакументы па выбранай паслузе')}</p>
              </>}
              {index === 2 && <>
                <p className="story-row is-done"><Icon name="check" size={18} /> {t('Подано', 'Пададзена')}</p>
                <p className="story-row is-done"><Icon name="check" size={18} /> {t('На рассмотрении', 'На разглядзе')}</p>
                <p className="story-row story-ready"><Icon name="check" size={18} /> {t('Готово', 'Гатова')}</p>
              </>}
            </div>
          </article>)}
        </div>
      </div>
      <div className="story-progress" aria-hidden="true"><span /></div>
    </div>
  </section>;
}
