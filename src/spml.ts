import { createReadStream } from 'node:fs';
import sax from 'sax';
import { positive } from './legacy-snapshot.js';

type Attributes = Record<string, string>;
export type RecordData = {
  attributes: Attributes;
  terms: { term: string; language: string | null }[];
  fields: Map<string, string>;
};

export function id(value: string) {
  const n = Number(value);
  if (!positive(n) || String(n) !== value) throw Error('Expected a positive 32-bit ID');
  return n;
}

// Retain just the root metadata and the current Entry. In particular, never
// accumulate embedded renderings or interpret their markup as SPML fields.
export async function parseSpml(file: string, type: 'sgn' | 'ui', number: number | undefined,
  visit: (record: RecordData, root: RecordData) => void, trustUsr = false) {
  // sax normally drops repeated attributes silently. Namespace mode delivers
  // every attribute, so an ambiguous identity can stop a trusted conversion.
  const parser = sax.parser(true, { xmlns: trustUsr });
  let attributes: Attributes;
  parser.onopentagstart = () => { attributes = Object.create(null); };
  parser.onattribute = ({ name, value }) => {
    if (Object.hasOwn(attributes, name)) throw Error('Duplicate SPML attribute');
    attributes[name] = value;
  };
  parser.onerror = () => { throw Error(`Invalid SPML at line ${parser.line + 1}`); };
  let depth = 0;
  let root: RecordData | undefined;
  let current: RecordData | undefined;
  let field: { name: string; text: string; attributes: Attributes } | undefined;
  parser.onopentag = tag => {
    const { name } = tag;
    depth++;
    if (depth === 1) {
      if (root || name !== 'spml' || (attributes.type && attributes.type !== type) ||
          (number && attributes.puddle && id(attributes.puddle) !== number)) throw Error('Unexpected SPML root');
      root = { attributes, terms: [], fields: new Map() };
    } else if (depth === 2 && name === 'entry') {
      current = { attributes, terms: [], fields: new Map() };
    } else if (depth === (current ? 3 : 2) &&
        ['term', 'text', 'src', 'video', 'detail', 'signtext', 'key', 'message'].includes(name)) {
      field = { name, text: '', attributes };
    }
  };
  function append(chunk: string) {
    if (field) field.text += chunk;
  }
  parser.ontext = append;
  parser.oncdata = append;
  parser.onclosetag = () => {
    if (field && depth === (current ? 3 : 2)) {
      const record = current ?? root!;
      const { name, text, attributes } = field;
      if (name === 'term') {
        if (text.trim()) record.terms.push({ term: text, language: attributes.lang || attributes['xml:lang'] || null });
      } else if (text) record.fields.set(name, text);
      field = undefined;
    } else if (depth === 2 && current) {
      visit(current, root!);
      current = undefined;
    }
    depth--;
  };
  const decoder = new TextDecoder('utf8', { fatal: true });
  for await (const chunk of createReadStream(file)) parser.write(decoder.decode(chunk, { stream: true }));
  parser.write(decoder.decode()).close();
  if (!root) throw Error('Missing SPML root');
  return root;
}
