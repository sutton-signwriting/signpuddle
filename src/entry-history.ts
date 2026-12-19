import type { PoolClient } from 'pg';
import { isDeepStrictEqual } from 'node:util';
import { editorFields } from './drafts.js';
import type { TaggedTerm } from './term-lines.js';

type Content = Record<Exclude<typeof editorFields[number], 'terms'>, string | null> & { terms: TaggedTerm[] };
type Category = typeof editorFields[number] | 'media' | 'deleted';
type Revision = { id: string; revision: number };

// Compare the locked, published values, including term order and language tags.
// Neither previous content nor private draft values are saved in history.
export async function publishedContent(db: PoolClient, id: string) {
  const { rows: [content] } = await db.query<Content>(`
    SELECT sign, signtext, topic, text, source, detail, attribution,
      ARRAY(SELECT json_build_object('term', term, 'language', language)
        FROM terms WHERE entry_id=e.id ORDER BY ordinal) AS terms
    FROM entries e WHERE id=$1`, [id]);
  return content;
}

export async function recordPublication(db: PoolClient, entry: Revision, before: Content | undefined,
  { credit, imported = false, mediaChanged = false }: { credit?: string; imported?: boolean; mediaChanged?: boolean }) {
  const after = await publishedContent(db, entry.id);
  const categories: Category[] = editorFields.filter(field =>
    !isDeepStrictEqual(after[field], before ? before[field] : field === 'terms' ? [] : null));
  if (mediaChanged) categories.push('media');
  await recordRevision(db, entry, categories, credit, imported);
}

export async function recordRevision(db: PoolClient, entry: Revision, categories: Category[], credit?: string, imported = false) {
  const { rowCount } = await db.query(`INSERT INTO entry_revisions(entry_id, revision, changed_at, categories, editor_credit, imported)
    SELECT id, revision, updated_at, $3, $4, $5 FROM entries WHERE id=$1 AND revision=$2`,
    [entry.id, entry.revision, categories, credit?.trim() || null, imported]);
  if (!rowCount) throw Error('Entry revision missing');
}
