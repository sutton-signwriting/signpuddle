const dialog = document.getElementById('login-window');
const marker = '__Host-signpuddle-window=';
const position = 'signpuddle-reading-position';
const readLink = 'header a[href^="/auth/sign-in?"]';
const saveLink = '.entry a[href^="/auth/sign-in?"]';

function restorePosition() {
  const saved = JSON.parse(sessionStorage.getItem(position));
  sessionStorage.removeItem(position);
  // A matched position or a pending save has its own server-selected focus.
  if (saved?.path !== location.pathname + location.search || document.querySelector('.entry [autofocus]:not([popover] *)')) return;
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
      sessionStorage.setItem(position, JSON.stringify({ path, y, save: url.searchParams.has('task') }));
    } catch { /* Storage is optional. */ }
  }

  let channel, popup, timer;
  function marked() {
    return document.cookie.split('; ').includes(marker + channel.name);
  }
  function dismiss() {
    clearInterval(timer);
    channel?.close();
    if (channel && marked()) document.cookie = marker + '; Max-Age=0; Secure; Path=/';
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
    document.cookie = marker + channel.name + '; Max-Age=600; Secure; SameSite=Lax; Path=/';
    if (!marked()) return fallback();

    const sameTab = dialog.querySelector('a');
    sameTab.href = link.href;
    sameTab.onclick = () => { dismiss(); remember(); };
    dialog.querySelector('button').onclick = dismiss;
    dialog.oncancel = dismiss;
    dialog.showModal();
    timer = setInterval(() => {
      if (!marked()) dismiss();
    }, 300);
    channel.onmessage = message => {
      if (message.data !== 'finished' || !marked()) return;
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
