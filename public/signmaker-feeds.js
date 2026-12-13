export function alternatives(feed, collection, key) {
  if (feed.version !== 1 || feed.collection !== collection || !Array.isArray(feed.mappings)) throw Error();
  return feed.mappings.find(mapping => mapping.key === key)?.signs ?? [];
}

export function connectFeeds(panel, input) {
  const [keys, signs] = panel.querySelectorAll('select');
  const collection = panel.dataset.collection;
  const error = panel.querySelector('[role=alert]');
  panel.hidden = false;
  for (const button of panel.querySelectorAll('button[data-feed]')) {
    button.onclick = async () => {
      error.hidden = true;
      keys.replaceChildren();
      signs.replaceChildren();
      for (const control of panel.querySelectorAll('button')) control.disabled = true;
      try {
        const result = await fetch('/exports/' + collection + '/' + button.dataset.feed + '.json', { redirect: 'error' });
        if (!result.ok) throw Error();
        const feed = await result.json();
        keys.onchange = () => {
          signs.replaceChildren();
          for (const sign of alternatives(feed, collection, keys.value)) signs.add(new Option(sign, sign));
        };
        for (const { key } of feed.mappings) keys.add(new Option(key, key));
        keys.onchange();
      } catch {
        error.hidden = false;
      } finally {
        for (const control of panel.querySelectorAll('button')) control.disabled = false;
      }
    };
  }
  panel.querySelector('[data-use]').onclick = () => {
    if (signs.value) {
      input.value = signs.value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    }
  };
}
