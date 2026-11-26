// Прокрутка к разделам главной (#/situations, #/services).
// Раскладка главной после перехода ещё сдвигается (GSAP, разворот каталога), поэтому одной прокрутки мало:
// после перехода несколько раз сверяемся с положением раздела и при необходимости допрокручиваем.

const TARGETS: Record<string, string> = {
  '#/situations': 'situations',
  '#/services': 'services',
};

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function headerOffset(): number {
  const header = document.querySelector<HTMLElement>('.hdr');
  return (header?.offsetHeight ?? 0) + 16;
}

function jumpTo(id: string, smooth: boolean): void {
  const el = document.getElementById(id);
  if (!el) return;
  const top = el.getBoundingClientRect().top + window.scrollY - headerOffset();
  window.scrollTo({ top: Math.max(0, top), behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
}

function settle(id: string, hash: string): void {
  [120, 700, 1500].forEach((delay, step) => {
    window.setTimeout(() => {
      if (window.location.hash !== hash) return;
      const el = document.getElementById(id);
      if (!el) return;
      const drift = el.getBoundingClientRect().top - headerOffset();
      if (Math.abs(drift) > 24) jumpTo(id, step === 0);
    }, delay);
  });
}

window.addEventListener('hashchange', () => {
  const id = TARGETS[window.location.hash];
  if (id) settle(id, window.location.hash);
});

// Повторный клик по ссылке на раздел, когда адрес уже такой же: hashchange не сработает, прокручиваем сами.
document.addEventListener('click', (event) => {
  const link = (event.target as Element | null)?.closest?.('a[href^="#/"]');
  if (!link) return;
  const href = link.getAttribute('href') ?? '';
  const id = TARGETS[href];
  if (id && window.location.hash === href) {
    event.preventDefault();
    jumpTo(id, true);
    settle(id, href);
  }
});

if (TARGETS[window.location.hash]) settle(TARGETS[window.location.hash], window.location.hash);

export {};
