import { useState } from 'react';
import { Icon } from './icons';

const sites = [
  { url: 'https://portal.gov.by/', ru: 'Единый портал электронных услуг', be: 'Адзіны партал электронных паслуг' },
  { url: 'https://pravo.by/', ru: 'Национальный правовой портал', be: 'Нацыянальны прававы партал' },
  { url: 'https://nalog.gov.by/', ru: 'Министерство по налогам и сборам', be: 'Міністэрства па падатках і зборах' },
  { url: 'https://president.gov.by/', ru: 'Портал Президента Беларуси', be: 'Партал Прэзідэнта Беларусі' },
];

export default function OfficialSites({ be }: { be: boolean }) {
  const [paused, setPaused] = useState(false);

  return <section className="wrap official-sites" aria-labelledby="official-title">
    <div className="official-heading">
      <h2 id="official-title">{be ? 'Афіцыйныя сайты Беларусі' : 'Официальные сайты Беларуси'}</h2>
      <button type="button" className="btn btn-outline official-pause" aria-pressed={paused} onClick={() => setPaused(value => !value)}>
        {paused ? (be ? 'Працягнуць' : 'Продолжить') : (be ? 'Паўза' : 'Пауза')}
      </button>
    </div>
    <div className="official-viewport" data-paused={paused}>
      <div className="official-track">
        {[false, true].map(copy => <ul key={String(copy)} className="official-group" aria-hidden={copy || undefined}>
          {sites.map(site => <li key={site.url}>
            <a className="official-link" href={site.url} tabIndex={copy ? -1 : undefined}>
              <span><small>{new URL(site.url).hostname}</small>{be ? site.be : site.ru}</span>
              <Icon name="external" size={20} />
            </a>
          </li>)}
        </ul>)}
      </div>
    </div>
  </section>;
}
