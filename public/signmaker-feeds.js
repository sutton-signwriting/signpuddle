export function alternatives(feed, collection, key) {
  if (feed.version !== 1 || feed.collection !== collection || !Array.isArray(feed.mappings)) throw Error();
  return feed.mappings.find(mapping => mapping.key === key)?.signs ?? [];
}

export function connectFeeds(panel, input) {
  const [keys, signs] = panel.querySelectorAll('select');
  const collection = panel.dataset.collection;
  const error = panel.querySelector('[role=alert]');
  const use = panel.querySelector('[data-use]');
  const buttons = panel.querySelectorAll('button[data-feed]');
  function reset() {
    keys.replaceChildren();
    signs.replaceChildren();
    keys.disabled = signs.disabled = use.disabled = true;
  }
  reset();
  panel.hidden = false;
  for (const button of buttons) {
    button.onclick = async () => {
      error.hidden = true;
      reset();
      for (const control of buttons) control.disabled = true;
      try {
        const result = await fetch('/exports/' + collection + '/' + button.dataset.feed + '.json', { redirect: 'error' });
        if (!result.ok) throw Error();
        const feed = await result.json();
        keys.onchange = () => {
          signs.replaceChildren();
          for (const sign of alternatives(feed, collection, keys.value)) signs.add(new Option(sign, sign));
          signs.disabled = use.disabled = !signs.value;
        };
        for (const { key } of feed.mappings) keys.add(new Option(key, key));
        keys.disabled = !keys.length;
        keys.onchange();
      } catch {
        reset();
        error.hidden = false;
      } finally {
        for (const control of buttons) control.disabled = false;
      }
    };
  }
  use.onclick = () => {
    if (signs.value) {
      input.value = signs.value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    }
  };
}
