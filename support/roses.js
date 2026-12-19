import assert from 'node:assert/strict';

export async function roses(t, owner, collection, count) {
  const { rows } = await owner.query(`WITH added AS (
    INSERT INTO entries(collection_id,topic,sign)
    SELECT $1,'Garden','M520x520S10000490x490' FROM generate_series(1,$2) RETURNING id
  ) INSERT INTO terms(entry_id,ordinal,term,language)
    SELECT id,1,'Rose ' || lpad(row_number() OVER ()::text,3,'0'),'en' FROM added RETURNING entry_id`,
  [collection.split('/').pop(), count]);
  const ids = rows.map(row => row.entry_id);
  t.after(() => owner.query('DELETE FROM entries WHERE id=ANY($1)', [ids]));
  return ids.map(value => collection + '/entries/' + value);
}

// Save Rose 002 through Rose 014, leaving an unsaved match at each end.
export async function checkSavedRoses(t, owner, collection, { save, removeForm, get, scope }) {
  const items = await roses(t, owner, collection, 15);
  for (const path of items.slice(1, 14)) assert.equal((await save(path)).status, 303);
  const options = 'spoken=en&topic=Garden&sort=asc&list=saved&page=2&layout=columns';
  for (const prefix of ['?', '/search?q=Rose&mode=prefix&', '/search?type=symbol&q=100&',
    '/search?type=sign&q=M520x520S10000490x490&mode=exact&', '/search?type=query&q=QS100uu&']) {
    const path = collection + prefix + options;
    const page = await removeForm(path, items[13]);
    assert.match(page.html, /Entries \(13\)/);
    assert.match(page.html, /Rose 014/);
    assert.doesNotMatch(page.html, /Rose 00|Rose 01[235]/);
    assert.equal(page.values.change, 'remove');
    assert.equal(page.values.path, path + '#' + scope + '-removed');
  }
  const frequency = await get(collection + '/search?q=Rose&mode=prefix&list=saved&frequency=base');
  const text = (await frequency.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Spatial S100 13 13\b/);
}
