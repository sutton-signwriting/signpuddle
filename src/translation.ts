import type { PoolClient } from 'pg';
import { AdminError } from './administration.js';
import { characters, normalizedLookupKey } from './alphabet.js';
import { readScope } from './collections.js';
import { canonical } from './signwriting.js';

type Form = Record<string, string>;
type Option = { id: string; sign: string; label: string };
type Match = Option & { token: string; spelling: boolean };
type Slot = { field: string; space: string; text: string; spelling: boolean; options: Option[]; selected?: Option };

function phrases(words: string[]) {
  const keys = words.map(normalizedLookupKey);
  const candidates = new Set<string>();
  for (let start = 0; start < keys.length; start++) {
    for (let end = start + 1; end <= keys.length; end++) {
      candidates.add(keys.slice(start, end).join(' '));
    }
  }
  return [...candidates];
}

function match(words: string[], spaces: string[], rows: Match[], spell: boolean, alphabet: string) {
  const terms = new Map<string, Option[]>();
  const letters = new Map<string, Option[]>();
  for (const row of rows) {
    const index = row.spelling ? letters : terms;
    if (!index.has(row.token)) index.set(row.token, []);
    index.get(row.token)!.push(row);
  }
  const slots: Slot[] = [];
  for (let start = 0; start < words.length;) {
    let end = spell ? start + 1 : words.length;
    while (end > start + 1 && !terms.has(normalizedLookupKey(words.slice(start, end).join(' ')))) end--;
    const text = words.slice(start, end).join(' ');
    const space = spaces[start];
    // Anchor selections to source words so spelling one does not shift later choices.
    const field = 'choice' + start;
    const options = terms.get(normalizedLookupKey(text));
    if (!options && (spell || alphabet)) {
      for (const [i, letter] of characters(text).entries()) {
        slots.push({ field: field + '_' + i, space: i ? '' : space,
          text: letter, spelling: true, options: letters.get(normalizedLookupKey(letter)) ?? [] });
      }
    } else slots.push({ field, space, text, spelling: false, options: options ?? [] });
    start = end;
  }
  return slots;
}

export async function translation(db: PoolClient, cid: string, tool: string, form?: Form, actor?: string) {
  const spell = tool === 'fingerspell';
  if (form && (Object.values(form).some(v => typeof v !== 'string' || v.includes('\0')) ||
      !form.text || form.text.length > 512)) throw new AdminError(422);
  const text = form?.text.replace(/\r\n?/g, '\n') ?? '';
  const words = text.match(/[^\s\u0085]+/gu) ?? [];
  if (form && (!words.length || words.length > 64)) throw new AdminError(422);
  const mappings = actor ? 'alphabet_mappings' : 'public_alphabet';
  const { rows: sources } = await db.query<{ id: string; name: string; kind: string; alphabet: boolean }>(`
    ${readScope(actor)}
    SELECT id, name, kind, EXISTS (
      SELECT FROM ${mappings} m JOIN readable e ON e.id=m.entry_id
      WHERE m.collection_id=v.id AND e.sign IS NOT NULL
    ) AS alphabet FROM visible v ORDER BY name, id`, [actor]);
  const dictionaries = sources.filter(s => s.kind === 'dictionary');
  const alphabets = sources.filter(s => s.alphabet);
  const dictionary = spell ? '' : form?.dictionary ?? dictionaries.find(s => s.id === cid)?.id ?? dictionaries[0]?.id ?? '';
  const alphabet = form?.alphabet ?? '';
  if ((dictionary && !dictionaries.some(s => s.id === dictionary)) ||
      (alphabet && !alphabets.some(s => s.id === alphabet))) throw new AdminError(404);
  if (form && !(spell ? alphabet : dictionary)) throw new AdminError(422);
  const state = { text, dictionaries, alphabets, dictionary, alphabet, tool, spell };
  if (!form) return state;

  const { rows } = await db.query<Match>(`
    ${readScope(actor)}, candidates AS (
      SELECT DISTINCT phrase_key(t.search_key) AS token, t.entry_id, false AS spelling, 0 AS ordinal
      FROM ${actor ? 'active_terms' : 'public_terms'} t
      WHERE t.collection_id=$2 AND phrase_key(t.search_key)=ANY($3::text[])
      UNION ALL
      SELECT character_key, entry_id, true, ordinal FROM ${mappings}
      WHERE collection_id=$4 AND character_key=ANY($5::text[])
    )
    SELECT token, spelling, e.id, e.sign, left(array_to_string(e.terms, ' · '), 128) AS label
    FROM candidates c JOIN readable e ON c.entry_id=e.id WHERE e.sign IS NOT NULL
    ORDER BY spelling, token, ordinal, e.id LIMIT 1025`,
    [actor, dictionary || null, spell ? [] : phrases(words), alphabet || null, characters(text).map(normalizedLookupKey)]);
  if (rows.length > 1024) throw new AdminError(422);
  const spaces = text.split(/[^\s\u0085]+/gu);
  const slots = match(words, spaces, rows, spell, alphabet);
  if (slots.length > 64) throw new AdminError(422);
  const reviewing = form.action !== 'transfer' && form.action !== 'signtext';
  if (!reviewing && Object.keys(form).filter(k => k.startsWith('choice')).length !== slots.length) {
    throw new AdminError(409);
  }
  for (const slot of slots) {
    slot.selected = slot.options.find(o => o.id === form[slot.field]);
    if (!slot.selected && !reviewing) throw new AdminError(409);
    slot.selected ??= slot.options[0];
  }
  const complete = slots.every(s => s.selected);
  if (slots.reduce((count, slot) => count + slot.options.length, 0) > 1024) throw new AdminError(422);
  return { ...state, slots, complete, trailingSpace: spaces.at(-1) };
}

export function passage(result: Awaited<ReturnType<typeof translation>>) {
  if (!('slots' in result) || !result.complete) throw new AdminError(422);
  try {
    return canonical('signtext', result.slots.map(s => s.selected!.sign).join(' '));
  } catch {
    throw new AdminError(422);
  }
}
