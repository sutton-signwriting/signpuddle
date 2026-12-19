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
