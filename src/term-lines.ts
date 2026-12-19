// One term per textarea line. Escape embedded line breaks and the escape
// character itself so imported spellings survive unrelated Entry edits.
export function termLines(terms: string[]) {
  return terms.map(term => term.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r')).join('\n');
}

export function parseTerms(lines: string) {
  return lines.split('\n')
    .map(line => line.replace(/\\([\\nr])/g, (_, next) => next === 'n' ? '\n' : next === 'r' ? '\r' : '\\'))
    .filter(term => /[^\p{White_Space}\uFEFF]/u.test(term));
}

export type TaggedTerm = { term: string; language: string | null };

// Match repeated spellings in order, once per occurrence.
export function matchTermLanguages(terms: string[], context: TaggedTerm[]) {
  const rows = [...context];
  return terms.map(term => {
    const index = rows.findIndex(row => row.term === term);
    return { term, language: index < 0 ? null : rows.splice(index, 1)[0].language };
  });
}

// Every published list must fit when the writer reopens it in escaped form.
export function validTerms(terms: unknown, limit: number): terms is string[] {
  return Array.isArray(terms) && terms.length <= 100 &&
    terms.every(term => typeof term === 'string' && term.length <= 256 &&
      !/[\0\p{Cs}]/u.test(term) && /[^\p{White_Space}\uFEFF]/u.test(term)) &&
    termLines(terms).length <= limit;
}
