import * as fsw from './fsw.mjs';

document.body.append(document.querySelector('#compose').content);
const maker = document.querySelector('#maker');
const board = maker.querySelector('fsw-signmaker');
const key = maker.querySelector('#key');
const lane = maker.querySelector('#lane');
const editors = {
  sign: { label: 'SignMaker', edit: editSign },
  signtext: { label: 'SignText', edit: editPassage },
};
let originalMax;
let sizes;
let sign;

function message(err) {
  return err.message === maker.dataset.invalid ? err.message : maker.dataset.unavailable;
}

function showError(error, err) {
  error.textContent = message(err);
  error.focus();
}

async function validate(field, value, encoding = 'FSW') {
  const response = await fetch('/validate-fsw', {
    method: 'POST', headers: { Accept: 'application/json' },
    body: new URLSearchParams({ field, value, encoding }), redirect: 'error',
  });
  if (response.status === 422) throw Error(maker.dataset.invalid);
  if (!response.ok) throw Error();
  return (await response.json()).fsw;
}

// Reuse and Accept both validate asynchronously. Neither can overtake the other.
function validating(dialog, pending) {
  for (const button of dialog.querySelectorAll('[data-accept], #reuse')) button.disabled = pending;
}

function openEditor(dialog, field, value, accept) {
  const error = dialog.querySelector('[role=alert]');
  const button = dialog.querySelector('[data-accept]');
  error.textContent = '';
  error.tabIndex = -1;
  dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
  validating(dialog, false);
  button.onclick = async function submit() {
    const candidate = value();
    // Coordinate changes only reach the board on blur. Protect edits still being typed.
    let edited = false;
    const invalidate = () => { edited = true; };
    dialog.addEventListener('input', invalidate);
    // Opening a nested editor starts a new edit before it changes any tokens.
    const action = event => { if (event.target.closest('button')) invalidate(); };
    dialog.addEventListener('click', action, true);
    const current = () => !edited && dialog.open && button.onclick === submit && candidate === value();
    validating(dialog, true);
    try {
      // Removing the entire optional passage clears the field. No FSW is returned.
      const clear = !candidate && field === 'signtext' && document.querySelector('#editor');
      const result = clear ? '' : await validate(field, candidate);
      if (current() && result === candidate) {
        accept(result);
        dialog.close();
      }
    } catch (err) {
      if (current()) showError(error, err);
    } finally {
      dialog.removeEventListener('input', invalidate);
      dialog.removeEventListener('click', action, true);
      if (button.onclick === submit) validating(dialog, false);
    }
  };
  dialog.showModal();
}

function options(select, values, current, change) {
  select.replaceChildren(...values.map(value => new Option(value, value)));
  select.value = current;
  select.onchange = () => change(select.value);
}

function order(row, items, index, render) {
  row.append(document.querySelector('#order').content.cloneNode(true));
  for (const [direction, offset] of [['up', -1], ['down', 1]]) {
    const button = row.querySelector('[data-' + direction + ']');
    const target = index + offset;
    button.disabled = target < 0 || target >= items.length;
    button.onclick = () => {
      [items[index], items[target]] = [items[target], items[index]];
      render(target);
    };
  }
  row.querySelector('[data-remove]').onclick = () => {
    items.splice(index, 1);
    render(Math.min(index, items.length - 1));
  };
}

function spatialRow(item, index) {
  const row = document.querySelector('#spatial').content.firstElementChild.cloneNode(true);
  const base = item.symbol.slice(0, 4);
  row.querySelector('strong').textContent = item.symbol;
  const [fill, rotation] = row.querySelectorAll('select');
  const rotations = fill => [...'0123456789abcdef'].filter(r => sizes[base + fill + r]);
  options(fill, [...'012345'].filter(f => rotations(f).length), item.symbol[4], f => {
    const variants = rotations(f);
    item.symbol = base + f + (variants.includes(item.symbol[5]) ? item.symbol[5] : variants[0]);
    draw();
  });
  options(rotation, rotations(item.symbol[4]), item.symbol[5], r => {
    item.symbol = base + item.symbol[4] + r;
    draw();
  });
  row.querySelectorAll('input').forEach((input, axis) => {
    input.value = item.coord[axis];
    input.onchange = () => {
      if (input.validity.valid && input.value) item.coord[axis] = input.valueAsNumber;
      draw();
    };
  });
  row.querySelector('[data-sequence]').onclick = () => {
    sign.sequence.push(item.symbol);
    draw();
  };
  row.querySelector('[data-remove]').onclick = () => {
    sign.spatials.splice(index, 1);
    draw();
  };
  return row;
}

function draw() {
  // SignMaker retains the loaded signbox. Expand it to fit moved or changed glyphs.
  maker.querySelector('[role=alert]').textContent = '';
  sign.max = originalMax;
  for (const { symbol, coord } of sign.spatials) {
    sign.max = sign.max.map((n, axis) => Math.max(n, coord[axis] + sizes[symbol][axis]));
  }
  const value = fsw.compose.sign(sign);
  board.sign = value;
  maker.querySelector('code').textContent = value;
  maker.querySelector('[name=value]').value = value;
  lane.value = sign.box;
  maker.querySelector('#spatials').replaceChildren(...sign.spatials.map(spatialRow));
  maker.querySelector('#sequence').replaceChildren(...sign.sequence.map((symbol, index) => {
    const row = document.createElement('span');
    row.textContent = symbol;
    order(row, sign.sequence, index, draw);
    return row;
  }));
}

function loadSign(value) {
  sign = fsw.parse.sign(value || 'M500x500');
  sign.spatials ??= [];
  sign.sequence ??= [];
  draw();
}

function editSign(value, accept) {
  openEditor(maker, 'sign', () => fsw.compose.sign(sign), accept);
  originalMax = value ? fsw.parse.sign(value).max : [500, 500];
  loadSign(value);
}

function addSymbol(symbol) {
  if (!Object.hasOwn(sizes, symbol)) {
    maker.querySelector('[role=alert]').textContent = maker.dataset.invalid;
    return;
  }
  key.value = symbol;
  sign.spatials.push({ symbol, coord: [490, 490] });
  draw();
}
maker.querySelector('#add-symbol').onclick = () => addSymbol(key.value);
lane.onchange = () => { sign.box = lane.value; draw(); };
maker.querySelector('fsw-palette').addEventListener('sgnw-select', event => addSymbol(event.detail.symbol));
board.addEventListener('sgnw-sign-change', event => loadSign(event.detail.sign));

function inputEncoding(input) {
  const controls = input.form.elements;
  return controls[input.dataset.compose + 'Encoding'] ?? controls.encoding;
}

for (const input of document.querySelectorAll('[data-compose]')) {
  const field = input.dataset.compose;
  const button = document.createElement('button');
  button.type = 'button';
  const { label, edit } = editors[field];
  button.textContent = label;
  button.dataset.editor = field;
  const error = document.createElement('span');
  error.role = 'alert';
  error.tabIndex = -1;
  input.addEventListener('input', () => { error.textContent = ''; });
  input.closest('label').after(button, error);
  button.onclick = async () => {
    if (button.ariaDisabled === 'true') return;
    error.textContent = '';
    button.ariaDisabled = 'true';
    const original = input.value;
    const encoding = inputEncoding(input);
    const initialEncoding = encoding?.value;
    const unchanged = () => input.value === original && encoding?.value === initialEncoding;
    try {
      sizes ??= await (await fetch('/assets/symbols.json')).json();
      await Promise.all(['Line', 'Fill'].map(name => document.fonts.load('30px SuttonSignWriting' + name)));
      await import('./signmaker.js');
      const value = original ? await validate(field, original, initialEncoding) : '';
      if (!unchanged()) return;
      edit(value, result => {
        if (encoding) encoding.value = 'FSW';
        input.value = result;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    } catch (err) {
      if (unchanged()) showError(error, err);
    } finally {
      button.ariaDisabled = null;
    }
  };
}

function editPassage(value, accept) {
  const dialog = document.querySelector('#passage');
  const items = value ? value.split(' ') : [];
  const punctuation = Object.keys(sizes).filter(key => fsw.isType(key, 'punctuation')).sort();

  const list = dialog.querySelector('ol');
  const error = dialog.querySelector('[role=alert]');

  function tokenRow(token, index) {
    const row = document.createElement('li');
    row.className = 'actions';
    const choice = document.createElement('select');
    if (token.startsWith('S')) {
      const symbol = document.createElement('fsw-symbol');
      symbol.symbol = token.slice(0, 6);
      choice.ariaLabel = dialog.dataset.punctuation;
      options(choice, punctuation, symbol.symbol, key => {
        error.textContent = '';
        items[index] = key + token.slice(6);
        symbol.symbol = key;
      });
      row.append(symbol, choice);
    } else {
      const image = document.createElement('fsw-sign');
      image.sign = token;
      const edit = document.createElement('button');
      edit.textContent = dialog.dataset.edit;
      const replace = value => {
        error.textContent = '';
        items[index] = value;
        image.sign = value;
        choice.value = fsw.parse.sign(value).box;
      };
      edit.onclick = () => editSign(items[index], replace);
      choice.ariaLabel = dialog.dataset.lane;
      options(choice, [...'BLMR'], fsw.parse.sign(token).box, box => {
        replace(fsw.compose.sign({ ...fsw.parse.sign(items[index]), box }));
      });
      row.append(image, choice, edit);
    }
    order(row, items, index, render);
    return row;
  }

  function render(focusIndex) {
    error.textContent = '';
    list.replaceChildren(...items.map(tokenRow));
    if (focusIndex !== undefined) {
      (list.children[focusIndex]?.querySelector('select') ?? dialog.querySelector('#insert')).focus();
    }
  }

  function append(token) {
    // A delayed reuse can finish while SignMaker still needs its original row.
    const previous = list.lastElementChild;
    if (previous) previous.querySelector('[data-down]').disabled = false;
    error.textContent = '';
    items.push(token);
    list.append(tokenRow(token, items.length - 1));
    list.scrollTop = list.scrollHeight;
  }
  dialog.querySelector('#insert').onclick = () => editSign('', append);
  dialog.querySelector('#punctuate').onclick = () => append('S38700463x496');
  const current = document.querySelector('[data-compose=sign]');
  const reuse = dialog.querySelector('#reuse');
  reuse.hidden = !current?.value;
  reuse.onclick = async function reuseSign() {
    const active = () => dialog.open && reuse.onclick === reuseSign;
    validating(dialog, true);

    try {
      const token = await validate('sign', current.value, inputEncoding(current)?.value);
      if (active()) append(token);
    } catch (err) {
      if (active()) showError(error, err);
    } finally {
      if (active()) validating(dialog, false);
    }
  };
  render();
  openEditor(dialog, 'signtext', () => items.join(' '), accept);
}

const tool = document.querySelector('.composition');
if (tool) {
  const input = tool.querySelector('[data-compose]');
  input.addEventListener('input', () => {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
    tool.querySelector('#invalid-fsw')?.remove();
    tool.querySelector('figure')?.remove();
  }, { once: true });
}

const feeds = document.querySelector('#signmaker-feeds');
if (feeds) {
  import('./signmaker-feeds.js').then(({ connectFeeds }) =>
    connectFeeds(feeds, document.querySelector('textarea[data-compose="sign"]')));
}
