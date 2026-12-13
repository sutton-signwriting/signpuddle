// One reviewed, complete public alphabet per invocation during the offline import.
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { normalizedLookupKey, validCharacter } from '../dist/alphabet.js';
import { transaction } from '../dist/transaction.js';

const legacyNumber = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.on('error', () => {});
try {
  const { sgn, mappings } = JSON.parse(readFileSync(0, 'utf8'));
  if (!process.env.DATABASE_URL || !legacyNumber(sgn) || !Array.isArray(mappings) || !mappings.length) throw Error();
  await transaction(pool, async db => {
    const { rows: [collection] } = await db.query(`SELECT c.id FROM collections c
      JOIN migration_items m ON m.collection_id=c.id AND m.entity='collections' AND m.source='sp20'
        AND m.outcome='accepted' AND m.revision=c.policy_revision
      WHERE c.legacy_sgn=$1 AND c.published AND c.public_level=1 AND c.archived_at IS NULL
        AND NOT c.policy_review AND session_user IN ('signpuddle_import','signpuddle_test_import') FOR UPDATE OF c`, [sgn]);
    if (!collection) throw Error();
    const { id } = collection;
    if ((await db.query('SELECT FROM alphabet_mappings WHERE collection_id=$1 LIMIT 1', [id])).rowCount) throw Error();
    for (const pair of mappings) {
      if (!Array.isArray(pair) || pair.length !== 2) throw Error();
      const [character, sids] = pair;
      if (!validCharacter(character) || !Array.isArray(sids) || !sids.length ||
          sids.length > 64 || !sids.every(legacyNumber)) throw Error();
      const saved = await db.query(`INSERT INTO alphabet_mappings(collection_id,character_key,ordinal,entry_id)
        SELECT e.collection_id,$2,v.ordinal,e.id FROM unnest($3::int[]) WITH ORDINALITY AS v(sid,ordinal)
        JOIN entries e ON e.collection_id=$1 AND e.legacy_sid=v.sid
        WHERE e.deleted_at IS NULL AND e.sign IS NOT NULL`, [id, normalizedLookupKey(character), sids]);
      if (saved.rowCount !== sids.length) throw Error();
    }
    // The initial alphabet is imported content. Leave policy checkpoints intact.
    await db.query(`WITH changed AS (
        UPDATE collections SET content_revision=content_revision+1 WHERE id=$1 RETURNING content_revision
      ) INSERT INTO audit_events(operator_name,collection_id,action,revision,new_policy)
        SELECT session_user,$1,'legacy-import',content_revision,jsonb_build_object('alphabetKeys',$2::int) FROM changed`,
    [id, mappings.length]);
  });
  console.log(JSON.stringify({ alphabetKeys: mappings.length }));
} catch {
  console.error('Alphabet import failed. Check the approved input, import revision and existing mappings.');
  process.exitCode = 1;
} finally {
  await pool.end();
}
