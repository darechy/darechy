import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import VedaMark from './VedaMark';

import { postChat, transcribe, type ChatResponse } from './api';
import { AppCtx } from './context';
import { EXAMPLES, useT } from './i18n';
import { BrandMark, Icon } from './icons';
import { speak, stopSpeaking } from './speech';
import { useU } from './ui';

export type AssistantRequest = { text?: string; serviceId?: string; voice?: boolean; nonce: number } | null;

type Msg =
  | { role: 'user'; text: string }
  | { role: 'bot'; resp: ChatResponse; rating?: 'like' | 'dislike' }
  | { role: 'error'; text: string };

type SavedChat = { id: string; messages: Msg[] };
const VedaAnswer = lazy(() => import('./VedaAnswer'));
const historyKey = 'darechy.chat.history.v1';

function readHistory(): SavedChat[] {
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey) ?? '[]');
    return Array.isArray(saved) ? saved.filter(chat =>
      typeof chat?.id === 'string' && Array.isArray(chat.messages)) : [];
  } catch {
    return [];
  }
}

function CopyMessage({ text, be }: { text: string; be: boolean }) {
  const [status, setStatus] = useState<'idle' | 'done' | 'error'>('idle');
  const label = be ? 'Скапіяваць' : 'Копировать';
  return <button type="button" title={label} aria-label={label} onClick={async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('done');
    } catch {
      setStatus('error');
    }
  }}>
    <Icon name={status === 'done' ? 'check' : 'copy'} size={14} />
    <span role="status" className="message-action-status">
      {status === 'done' ? (be ? 'Скапіявана' : 'Скопировано') :
        status === 'error' ? (be ? 'Не ўдалося скапіяваць' : 'Не удалось скопировать') : ''}
    </span>
  </button>;
}

function NewChatIcon() {
  return (
    <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  );
}

function sourceLink(value?: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch { return null; }
}

function newSessionId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `s-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export default function Assistant({
  open,
  page = false,
  onClose,
  request,
}: {
  open: boolean;
  page?: boolean;
  onClose: () => void;
  request: AssistantRequest;
}) {
  const { t, lang } = useT();
  const u = useU();
  const { kiosk, services } = useContext(AppCtx);
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 680px)').matches);
  const [historyOpen, setHistoryOpen] = useState(!compact);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const historyPanel = useRef<HTMLElement>(null);
  const historyLabel = lang === 'be' ? 'Гісторыя чатаў' : 'История чатов';
  useEffect(() => {
    const media = window.matchMedia('(max-width: 680px)');
    const update = () => { setCompact(media.matches); setHistoryOpen(!media.matches); };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const closeHistory = () => {
    setHistoryOpen(false);
    requestAnimationFrame(() => historyToggle.current?.focus());
  };
  const openHistory = () => {
    setHistoryOpen(true);
    if (compact) requestAnimationFrame(() => historyPanel.current?.querySelector('button')?.focus());
  };
  const hideHistoryOnPhone = () => {
    if (compact) closeHistory();
  };
  const [history, setHistory] = useState(() => page ? readHistory() : []);
  const [messages, setMessages] = useState<Msg[]>(() => history[0]?.messages ?? []);
  const [storageFailed, setStorageFailed] = useState(false);
  const [effort, setEffort] = useState<'quick' | 'standard' | 'deep'>('standard');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [typing, setTyping] = useState(false);
  const [serviceId, setServiceId] = useState<string | undefined>();
  const serviceRef = useRef<string | undefined>(undefined);
  const busyRef = useRef(false);
  const discard = useRef(false);
  const sessionId = useRef(history[0]?.id ?? newSessionId());
  const recorder = useRef<MediaRecorder | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!page || !messages.some(message => message.role === 'user')) return;
    const id = sessionId.current;
    setHistory(previous => {
      if (previous[0]?.id === id && previous[0].messages === messages) return previous;
      return [{ id, messages }, ...previous.filter(chat => chat.id !== id)];
    });
  }, [messages, page]);

  useEffect(() => {
    if (!page || !history.length) return;
    try {
      localStorage.setItem(historyKey, JSON.stringify(history));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }, [history, page]);

  function switchChat(chat?: SavedChat) {
    if (busyRef.current || recording || transcribing) return;
    stopSpeaking();
    sessionId.current = chat?.id ?? newSessionId();
    serviceRef.current = undefined;
    setServiceId(undefined);
    setMessages(chat?.messages ?? []);
    setInput('');
  }

  const modeMenu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!page || !open) return;
    function closeOutside(event: PointerEvent) {
      const menu = modeMenu.current;
      if (menu?.open && !event.composedPath().includes(menu)) menu.open = false;
    }
    function closeOnEscape(event: KeyboardEvent) {
      const menu = modeMenu.current;
      if (event.key !== 'Escape' || !menu?.open) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      menu.open = false;
      menu.querySelector('summary')?.focus();
    }
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [page, open]);

  const serviceList = services.kind === 'ok' ? services.data : [];
  const contextService = serviceList.find((s) => s.id === serviceId);

  const pushError = (text: string) => setMessages((prev) => [...prev, { role: 'error', text }]);

  const send = async (raw: string) => {
    const message = raw.trim();
    if (!message || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setInput('');
    setMessages((prev) => [...prev, { role: 'user', text: message }]);
    try {
      const resp = await postChat({ message, session_id: sessionId.current, service_id: serviceRef.current, top_k: effort === 'quick' ? 4 : effort === 'deep' ? 8 : 6, effort });
      setMessages((prev) => [...prev, { role: 'bot', resp }]);
      if (kiosk) speak(resp.answer, lang);
    } catch (err) {
      pushError(`${t('chat_err')}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      recorder.current?.stop();
      return;
    }
    if (busyRef.current || transcribing) return;
    stopSpeaking();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: Blob[] = [];
      const mr = new MediaRecorder(stream);
      mr.ondataavailable = (event) => chunks.push(event.data);
      mr.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        setRecording(false);
        if (discard.current) {
          discard.current = false;
          return;
        }
        setTranscribing(true);
        try {
          const text = await transcribe(new Blob(chunks, { type: mr.mimeType || 'audio/webm' }));
          if (text.trim()) void send(text);
        } catch (err) {
          pushError(`${t('chat_err')}: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          setTranscribing(false);
        }
      };
      mr.start();
      recorder.current = mr;
      setRecording(true);
    } catch {
      pushError(t('mic_err'));
    }
  };

  useEffect(() => {
    if (!request) return;
    serviceRef.current = request.serviceId;
    setServiceId(request.serviceId);
    if (request.text) void send(request.text);
    else if (request.voice) void toggleRecording();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.nonce]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, busy]);

  useEffect(() => {
    if (!open) {
      stopSpeaking();
      if (recorder.current?.state === 'recording') {
        discard.current = true;
        recorder.current.stop();
      }
      return;
    }
    const timer = window.setTimeout(() => {
      if (!kiosk) inputRef.current?.focus();
    }, 250);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose, kiosk]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send(input);
  };

  const modes = [
    { value: 'quick', label: lang === 'be' ? 'Хутка' : 'Быстро' },
    { value: 'standard', label: lang === 'be' ? 'Звычайна' : 'Обычно' },
    { value: 'deep', label: lang === 'be' ? 'Максімум' : 'Максимум' },
  ] as const;
  const modeLabel = lang === 'be' ? 'Рэжым адказу' : 'Режим ответа';
  const isEmptyPage = page && messages.length === 0;

  const form = (
    <form className='asst-form' onSubmit={onSubmit}>
      {!kiosk && (
        <button
          className={`mic ${recording ? 'is-rec' : ''}`}
          type='button'
          onClick={() => void toggleRecording()}
          aria-label={recording ? t('mic_stop') : t('mic')}
          title={recording ? t('mic_stop') : t('mic')}
        >
          <Icon name={recording ? 'stop' : 'mic'} size={22} />
        </button>
      )}
      <input
        ref={inputRef}
        value={recording ? t('listening') : input}
        onChange={(event) => setInput(event.target.value)}
        placeholder={t('chat_ph')}
        disabled={recording}
        aria-label={t('chat_ph')}
      />
      {page && <details className="composer-mode" ref={modeMenu}>
        <summary aria-label={modeLabel + ': ' + modes.find(mode => mode.value === effort)?.label}>
          <strong>Veda V4.2</strong>
          <span className="composer-mode-value" key={effort}>{modes.find(mode => mode.value === effort)?.label}</span>
        </summary>
        <fieldset disabled={busy}>
          <legend>{modeLabel}</legend>
          <div className="composer-segments">
            {modes.map(mode => <label key={mode.value}>
              <input type="radio" name="answer-effort" checked={effort === mode.value}
                onChange={() => setEffort(mode.value)} />
              <span>{mode.label}</span>
            </label>)}
          </div>
        </fieldset>
      </details>}
      <button className='btn btn-primary' type='submit' aria-label={t('send')} disabled={busy || recording || transcribing || !input.trim()}>
        {page ? <span className='chat-send-icon'><Icon name='arrow' size={20} /></span> : t('send')}
      </button>
    </form>
  );

  return (
    <>
      {!page && <div className={`asst-overlay ${open ? 'is-open' : ''}`} onClick={onClose} aria-hidden='true' />}
      <aside className={`asst ${page ? "chat-page" : ""} ${open ? 'is-open' : ''}`} role={page ? 'main' : 'dialog'} aria-modal={page ? undefined : false} aria-label={t('chat_title')} aria-hidden={!open} data-history-open={page ? historyOpen : undefined} onKeyDown={event => {
        if (page && event.key === 'Escape' && historyOpen) closeHistory();
      }}>
        {page && historyOpen && <button type="button" className="chat-history-scrim" tabIndex={-1} aria-hidden="true" onClick={closeHistory} />}
        {page && <nav id="veda-history" ref={historyPanel} inert={!historyOpen} className="chat-sidebar" aria-label={historyLabel}>
          <button className="chat-history-close" type="button" aria-label={t('close')} onClick={closeHistory}><Icon name="close" size={20} /></button>
          <a className="chat-brand" href="#/" aria-label="ДаРэчы"><BrandMark size={37} /></a>
          <button type="button" className="chat-newchat" onClick={() => { switchChat(); hideHistoryOnPhone(); }} disabled={busy || recording || transcribing}>
            <NewChatIcon />
            <span>{lang === 'be' ? 'Новы чат' : 'Новый чат'}</span>
          </button>
          {history.length > 0 && <p className="chat-history-label">Чаты</p>}
          <div className="chat-history" aria-label={lang === 'be' ? 'Гісторыя чатаў' : 'История чатов'}>
            {history.map(chat => <button key={chat.id} type="button"
              aria-current={sessionId.current === chat.id ? 'true' : undefined}
              disabled={busy || recording || transcribing} onClick={() => { switchChat(chat); hideHistoryOnPhone(); }}>
              <span>{chat.messages.find(message => message.role === 'user')?.text}</span>
            </button>)}
          </div>
          {storageFailed && <p role="status">{lang === 'be' ? 'Не ўдалося захаваць гісторыю' : 'Не удалось сохранить историю'}</p>}
          <a className="chat-home" href="#/">
            <Icon name="house" size={20} />
            <span>{lang === 'be' ? 'На галоўную' : 'На главную'}</span>
          </a>
        </nav>}
        <div className={`chat-workspace${isEmptyPage ? ' is-empty' : ''}`} inert={page && compact && historyOpen}>
        <header className='asst-head'>
          {page && <button ref={historyToggle} className="icon-btn chat-history-toggle" type="button" aria-label={historyLabel} aria-controls="veda-history" aria-expanded={historyOpen} onClick={historyOpen ? closeHistory : openHistory}>
            <Icon name="sidebar" size={22} />
          </button>}
          <div className="chat-header-title">
            <h2>{page ? 'Veda V4.2' : kiosk ? u('k_asst_title') : t('chat_title')}</h2>
            {contextService && (
              <p className='asst-context'>
                {t('chat_about')}: {contextService.title}
              </p>
            )}
          </div>
          {kiosk ? (
            <button className='k-btn' type='button' onClick={onClose}>
              <Icon name='close' size={30} /> {t('close')}
            </button>
          ) : (
            <button className='icon-btn' type='button' onClick={onClose} aria-label={t('close')}>
              <Icon name='close' size={22} />
            </button>
          )}
        </header>

        <div className='asst-body' aria-live='polite'>
          {messages.length === 0 && (
            <div className='asst-empty'>
              {page && <VedaMark />}
              {page && <h1>{lang === 'be' ? 'Што вам трэба аформіць?' : 'Что вам нужно оформить?'}</h1>}
              <p>{t('chat_empty')}</p>
              {!page && (
                <>
                  <p className='asst-try'>{u('a_try')}</p>
                  <ul className='chips'>
                    {EXAMPLES[lang].map((example) => (
                      <li key={example}>
                        <button className='chip' type='button' onClick={() => void send(example)}>
                          {example}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
          {messages.map((msg, index) => {
            if (msg.role === 'user') {
              return (
                <div key={index} className='msg msg-user'>
                  {msg.text}
                  {page && <div className="message-actions"><CopyMessage key={sessionId.current} text={msg.text} be={lang === 'be'} /></div>}
                </div>
              );
            }
            if (msg.role === 'error') {
              return (
                <div key={index} className='msg msg-error'>
                  {msg.text}
                </div>
              );
            }
            const { resp } = msg;
            const suggested = (resp.refusal ? [] : resp.suggested_services)
              .map((id) => serviceList.find((s) => s.id === id))
              .filter((s) => s !== undefined);
            return (
              <div key={`${sessionId.current}-${index}`} className={`msg msg-bot ${resp.refusal ? 'msg-refusal' : ''}`}>
                {!page && resp.refusal && <span className='msg-flag'>{t('refusal')}</span>}
                {page ? <div className='msg-text veda-prose'>
                  <Suspense fallback={<p>{resp.answer}</p>}><VedaAnswer text={resp.answer} /></Suspense>
                </div> : <p className='msg-text'>{resp.answer}</p>}
                {!page && <button className='link-btn' type='button' onClick={() => speak(resp.answer, lang)}>
                  <Icon name='speaker' size={kiosk ? 28 : 20} /> {u('a_speak')}
                </button>}
                {resp.citations.length > 0 && (
                  <details className='cites'>
                    <summary>
                      <Icon name='doc' size={17} />
                      {lang === 'be' ? 'Крыніцы' : 'Источники'} <span className="cite-count">{resp.citations.length}</span>
                    </summary>
                    {resp.citations.map((c) => {
                      const link = sourceLink(c.url);
                      const meta = [c.doc_number, c.doc_date, c.location].filter(Boolean).join(' · ');
                      return (
                        <figure className='cite' key={c.chunk_id}>
                          <blockquote>{c.quote}</blockquote>
                          <figcaption>
                            <strong>{c.doc_title}</strong>
                            {meta && <span> · {meta}</span>}
                            {link && (
                              <>
                                {' '}
                                <a href={link.href} target='_blank' rel='noreferrer'>
                                  {link.hostname} <Icon name='external' size={14} />
                                </a>
                              </>
                            )}
                          </figcaption>
                        </figure>
                      );
                    })}
                  </details>
                )}
                {suggested.length > 0 && (
                  <div className='suggested'>
                    <h3>{t('suggested')}</h3>
                    <ul>
                      {suggested.map((s) => (
                        <li key={s.id}>
                          <a href={`#/service/${encodeURIComponent(s.id)}`} onClick={page ? undefined : onClose}>
                            {s.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {page && <div className="message-actions">
                  {(['like', 'dislike'] as const).map(rating => {
                    const label = rating === 'like' ? (lang === 'be' ? 'Падабаецца' : 'Нравится') :
                      (lang === 'be' ? 'Не падабаецца' : 'Не нравится');
                    return <button key={rating} type="button" title={label} aria-label={label}
                      aria-pressed={msg.rating === rating}
                      onClick={() => setMessages(previous => previous.map((entry, position) =>
                        position === index && entry.role === 'bot'
                          ? { ...entry, rating: entry.rating === rating ? undefined : rating }
                          : entry))}>
                      <Icon name={rating} size={14} />
                    </button>;
                  })}
                  <CopyMessage key={sessionId.current} text={resp.answer} be={lang === 'be'} />
                  <button type="button" title={u('a_speak')} aria-label={u('a_speak')}
                    onClick={() => speak(resp.answer, lang)}><Icon name="speaker" size={14} /></button>
                </div>}
              </div>
            );
          })}
          {busy && (
            <div className='msg msg-bot msg-thinking' role='status'>
          <span className='thinking-pulse' aria-hidden='true' />
              {t('thinking')}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {kiosk ? (
          <div className='voice'>
            <button className={`voice-btn ${recording ? 'is-rec' : ''}`} type='button' onClick={() => void toggleRecording()} disabled={busy || transcribing}>
              <span className='voice-ic'>
                <Icon name={recording ? 'stop' : 'mic'} size={44} />
              </span>
              <span>{transcribing ? u('v_busy') : recording ? u('v_stop') : u('v_start')}</span>
            </button>
            <p className='voice-hint'>{recording ? u('v_hint_rec') : u('v_hint')}</p>
            <button className='link-btn' type='button' onClick={() => setTyping((v) => !v)}>
              <Icon name='keyboard' size={28} /> {u('k_type')}
            </button>
            {typing && form}
          </div>
        ) : (
          <>
            {form}
            {isEmptyPage && (
              <ul className='chips chat-starters'>
                {EXAMPLES[lang].map((example) => (
                  <li key={example}>
                    <button className='chip' type='button' onClick={() => void send(example)}>
                      {example}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {page && (
              <p className='chat-disclaimer'>
                {lang === 'be'
                  ? 'Veda V4.2 адказвае па нарматыўных актах, але можа памыляцца. Правярайце важныя звесткі.'
                  : 'Veda V4.2 отвечает по нормативным актам, но может ошибаться. Проверяйте важные сведения.'}
              </p>
            )}
          </>
        )}
        </div>
      </aside>
    </>
  );
}
