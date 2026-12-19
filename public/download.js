const check = document.getElementById('check-download');
const progress = document.getElementById('download-progress');
const status = progress.querySelector('[role=status]');

function schedule(delay = check.dataset.delay) {
  setTimeout(poll, Number(delay) * 1000);
}

async function poll() {
  try {
    const response = await fetch(check.href, { cache: 'no-store', redirect: 'error' });
    if (response.status === 404) {
      status.textContent = check.dataset.missing;
      document.querySelector('main').replaceChildren(status);
      status.focus();
      return;
    }
    if (!response.ok) throw Error();
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const update = page.getElementById('download-progress');
    if (response.status === 202) {
      const current = update.querySelector('[role=status]');
      if (current.textContent !== status.textContent) status.replaceChildren(...current.childNodes);
      schedule(response.headers.get('Retry-After') ?? undefined);
      return;
    }
    const focused = progress.contains(document.activeElement);
    progress.replaceChildren(...update.childNodes);
    if (focused) progress.querySelector('[autofocus]').focus();
  } catch {
    status.textContent = check.dataset.error;
  }
}

schedule();
