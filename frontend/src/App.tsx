import CookieNotice from './CookieNotice';
import OfficialSites from './OfficialSites';
import News from "./News";
import { flushSync } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import Assistant, { type AssistantRequest } from './Assistant';
import { fetchServices, fetchSituations, getToken, type Service } from './api';
import { localizeService } from './catalog_be';
import { AppCtx, type OpenAssistantOptions } from './context';
import { useAsync, type AsyncState } from './hooks';
import { LangCtx, useT, type Lang } from './i18n';
import { BrandMark } from './icons';
import { KioskApp } from './Kiosk';
import NearbyMap from './NearbyMap';
import { Home, NotFound, ServicePage, SituationPage } from './pages';
import PlansPage, { importLocalPlans } from './Plans';
import DemoCabinet from './DemoCabinet';
import AccountDialog, { type AccountMode } from './AccountDialog';
import { useRoute } from './router';
import { stopSpeaking } from './speech';
import { useU } from './ui';

import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';

gsap.registerPlugin(useGSAP, ScrollTrigger);

const IDLE_MS = 90_000;
const WARN_MS = 30_000;
const PARAMS = new URLSearchParams(window.location.search);
const KIOSK = PARAMS.get('kiosk') === '1';
// Тест слайдера: открыть сайт с ?stub=1 – к каталогу подмешивается четвёртая услуга. Без параметра её нет.
const STUB_ON = PARAMS.get('stub') === '1';

const STUB_SERVICE: Service = {
  id: 'stub-demo',
  title: 'Тестовая услуга (заглушка)',
  situation: 'demo',
  summary: 'Демо-карточка для проверки слайдера на главной. В каталоге бэкенда её нет, появляется только при ?stub=1.',
  who: 'Только для проверки интерфейса.',
  amount: 'Без выплаты',
  deadline: 'Не применяется',
  checklist: [
    { item: 'Первый документ для проверки галочки', where: 'у вас' },
    { item: 'Второй документ', where: 'исполком' },
  ],
  sources: [{ title: 'Тестовый источник для проверки верстки', url: 'https://pravo.by', point: 'пункт 1 демо-акта' }],
};

// Убираем ведущие «❗» из данных бэкенда: эмодзи в интерфейсе не используем.
const strip = (s: string): string => s.replace(/^[\s\u2757\u203C\u26A0\uFE0F]+/, '');

const cleanService = (s: Service): Service => ({
  ...s,
  title: strip(s.title),
  summary: strip(s.summary),
  who: strip(s.who),
  amount: strip(s.amount),
  deadline: strip(s.deadline),
  checklist: s.checklist.map((row) => ({ item: strip(row.item), where: strip(row.where) })),
  sources: s.sources.map((src) => ({ ...src, title: strip(src.title), point: src.point ? strip(src.point) : src.point })),
});

function storedLang(): Lang {
  try {
    return localStorage.getItem('darechy:lang') === 'be' ? 'be' : 'ru';
  } catch {
    return 'ru';
  }
}

function Shell() {
  const { t, lang, setLang } = useT();
  const u = useU();
  const { route, hash } = useRoute();
  const mainRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [accountMode, setAccountMode] = useState<AccountMode | null>(null);
  const [signedIn, setSignedIn] = useState(() => Boolean(getToken()));
  const [authVersion, setAuthVersion] = useState(0);
  useEffect(() => {
    if (route.name === 'plan' && route.register && !signedIn) setAccountMode('register');
  }, [route, signedIn]);
  const closeAccount = () => {
    setAccountMode(null);
    if (route.name === 'plan' && route.register) window.location.hash = '/plan';
  };
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const update = () => {
      const floating = header.dataset.floating === 'true';
      const scroll = window.scrollY;
      const detached = scroll > (floating ? 12 : 40);
      if (floating !== detached || !header.dataset.floating) header.dataset.floating = String(detached);
      const chapter = document.querySelector('.assistant-chapter')?.getBoundingClientRect();
      const center = header.offsetHeight / 2 + 8;
      const dark = detached && !!chapter && chapter.top < center && chapter.bottom > center;
      if (header.dataset.dark !== String(dark)) header.dataset.dark = String(dark);
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, [route.name]);
  useGSAP((_, contextSafe) => {
    const main = mainRef.current;
    if (!main || !contextSafe || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (route.name !== 'home') {
      const intro = main.querySelector('.page-head, .plan-head');
      if (intro) gsap.from(intro, { y: 14, opacity: 0.65, duration: 0.48, ease: 'power3.out', clearProps: 'opacity,transform' });
    } else if (!route.section) {
      gsap.from(main.querySelectorAll('.home-start h1, .home-catalog'), {
        y: 16, opacity: 0.8, stagger: 0.12, duration: 0.65, ease: 'expo.out', clearProps: 'opacity,transform',
      });
    }
    const streams = main.querySelectorAll('.home-streams');
    if (streams.length) gsap.to(streams, {
      yPercent: index => index === 0 ? 34 : -25, ease: 'none',
      scrollTrigger: { trigger: '.home-stage', start: 'top top', end: 'bottom top', scrub: true },
    });
    const chapter = main.querySelector<HTMLElement>('.assistant-chapter');
    const light = chapter?.querySelector('.assistant-light');
    const stage = chapter?.querySelector<HTMLElement>('.veda-chapter-stage');
    const title = chapter?.querySelector('.hero-title');
    const motion = gsap.matchMedia();
    let resize: ResizeObserver | undefined;
    if (chapter && light && stage && title) {
      gsap.fromTo(light, { xPercent: -26, yPercent: 14, rotate: -18 }, {
        xPercent: 24, yPercent: -20, rotate: 8, ease: 'none',
        scrollTrigger: { trigger: chapter, start: 'top bottom', end: 'bottom top', scrub: 0.65 },
      });
      const mark = stage.querySelector<HTMLElement>('.veda-assembly');
      const shellLight = mark?.querySelector('.veda-mark-light');
      const pieces = mark?.querySelectorAll('[data-veda-piece]');
      const name = stage.querySelector('.veda-signature p');
      if (mark && shellLight && pieces?.length === 3 && name) {
        motion.add('(min-height: 560px) and (prefers-reduced-motion: no-preference)', () => {
          const layout = () => stage.style.setProperty('--veda-header', `${headerRef.current?.offsetHeight ?? 0}px`);
          const travel = () => Math.round(Math.min(1080, Math.max(650, innerHeight * 1.03)));
          chapter.setAttribute('data-veda-presentation', 'true');
          layout();
          const center = () => {
            const box = mark.getBoundingClientRect();
            const frame = stage.getBoundingClientRect();
            return { x: frame.left + frame.width / 2 - box.left - box.width / 2, y: frame.top + frame.height * 0.43 - box.top - box.height / 2 };
          };
          let origin = center();
          const timeline = gsap.timeline({
            scrollTrigger: {
              trigger: chapter,
              start: () => `top ${stage.style.getPropertyValue('--veda-header')}`,
              end: () => `+=${travel()}`,
              scrub: 0.5,
              invalidateOnRefresh: true,
              onRefreshInit: () => {
                layout();
                chapter.style.setProperty('--veda-travel', `${travel()}px`);
                const offset = { x: Number(gsap.getProperty(mark, 'x')) || 0, y: Number(gsap.getProperty(mark, 'y')) || 0 };
                const current = center();
                origin = { x: current.x + offset.x, y: current.y + offset.y };
              },
            },
          });
          chapter.style.setProperty('--veda-travel', `${travel()}px`);
          timeline.fromTo(mark, { x: () => origin.x, y: () => origin.y }, {
            x: 0, y: 0, duration: 0.32, ease: 'power2.inOut',
          }, 0.67);
          timeline.fromTo(mark, { '--veda-shell': 0 }, { '--veda-shell': 1, duration: 0.21, ease: 'sine.inOut' }, 0.74);
          timeline.fromTo(mark, { '--veda-ink': '#ffffff' }, { '--veda-ink': '#5546f5', duration: 0.16, ease: 'sine.inOut' }, 0.82);

          const entry = [
            { side: -1, x: 160, y: 132, altitude: 0.19, rotation: 28 },
            { side: 1, x: 197, y: 191, altitude: 0.38, rotation: -28 },
            { side: -1, x: 123, y: 191, altitude: 0.65, rotation: 30 },
          ];
          const fromEdge = (index: number) => {
            const flight = entry[index];
            const frame = stage.getBoundingClientRect();
            const scale = (mark.querySelector('svg')?.getBoundingClientRect().width ?? 0) / 320 || 1;
            const edge = Math.min(110 * scale + 8, frame.width * 0.22);
            const centerX = flight.side < 0 ? edge : frame.width - edge;
            return {
              x: (centerX - frame.width / 2) / scale - (flight.x - 160),
              y: (frame.height * (flight.altitude - 0.43)) / scale - (flight.y - 160),
            };
          };
          pieces.forEach((piece, index) => {
            const delay = index * 0.045;
            gsap.set(piece, { svgOrigin: '160 160' });
            timeline.fromTo(piece, {
              x: () => fromEdge(index).x, y: () => fromEdge(index).y, rotation: entry[index].rotation, opacity: 0,
            }, {
              x: 0, y: 0, rotation: 0, opacity: 1, duration: 0.43, ease: 'power2.out',
            }, delay);
            const trail = piece.querySelector('[data-veda-trail]');
            if (trail) {
              const drift = entry[index].side * 92;
              timeline.fromTo(trail, { x: 0, y: 0 }, { x: drift, y: index === 0 ? -30 : 21, duration: 0.44, ease: 'sine.out' }, delay);
              timeline.fromTo(trail, { opacity: 1 }, { opacity: 0, duration: 0.16, ease: 'sine.out' }, 0.25 + delay);
            }
          });
          timeline.fromTo(mark, { '--veda-bloom': 0 }, {
            '--veda-bloom': 1, duration: 0.032, ease: 'power2.out',
          }, 0.52);
          timeline.to(mark, { '--veda-bloom': 0, duration: 0.105, ease: 'sine.out' }, 0.552);
          timeline.fromTo([title, name], { opacity: 0.12, y: 24 }, { opacity: 1, y: 0, duration: 0.23, ease: 'power2.out' }, 0.76);
          timeline.fromTo(shellLight, { opacity: 0 }, { opacity: 1, duration: 0.19 }, 0.81);
          return () => {
            chapter.removeAttribute('data-veda-presentation');
            chapter.style.removeProperty('--veda-travel');
            stage.style.removeProperty('--veda-header');
          };
        });
      }
      resize = new ResizeObserver(() => ScrollTrigger.refresh());
      resize.observe(main);
    }

    main.querySelectorAll<HTMLElement>('.portal-feature').forEach(section => {
      const direction = section.dataset.direction === 'left' ? -1 : 1;
      const visual = section.querySelector('.portal-feature-visual');
      const lines = section.querySelector('.portal-feature-stream');
      if (!visual || !lines) return;
      const scene = gsap.timeline({
        scrollTrigger: { trigger: section, start: 'top bottom', end: 'bottom top', scrub: 0.56 },
      });
      scene.fromTo(visual, { xPercent: direction * 62, rotate: direction * 7, opacity: 0 }, {
        xPercent: 0, rotate: 0, opacity: 1, duration: 0.36, ease: 'power2.out',
      }, 0);
      scene.to(visual, { xPercent: direction * 62, rotate: direction * -6, opacity: 0, duration: 0.33, ease: 'power1.in' }, 0.67);
      scene.fromTo(lines, { xPercent: direction * 37, rotate: direction * 28 }, {
        xPercent: direction * -34, rotate: direction * -24, duration: 1, ease: 'none',
      }, 0);
    });

    const story = main.querySelector<HTMLElement>('.story-stage');
    const track = story?.querySelector<HTMLElement>('.story-track');
    const viewport = story?.querySelector<HTMLElement>('.story-viewport');
    const progress = story?.querySelector('.story-progress span');
    if (story && track && viewport && progress) {
      motion.add('(min-height: 540px) and (prefers-reduced-motion: no-preference)', () => {
        const section = story.closest<HTMLElement>('.portal-story');
        if (!section) return;
        section.dataset.scrollStory = 'true';
        const distance = () => track.scrollWidth - viewport.clientWidth;
        const length = () => Math.max(600, distance() * 0.75);
        const layoutStory = () => {
          section.style.setProperty('--story-travel', `${length()}px`);
          section.style.setProperty('--story-top', `${document.querySelector('.hdr')?.getBoundingClientRect().height ?? 0}px`);
        };
        layoutStory();
        const timeline = gsap.timeline({
          scrollTrigger: {
            trigger: section, start: () => `top ${section.style.getPropertyValue('--story-top')}`,
            end: () => `+=${length()}`, scrub: 0.46, invalidateOnRefresh: true, onRefreshInit: layoutStory,
          },
        });
        timeline.to(track, { x: () => -distance(), duration: 1, ease: 'none' });
        timeline.fromTo(track.querySelectorAll('.story-interface'), { x: 20, y: 16 }, { x: -10, y: -10, duration: 1, ease: 'none' }, 0);
        timeline.fromTo(progress, { scaleX: 0.08 }, { scaleX: 1, duration: 1, ease: 'none' }, 0);
        for (const [side, direction] of [['left', -1], ['right', 1]] as const) {
          const flank = story.querySelector(`.story-flank-${side}`);
          if (!flank) continue;
          timeline.fromTo(flank, { xPercent: direction * 94, yPercent: direction * -26, rotate: direction * -35, opacity: 0 }, {
            xPercent: direction * -16, yPercent: direction * 18, rotate: direction * 24, opacity: 0.86, duration: 0.48, ease: 'none',
          }, 0);
          timeline.to(flank, { xPercent: direction * 105, yPercent: direction * 48, rotate: direction * 78, opacity: 0, duration: 0.52, ease: 'none' }, 0.48);
        }
        return () => {
          delete section.dataset.scrollStory;
          section.style.removeProperty('--story-travel');
          section.style.removeProperty('--story-top');
        };
      });
    }

    const selector = '.public-hero .hero-tools, .home-principles .principles ul, .sec-head, .reg-cta, .page-body > h2, .news-feed article, .plan-card, .nearby-head, .demo-record, .demo-form, .public-services .svc, .tiles';
    const reveal = contextSafe((panel: Element) => {
      const tiles = panel.matches('.tiles') ? Array.from(panel.children) : [];
      gsap.from(tiles.length ? tiles : panel, {
        x: index => tiles.length ? (index % 2 ? 26 : -26) : panel.matches('.sec-head, .nearby-head') ? -32 : 0,
        y: tiles.length ? 34 : 52, opacity: 0.38, stagger: tiles.length ? 0.075 : 0,
        duration: 0.85, ease: 'power4.out', clearProps: 'opacity,transform',
      });
    });
    const observed = new WeakSet<Element>();
    const observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        reveal(target);
      }
    }, { rootMargin: '0px 0px -10% 0px' });
    const observePanels = () => main.querySelectorAll(selector).forEach(panel => {
      if (observed.has(panel)) return;
      observed.add(panel);
      observer.observe(panel);
    });
    observePanels();
    const changes = new MutationObserver(observePanels);
    changes.observe(main, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      observer.disconnect();
      resize?.disconnect();
      motion.revert();
    };
  }, { scope: mainRef, dependencies: [hash], revertOnUpdate: true });
  useEffect(() => { setMenuOpen(false); }, [hash]);
  const currentNav = route.name === 'home' ? route.section : route.name;
  const rawServices = useAsync(fetchServices);
  const situations = useAsync(fetchSituations);
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<AssistantRequest>(null);
  const [session, setSession] = useState(0);
  const [warn, setWarn] = useState(false);

  const services = useMemo<AsyncState<Service[]>>(() => {
    if (rawServices.kind !== 'ok') return rawServices;
    const base = STUB_ON ? [...rawServices.data, STUB_SERVICE] : rawServices.data;
    return { kind: 'ok', data: base.map((s) => cleanService(localizeService(s, lang))) };
  }, [rawServices, lang]);

  const openAssistant = useCallback((options?: OpenAssistantOptions) => {
    setRequest((prev) => ({
      text: options?.text,
      serviceId: options?.serviceId,
      voice: options?.voice,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
    if (KIOSK) setOpen(true);
    else window.location.hash = "/chat";
  }, []);
  const closeAssistant = useCallback(() => {
    if (KIOSK) setOpen(false);
    else window.location.hash = "/";
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('kiosk', KIOSK);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    if (route.name === 'home' && route.section && !KIOSK) {
      const target = route.section;
      requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    } else {
      window.scrollTo(0, 0);
    }
  }, [route]);

  useEffect(() => {
    if (!KIOSK) return;
    let warnTimer = 0;
    let resetTimer = 0;
    const reset = () => {
      setWarn(false);
      setOpen(false);
      setRequest(null);
      setSession((s) => s + 1);
      stopSpeaking();
      if (window.location.hash && window.location.hash !== '#/') window.location.hash = '#/';
    };
    const bump = () => {
      window.clearTimeout(warnTimer);
      window.clearTimeout(resetTimer);
      setWarn(false);
      warnTimer = window.setTimeout(() => {
        setWarn(true);
        resetTimer = window.setTimeout(reset, WARN_MS);
      }, IDLE_MS);
    };
    const events = ['pointerdown', 'keydown', 'touchstart'];
    events.forEach((name) => window.addEventListener(name, bump));
    bump();
    return () => {
      window.clearTimeout(warnTimer);
      window.clearTimeout(resetTimer);
      events.forEach((name) => window.removeEventListener(name, bump));
    };
  }, []);

  const ctx = useMemo(() => ({ services, situations, openAssistant, kiosk: KIOSK }), [services, situations, openAssistant]);


  return (
    <AppCtx.Provider value={ctx}>
      {KIOSK ? (
        <KioskApp key={session} route={route} />
      ) : (
        <>
          <a className='skip' href='#main' onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>
            {t('skip')}
          </a>
          <header ref={headerRef} className='hdr' onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
          }} onKeyDown={(event) => {
            if (event.key === 'Escape' && menuOpen) { setMenuOpen(false); menuButton.current?.focus(); }
          }}>
            <div className='wrap hdr-row'>
              <a className='brand' href='#/' aria-label='ДаРэчы'>
                <BrandMark size={48} />
                <img className="brand-logo brand-logo-dark" src="/logo-dark.svg" height="48" alt="" />
                <span className='brand-name'>ДаРэчы</span>
              </a>
              <button type='button' ref={menuButton} className='menu-toggle' aria-controls='site-nav' aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
                {menuOpen ? (lang === 'be' ? 'Закрыць' : 'Закрыть') : 'Меню'}
                <svg width='20' height='20' viewBox='0 0 20 20' fill='none' stroke='currentColor' aria-hidden='true'><path d={menuOpen ? 'M4 4l12 12M16 4L4 16' : 'M2 7h16M2 13h16'} /></svg>
              </button>
              <nav id='site-nav' className='nav' data-open={menuOpen} aria-label={lang === 'be' ? 'Навігацыя' : 'Навигация'} onClick={(event) => { if ((event.target as HTMLElement).closest('a')) setMenuOpen(false); }}>
                <a href='#/situations' aria-current={currentNav === 'situations' ? 'location' : undefined}>{t('nav_situations')}</a>
                <a href='#/news' aria-current={currentNav === 'news' ? 'location' : undefined}>Блог</a>
                <a href='#/services' aria-current={currentNav === 'services' ? 'location' : undefined}>{t('nav_services')}</a>
                {signedIn && <a href='#/cabinet' aria-current={route.name === 'cabinet' ? 'page' : undefined}>{lang === 'be' ? 'Кабінет' : 'Кабинет'}</a>}
                <a className='nav-plan' href='#/plan' aria-current={currentNav === 'plan' ? 'location' : undefined}>Мой план</a>
                <div className='lang' role='group' aria-label={lang === 'be' ? 'Мова' : 'Язык'}>
                  {(['ru', 'be'] as Lang[]).map((code) => (
                    <button key={code} type='button' aria-pressed={lang === code} onClick={() => setLang(code)}>
                      {code === 'ru' ? 'RU' : 'БЕЛ'}
                    </button>
                  ))}
                </div>
                {!signedIn && (
                  <button className='btn btn-outline' type='button' onClick={() => setAccountMode('login')}>
                    {lang === 'be' ? 'Увайсці' : 'Войти'}
                  </button>
                )}
                <button className='btn btn-primary nav-ask' type='button' onClick={() => openAssistant()}>
                  {t('nav_ask')}
                </button>
              </nav>
            </div>
          </header>
          {route.name !== 'chat' && (
            <>
              <main ref={mainRef} id='main' tabIndex={-1}>
                {route.name === 'home' && (
                  <>
                    <Home />
                    {!signedIn && (
                      <section className='wrap reg-cta' aria-labelledby='reg-cta-h'>
                        <div>
                          <h2 id='reg-cta-h'>{lang === 'be' ? 'Захавайце свой план' : 'Сохраните свой план'}</h2>
                          <p>
                            {lang === 'be'
                              ? 'Рэгістрацыя неабавязковая. З акаўнтам планы і адзнакі пра дакументы даступныя з любой прылады.'
                              : 'Регистрация необязательна. С аккаунтом планы и отметки о документах доступны с любого устройства.'}
                          </p>
                        </div>
                        <button className='btn btn-primary btn-lg' type='button' onClick={() => setAccountMode('register')}>
                          {lang === 'be' ? 'Зарэгістравацца' : 'Зарегистрироваться'}
                        </button>
                      </section>
                    )}
                    <NearbyMap lang={lang} />
                  </>
                )}
                {route.name === 'news' && <News lang={lang} articleId={route.id} />}
                {route.name === 'cabinet' && <DemoCabinet signedIn={signedIn} onLogin={() => setAccountMode('login')} />}
                {route.name === 'plan' && <PlansPage key={authVersion} onLogin={() => setAccountMode('login')} onSignedOut={() => setSignedIn(false)} />}
                {route.name === 'situation' && <SituationPage id={route.id} />}
                {route.name === 'service' && <ServicePage id={route.id} />}
                {route.name === 'notfound' && <NotFound />}
              </main>
              {route.name === 'home' && <OfficialSites be={lang === 'be'} />}
              <CookieNotice be={lang === 'be'} />
              <footer className='ftr'>
                <div className='wrap'>
                  <p><strong>ДаРэчы</strong> · {t('foot_a')}</p>
                  <p className='muted'>{t('foot_b')}</p>
                </div>
              </footer>
            </>
          )}
        </>
      )}
      {!KIOSK && accountMode && <AccountDialog mode={accountMode} onMode={setAccountMode} onClose={closeAccount} onSignedIn={async () => {
        await importLocalPlans();
        setSignedIn(true);
        setAuthVersion(version => version + 1);
        setAccountMode(null);
        if (route.name !== 'chat') window.location.hash = '/cabinet';
      }} />}
      <Assistant key={session} page={!KIOSK} signedIn={signedIn} onLogin={() => setAccountMode('login')} open={KIOSK ? open : route.name === "chat"} onClose={closeAssistant} request={request} />
      {KIOSK && warn && (
        <div className='k-warn' role='alertdialog' aria-label={u('k_still')}>
          <div className='k-warn-card'>
            <h2>{u('k_still')}</h2>
            <p>{u('k_still_d')}</p>
            <button className='k-btn k-btn-primary' type='button'>{u('k_continue')}</button>
          </div>
        </div>
      )}
    </AppCtx.Provider>
  );
}

type ViewTransitionDoc = { startViewTransition?: (callback: () => void) => unknown };

export default function App() {
  const [lang, setLangState] = useState<Lang>(storedLang);

  // Смена языка: старая версия остаётся на экране, новая проявляется «шторкой» (lang.css).
  const setLang = useCallback(
    (next: Lang) => {
      if (next === lang) return;
      const apply = () => {
        flushSync(() => setLangState(next));
        try {
          localStorage.setItem('darechy:lang', next);
        } catch {
          /* ignore */
        }
      };
      const doc = document as unknown as ViewTransitionDoc;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (doc.startViewTransition && !reduced) {
        doc.startViewTransition(apply);
        return;
      }
      apply();
      if (!reduced) {
        const root = document.documentElement;
        root.classList.add('lang-soft');
        window.setTimeout(() => root.classList.remove('lang-soft'), 600);
      }
    },
    [lang],
  );

  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);
  return (
    <LangCtx.Provider value={value}>
      <Shell />
    </LangCtx.Provider>
  );
}
