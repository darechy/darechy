/* Блок «Госуслуги рядом» на главной (Беларусь).
   Карта — Яндекс Карты (JS API 2.1), ключ VITE_YANDEX_MAPS_KEY в frontend/.env.local (см. frontend/.env.example).
   Список учреждений приходит с нашего бэкенда GET /api/nearby: сначала 2ГИС (если на бэкенде задан TWOGIS_API_KEY),
   иначе OpenStreetMap через зеркала Overpass. Бэкенд кэширует ответ на сутки и при сбое отдаёт прошлый удачный ответ.
   Если бэкенд не ответил, браузер сам опрашивает зеркала Overpass (со сдвигом и тайм-аутом, первое успешное побеждает).
   Ожидание всегда конечное: если за отведённое время ничего не пришло, показывается ошибка.
   Поиск Яндекса по организациям не используется: на него не тратятся запросы и токены.
   Без ключа карты список всё равно работает, вместо карты показывается заглушка.
   Если пользователь находится вне Беларуси, показываем центр Минска.
   Логи: в консоли браузера (F12) строки с префиксом [NearbyMap].
   Фильтр строгий: объект попадает в список, только если его название подходит под категорию (жёсткие фразы, не корни)
   или это amenity=townhall/register_office. Теги office=* сами по себе не делают объект госучреждением.
   Показ: в выбранной категории до MAX_SHOWN_CAT ближайших мест; во вкладке «Все» до MAX_SHOWN, не больше PER_CAT_ALL на категорию.
   Время работы: в списке статус «Открыто/Закрыто» и часы на сегодня (по времени Минска), полное расписание по дням — по нажатию на объект (повторное нажатие сворачивает). */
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
type Range = [string, string];
type Schedule = { is24x7: boolean; week: Range[][] };
type Place = {
  id: string;
  cats: string[];
  name: string;
  address: string;
  coords: Coords;
  dist: number;
  hours?: string;
  schedule?: Schedule;
  phone?: string;
};
type Origin = { coords: Coords; real: boolean };
type Status = 'idle' | 'locating' | 'searching' | 'ready' | 'error';
type Loaded = { elements: any[]; stale: boolean; source: string; provider: string };
type OpenInfo = { state: 'open' | 'closed' | 'unknown'; today: string; note: string };

const KEY = import.meta.env.VITE_YANDEX_MAPS_KEY as string | undefined;
const MINSK: Coords = [53.9006, 27.559];
const MAX_SHOWN = 8;
const MAX_SHOWN_CAT = 20;
const PER_CAT_ALL = 2;
const MAX_DIST = 15000;
const OSM_RADIUS = 8000;
const BACKEND_TIMEOUT_MS = 45000;
const DIRECT_TIMEOUT_MS = 12000;
const DIRECT_STAGGER_MS = 1000;
const LOG = '[NearbyMap]';
const OVERPASS = [
  'https://ovp.dresel.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const MINSK_TZ = 'Europe/Minsk';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_LABELS: Record<Lang, string[]> = {
  ru: ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'],
  be: ['Панядзелак', 'Аўторак', 'Серада', 'Чацвер', 'Пятніца', 'Субота', 'Нядзеля'],
};

const inBelarus = (lat: number, lon: number) => lat >= 51 && lat <= 56.5 && lon >= 23 && lon <= 33;

const ALL = { id: 'all', ru: 'Все', be: 'Усе' };
// Категория присваивается только по жёстким фразам: одиночные корни («труд», «военн») тянут общественные организации.
const CATEGORIES: Category[] = [
  { id: 'zhes', ru: 'ЖЭС', be: 'ЖЭС', match: /жэс|жрэо|жрэу|жилищн|жыллёв|жыллев/i },
  {
    id: 'passport',
    ru: 'Паспортный стол',
    be: 'Пашпартны стол',
    match: /паспортн|пашпартн|отдел\S*\s+по\s+гражданству\s+и\s+миграции|аддзел\S*\s+па\s+грамадзянстве\s+і\s+міграцыі/i,
  },
  { id: 'military', ru: 'Военкомат', be: 'Ваенкамат', match: /военкомат|ваенкамат|(военн|ваенн)\S*\s+(комиссариат|камісарыят)/i },
  {
    id: 'exec',
    ru: 'Исполком',
    be: 'Выканкам',
    match: /исполком|выканкам|(исполнительн|выканаўч)\S*\s+(комитет|камітэт)|администрация\s+\S+\s+района|адміністрацыя\s+\S+\s+раёна/i,
  },
  { id: 'zags', ru: 'ЗАГС', be: 'ЗАГС', match: /загс|регистрации актов гражданского состояния|рэгістрацыі актаў грамадзянскага стану/i },
  {
    id: 'tax',
    ru: 'Налоговая',
    be: 'Падатковая',
    match: /налогов\S*\s+инспекц|падатков\S*\s+інспекц|инспекци\S*\s+министерств\S*\s+по\s+налогам|інспекцы\S*\s+міністэрств\S*\s+па\s+падатках|инспекци\S*.*мнс|інспекцы\S*.*мнс/i,
  },
  { id: 'social', ru: 'Соцзащита', be: 'Сацзахада', match: /социальн\S*\s+защит|сацыяльн\S*\s+абарон|занятост|занятасц|фсзн/i },
];
// Служебные подразделения, которые не принимают граждан (центры обработки данных).
const EXCLUDE_NAME = /центр обработки данных|цэнтр апрацоўкі даных/i;

const OSM_NAME =
  'ЖЭС|ЖРЭО|ЖРЭУ|ЗАГС|[Жж]илищн|[Жж]ыллёв|[Пп]аспортн|[Пп]ашпартн|[Гг]ражданству и миграции|' +
  '[Вв]оенкомат|[Вв]аенкамат|[Вв]оенн.*[Кк]омиссариат|[Вв]аенн.*[Кк]амісарыят|' +
  '[Ии]сполком|[Вв]ыканкам|[Ии]сполнительн.*[Кк]омитет|[Вв]ыканаўч.*[Кк]амітэт|' +
  '[Аа]дминистрация .*[Рр]айона|[Аа]дміністрацыя .*[Рр]аёна|' +
  '[Нн]алогов.*[Ии]нспекц|[Пп]адатков.*[Іі]нспекц|[Ии]нспекци.*МНС|[Іі]нспекцыя.*МНС|[Мм]инистерств.* по налогам|' +
  '[Сс]оциальн.*[Зз]ащит|[Сс]ацыяльн.*[Аа]барон|[Зз]анятост|[Зз]анятасц|ФСЗН';

const T = {
  ru: {
    title: 'Госуслуги рядом',
    sub: 'Найдите ближайший ЖЭС, паспортный стол или другое государственное учреждение.',
    filter: 'Тип учреждения',
    locate: 'Обновить местоположение',
    locating: 'Определяем ваше местоположение…',
    searching: 'Ищем учреждения рядом…',
    denied: 'Геолокация недоступна или вы вне Беларуси, показываем окрестности центра Минска.',
    empty: 'Рядом ничего не нашлось. Попробуйте другой тип учреждения.',
    error: 'Не удалось получить список учреждений. Нажмите «Обновить местоположение», чтобы повторить.',
    osmNote: 'Список собран из открытых данных OpenStreetMap: часть учреждений могла не попасть в него.',
    twogisNote: 'Список собран по данным 2ГИС: показаны действующие организации. Часть учреждений могла не попасть в него.',
    stale: 'Источник данных сейчас недоступен, показан сохранённый ранее список.',
    nokey: 'Карта сейчас недоступна, но список учреждений ниже работает.',
    route: 'Маршрут',
    you: 'Вы здесь',
    mapLabel: 'Карта государственных учреждений',
    credit: 'Карта — Яндекс Карты, список учреждений — данные © участники OpenStreetMap. Часы работы и адрес лучше уточнить перед визитом.',
    creditTwogis: 'Карта — Яндекс Карты, список учреждений — данные 2ГИС. Часы работы и адрес лучше уточнить перед визитом.',
    open: 'Открыто',
    closed: 'Закрыто',
    today: 'Сегодня',
    dayOff: 'выходной',
    allDay: 'круглосуточно',
    until: 'до',
    opensAt: 'откроется в',
    weekTitle: 'Расписание по дням недели',
  },
  be: {
    title: 'Дзяржаўныя ўстановы побач',
    sub: 'Знайдзіце найбліжэйшы ЖЭС, пашпартны стол або іншую дзяржаўную ўстанову.',
    filter: 'Тып установы',
    locate: 'Абнавіць месцазнаходжанне',
    locating: 'Вызначаем ваша месцазнаходжанне…',
    searching: 'Шукаем ўстановы побач…',
    denied: 'Геалакацыя недаступная або вы ўсе Беларусі, паказваем наваколле цэнтра Мінска.',
    empty: 'Побач нічога не знайшлося. Паспрабуйце іншы тып установы.',
    error: 'Не ўдалося атрымаць спіс ўстаноў. Націсніце «Абнавіць месцазнаходжанне», каб паўтарыць.',
    osmNote: 'Спіс зобраны з адкрытых дадзеных OpenStreetMap: частка ўстаноў магла не трапіць у яго.',
    twogisNote: 'Спіс зроблены па дадзеных 2ГІС: паказаны дзеючыя арганізацыі. Частка ўстаноў магла не трапіць у яго.',
    stale: 'Крыніца даных зараз недаступная, паказаны захаваны раней спіс.',
    nokey: 'Карта зараз недаступная, але спіс ўстаноў ніжэй працуе.',
    route: 'Маршрут',
    you: 'Вы тут',
    mapLabel: 'Карта дзяржаўных ўстаноў',
    credit: 'Карта — Яндэкс Карты, спіс устаноў — даныя © удзельнікі OpenStreetMap. Гадзіны працы і адрас лепш удакладніць перад візітам.',
    creditTwogis: 'Карта — Яндэкс Карты, спіс устаноў — даныя 2ГІС. Гадзіны працы і адрас лепш удакладніць перад візітам.',
    open: 'Адкрыта',
    closed: 'Зачынена',
    today: 'Сёння',
    dayOff: 'выхадны',
    allDay: 'кругласутачна',
    until: 'да',
    opensAt: 'адкрыецца ў',
    weekTitle: 'Расклад па дзёнах тыдня',
  },
} as const;

type Tx = (typeof T)[Lang];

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

const toMin = (s: string) => {
  const [h, m] = s.split(':');
  return Number(h) * 60 + Number(m ?? 0);
};

// Текущий день недели (0 = понедельник) и минуты от полуночи по времени Минска, независимо от пояса компьютера.
function minskClock(ts: number): { day: number; min: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: MINSK_TZ,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ts));
  const get = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return {
    day: Math.max(0, DAYS.indexOf(get('weekday'))),
    min: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function parseSchedule(raw: any): Schedule | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  if (raw.is24x7 === true) return { is24x7: true, week: [] };
  if (!Array.isArray(raw.week) || raw.week.length !== 7) return undefined;
  const week = raw.week.map((day: any) =>
    Array.isArray(day)
      ? day
          .filter((r: any) => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'string')
          .map((r: any) => [r[0], r[1]] as Range)
      : [],
  );
  return { is24x7: false, week };
}

// Статус «открыто/закрыто» на сейчас и часы на сегодня. Интервал «до» ≤ «с» считаем переходом через полночь.
function openInfo(s: Schedule | undefined, ts: number, t: Tx): OpenInfo {
  if (!s) return { state: 'unknown', today: '', note: '' };
  if (s.is24x7) return { state: 'open', today: t.allDay, note: '' };
  const { day, min } = minskClock(ts);
  const ranges = s.week[day] ?? [];
  const today = ranges.length ? ranges.map(([a, b]) => `${a}–${b}`).join(', ') : t.dayOff;
  for (const [a, b] of s.week[(day + 6) % 7] ?? []) {
    if (toMin(b) <= toMin(a) && min < toMin(b)) return { state: 'open', today, note: `${t.until} ${b}` };
  }
  for (const [a, b] of ranges) {
    const from = toMin(a);
    const to = toMin(b) <= from ? toMin(b) + 1440 : toMin(b);
    if (min >= from && min < to) return { state: 'open', today, note: `${t.until} ${b}` };
  }
  const later = ranges.filter(([a]) => toMin(a) > min).sort((x, y) => toMin(x[0]) - toMin(y[0]))[0];
  return { state: 'closed', today, note: later ? `${t.opensAt} ${later[0]}` : '' };
}

function WeekTable({ schedule, t, labels, today }: { schedule: Schedule; t: Tx; labels: string[]; today: number }) {
  if (schedule.is24x7) return <p className='nearby-allday'>{t.allDay}</p>;
  return (
    <table className='nearby-week' aria-label={t.weekTitle}>
      <tbody>
        {labels.map((label, i) => {
          const ranges = schedule.week[i] ?? [];
          return (
            <tr key={label} className={i === today ? 'is-today' : undefined}>
              <th scope='row'>{label}</th>
              <td className={ranges.length ? undefined : 'is-off'}>
                {ranges.length ? ranges.map(([a, b]) => `${a}–${b}`).join(', ') : t.dayOff}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// Запрос для запасного пути (прямой вызов зеркал из браузера): тот же лёгкий bbox-запрос, что и на бэкенде.
function buildQuery(c: Coords): string {
  const r = OSM_RADIUS + 1500;
  const dLat = r / 111320;
  const dLon = r / (111320 * Math.max(Math.cos((c[0] * Math.PI) / 180), 0.2));
  const bbox = [c[0] - dLat, c[1] - dLon, c[0] + dLat, c[1] + dLon].map((v) => v.toFixed(5)).join(',');
  return (
    `[out:json][timeout:15][bbox:${bbox}];(` +
    `nwr["amenity"~"^(townhall|register_office)$"];` +
    `nwr["name"~"${OSM_NAME}"];` +
    `);out tags center 500;`
  );
}

// Первый успешный результат побеждает; если упали все, отклоняем с описанием ошибок.
function firstOk<T>(tasks: Promise<T>[], errors: string[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let left = tasks.length;
    tasks.forEach((task) =>
      task.then(resolve, () => {
        left -= 1;
        if (left === 0) reject(new Error(errors.join('; ') || 'Overpass'));
      }),
    );
  });
}

// Запасной путь: браузер сам опрашивает зеркала со сдвигом, у каждого запроса есть тайм-аут.
function overpass(query: string): Promise<{ elements: any[] }> {
  const errors: string[] = [];
  const tasks = OVERPASS.map(async (url, index) => {
    const host = new URL(url).host;
    if (index) await new Promise((r) => window.setTimeout(r, index * DIRECT_STAGGER_MS));
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), DIRECT_TIMEOUT_MS);
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data?.elements)) throw new Error('пустой ответ');
      return { elements: data.elements as any[] };
    } catch (e) {
      const message = `${host}: ${e instanceof Error ? e.message : String(e)}`;
      errors.push(message);
      console.warn(`${LOG} ${message}`);
      throw e;
    } finally {
      window.clearTimeout(timer);
    }
  });
  return firstOk(tasks, errors);
}

async function loadElements(c: Coords): Promise<Loaded> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), BACKEND_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/nearby?lat=${c[0]}&lon=${c[1]}&radius=${OSM_RADIUS}`, { signal: controller.signal });
    if (res.ok) {
      const data = await res.json();
      const provider = data.source === '2gis' ? '2gis' : 'osm';
      return {
        elements: data.elements ?? [],
        stale: Boolean(data.stale),
        source: `бэкенд (${data.source ?? '?'}${data.cached ? ', кэш' : ''})`,
        provider,
      };
    }
    console.warn(`${LOG} /api/nearby: HTTP ${res.status}, пробуем зеркала из браузера`);
  } catch (e) {
    console.warn(`${LOG} /api/nearby недоступен, пробуем зеркала из браузера`, e);
  } finally {
    window.clearTimeout(timer);
  }
  const data = await overpass(buildQuery(c));
  return { elements: data.elements, stale: false, source: 'браузер (Overpass)', provider: 'osm' };
}

function parsePlaces(elements: any[], c: Coords): Place[] {
  const out: Place[] = [];
  for (const el of elements) {
    const tags = el.tags ?? {};
    const name = String(tags['name:ru'] ?? tags.name ?? '');
    if (!name) continue;
    if (EXCLUDE_NAME.test(name)) continue;
    if (tags.shop || /^(restaurant|cafe|fast_food|bar|pub|pharmacy|bank|clinic|hospital|school|kindergarten|place_of_worship)$/.test(tags.amenity ?? '')) continue;
    const text = `${name} ${tags.name ?? ''}`;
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
      schedule: parseSchedule(el.schedule),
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
  const [stale, setStale] = useState(false);
  const [provider, setProvider] = useState('osm');
  const [errorText, setErrorText] = useState('');
  const [all, setAll] = useState<Place[]>([]);
  const [cat, setCat] = useState('all');
  const [active, setActive] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Раз в минуту обновляем «сейчас», чтобы статус «открыто/закрыто» не устаревал.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);

  // В выбранной категории показываем до MAX_SHOWN_CAT ближайших; во вкладке «Все» не больше PER_CAT_ALL на категорию.
  const shown = useMemo(() => {
    if (cat !== 'all') return all.filter((p) => p.cats.includes(cat)).slice(0, MAX_SHOWN_CAT);
    const used = new Map<string, number>();
    const out: Place[] = [];
    for (const p of all) {
      if (out.length >= MAX_SHOWN) break;
      if (p.cats.some((id) => (used.get(id) ?? 0) >= PER_CAT_ALL)) continue;
      p.cats.forEach((id) => used.set(id, (used.get(id) ?? 0) + 1));
      out.push(p);
    }
    return out;
  }, [all, cat]);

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
      (pos) => {
        const { latitude, longitude } = pos.coords;
        if (inBelarus(latitude, longitude)) setOrigin({ coords: [latitude, longitude], real: true });
        else fallback();
      },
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

  // Список учреждений: через наш бэкенд (2ГИС или OpenStreetMap), запасной вариант — Overpass напрямую.
  useEffect(() => {
    if (!origin) return;
    let cancelled = false;
    setStatus('searching');
    setErrorText('');
    setStale(false);
    setActive(null);
    console.info(`${LOG} поиск учреждений: точка ${origin.coords.join(', ')} (${origin.real ? 'геолокация' : 'центр Минска'})`);
    loadElements(origin.coords)
      .then((loaded) => {
        if (cancelled) return;
        const list = parsePlaces(loaded.elements, origin.coords);
        console.info(`${LOG} ИСТОЧНИК списка: ${loaded.source}; элементов ${loaded.elements.length}, после фильтра «госучреждения» ${list.length}, с расписанием ${list.filter((p) => p.schedule).length}`);
        setAll(list.filter((p) => p.dist <= MAX_DIST).sort((a, b) => a.dist - b.dist));
        setStale(loaded.stale);
        setProvider(loaded.provider);
        setStatus('ready');
      })
      .catch((e) => {
        if (cancelled) return;
        console.error(`${LOG} ошибка: источники не дали список`, e);
        setErrorText(e instanceof Error ? e.message : String(e));
        setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [origin]);

  // Виджет карты: Яндекс Карты. Метки ставим по показанному списку.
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
  const todayIdx = minskClock(now).day;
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
      data-source={status === 'ready' ? provider : undefined}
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
            {status === 'ready' && <p className='nearby-note'>{provider === '2gis' ? t.twogisNote : t.osmNote}</p>}
            {status === 'ready' && stale && <p className='nearby-note'>{t.stale}</p>}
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
            {shown.map((p) => {
              const info = openInfo(p.schedule, now, t);
              return (
                <li key={p.id}>
                  <button
                    className='nearby-item'
                    type='button'
                    aria-current={active === p.id ? 'true' : undefined}
                    aria-expanded={active === p.id}
                    onClick={() => setActive(active === p.id ? null : p.id)}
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
                      {info.state !== 'unknown' && (
                        <small>
                          <span className={`nearby-status is-${info.state}`}>{info.state === 'open' ? t.open : t.closed}</span>
                          {` · ${t.today} ${info.today}${info.note ? ` · ${info.note}` : ''}`}
                        </small>
                      )}
                    </span>
                    <span className='nearby-dist'>{fmt(p.dist)}</span>
                  </button>
                  {active === p.id && (
                    <>
                      {p.schedule ? (
                        <WeekTable schedule={p.schedule} t={t} labels={DAY_LABELS[lang]} today={todayIdx} />
                      ) : p.hours ? (
                        <p className='nearby-raw-hours'>{p.hours}</p>
                      ) : null}
                      <div className='nearby-actions'>
                        <a href={routeHref(p)} target='_blank' rel='noreferrer'>
                          {t.route} ↗
                        </a>
                        {p.phone && <a href={`tel:${p.phone.replace(/[^+\d]/g, '')}`}>{p.phone}</a>}
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <p className='nearby-credit muted'>{provider === '2gis' ? t.creditTwogis : t.credit}</p>
    </section>
  );
}
