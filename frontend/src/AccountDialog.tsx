import { useEffect, useRef, useState, type FormEvent } from 'react';
import { loginUser, registerUser, setToken } from './api';
import { Icon } from './icons';
import { useT } from './i18n';

export type AccountMode = 'login' | 'register';

export default function AccountDialog({ mode, onMode, onClose, onSignedIn }: {
  mode: AccountMode;
  onMode: (mode: AccountMode) => void;
  onClose: () => void;
  onSignedIn: () => Promise<void>;
}) {
  const { lang } = useT();
  const be = lang === 'be';
  const dialog = useRef<HTMLDialogElement>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const registering = mode === 'register';

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await (registering ? registerUser : loginUser)(email.trim(), password);
      setToken(result.token);
      await onSignedIn();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return <dialog className="account-dialog" ref={dialog} aria-labelledby="account-title" onCancel={event => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <button type="button" className="icon-btn account-close" aria-label={be ? 'Закрыць' : 'Закрыть'} disabled={busy} onClick={onClose}>
      <Icon name="close" size={22} />
    </button>
    <h2 id="account-title">{registering ? (be ? 'Стварыць акаўнт' : 'Создать аккаунт') : (be ? 'Уваход у ДаРэчы' : 'Вход в ДаРэчы')}</h2>
    <form className="plan-auth-form" onSubmit={submit} aria-busy={busy}>
      <label>E-mail<input type="email" autoFocus autoComplete="username" required value={email} onChange={event => setEmail(event.target.value)} /></label>
      <label>Пароль<input type="password" autoComplete={registering ? 'new-password' : 'current-password'} minLength={8} required value={password} onChange={event => setPassword(event.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? (be ? 'Пачакайце…' : 'Подождите…') : registering ? (be ? 'Зарэгістравацца' : 'Зарегистрироваться') : (be ? 'Увайсці' : 'Войти')}
      </button>
    </form>
    <button type="button" className="link-btn" disabled={busy} onClick={() => { setError(''); setPassword(''); onMode(registering ? 'login' : 'register'); }}>
      {registering ? (be ? 'Ужо ёсць акаўнт? Увайсці' : 'Уже есть аккаунт? Войти') : (be ? 'Стварыць акаўнт' : 'Создать аккаунт')}
    </button>
  </dialog>;
}
