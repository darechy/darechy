/* Блок «Госуслуги рядом» на главной.
   Карта — Яндекс Карты (JS API 2.1), ключ VITE_YANDEX_MAPS_KEY в frontend/.env.local (см. frontend/.env.example).
   Список учреждений — ТОЛЬКО OpenStreetMap (Overpass API), ключи и регистрация не нужны.
   Поиск Яндекса по организациям не используется: на него не тратятся запросы и токены.
   Без ключа карты список всё равно работает, вместо карты показывается заглушка.
   Логи: в консоли браузера (F12) строки с префиксом [NearbyMap].
   Показываем только государственные учреждения: найденное фильтруется по названию и тегам объекта. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Lang } from './i18n';
import './nearby.css';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    ymaps?: any;
  }
}

type Coords = [number, number];
type Category = { id: string; ru: string; be: string; match: RegExp };
type Place = {
  id: string;
  cats: string[];
  name: string;
  address: string;
  coords: Coords;
  dist: number;
  hours?: string;
  phone?: string;
};
type Origin = { coords: Coords; real: boolean };
type Status = 'idle' | 'locating' | 'searching' | 'ready' | 'error';

const KEY = import.meta.env.VITE_YANDEX_MAPS_KEY as string | undefined;
const MINSK: Coords = [53.9006, 27.559];
const MAX_SHOWN = 8;
const MAX_DIST = 25000;
const OSM_RADIUS = 10000;
const LOG = '[NearbyMap]';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

const ALL = { id: 'all', ru: 'Все', be: 'Усе' };
const CATEGORIES: Category[] = [
  { id: 'zhes', ru: 'ЖЭС', be: 'ЖЭС', match: /жэс|жилищн|жрэо|жрэу|эксплуатац|жыллёв|жыллев/i },
  { id: 'passport', ru: 'Паспортный стол', be: 'Пашпартны стол', match: /паспорт|пашпарт|миграц|міграц|гражданств|грамадзянств/i },
  { id: 'military', ru: 'Военкомат', be: 'Ваенкамат', match: /военн|ваенн|комиссариат|камісарыят|военкомат|ваенкамат/i },
  { id: 'exec', ru: 'Исполком', be: 'Выканкам', match: /исполком|выканкам|исполнительн|выканаўч|администрац|адміністрацы/i },
  { id: 'zags', ru: 'ЗАГС', be: 'ЗАГС', match: /загс|регистрации актов|рэгістрацыі актаў/i },
  { id: 'tax', ru: 'Налоговая', be: 'Падатковая', match: /налог|падатк|инспекц|інспекцы/i },
  { id: 'social', ru: 'Соцзащита', be: 'Сацзахада', match: /социальн|сацыяльн|занятост|занятасц|труд|працы|пенсион|фсзн/i },
];

const GOV_NAME =
  /жэс|жрэо|жрэу|жыллёв|жыллев|военкомат|ваенкамат|(военн|ваенн)\S*\s+(комиссариат|камісарыят)|исполком|выканкам|(исполнительн|выканаўч)\S*\s+(комитет|камітэт)|загс|паспортн|пашпартн|налогов\S*\s+инспекц|падатков\S*\s+інспекц|(социальн|сацыяльн)\S*\s+(защит|абарон)|занятост|занятасц/i;
const OSM_NAME =
  'ЖЭС|ЖРЭО|ЖРЭУ|жилищно|жыллёв|паспортн|пашпартн|военн|ваенн|комиссариат|камісарыят|военкомат|исполком|исполнительн|выканкам|выканаўч|ЗАГС|налогов|падатков|социальн|сацыяльн|занятост|занятасц';

const T = {
  ru: {
    title: 'Госуслуги рядом',
    sub: 'Найдите ближайший ЖЭС, паспортный стол или другое государственное учреждение.',
    filter: 'Тип учреждения',
    locate: 'Обновить местоположение',
    locating: 'Определяем ваше местоположение…',
    searching: 'Ищем учреждения рядом…',
    denied: 'Геолокация недоступна, показываем окрестности центра Минска.',
    empty: 'Рядом ничего не нашлось. Попробуйте другой тип учреждения.',
    error: 'Не удалось получить список учреждений. Попробуйте позже.',
    osmNote: 'Список собран из открытых данных OpenStreetMap: часть учреждений могла не попасть в него.',
    nokey: 'Карта сейчас недоступна, но список учреждений ниже работает.',
    route: 'Маршрут',
    you: 'Вы здесь',
    mapLabel: 'Карта государственных учреждений',
    credit: 'Карта — Яндекс Карты, список учреждений — данные © участники OpenStreetMap. Часы работы и адрес лучше уточнить перед визитом.',
  },
  be: {
    title: 'Дзяржаўныя ўстановы побач',
    sub: 'Знайдзіце найбліжэйшы ЖЭС, пашпартны стол або іншую дзяржаўную ўстанову.',
    filter: 'Тып установы',
    locate: 'Абнавіць месцазнаходжанне',
    locating: 'Вызначаем ваша месцазнаходжанне…',
    searching: 'Шукаем ўстановы побач…',
    denied: 'Геалакацыя недаступная, паказваем наваколле цэнтра Мінска.',
    empty: 'Побач нічога не знайшлося. Паспрабуйце іншы тып установы.',
    error: 'Не ўдалося атрымаць спіс ўстаноў. Паспрабуйце пазней.',
    osmNote: 'Спіс зобраны з адкрытых дадзеных OpenStreetMap: частка ўстаноў магла не трапіць у яго.',
    nokey: 'Карта зараз недаступная, але спіс устаноў ніжэй працуе.',
    route: 'Маршрут',
    you: 'Вы тут',
    mapLabel: 'Карта дзяржаўных ўстаноў',
    credit: 'Карта — Яндэкс Карты, спіс устаноў — даныя © удзельнікі OpenStreetMap. Гадзіны працы і адрас лепш удакладніць перад візітам.',
  },
} as const;

let loader: Promise<any> | null = null;

function loadYmaps(key: string): Promise<any> {
  if (loader) return loader;
  loader = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://api-maps.yandex.ru/2.1/?apikey=${encodeURIComponent(key)}&lang=ru_RU`;
    script.async = true;
    script.onload = () => (window.ymaps ? window.ymaps.ready(() => resolve(window.ymaps)) : reject(new Error('ymaps')));
    script.onerror = () => {
      loader = null;
      reject(new Error('ymaps'));
    };
    document.head.appendChild(script);
  });
  return loader;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

const fmt = (m: number) =>
  m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} м` : `${(m / 1000).toFixed(1).replace('.', ',')} км`;

function distance(a: Coords, b: Coords): number {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

async function overpass(query: string): Promise<{ elements?: any[] }> {
  let lastError = '';
  for (const url of OVERPASS) {
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }) });
      if (res.ok) return await res.json();
      lastError = `Overpass HTTP ${res.status}`;
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
    console.warn(`${LOG} ${url}: ${lastError}`);
  }
  throw new Error(lastError || 'Overpass');
}

async function searchOsm(c: Coords): Promise<Place[]> {
  const around = `(around:${OSM_RADIUS},${c[0]},${c[1]})`;
  const query =
    `[out:json][timeout:25];(` +
    `nwr["name"~"${OSM_NAME}",i]${around};` +
    `nwr["name:ru"~"${OSM_NAME}",i]${around};` +
    `nwr["amenity"~"^(townhall|register_office)$"]${around};` +
    `);out tags center 250;`;
  const data = await overpass(query);
  console.info(`${LOG} OpenStreetMap: получено элементов до фильтрации: ${(data.elements ?? []).length}`);
  const out: Place[] = [];
  for (const el of data.elements ?? []) {
    const tags = el.tags ?? {};
    const name = String(tags['name:ru'] ?? tags.name ?? '');
    if (!name) continue;
    if (tags.shop || /^(restaurant|cafe|fast_food|bar|pub|pharmacy|bank|clinic|hospital|school|kindergarten|place_of_worship)$/.test(tags.amenity ?? '')) continue;
    const text = `${name} ${tags.name ?? ''}`;
    const govTag =
      ['government', 'tax', 'administrative', 'military'].includes(tags.office) ||
      ['townhall', 'register_office', 'public_building'].includes(tags.amenity) ||
      Boolean(tags.government);
    if (!govTag && !GOV_NAME.test(text)) continue;
    const cats = CATEGORIES.filter(
      (k) => k.match.test(text) || (k.id === 'exec' && tags.amenity === 'townhall') || (k.id === 'zags' && tags.amenity === 'register_office'),
    ).map((k) => k.id);
    if (!cats.length) continue;
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const coords: Coords = [lat, lon];
    const street = tags['addr:street'] ? `${tags['addr:street']}${tags['addr:housenumber'] ? `, ${tags['addr:housenumber']}` : ''}` : '';
    out.push({
      id: `osm-${el.type}-${el.id}`,
      cats,
      name,
      address: [tags['addr:city'], street].filter(Boolean).join(', '),
      coords,
      dist: distance(c, coords),
      hours: tags.opening_hours,
      phone: tags.phone ?? tags['contact:phone'],
    });
  }
  return out;
}

export default function NearbyMap({ lang }: { lang: Lang }) {
  const t = T[lang];
  const sectionRef = useRef<HTMLElement | null>(null);
  const mapEl = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const marks = useRef(new Map<string, any>());
  const [started, setStarted] = useState(false);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [denied, setDenied] = useState(false);
  const [status, setStatus] = useState<Status>('idle');
  const [errorText, setErrorText] = useState('');
  const [all, setAll] = useState<Place[]>([]);
  const [cat, setCat] = useState('all');
  const [active, setActive] = useState<string | null>(null);

  const shown = useMemo(
    () => all.filter((p) => cat === 'all' || p.cats.includes(cat)).slice(0, MAX_SHOWN),
    [all, cat],
  );

  const locate = useCallback(() => {
    setStarted(true);
    setStatus('locating');
    setDenied(false);
    const fallback = () => {
      setDenied(true);
      setOrigin({ coords: MINSK, real: false });
    };
    if (!navigator.geolocation) {
      fallback();
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => setOrigin({ coords: [pos.coords.latitude, pos.coords.longitude], real: true }),
      fallback,
      { timeout: 10000, maximumAge: 300000 },
    );
  }, []);

  // Геолокацию и поиск запускаем, когда блок появился на экране.
  useEffect(() => {
    const el = sectionRef.current;
    if (!el || !('IntersectionObserver' in window)) {
      locate();
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          locate();
        }
      },
      { rootMargin: '0px 0px -20% 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [locate]);

  // Список учреждений: только OpenStreetMap.
  useEffect(() => {
    if (!origin) return;
    let cancelled = false;
    setStatus('searching');
    setErrorText('');
    setActive(null);
    console.info(`${LOG} поиск учреждений: точка ${origin.coords.join(', ')} (${origin.real ? 'геолокация' : 'центр Минска'})`);
    searchOsm(origin.coords)
      .then((list) => {
        if (cancelled) return;
        console.info(`${LOG} ИСТОЧНИК списка: OpenStreetMap (Overpass), после фильтра «госучреждения» осталось объектов: ${list.length}`);
        setAll(list.filter((p) => p.dist <= MAX_DIST).sort((a, b) => a.dist - b.dist));
        setStatus('ready');
      })
      .catch((e) => {
        if (cancelled) return;
        console.error(`${LOG} ошибка: OpenStreetMap не дал список`, e);
        setErrorText(e instanceof Error ? e.message : String(e));
        setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [origin]);

  // Виджет карты: Яндекс Карты. Метки ставим по списку из OpenStreetMap.
  useEffect(() => {
    if (!KEY || !started) return;
    let cancelled = false;
    loadYmaps(KEY)
      .then((ymaps) => {
        if (cancelled || !mapEl.current) return;
        const center = origin?.coords ?? MINSK;
        if (!mapRef.current) {
          mapRef.current = new ymaps.Map(
            mapEl.current,
            { center, zoom: 12, controls: ['zoomControl'] },
            { suppressMapOpenBlock: true },
          );
        }
        const map = mapRef.current;
        map.geoObjects.removeAll();
        marks.current.clear();
        if (origin?.real) {
          map.geoObjects.add(
            new ymaps.Placemark(origin.coords, { hintContent: t.you }, { preset: 'islands#circleDotIcon', iconColor: '#233883' }),
          );
        }
        shown.forEach((p) => {
          const mark = new ymaps.Placemark(
            p.coords,
            { hintContent: esc(p.name), balloonContentHeader: esc(p.name), balloonContentBody: esc(p.address) },
            { preset: 'islands#governmentCircleIcon', iconColor: '#2563eb' },
          );
          mark.events.add('click', () => setActive(p.id));
          marks.current.set(p.id, mark);
          map.geoObjects.add(mark);
        });
        const bounds = map.geoObjects.getBounds();
        if (bounds && shown.length) map.setBounds(bounds, { checkZoomRange: true, zoomMargin: 56 });
        else map.setCenter(center, 12);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [started, origin, shown, t.you]);

  useEffect(() => {
    const mark = active ? marks.current.get(active) : undefined;
    if (!mark || !mapRef.current) return;
    mapRef.current.panTo(mark.geometry.getCoordinates(), { flying: true }).then(() => mark.balloon.open());
  }, [active]);

  useEffect(
    () => () => {
      mapRef.current?.destroy();
      mapRef.current = null;
    },
    [],
  );

  const busy = status === 'locating' || status === 'searching';
  const routeHref = (p: Place) => {
    const to = `${p.coords[0]},${p.coords[1]}`;
    const from = origin?.real ? `${origin.coords[0]},${origin.coords[1]}` : '';
    return `https://yandex.by/maps/?rtext=${from}~${to}&rtt=auto`;
  };

  return (
    <section
      className='wrap section nearby public-section'
      id='nearby'
      ref={sectionRef}
      aria-labelledby='nearby-title'
      data-source={status === 'ready' ? 'osm' : undefined}
    >
      <div className='sec-head'>
        <h2 id='nearby-title'>{t.title}</h2>
        <p>{t.sub}</p>
      </div>
      <div className='nearby-bar'>
        <ul className='chips' aria-label={t.filter}>
          {[ALL, ...CATEGORIES].map((c) => (
            <li key={c.id}>
              <button className='chip' type='button' aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>
                {c[lang]}
              </button>
            </li>
          ))}
        </ul>
        <button className='btn btn-outline nearby-locate' type='button' onClick={locate} disabled={busy}>
          {t.locate}
        </button>
      </div>
      <div className='nearby-card'>
        <div className='nearby-map' ref={mapEl} role='region' aria-label={t.mapLabel} />
        <div className='nearby-list-wrap'>
          <div aria-live='polite'>
            {!KEY && <p className='nearby-note'>{t.nokey}</p>}
            {denied && status !== 'locating' && <p className='nearby-note'>{t.denied}</p>}
            {status === 'locating' && <p className='nearby-note'>{t.locating}</p>}
            {status === 'searching' && <p className='nearby-note'>{t.searching}</p>}
            {status === 'ready' && <p className='nearby-note'>{t.osmNote}</p>}
            {status === 'error' && (
              <p className='nearby-note is-error'>
                {t.error}
                {errorText && (
                  <>
                    <br />
                    <small>{errorText}</small>
                  </>
                )}
              </p>
            )}
            {status === 'ready' && shown.length === 0 && <p className='nearby-note'>{t.empty}</p>}
          </div>
          <ul className='nearby-list'>
            {shown.map((p) => (
              <li key={p.id}>
                <button
                  className='nearby-item'
                  type='button'
                  aria-current={active === p.id ? 'true' : undefined}
                  onClick={() => setActive(p.id)}
                >
                  <span className='nearby-pin' aria-hidden='true'>
                    <svg width='18' height='18' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round'>
                      <path d='M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z' />
                      <circle cx='12' cy='10' r='2.5' />
                    </svg>
                  </span>
                  <span className='nearby-info'>
                    <strong>{p.name}</strong>
                    {p.address && <small>{p.address}</small>}
                    {p.hours && <small>{p.hours}</small>}
                  </span>
                  <span className='nearby-dist'>{fmt(p.dist)}</span>
                </button>
                {active === p.id && (
                  <div className='nearby-actions'>
                    <a href={routeHref(p)} target='_blank' rel='noreferrer'>
                      {t.route} ↗
                    </a>
                    {p.phone && <a href={`tel:${p.phone.replace(/[^+\d]/g, '')}`}>{p.phone}</a>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <p className='nearby-credit muted'>{t.credit}</p>
    </section>
  );
}
