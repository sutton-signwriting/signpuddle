import type { Pool } from 'pg';
import type { browsePage, searchPage } from './browse-paths.js';
import { collectionInfo, isUuid, listFilter, readScope, type EntryList } from './collections.js';
import type { SearchItem } from './search-db.js';
import { searchSigns } from './sign-search.js';
import { searchWords } from './word-search.js';

type Search = ReturnType<typeof searchPage>;
type Results = ReturnType<typeof browsePage> | Search;

export function personalList(list: Results['list'], actor?: string, entries?: string[]): EntryList | undefined {
  if (list === 'mine') return actor ? { owner: actor } : undefined;
  if (list === 'saved' && actor) return { principal: actor };
  if (list) return { entries: entries ?? [] };
}

export function searchEntries(db: Pool, cid: string, query: Search & { entryList?: EntryList },
  page: number, locale: string, actor?: string) {
  return query.type === 'word'
    ? searchWords(db, cid, query, page, locale, actor)
    : searchSigns(db, cid, query, page, locale, actor);
}

export function includesHit(item: SearchItem, hit?: string) {
  return !hit || item.positions?.some(pos => pos.field + '-' + pos.position === hit);
}

// A frequency origin and a Split hit may be on different pages and match different positions.
// Run the original indexed search on just the candidate Entry, without paging the entire list.
export async function checkSelections(db: Pool, cid: string, results: Results, list: EntryList,
  visible: { id: string }[], locale: string, actor?: string) {
  if (!isUuid(cid)) return 'hidden';
  const search = 'frequency' in results ? results : undefined;
  const previous = search?.frequency.returnSelected;
  const selected = results.selection;
  const ids = visible.map(item => item.id);
  if (selected) ids.push(selected);
  if (previous) ids.push(previous);
  if (!ids.length) return await collectionInfo(db, cid, actor) ? 'current' : 'hidden';
  const values: unknown[] = [actor, cid, ids, results.topic];
  const { rows } = await db.query<{ id: string }>(`${readScope(actor)}
    SELECT id FROM readable WHERE collection_id=$2 AND id=ANY($3::uuid[])
      AND ($4::text IS NULL OR topic=$4) ${listFilter(values, list, 'id')}`, values);
  const current = new Set(rows.map(row => row.id));
  async function matches(id: string, hit?: string, origin = false) {
    if (!current.has(id)) return false;
    if (!search) return true;
    const frequency = origin ? { ...search.frequency, level: undefined } : search.frequency;
    const result = await searchEntries(db, cid, {
      ...search, selection: undefined, entryList: { entries: [id] }, frequency,
    }, 1, locale, actor);
    const item = result?.items?.[0];
    return item && includesHit(item, hit);
  }
  if (selected && !await matches(selected, search?.hit)) return 'hidden';
  if (previous && !await matches(previous, search?.frequency.returnHit, true)) return 'stale-origin';
  // Reader can display the first card without an explicit selection.
  if (visible.some(item => !current.has(item.id))) {
    return await collectionInfo(db, cid, actor) ? 'changed' : 'hidden';
  }
  return 'current';
}
