import { useContext, useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import {
  ApiError,
  createPlanApi,
  deletePlanApi,
  fetchMe,
  getToken,
  listPlans,
  logoutUser,
  postChat,
  setDoneApi,
  setToken,
  type AuthUser,
  type Plan,
  type Service,
} from './api';
import { AppCtx } from './context';
import { SITUATIONS, useT } from './i18n';
import { Icon, situationIcon } from './icons';

const LOCAL_KEY = 'darechy:plans:v1';

function readLocal(): Plan[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw.filter((plan) => typeof plan?.id === 'string' && Array.isArray(plan.services))
      : [];
  } catch {
    return [];
  }
}

function writeLocal(plans: Plan[]): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(plans));
  } catch {
    // приватный режим: просто не сохраняем
  }
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function progress(plan: Plan, catalog: Service[]) {
  let total = 0;
  let count = 0;
  for (const item of plan.services) {
    const size = catalog.find((service) => service.id === item.service_id)?.checklist.length ?? 0;
    total += size;
    count += item.done.filter((index) => index < size).length;
  }
  return { total, count, percent: total ? Math.round((count / total) * 100) : 0 };
}

// После входа переносим планы из браузера в аккаунт; не перенесённые остаются в браузере.
export async function importLocalPlans() {
  const local = readLocal();
  const failed: Plan[] = [];
  for (const plan of local) {
    try {
      const created = await createPlanApi(plan.title, plan.services.map((item) => item.service_id));
      for (const item of plan.services) {
        if (item.done.length) await setDoneApi(created.id, item.service_id, item.done);
      }
    } catch {
      failed.push(plan);
    }
  }
  writeLocal(failed);
}

export default function PlansPage({ onLogin, onSignedOut }: { onLogin: () => void; onSignedOut: () => void }) {
  const { lang } = useT();
  const be = lang === 'be';
  const tx = (ru: string, bel: string) => (be ? bel : ru);
  const { services, situations } = useContext(AppCtx);
  const catalog = services.kind === 'ok' ? services.data : [];
  const known = new Set(catalog.map((service) => service.id));

  const [user, setUser] = useState<AuthUser | null>(null);
  const [ready, setReady] = useState(() => !getToken());
  const [plans, setPlans] = useState<Plan[]>(() => (getToken() ? [] : readLocal()));
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState('');
  // Вход по сохранённому токену.
  useEffect(() => {
    if (!getToken()) return;
    let alive = true;
    (async () => {
      try {
        const me = await fetchMe();
        const list = await listPlans();
        if (alive) {
          setUser(me);
          setPlans(list);
        }
      } catch (err) {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 401) {
          setToken(null);
          onSignedOut();
        }
        else setError(message(err));
        setPlans(readLocal());
      } finally {
        if (alive) setReady(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Без аккаунта план живёт в браузере.
  useEffect(() => {
    if (ready && !user) writeLocal(plans);
  }, [plans, user, ready]);

  const createPlan = async (title: string, serviceIds: string[]): Promise<boolean> => {
    const ids = serviceIds.filter((id) => known.has(id));
    if (!ids.length) return false;
    try {
      if (user) {
        const created = await createPlanApi(title, ids);
        setPlans((prev) => [created, ...prev]);
      } else {
        const created: Plan = {
          id: `local-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 6)}`,
          title,
          created_at: new Date().toISOString(),
          services: ids.map((id) => ({ service_id: id, done: [] })),
        };
        setPlans((prev) => [created, ...prev]);
      }
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    }
  };

  const generate = async (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setError('');
    setNote('');
    try {
      const resp = await postChat({ message: text, effort: 'quick' });
      const ids = resp.refusal ? [] : resp.suggested_services.filter((id) => known.has(id));
      const title = text.length > 80 ? `${text.slice(0, 79)}…` : text;
      if (ids.length && (await createPlan(title, ids))) {
        setQuestion('');
        setNote(resp.answer);
      } else if (!ids.length) {
        setNote(
          `${tx('ИИ не нашёл подходящих услуг. Уточните вопрос.', 'ШІ не знайшоў адпаведных паслуг. Удакладніце пытанне.')} ${resp.answer}`,
        );
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const fromSituation = async (title: string, serviceIds: string[]) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNote('');
    await createPlan(title, serviceIds);
    setBusy(false);
  };

  const toggleItem = async (plan: Plan, serviceId: string, index: number) => {
    const current = plan.services.find((item) => item.service_id === serviceId);
    if (!current) return;
    const done = current.done.includes(index)
      ? current.done.filter((value) => value !== index)
      : [...current.done, index].sort((a, b) => a - b);
    const apply = (value: number[]) =>
      setPlans((prev) =>
        prev.map((entry) =>
          entry.id === plan.id
            ? {
                ...entry,
                services: entry.services.map((item) =>
                  item.service_id === serviceId ? { ...item, done: value } : item,
                ),
              }
            : entry,
        ),
      );
    apply(done);
    if (!user) return;
    try {
      await setDoneApi(plan.id, serviceId, done);
    } catch (err) {
      apply(current.done);
      setError(message(err));
    }
  };

  const removePlan = async (plan: Plan) => {
    if (!window.confirm(tx('Удалить этот план?', 'Выдаліць гэты план?'))) return;
    try {
      if (user) await deletePlanApi(plan.id);
      setPlans((prev) => prev.filter((entry) => entry.id !== plan.id));
    } catch (err) {
      setError(message(err));
    }
  };

  const signOut = async () => {
    try {
      await logoutUser();
    } catch {
      // токен всё равно забываем на этой стороне
    }
    setToken(null);
    onSignedOut();
    setUser(null);
    setPlans(readLocal());
  };

  const routes = (situations.kind === 'ok' ? situations.data : []).map((situation) => {
    const meta = SITUATIONS.find((entry) => entry.id === situation.id);
    return { id: situation.id, title: meta ? meta[lang].title : situation.title, serviceIds: situation.service_ids };
  });

  return (
    <section className='wrap section plan-page'>
      <a className='plan-back' href='#/'>
        <Icon name='back' size={18} /> {tx('На главную', 'На галоўную')}
      </a>

      <header className='plan-head'>
        <h1 className='page-title'>{tx('Мой план', 'Мой план')}</h1>
        <p className='lead'>
          {tx(
            'Опишите ситуацию, чтобы подобрать услуги. Отмечайте документы в плане по мере того, как их собираете.',
            'Апішыце сітуацыю, каб падабраць паслугі. Адзначайце дакументы ў плане па меры таго, як іх збіраеце.',
          )}
        </p>
      </header>

      <div className='plan-grid'>
        <div className='plan-main'>
          <section className='plan-box plan-build' aria-labelledby='plan-q-label'>
            <form onSubmit={(event) => void generate(event)}>
              <label id='plan-q-label' htmlFor='plan-q'>
                {tx('Что вам нужно оформить?', 'Што вам трэба аформіць?')}
              </label>
              <div className='plan-field'>
                <input
                  id='plan-q'
                  value={question}
                  onChange={(event) => setQuestion(event.target.value)}
                  placeholder={tx('Например: родился ребёнок', 'Напрыклад: нарадзіўся дзіця')}
                  autoComplete='off'
                />
                <button className='btn btn-primary' type='submit' disabled={busy || !question.trim()}>
                  {busy ? tx('Составляю…', 'Складаю…') : tx('Составить план', 'Скласці план')}
                </button>
              </div>
            </form>

            {routes.length > 0 && (
              <>
                <p className='plan-sub'>{tx('Или возьмите готовый маршрут', 'Або вазьміце гатовы маршрут')}</p>
                <div className='plan-routes'>
                  {routes.map((route) => (
                    <button
                      key={route.id}
                      className='plan-route'
                      type='button'
                      disabled={busy}
                      onClick={() => void fromSituation(route.title, route.serviceIds)}
                    >
                      <span className='plan-route-ic'>
                        <Icon name={situationIcon(route.id)} size={20} />
                      </span>
                      <span>{route.title}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>

          {error && (
            <p className='status status-error' role='alert'>
              {error}
            </p>
          )}
          {note && (
            <div className='plan-note'>
              <span className='plan-note-tag'>{tx('Ответ ИИ', 'Адказ ШІ')}</span>
              <p>{note}</p>
            </div>
          )}

          {!ready ? (
            <p className='status'>{tx('Загрузка…', 'Загрузка…')}</p>
          ) : plans.length === 0 ? (
            <div className='plan-empty'>
              <h2>{tx('Планов пока нет', 'Планаў пакуль няма')}</h2>
              <p>
                {tx(
                  'Здесь появятся ваши сохранённые планы.',
                  'Тут з’явяцца вашы захаваныя планы.',
                )}
              </p>
            </div>
          ) : (
            <div className='plan-list'>
              <p className='plan-pill'>
                <Icon name='doc' size={14} />
                {user ? tx('Сохранено в вашем аккаунте', 'Захавана ў вашым акаўнце') : tx('Хранится только в этом браузере', 'Захоўваецца толькі ў гэтым браўзеры')}
              </p>
              {plans.map((plan) => {
                const stats = progress(plan, catalog);
                return (
                  <article className='plan-card' key={plan.id}>
                    <header className='plan-card-head'>
                      <div>
                        <h2>{plan.title}</h2>
                        <p className='muted'>
                          {new Date(plan.created_at).toLocaleDateString(be ? 'be-BY' : 'ru-RU')} · {tx('услуг', 'паслуг')}: {plan.services.length}
                        </p>
                      </div>
                      <button className='plan-del' type='button' onClick={() => void removePlan(plan)}>
                        {tx('Удалить', 'Выдаліць')}
                      </button>
                    </header>

                    <div className='plan-meter'>
                      <div className='progress' role='progressbar' aria-valuenow={stats.percent} aria-valuemin={0} aria-valuemax={100}>
                        <span style={{ width: `${stats.percent}%` }} />
                      </div>
                      <span className='plan-meter-txt'>
                        {stats.count} {tx('из', 'з')} {stats.total} {tx('документов собрано', 'дакументаў сабрана')}
                      </span>
                    </div>

                    <ol className='plan-steps'>
                      {plan.services.map((item, position) => {
                        const service = catalog.find((entry) => entry.id === item.service_id);
                        const size = service?.checklist.length ?? 0;
                        const got = item.done.filter((index) => index < size).length;
                        return (
                          <li className='plan-step' key={item.service_id}>
                            <span className='plan-step-n'>{position + 1}</span>
                            <details open={position === 0}>
                              <summary>
                                <span className='plan-step-title'>{service ? service.title : item.service_id}</span>
                                <span className={`plan-step-count${size > 0 && got === size ? ' is-full' : ''}`}>
                                  {got}/{size}
                                </span>
                              </summary>
                              {service && (
                                <>
                                  <ul className='checklist'>
                                    {service.checklist.map((row, index) => {
                                      const checked = item.done.includes(index);
                                      return (
                                        <li key={index} className={checked ? 'is-done' : ''}>
                                          <label>
                                            <input
                                              type='checkbox'
                                              checked={checked}
                                              onChange={() => void toggleItem(plan, item.service_id, index)}
                                            />
                                            <span className='box' aria-hidden='true' />
                                            <span>
                                              <strong>{row.item}</strong>
                                              <small>{row.where}</small>
                                            </span>
                                          </label>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                  <a className='plan-open' href={`#/service/${encodeURIComponent(service.id)}`}>
                                    {tx('Открыть услугу', 'Адкрыць паслугу')} →
                                  </a>
                                </>
                              )}
                            </details>
                          </li>
                        );
                      })}
                    </ol>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <aside className='plan-side'>
          <section className='plan-box plan-account' aria-labelledby='plan-acc'>
            <h2 id='plan-acc'>
              {tx('Аккаунт ДаРэчы', 'Акаўнт ДаРэчы')}
            </h2>
            {user ? (
              <>
                <p className='plan-who'>
                  <span className='plan-ava'>{user.email.slice(0, 1).toUpperCase()}</span>
                  <span>{user.email}</span>
                </p>
                <p className='muted'>{tx('Планы сохраняются в базе и доступны с любого устройства.', 'Планы захоўваюцца ў базе і даступныя з любой прылады.')}</p>
                <div className='account-services'>
                  <h3>{tx('Госуслуги и документы', 'Дзяржпаслугі і дакументы')}</h3>
                  <a href='#/cabinet'>{tx('Заявления и запись к врачу', 'Заявы і запіс да ўрача')} <Icon name='arrow' size={16} /></a>
                  <a href='https://platform.gov.by/'>{tx('Подать заявление на Е-Паслуге', 'Падаць заяву на Е-Паслузе')} <Icon name='external' size={16} /></a>
                </div>
                <button className='btn btn-outline' type='button' onClick={() => void signOut()}>
                  {tx('Выйти', 'Выйсці')}
                </button>
              </>
            ) : (
              <>
                <p className='muted'>
                  {tx(
                    'Регистрация необязательна. Без неё план хранится только в этом браузере.',
                    'Рэгістрацыя неабавязковая. Без яе план захоўваецца толькі ў гэтым браўзеры.',
                  )}
                </p>
                <button className='btn btn-outline' type='button' onClick={onLogin}>{tx('Войти', 'Увайсці')}</button>
              </>
            )}
          </section>

        </aside>
      </div>
    </section>
  );
}
