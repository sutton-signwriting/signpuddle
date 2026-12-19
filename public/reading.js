// Keep precise coordinates in this history entry. Ordinary links retain the semantic anchor.
const results = document.querySelector('.results');
const list = results.querySelector('ul');
results.addEventListener('click', event => {
  const link = event.target.closest('a[id]');
  if (!link) return;
  history.replaceState({ focus: link.id, top: scrollY, list: list.scrollTop }, '');
});

window.addEventListener('pageshow', event => {
  if (!event.persisted && performance.getEntriesByType('navigation')[0]?.type !== 'back_forward') return;
  const saved = history.state;
  const link = saved && document.getElementById(saved.focus);
  if (!link || !results.contains(link)) return;
  requestAnimationFrame(() => {
    link.focus({ preventScroll: true });
    list.scrollTop = saved.list;
    scrollTo(0, saved.top);
  });
});

results.addEventListener('keydown', event => {
  if (event.key === 'Escape' && location.hash === '#preview') {
    results.querySelector('aside a').click();
    (results.querySelector('a:target') ?? results.querySelector('[aria-current]')).focus();
  }
});
