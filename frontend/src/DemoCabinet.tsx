import { useContext, useEffect, useMemo, useState, type FormEvent } from 'react';
import { fetchMe } from './api';
import { AppCtx } from './context';
import { demoPortal, type DemoRequest, type DemoStatus } from './demoPortal';
import { Icon } from './icons';
import { useT } from './i18n';

const specialties = [
  ['Терапевт', 'Тэрапеўт'], ['Педиатр', 'Педыятр'], ['Стоматолог', 'Стаматолаг'], ['Офтальмолог', 'Афтальмолаг'],
];
const statuses: Record<DemoStatus, string[]> = {
  submitted: ['Подано', 'Пададзена'], review: ['На рассмотрении', 'На разглядзе'], ready: ['Готово', 'Гатова'],
  booked: ['Запись подтверждена', 'Запіс пацверджаны'], cancelled: ['Отменено', 'Скасавана'],
};
const nextStatus = { submitted: 'review', review: 'ready' } as const;

export default function DemoCabinet({ signedIn, onLogin }: { signedIn: boolean; onLogin: () => void }) {
  const { lang } = useT();
  const be = lang === 'be';
  const t = (ru: string, bel: string) => be ? bel : ru;
  const locale = be ? 'be-BY' : 'ru-RU';
  const { services } = useContext(AppCtx);
  const catalog = services.kind === 'ok' ? services.data : [];
  const [account, setAccount] = useState('');
  const [section, show] = useState<'history' | 'application' | 'appointment'>('history');
  const [requests, setRequests] = useState<DemoRequest[]>([]);
  const [serviceId, selectService] = useState('');
  const [specialty, selectSpecialty] = useState('0');
  const [slot, selectSlot] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const gateway = useMemo(() => account ? demoPortal(account) : null, [account]);
  const service = catalog.find(item => item.id === serviceId);

  useEffect(() => {
    if (!signedIn) return;
    let active = true;
    fetchMe().then(user => { if (active) setAccount(user.email.toLowerCase()); })
      .catch(() => { if (active) setError(be ? 'Не ўдалося адкрыць акаўнт.' : 'Не удалось открыть аккаунт.'); });
    return () => { active = false; };
  }, [signedIn, be]);
  useEffect(() => {
    if (!gateway) return;
    gateway.list().then(setRequests).catch(() => setError(be ? 'Лакальныя даныя недаступныя.' : 'Локальные данные недоступны.'));
  }, [gateway, be]);

  const slots = useMemo(() => [1, 2, 3].flatMap(days => [9, 12, 16].map(hour => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date.toISOString();
  })), []);
  const formatSlot = (value: string) => new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });

  async function update(task: () => Promise<void>, success: string) {
    if (!gateway || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
      setRequests(await gateway.list());
      setMessage(success);
      show('history');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!gateway) return;
    if (section === 'application' && service) {
      void update(() => gateway.create({ kind: 'application', topic: service.title, serviceId: service.id }), t('Заявление создано.', 'Заява створана.'));
    } else if (section === 'appointment' && slots.includes(slot)) {
      void update(() => gateway.create({ kind: 'appointment', topic: specialty, slot }), t('Демо-запись создана.', 'Дэма-запіс створаны.'));
    }
  }

  return <section className="wrap public-page demo-cabinet">
    <header className="page-head">
      <h1 className="page-title">{t('Личный кабинет', 'Асабісты кабінет')}</h1>
      <p className="lead">{t('Демо: заявления и запись к врачу сохраняются в этом браузере. В ведомства и клиники ничего не отправляется.', 'Дэма: заявы і запіс да ўрача захоўваюцца ў гэтым браўзеры. Ва ўстановы нічога не адпраўляецца.')}</p>
    </header>
    {!signedIn ? <button className="btn btn-primary" type="button" onClick={onLogin}>{t('Войти в ДаРэчы', 'Увайсці ў ДаРэчы')}</button> : <>
      <nav className="demo-actions" aria-label={t('Действия в кабинете', 'Дзеянні ў кабінеце')}>
        {([
          ['history', 'list', t('История и статусы', 'Гісторыя і статусы')],
          ['application', 'doc', t('Новое заявление', 'Новая заява')],
          ['appointment', 'clock', t('Записаться к врачу', 'Запісацца да ўрача')],
        ] as const).map(([id, icon, label]) => <button className={`btn ${section === id ? 'btn-primary' : 'btn-outline'}`} type="button" key={id} aria-pressed={section === id} onClick={() => { show(id); setError(''); setMessage(''); }}><Icon name={icon} size={18} />{label}</button>)}
      </nav>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {section === 'history' ? <div className="demo-history">
        {!requests.length && <p>{gateway ? t('Заявлений и записей пока нет.', 'Заяў і запісаў пакуль няма.') : !error && t('Загружаем кабинет…', 'Загружаем кабінет…')}</p>}
        {requests.map(item => <article key={item.id} className="demo-record">
          <span className="demo-status" data-status={item.status}>{statuses[item.status][be ? 1 : 0]}</span>
          <h2>{item.kind === 'appointment' ? specialties[Number(item.topic)]?.[be ? 1 : 0] : catalog.find(entry => entry.id === item.serviceId)?.title ?? item.topic}</h2>
          <p>{item.slot ? formatSlot(item.slot) : t('Создано ', 'Створана ') + formatSlot(item.created)}</p>
          <details>
            <summary>{t('Подробнее', 'Падрабязней')}</summary>
            <p>{t('Статус обновлён ', 'Статус абноўлены ')}{formatSlot(item.updated)}</p>
            {item.serviceId && <a href={`#/service/${encodeURIComponent(item.serviceId)}`}>{t('Услуга и документы', 'Паслуга і дакументы')}</a>}
            {(item.status === 'submitted' || item.status === 'review') && <button className="btn btn-outline" type="button" disabled={busy} onClick={() => void update(() => gateway!.changeStatus(item.id, nextStatus[item.status as keyof typeof nextStatus]), t('Статус обновлён.', 'Статус абноўлены.'))}>{t('Следующий демо-статус', 'Наступны дэма-статус')}</button>}
            {(['booked', 'submitted', 'review'] as DemoStatus[]).includes(item.status) && <button className="btn btn-outline" type="button" disabled={busy} onClick={() => void update(() => gateway!.changeStatus(item.id, 'cancelled'), t('Отменено.', 'Скасавана.'))}>{t('Отменить', 'Скасаваць')}</button>}
          </details>
        </article>)}
      </div> : <form className="demo-form" onSubmit={submit}>
        {section === 'application' ? <>
          <div><label htmlFor="demo-service">{t('Услуга', 'Паслуга')}</label>
            <select id="demo-service" required value={serviceId} onChange={event => selectService(event.target.value)}>
              <option value="">{services.kind === 'error' ? t('Каталог недоступен', 'Каталог недаступны') : t('Выберите услугу', 'Выберыце паслугу')}</option>
              {catalog.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </div>
          {service && <div><h2>{t('Что подготовить', 'Што падрыхтаваць')}</h2><ul>{service.checklist.map((item, index) => <li key={index}>{item.item}</li>)}</ul></div>}
        </> : <>
          <div><label htmlFor="demo-specialty">{t('Специалист', 'Спецыяліст')}</label>
            <select id="demo-specialty" value={specialty} onChange={event => selectSpecialty(event.target.value)}>{specialties.map((item, index) => <option key={index} value={index}>{item[be ? 1 : 0]}</option>)}</select>
          </div>
          <div><label htmlFor="demo-slot">{t('Демо-время', 'Дэма-час')}</label>
            <select id="demo-slot" required value={slot} onChange={event => selectSlot(event.target.value)}>
              <option value="">{t('Выберите дату и время', 'Выберыце дату і час')}</option>
              {slots.map(time => <option key={time} value={time} disabled={requests.some(item => item.status === 'booked' && item.topic === specialty && item.slot === time)}>{formatSlot(time)}</option>)}
            </select>
          </div>
        </>}
        <button type="submit" className="btn btn-primary" disabled={busy || !gateway}>{section === 'application' ? t('Подать демо-заявление', 'Падаць дэма-заяву') : t('Подтвердить демо-запись', 'Пацвердзіць дэма-запіс')}</button>
      </form>}
    </>}
  </section>;
}
