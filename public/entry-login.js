import { active, finished, mark, unmark } from './login-window.js';

const dialog = document.getElementById('login-window');
const position = 'signpuddle-reading-position';
const readLink = 'header a[href^="/auth/sign-in?"]';
const saveLink = '.entry a[href^="/auth/sign-in?"]';

function restorePosition() {
  const saved = JSON.parse(sessionStorage.getItem(position));
  sessionStorage.removeItem(position);
  // A matched position or a pending save has its own server-selected focus.
  if (saved?.entry !== location.pathname || document.querySelector('.entry [autofocus]:not(a, [popover] *)')) return;
  const control = document.querySelector(saved.save ? saveLink : readLink) ?? document.querySelector('header a[href^="/auth/session"]');
  control?.focus({ preventScroll: true });
  window.addEventListener('pageshow', () => requestAnimationFrame(() => scrollTo(0, saved.y)), { once: true });
}

try { restorePosition(); } catch { /* The semantic anchor works without storage. */ }

function start(event) {
  if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.currentTarget;
  const url = new URL(link.href);
  const path = url.searchParams.get('returnTo');
  const y = scrollY;
  function remember() {
    try {
      sessionStorage.setItem(position, JSON.stringify({ entry: path.split('?')[0], y, save: url.searchParams.has('task') }));
    } catch { /* Storage is optional. */ }
  }

  let channel, popup, timer;
  function dismiss() {
    clearInterval(timer);
    channel?.close();
    if (channel) unmark(channel);
    dialog.close();
  }

  try {
    channel = new BroadcastChannel(crypto.randomUUID());
    url.searchParams.set('window', channel.name);
    const left = Math.round(screenX + (outerWidth - 480) / 2);
    const top = Math.round(screenY + (outerHeight - 760) / 2);
    // A noopener open returns null even when it succeeds. Detach the blank
    // window synchronously, before loading anything, so blocking is detectable.
    popup = window.open('', '_blank', `popup,width=480,height=760,left=${left},top=${top}`);
    if (!popup) return fallback();
    popup.opener = null;
    if (popup.opener !== null) return fallback();
    if (!mark(channel)) return fallback();

    const sameTab = dialog.querySelector('a');
    sameTab.href = link.href;
    sameTab.onclick = () => { dismiss(); remember(); };
    function abandon() {
      // A callback already in exchange must also lose its server-side reservation.
      fetch('/auth/dismiss-window', {
        method: 'POST', headers: { 'X-Login-Window': channel.name }, keepalive: true,
      }).catch(() => {});
      dismiss();
    }
    dialog.querySelector('button').onclick = abandon;
    dialog.oncancel = abandon;
    dialog.showModal();
    timer = setInterval(() => {
      if (!active(channel)) dismiss();
    }, 300);
    channel.onmessage = message => {
      if (message.data !== finished || !active(channel)) return;
      dismiss();
      remember();
      // Revalidate the original Entry against the browser's current session.
      location.replace('/auth/entry-return?returnTo=' + encodeURIComponent(path));
    };
    popup.location.replace(url);
    event.preventDefault();
  } catch {
    fallback();
  }

  function fallback() {
    popup?.close();
    dismiss();
    remember();
  }
}

if (dialog) {
  for (const link of document.querySelectorAll(readLink + ', ' + saveLink)) link.addEventListener('click', start);
}
