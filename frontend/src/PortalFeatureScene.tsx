import { Icon } from './icons';
import { useT } from './i18n';

export default function PortalFeatureScene({ feature }: { feature: 'plan' | 'appointment' }) {
  const { lang } = useT();
  const be = lang === 'be';
  const t = (ru: string, bel: string) => be ? bel : ru;
  const plan = feature === 'plan';
  const title = plan ? t('Соберите свой план', 'Збярыце свой план') : t('Выберите время приёма', 'Выберыце час прыёму');
  const rows = plan
    ? [t('Найти нужную услугу', 'Знайсці патрэбную паслугу'), t('Сверить список документов', 'Зверыць спіс дакументаў'), t('Отметить, что уже готово', 'Адзначыць, што ўжо гатова')]
    : ['09:00', '12:00', '16:00'];

  return <section className="portal-feature" data-direction={plan ? 'left' : 'right'} aria-labelledby={`scene-${feature}`}>
    <div className="wrap portal-feature-inner">
      <div className="portal-feature-atmosphere" aria-hidden="true">
      <svg className="portal-feature-stream" viewBox="0 0 1200 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        {Array.from({ length: 15 }, (_, i) => <path key={i} d={`M-30 ${115 + i * 12} C285 ${-20 + i * 10}, 805 ${338 - i * 18}, 1230 ${118 + i * 14}`} />)}
      </svg>
      </div>
      <div className="portal-feature-copy">
        <h2 id={`scene-${feature}`}>{title}</h2>
        <p>{plan
          ? t('Сохраните услуги и отмечайте собранные документы в одном месте.', 'Захавайце паслугі і адзначайце сабраныя дакументы ў адным месцы.')
          : t('В демо-кабинете можно выбрать специалиста и проверить, как работает запись к врачу.', 'У дэма-кабінеце можна выбраць спецыяліста і праверыць, як працуе запіс да ўрача.')}</p>
        <a className="btn btn-outline" href={plan ? '#/plan' : '#/cabinet'}>
          {plan ? t('Открыть мой план', 'Адкрыць мой план') : t('Открыть демо-кабинет', 'Адкрыць дэма-кабінет')} <Icon name="arrow" size={18} />
        </a>
      </div>
      <div className="portal-feature-visual" aria-hidden="true">
        <div className="story-interface">
          <div className="story-interface-head">
            <Icon name={plan ? 'list' : 'clock'} size={22} />
            {plan ? t('Список документов', 'Спіс дакументаў') : t('Терапевт · Демо-запись', 'Тэрапеўт · Дэма-запіс')}
          </div>
          {rows.map((row, i) => <div key={row} className={`story-row${i === 1 ? ' story-ready' : ''}`}>
            <Icon name={plan ? (i === 2 ? 'doc' : 'check') : 'clock'} size={18} />{row}
          </div>)}
        </div>
      </div>
    </div>
  </section>;
}
