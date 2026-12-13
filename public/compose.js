import * as fsw from './fsw.mjs';

document.body.append(document.querySelector("#compose").content);
const maker = document.querySelector('#maker');
const root = maker.dataset.root;
const board = maker.querySelector('fsw-signmaker');
const key = maker.querySelector('#key');
const lane = maker.querySelector('#lane');
const tool = field => field === 'sign' ? 'signmaker' : 'signtext';
let sizes;
let sign;

async function validate(field, value, encoding = 'FSW') {
  const response = await fetch(root + '/tools/' + tool(field), {
    method: 'POST', headers: { Accept: 'application/json' },
    body: new URLSearchParams({ value, encoding }), redirect: 'error',
  });
  if (response.status === 422) throw Error(maker.dataset.invalid);
  if (!response.ok) throw Error();
  return (await response.json()).fsw;
}

function openEditor(dialog, field, value, accept) {
  const error = dialog.querySelector('[role=alert]');
  const button = dialog.querySelector('[data-accept]');
  error.textContent = '';
  dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
  button.disabled = false;
  button.onclick = async () => {
    button.disabled = true;
    try {
      const result = await validate(field, value());
      if (dialog.open && button.onclick === submit) {
        accept(result);
        dialog.close();
      }
    } catch (err) {
      error.textContent = err.message === maker.dataset.invalid ? err.message : maker.dataset.unavailable;
    } finally {
      button.disabled = false;
    }
  };
  const submit = button.onclick;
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
      render();
    };
  }
  row.querySelector('[data-remove]').onclick = () => {
    items.splice(index, 1);
    render();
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
  for (const { symbol, coord } of sign.spatials) {
    sign.max = sign.max.map((n, axis) => Math.max(n, coord[axis] + sizes[symbol][axis]));
  }
  const value = fsw.compose.sign(sign);
  board.sign = value;
  maker.querySelector('code').textContent = value;
  maker.querySelector('[data-search]').href = root + '/search?type=sign&q=' + encodeURIComponent(value);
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

for (const input of document.querySelectorAll('[data-compose]')) {
  const field = input.dataset.compose;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = field === 'sign' ? 'SignMaker' : 'SignText';
  const error = document.createElement('span');
  error.role = 'alert';
  input.closest('label').after(button, error);
  button.onclick = async () => {
    error.textContent = '';
    button.disabled = true;
    const original = input.value;
    const encoding = input.form.elements.encoding;
    try {
      sizes ??= await (await fetch('/assets/symbols.json')).json();
      await Promise.all(['Line', 'Fill'].map(name => document.fonts.load('30px SuttonSignWriting' + name)));
      await import('./signmaker.js');
      const value = original ? await validate(field, original, encoding?.value) : '';
      if (input.value !== original) return;
      const edit = field === 'sign' ? editSign : editPassage;
      edit(value, result => {
        if (encoding) encoding.value = 'FSW';
        input.value = result;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    } catch (err) {
      error.textContent = err.message === maker.dataset.invalid ? err.message : maker.dataset.unavailable;
    } finally {
      button.disabled = false;
    }
  };
}

function editPassage(value, accept) {
  const dialog = document.querySelector('#passage');
  const items = value ? value.split(' ') : [];
  const punctuation = Object.keys(sizes).filter(key => fsw.isType(key, 'punctuation')).sort();

  function render() {
    dialog.querySelector('ol').replaceChildren(...items.map((token, index) => {
      const row = document.createElement('li');
      row.className = 'actions';
      const choice = document.createElement('select');
      const replace = value => {
        items[index] = value;
        render();
      };
      if (token.startsWith('S')) {
        const symbol = document.createElement('fsw-symbol');
        symbol.symbol = token.slice(0, 6);
        choice.ariaLabel = dialog.dataset.punctuation;
        options(choice, punctuation, symbol.symbol, key => replace(key + token.slice(6)));
        row.append(symbol, choice);
      } else {
        const image = document.createElement('fsw-sign');
        image.sign = token;
        const edit = document.createElement('button');
        edit.textContent = dialog.dataset.edit;
        edit.onclick = () => editSign(token, replace);
        const parsed = fsw.parse.sign(token);
        choice.ariaLabel = dialog.dataset.lane;
        options(choice, [...'BLMR'], parsed.box, box => replace(fsw.compose.sign({ ...parsed, box })));
        row.append(image, choice, edit);
      }
      order(row, items, index, render);
      return row;
    }));
  }

  function append(token) {
    items.push(token);
    render();
  }
  dialog.querySelector('#insert').onclick = () => editSign('', append);
  dialog.querySelector('#punctuate').onclick = () => append('S38700463x496');
  const current = document.querySelector('[data-compose=sign]');
  const reuse = dialog.querySelector('#reuse');
  reuse.hidden = !current?.value;
  reuse.onclick = async () => {
    try {
      const token = await validate('sign', current.value, current.form.elements.encoding?.value);
      if (dialog.open) append(token);
    } catch {
      dialog.querySelector('[role=alert]').textContent = maker.dataset.invalid;
    }
  };
  render();
  openEditor(dialog, 'signtext', () => items.join(' '), accept);
}
