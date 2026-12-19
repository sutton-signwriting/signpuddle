import type { PoolClient } from 'pg';
import { AdminError } from './administration.js';
import { alphabetSigns, characters, normalizedLookupKey } from './alphabet.js';
import { isUuid, readScope } from './collections.js';
import { digest } from './session-store.js';
import { canonical } from './signwriting.js';

type Form = Record<string, string>;
const choiceField = /^choice\d{1,2}(_\d{1,2})?$/;
type Source = { id: string; name: string; kind: string; alphabet: boolean };
type TranslationForm = {
  text: string; dictionaries: Source[]; alphabets: Source[]; dictionary: string; alphabet: string; tool: string; spell: boolean;
};

type SpellingError = 'changedSpelling' | 'invalidVariant' | 'emptyAlphabet';

export class TranslationCorrection extends AdminError {
  readonly retained: Form;
  readonly messageKey: 'changedTranslation' | 'invalidTranslation' | 'chooseAlphabet' | SpellingError;

  constructor(status: 409 | 422, readonly state: TranslationForm, form: Form, spellingError?: SpellingError) {
    super(status);
    this.messageKey = status === 409 ? 'changedTranslation' : 'invalidTranslation';
    if (state.spell && !state.alphabet) this.messageKey = 'chooseAlphabet';
    else if (state.spell && spellingError) this.messageKey = spellingError;
    // Carry choices through a correction only as input to the next lookup.
    this.retained = Object.fromEntries(Object.entries(form).filter(([key, value]) =>
      choiceField.test(key) && (isUuid(value) || (state.spell && value === ''))).slice(0, 64));
    const previous = form.previous?.replace(/\r\n?/g, '\n');
    if (previous && previous.length <= 512) this.retained.previous = previous;
  }
}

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
    const field = 'choice' + start;
    const options = terms.get(normalizedLookupKey(text));
    if (!options && (spell || alphabet)) {
      for (const [i, letter] of characters(text).entries()) {
        slots.push({ field: spell ? 'choice' + slots.length : field + '_' + i, space: i ? '' : space,
          text: letter, spelling: true, options: letters.get(normalizedLookupKey(letter)) ?? [] });
      }
    } else slots.push({ field, space, text, spelling: false, options: options ?? [] });
    start = end;
  }
  return slots;
}

function wordsIn(text: string): string[] {
  return text.match(/[^\s\u0085]+/gu) ?? [];
}

// Preserve the longest common subsequence. For equally long spellings,
// prefer letters in intact words, then replacements over shifting a repeat.
function align(original: string[], edited: string[], sameWord?: (i: number, j: number) => boolean) {
  const before = original.map(normalizedLookupKey);
  const after = edited.map(normalizedLookupKey);
  // One extra match outweighs every possible intact-word bonus.
  const weight = sameWord ? before.length + 1 : 1;
  const score = (i: number, j: number) => before[i] === after[j] ? weight + (sameWord?.(i, j) ? 1 : 0) : 0;
  const lengths = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i][j] = Math.max(lengths[i + 1][j + 1] + score(i, j), lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const positions = new Map<number, number>();
  for (let i = 0, j = 0; i < before.length && j < after.length;) {
    if (lengths[i][j] === lengths[i + 1][j + 1] + score(i, j)) positions.set(i++, j++);
    else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
    else j++;
  }
  return positions;
}

// Previous text is only a hint for redisplay. A handoff uses current fields
// and live matches. Bound both inputs before aligning words and graphemes.
function correctedChoices(form: Form, words: string[], spell: boolean) {
  const previous = form.previous?.replace(/\r\n?/g, '\n');
  if (!previous || previous.length > 512 || previous === form.text) return form;
  // In Fingerspeller, word breaks affect spacing only. Align the letters
  // across the whole input so joining or splitting words keeps their choices.
  function units(input: string[]) {
    return input.flatMap(word => {
      const key = normalizedLookupKey(word);
      return (spell ? characters(word) : [word]).map(text => ({ text, key }));
    });
  }
  const original = units(wordsIn(previous));
  if (original.length > 64) return form;
  const edited = units(words);
  const sameWord = (i: number, j: number) => original[i].key === edited[j].key;
  const positions = align(original.map(u => u.text), edited.map(u => u.text), spell ? sameWord : undefined);
  const choices: Form = {};
  for (const [from, to] of positions) {
    const field = 'choice' + from;
    const target = 'choice' + to;
    const before = original[from].text;
    const after = edited[to].text;
    if (spell || form[field]) {
      if (normalizedLookupKey(before) === normalizedLookupKey(after)) choices[target] = form[field];
      continue;
    }
    const oldLetters = characters(before);
    const newLetters = characters(after);
    for (const [i, j] of align(oldLetters, newLetters)) {
      if (normalizedLookupKey(oldLetters[i]) === normalizedLookupKey(newLetters[j])) {
        choices[target + '_' + j] = form[field + '_' + i];
      }
    }
  }
  return choices;
}

export async function translation(db: PoolClient, cid: string, tool: string, form?: Form, actor?: string) {
  const spell = tool === 'fingerspell';
  if (form && Object.values(form).some(v => typeof v !== 'string' || v.includes('\0'))) throw new AdminError(422);
  const text = form?.text?.replace(/\r\n?/g, '\n') ?? '';
  const words = wordsIn(text);
  const mappings = actor ? 'alphabet_mappings' : 'public_alphabet';
  const { rows: sources } = await db.query<Source>(`
    ${readScope(actor)}
    SELECT id, name, kind, EXISTS (
      SELECT FROM ${mappings} m JOIN readable e ON e.id=m.entry_id
      WHERE m.collection_id=v.id AND e.sign IS NOT NULL
    ) AS alphabet FROM visible v ORDER BY name, id`, [actor]);
  const dictionaries = sources.filter(s => s.kind === 'dictionary');
  const alphabets = sources.filter(s => s.alphabet);
  const initial = dictionaries.find(s => s.id === cid) ?? dictionaries[0];
  const dictionary = spell ? '' : (form ? form.dictionary : initial?.id) ?? '';
  const alphabet = form?.alphabet ?? '';
  const state = { text, dictionaries, alphabets, dictionary, alphabet, tool, spell };
  if (!form) return state;
  if (dictionary && !dictionaries.some(s => s.id === dictionary)) throw new AdminError(404);
  if (alphabet && !alphabets.some(s => s.id === alphabet)) {
    if (!spell || !sources.some(s => s.id === alphabet)) throw new AdminError(404);
    // The Collection is still readable, but its last mapping disappeared.
    // Carry the text alone. Choices belong to the old alphabet.
    throw new TranslationCorrection(409, state, {}, 'emptyAlphabet');
  }
  if (!(spell ? alphabet : dictionary) || text.length > 512 || !words.length || words.length > 64) {
    throw new TranslationCorrection(422, state, form);
  }

  const { rows } = await db.query<Match>(`
    ${readScope(actor)}, candidates AS (
      SELECT DISTINCT phrase_key(t.search_key) AS token, t.entry_id, false AS spelling, 0 AS ordinal
      FROM ${actor ? 'active_terms' : 'public_terms'} t
      WHERE t.collection_id=$2 AND phrase_key(t.search_key)=ANY($3::text[])
      UNION ALL
      SELECT character_key, entry_id, true, ordinal FROM (${alphabetSigns(!actor)}) a
      WHERE collection_id=$4 AND character_key=ANY($5::text[])
    )
    SELECT token, spelling, e.id, e.sign, left(array_to_string(e.terms, ' · '), 128) AS label
    FROM candidates c JOIN readable e ON c.entry_id=e.id WHERE e.sign IS NOT NULL
    ORDER BY spelling, token, ordinal, e.id LIMIT 1025`,
    [actor, dictionary || null, spell ? [] : phrases(words), alphabet || null, characters(text).map(normalizedLookupKey)]);
  if (rows.length > 1024) throw new TranslationCorrection(422, state, form);
  const spaces = text.split(/[^\s\u0085]+/gu);
  const slots = match(words, spaces, rows, spell, alphabet);
  if (slots.length > 64 || slots.reduce((count, slot) => count + slot.options.length, 0) > 1024) {
    throw new TranslationCorrection(422, state, form);
  }
  // A stable Entry ID alone cannot tell us whether the reader saw this sign.
  // Detect changes to the offered matches, then validate each choice against live data.
  const matches = slots.map(slot => [slot.field, normalizedLookupKey(slot.text), slot.options.map(o => [o.id, o.sign])]);
  // Fingerspeller fields follow letters across word breaks, so include the
  // original spacing in what the reader must review before handing off.
  const review = spell ? [dictionary, alphabet, matches, text] : [dictionary, alphabet, matches];
  const reviewed = digest(JSON.stringify(review)).toString('base64url');
  const handoff = form.action === 'transfer' || form.action === 'signtext';
  if (handoff && form.reviewed !== reviewed) {
    throw new TranslationCorrection(409, state, form, 'changedSpelling');
  }
  if (handoff && Object.keys(form).filter(k => k.startsWith('choice')).length !== slots.length) {
    throw new TranslationCorrection(409, state, form, 'invalidVariant');
  }
  const choices = handoff ? form : correctedChoices(form, words, spell);
  for (const slot of slots) {
    slot.selected = slot.options.find(o => o.id === choices[slot.field]);
    if (!slot.selected && handoff) throw new TranslationCorrection(409, state, form, 'invalidVariant');
    // A removed variant needs a new choice, even if only one sign remains.
    if (!spell || choices[slot.field] === undefined) slot.selected ??= slot.options[0];
  }
  const complete = slots.every(s => s.selected);
  if (handoff) {
    try {
      const passage = canonical('signtext', slots.map(s => s.selected!.sign).join(' '));
      return { ...state, passage };
    } catch {
      throw new TranslationCorrection(422, state, form);
    }
  }
  return { ...state, slots, complete, reviewed, trailingSpace: spaces.at(-1) };
}
