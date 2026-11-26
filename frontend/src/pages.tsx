import { useContext, useEffect, useMemo, useState } from 'react';

import type { Service } from './api';
import { AppCtx } from './context';
import type { AsyncState } from './hooks';
import { SITUATIONS, useT } from './i18n';
import { Icon, situationIcon } from './icons';
import PortalFeatureScene from './PortalFeatureScene';
import PortalWalkthrough from './PortalWalkthrough';
import VedaMark from './VedaMark';
import HomeHeadline from './HomeHeadline';
import { useU } from './ui';

// В данных бывают заглушки с «❗»: убираем знак, текст оставляем.
const clean = (s: string): string => s.replace(/^[\s\u2757\u203C\u26A0\uFE0F]+/, '');

// Путь от главной до текущей страницы.
function BackBar({ trail }: { trail?: { href?: string; label: string } }) {
  const { t } = useT();
  return (
    <div className='backbar'>
      <div className='wrap backbar-row'>
        <a className='backbar-link' href='#/'>
          <span className='backbar-ic'>
            <Icon name='back' size={20} />
          </span>
          <span>{t('home')}</span>
        </a>
        {trail &&
          (trail.href ? (
            <a className='backbar-trail' href={trail.href}>
              {trail.label}
            </a>
          ) : (
            <span className='backbar-trail'>{trail.label}</span>
          ))}
      </div>
    </div>
  );
}

export function Status({ state }: { state: AsyncState<unknown> }) {
  const { t } = useT();
  if (state.kind === 'loading') return <p className='status'>{t('loading')}</p>;
  if (state.kind === 'error') {
    return (
      <div className='status status-error' role='alert'>
        <strong>{t('api_err')}</strong> ({state.message}). <code>{t('api_hint')}</code>
      </div>
    );
  }
  return null;
}

export function useSituationCards() {
  const { lang } = useT();
  const { situations } = useContext(AppCtx);
  const apiIds = new Set(situations.kind === 'ok' ? situations.data.map((s) => s.id) : []);
  const extra = situations.kind === 'ok' ? situations.data.filter((s) => !SITUATIONS.some((m) => m.id === s.id)) : [];
  return [
    ...SITUATIONS.map((m) => ({ id: m.id, title: m[lang].title, hint: m[lang].hint, active: apiIds.has(m.id) })),
    ...extra.map((s) => ({ id: s.id, title: s.title, hint: '', active: true })),
  ];
}

function ServiceCard({ service }: { service: Service }) {
  const { t } = useT();
  return (
    <article className='svc'>
      <a className='svc-link' href={`#/service/${encodeURIComponent(service.id)}`}>
        <h3>{service.title}</h3>
      </a>
      <div className='svc-body'>
        <p>{service.summary}</p>
      </div>
      <div className='svc-foot'>
        <dl>
          <div>
            <dt>{t('amount')}</dt>
            <dd>{clean(service.amount)}</dd>
          </div>
          <div>
            <dt>{t('deadline')}</dt>
            <dd>{clean(service.deadline)}</dd>
          </div>
        </dl>
      </div>
    </article>
  );
}

/* ---------- Главная ---------- */

export function Home() {
  const { t, lang } = useT();
  const u = useU();
  const { services, situations } = useContext(AppCtx);
  const cards = useSituationCards().sort((a, b) => Number(b.active) - Number(a.active));
  const [search, setSearch] = useState('');
  const [showAllServices, setShowAllServices] = useState(false);
  const query = search.trim().toLowerCase();

  const filtered = useMemo(() => {
    if (services.kind !== 'ok') return [];
    if (!query) return services.data;
    return services.data.filter((s) => `${s.title} ${s.summary} ${s.who}`.toLowerCase().includes(query));
  }, [services, query]);

  const previewing = !query && !showAllServices;
  const visibleServices = previewing ? filtered.slice(0, 3) : filtered;
  const hasMoreServices = filtered.length > 3;

  return (
    <>
      <section className='home-stage' aria-labelledby='home-title'>
        {['home-streams', 'home-streams home-streams-upper'].map(className => (
          <svg key={className} className={className} viewBox='0 0 1200 380' preserveAspectRatio='xMidYMax slice' aria-hidden='true'>
            {Array.from({ length: 17 }, (_, index) => {
              const path = `M-60 ${360 + index * 9} C230 ${320 - index * 13}, 725 ${230 - index * 10}, 1260 ${120 + index * 18}`;
              return <g key={index}>
                <path d={path} />
                {index % 2 === 0 && <path className='home-stream-particle' style={{ animationDelay: `-${index * 0.8}s` }} d={path} pathLength={100} />}
              </g>;
            })}
          </svg>
        ))}
        <div className='wrap home-start'>
        <HomeHeadline be={lang === 'be'} />
        <form className='home-catalog' role='search' onSubmit={(event) => {
          event.preventDefault();
          const heading = document.getElementById('services-title');
          if (window.location.hash === '#/services') heading?.scrollIntoView();
          else window.location.hash = '/services';
          heading?.focus({ preventScroll: true });
        }}>
          <label htmlFor='catalog-quick'>{lang === 'be' ? 'Каталог паслуг' : 'Каталог услуг'}</label>
          <div className='home-catalog-row'>
            <input id='catalog-quick' type='search' value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('search_ph')} />
            <button className='btn btn-primary' type='submit'><Icon name='search' size={17} />{lang === 'be' ? 'Знайсці' : 'Найти'}</button>
          </div>
          <a href='#/services' onClick={() => { setSearch(''); setShowAllServices(true); }}>{lang === 'be' ? 'Усе паслугі' : 'Все услуги'} <Icon name='arrow' size={16} /></a>
        </form>
        <a className='home-scroll-link' href='#/situations'>
          {t('sit_title')} <Icon name='down' size={17} />
        </a>
        </div>
      </section>

      <section className='wrap section public-section' id='situations' aria-labelledby='situations-title'>
        <div className='sec-head'>
          <h2 id='situations-title'>{t('sit_title')}</h2>
          <p>{t('sit_sub')}</p>
        </div>
        <Status state={situations} />
        <div className='tiles'>
          {cards.map((card) => {
            const body = (
              <>
                <span className='tile-ic'>
                  <Icon name={situationIcon(card.id)} size={30} />
                </span>
                <span className='tile-txt'>
                  <span className='tile-title'>{card.title}</span>
                  {card.hint && <span className='tile-hint'>{card.hint}</span>}
                </span>
                {card.active ? (
                  <span className='tile-go'>
                    <Icon name='arrow' size={22} />
                  </span>
                ) : (
                  <span className='tile-soon'>{t('soon')}</span>
                )}
              </>
            );
            return card.active ? (
              <a key={card.id} className='tile' href={`#/situation/${encodeURIComponent(card.id)}`}>
                {body}
              </a>
            ) : (
              <div key={card.id} className='tile tile-off' aria-disabled='true'>
                {body}
              </div>
            );
          })}
        </div>
      </section>

      <section className='wrap section public-section' id='services' aria-labelledby='services-title'>
        <div className='sec-head'>
          <h2 id='services-title' tabIndex={-1}>{t('svc_title')}</h2>
          <p>{t('svc_sub')}</p>
        </div>
        <Status state={services} />
        {services.kind === 'ok' && (
          <>
            <div className='search'>
              <input type='search' value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('search_ph')} aria-label={t('search_ph')} />
              {query && (
                <span className='muted'>
                  {t('found')}: {filtered.length}
                </span>
              )}
            </div>
            {filtered.length === 0 ? (
              <p className='status' role='status'>{t('nothing')}</p>
            ) : (
              <div className={`svc-list public-services${previewing ? ' is-preview' : ''}`} id='services-list'>
                {visibleServices.map((service) => <ServiceCard key={service.id} service={service} />)}
              </div>
            )}
            {!query && hasMoreServices && (
              <button className='btn btn-outline services-expand' type='button' aria-expanded={showAllServices} aria-controls='services-list' onClick={() => {
                if (showAllServices) document.getElementById('services-title')?.focus();
                setShowAllServices(!showAllServices);
              }}>
                {showAllServices ? (lang === 'be' ? 'Згарнуць каталог' : 'Свернуть каталог') : (lang === 'be' ? `Усе паслугі (${filtered.length})` : `Все услуги (${filtered.length})`)}
                <Icon name='down' size={18} />
              </button>
            )}
          </>
        )}
      </section>
      <section className='hero public-hero assistant-chapter' aria-labelledby='assistant-title'>
        <div className='veda-chapter-stage'>
          <div className='assistant-light' aria-hidden='true' />
        <div className='wrap hero-grid'>
          <header className='hero-title'>
            <h2 id='assistant-title'>{lang === 'be' ? 'Спытаць асістэнта' : 'Спросить ассистента'}</h2>
            <p className='hero-sub'>{t('hero_sub')}</p>
            <a className='veda-go' href='#/chat'>
              {lang === 'be' ? 'Адкрыць чат' : 'Открыть чат'} <Icon name='arrow' size={24} />
            </a>
          </header>
          <div className='veda-signature'>
            <VedaMark assembly />
            <p>Veda V4.2</p>
          </div>
        </div>
        </div>
      </section>

      <PortalFeatureScene feature="plan" />
      <PortalWalkthrough />
      <PortalFeatureScene feature="appointment" />
      <div className='wrap home-principles'>
          <aside className='principles' aria-label={t('principles')}>
            <h2>{t('principles')}</h2>
            <ul>
              {[1, 2, 3, 4, 5].map((n) => (
                <li key={n}>
                  <span className='check'>
                    <Icon name='check' size={18} />
                  </span>
                  <div>
                    <h3>{n > 3 ? u(`p${n}_t`) : t(`p${n}_t`)}</h3>
                    <p>{n > 3 ? u(`p${n}_d`) : t(`p${n}_d`)}</p>
                  </div>
                </li>
              ))}
            </ul>
          </aside>
      </div>

    </>
  );
}

/* ---------- Страница услуги ---------- */

function useChecked(id: string) {
  const key = `darechy:check:${id}`;
  const read = (): number[] => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? '[]') as number[];
    } catch {
      return [];
    }
  };
  const [done, setDone] = useState<number[]>(read);
  useEffect(() => {
    setDone(read());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const toggle = (index: number) =>
    setDone((prev) => {
      const next = prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index];
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // приватный режим: просто не сохраняем
      }
      return next;
    });
  return { done, toggle };
}

export function NotFound() {
  const { t } = useT();
  return (
    <>
      <BackBar />
      <section className='wrap section public-page'>
        <h1 className='page-title'>{t('notfound')}</h1>
        <p className='muted'>{t('notfound_d')}</p>
      </section>
    </>
  );
}

function ServiceView({ service }: { service: Service }) {
  const { t, lang } = useT();
  const { situations, openAssistant } = useContext(AppCtx);
  const { done, toggle } = useChecked(service.id);
  const total = service.checklist.length;
  const count = done.filter((i) => i < total).length;
  const percent = total ? Math.round((count / total) * 100) : 0;
  const parent = situations.kind === 'ok' ? situations.data.find((s) => s.service_ids.includes(service.id)) : undefined;
  const parentMeta = parent ? SITUATIONS.find((m) => m.id === parent.id) : undefined;

  return (
    <>
      <BackBar
        trail={parent ? { href: `#/situation/${encodeURIComponent(parent.id)}`, label: parentMeta ? parentMeta[lang].title : parent.title } : undefined}
      />
      <article className='wrap section page public-page'>
        <header className='page-head'>
          <h1 className='page-title'>{service.title}</h1>
          <p className='lead'>{service.summary}</p>
          <div className='page-actions'>
            <button className='btn btn-primary' type='button' onClick={() => openAssistant({ serviceId: service.id })}>
              {t('ask_service')}
            </button>
            <button className='btn btn-outline' type='button' onClick={() => window.print()}>
              {t('print')}
            </button>
          </div>
        </header>

        <dl className='facts'>
          <div>
            <dt>{t('who')}</dt>
            <dd>{clean(service.who)}</dd>
          </div>
          <div>
            <dt>{t('amount')}</dt>
            <dd>{clean(service.amount)}</dd>
          </div>
          <div>
            <dt>{t('deadline')}</dt>
            <dd>{clean(service.deadline)}</dd>
          </div>
        </dl>

        <section className='page-body' aria-labelledby='docs-h'>
          <div className='docs-head'>
            <h2 id='docs-h'>{t('docs')}</h2>
            <span className='muted'>
              {count}/{total} {t('collected')}
            </span>
          </div>
          <div className='progress' role='progressbar' aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${percent}%` }} />
          </div>
          <ul className='checklist'>
            {service.checklist.map((row, index) => {
              const checked = done.includes(index);
              return (
                <li key={index} className={checked ? 'is-done' : ''}>
                  <label>
                    <input type='checkbox' checked={checked} onChange={() => toggle(index)} />
                    <span className='box' aria-hidden='true' />
                    <span>
                      <strong>{clean(row.item)}</strong>
                      <small>{clean(row.where)}</small>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          <h2>{t('sources')}</h2>
          <ul className='sources'>
            {service.sources.map((source, index) => (
              <li key={index}>
                <span className='src-ic'>
                  <Icon name='doc' size={20} />
                </span>
                <div>
                  {source.url ? (
                    <a href={source.url} target='_blank' rel='noreferrer'>
                      {clean(source.title)} ↗
                    </a>
                  ) : (
                    <span className='src-title'>{clean(source.title)}</span>
                  )}
                  {source.point && <small>{clean(source.point)}</small>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      </article>
    </>
  );
}

export function ServicePage({ id }: { id: string }) {
  const { services } = useContext(AppCtx);
  if (services.kind !== 'ok') {
    return (
      <section className='wrap section'>
        <Status state={services} />
      </section>
    );
  }
  const service = services.data.find((s) => s.id === id);
  return service ? <ServiceView service={service} /> : <NotFound />;
}

/* ---------- Страница ситуации ---------- */

export function SituationPage({ id }: { id: string }) {
  const { t, lang } = useT();
  const u = useU();
  const { services, situations, openAssistant } = useContext(AppCtx);

  if (situations.kind !== 'ok' || services.kind !== 'ok') {
    return (
      <section className='wrap section'>
        <Status state={situations.kind !== 'ok' ? situations : services} />
      </section>
    );
  }
  const situation = situations.data.find((s) => s.id === id);
  if (!situation) return <NotFound />;

  const meta = SITUATIONS.find((m) => m.id === id);
  const title = meta ? meta[lang].title : situation.title;
  const steps = situation.service_ids
    .map((sid) => services.data.find((s) => s.id === sid))
    .filter((s): s is Service => s !== undefined);

  return (
    <>
      <BackBar trail={{ label: title }} />
      <article className='wrap section page public-page'>
        <header className='page-head'>
          <p className='route-label'>{t('route')}</p>
          <h1 className='page-title'>{title}</h1>
          {meta && <p className='lead'>{meta[lang].hint}</p>}
        </header>

        <ol className='route'>
          {steps.map((service, index) => (
            <li key={service.id}>
              <span className='route-n'>{index + 1}</span>
              <div className='route-card'>
                <h2>{service.title}</h2>
                <p>{service.summary}</p>
                <p className='route-meta'>
                  <span>
                    {t('amount')}: {clean(service.amount)}
                  </span>
                  <span>
                    {t('deadline')}: {clean(service.deadline)}
                  </span>
                </p>
                <a href={`#/service/${encodeURIComponent(service.id)}`}>{t('open_service')} →</a>
              </div>
            </li>
          ))}
          <li className='route-end'>
            <span className='route-n'>?</span>
            <div className='route-ask'>
              <div>
                <h3>{u('s_help_t')}</h3>
                <p>{u('s_help_d')}</p>
              </div>
              <button className='btn btn-primary' type='button' onClick={() => openAssistant({ text: title })}>
                {t('nav_ask')}
              </button>
            </div>
          </li>
        </ol>
      </article>
    </>
  );
}
