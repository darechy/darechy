import { useContext, useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import {
  ApiError,
  createPlanApi,
  deletePlanApi,
  fetchMe,
  getToken,
  listPlans,
  loginUser,
  logoutUser,
  postChat,
  registerUser,
  setDoneApi,
  setToken,
  type AuthUser,
  type Plan,
  type Service,
} from './api';
import { AppCtx } from './context';
import { useT } from './i18n';
import { Icon } from './icons';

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

export default function PlansPage() {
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
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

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
        if (err instanceof ApiError && err.status === 401) setToken(null);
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

  // После входа переносим планы из браузера в аккаунт; не перенесённые остаются в браузере.
  const importLocal = async () => {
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
  };

  const submitAuth = async (mode: 'login' | 'register') => {
    setError('');
    if (!email.includes('@')) {
      setError(tx('Введите e-mail', 'Увядзіце e-mail'));
      return;
    }
    if (password.length < 8) {
      setError(tx('Пароль должен быть не короче 8 символов', 'Пароль павінен быць не карацейшым за 8 сімвалаў'));
      return;
    }
    setBusy(true);
    try {
      const result = await (mode === 'login' ? loginUser : registerUser)(email.trim(), password);
      setToken(result.token);
      setUser(result.user);
      await importLocal();
      setPlans(await listPlans());
      setPassword('');
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    try {
      await logoutUser();
    } catch {
      // токен всё равно забываем на этой стороне
    }
    setToken(null);
    setUser(null);
    setPlans(readLocal());
  };

  const situationList = situations.kind === 'ok' ? situations.data : [];

  return (
    <section className='wrap section plan-page'>
      <a className='plan-back' href='#/'>
        <Icon name='back' size={18} /> {tx('На главную', 'На галоўную')}
      </a>
      <header className='plan-head'>
        <h1 className='page-title'>Мой план</h1>
        <p className='lead'>
          {tx(
            'ИИ подберёт услуги под вашу ситуацию, а вы отмечаете, какие документы уже собраны.',
            'ШІ падбярэ паслугі пад вашу сітуацыю, а вы адзначаеце, якія дакументы ўжо сабраны.',
          )}
        </p>
      </header>

      <details className='plan-auth'>
        <summary>
          {user
            ? `${tx('Вы вошли как', 'Вы ўвайшлі як')} ${user.email}`
            : tx('Аккаунт (необязательно)', 'Акаўнт (неабавязкова)')}
        </summary>
        <p className='muted'>
          {tx(
            'Без аккаунта план хранится только в этом браузере. С аккаунтом он сохраняется в базе и доступен с любого устройства. Мы храним только e-mail и хеш пароля.',
            'Без акаўнта план захоўваецца толькі ў гэтым браўзеры. З акаўнтам ён захоўваецца ў базе і даступны з любой прылады. Мы захоўваем толькі e-mail і хэш пароля.',
          )}
        </p>
        {user ? (
          <button className='btn btn-outline' type='button' onClick={() => void signOut()}>
            {tx('Выйти', 'Выйсці')}
          </button>
        ) : (
          <form
            className='plan-auth-form'
            onSubmit={(event) => {
              event.preventDefault();
              void submitAuth('login');
            }}
          >
            <label>
              E-mail
              <input type='email' autoComplete='email' value={email} onChange={(event) => setEmail(event.target.value)} />
            </label>
            <label>
              {tx('Пароль (от 8 символов)', 'Пароль (ад 8 сімвалаў)')}
              <input
                type='password'
                autoComplete='current-password'
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <div className='plan-row'>
              <button className='btn btn-primary' type='submit' disabled={busy}>
                {tx('Войти', 'Увайсці')}
              </button>
              <button className='btn btn-outline' type='button' disabled={busy} onClick={() => void submitAuth('register')}>
                {tx('Создать аккаунт', 'Стварыць акаўнт')}
              </button>
            </div>
          </form>
        )}
      </details>

      <form className='plan-ask' onSubmit={(event) => void generate(event)}>
        <label htmlFor='plan-q'>{tx('Опишите ситуацию', 'Апішыце сітуацыю')}</label>
        <div className='askbox-row'>
          <input
            id='plan-q'
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder={tx('Например: родился ребёнок, что оформить?', 'Напрыклад: нарадзіўся дзіця, што аформіць?')}
            autoComplete='off'
          />
          <button className='btn btn-primary btn-lg' type='submit' disabled={busy || !question.trim()}>
            {busy ? tx('Составляю…', 'Складаю…') : tx('Составить план', 'Скласці план')}
          </button>
        </div>
      </form>

      {situationList.length > 0 && (
        <div className='plan-situations'>
          <p className='muted'>{tx('Или возьмите готовый маршрут:', 'Або вазьміце гатовы маршрут:')}</p>
          <ul className='chips'>
            {situationList.map((situation) => (
              <li key={situation.id}>
                <button
                  className='chip'
                  type='button'
                  disabled={busy}
                  onClick={() => void fromSituation(situation.title, situation.service_ids)}
                >
                  {situation.title}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <p className='status status-error' role='alert'>
          {error}
        </p>
      )}
      {note && <p className='plan-note'>{note}</p>}

      {!ready ? (
        <p className='status'>{tx('Загрузка…', 'Загрузка…')}</p>
      ) : plans.length === 0 ? (
        <p className='muted'>{tx('Планов пока нет.', 'Планаў пакуль няма.')}</p>
      ) : (
        <div className='plan-list'>
          {plans.map((plan) => {
            const stats = progress(plan, catalog);
            return (
              <article className='plan-card' key={plan.id}>
                <header className='plan-card-head'>
                  <div>
                    <h2>{plan.title}</h2>
                    <p className='muted'>
                      {new Date(plan.created_at).toLocaleDateString(be ? 'be-BY' : 'ru-RU')} · {stats.count}/{stats.total}{' '}
                      {tx('собрано', 'сабрана')}
                    </p>
                  </div>
                  <button className='btn btn-outline' type='button' onClick={() => void removePlan(plan)}>
                    {tx('Удалить план', 'Выдаліць план')}
                  </button>
                </header>
                <div className='progress' role='progressbar' aria-valuenow={stats.percent} aria-valuemin={0} aria-valuemax={100}>
                  <span style={{ width: `${stats.percent}%` }} />
                </div>
                {plan.services.map((item) => {
                  const service = catalog.find((entry) => entry.id === item.service_id);
                  return (
                    <section className='plan-service' key={item.service_id}>
                      <h3>
                        {service ? (
                          <a href={`#/service/${encodeURIComponent(service.id)}`}>{service.title}</a>
                        ) : (
                          item.service_id
                        )}
                      </h3>
                      {service && (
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
                      )}
                    </section>
                  );
                })}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
