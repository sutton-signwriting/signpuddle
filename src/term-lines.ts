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

// Every published list must fit when the writer reopens it in escaped form.
export function validTerms(terms: unknown, limit: number): terms is string[] {
  return Array.isArray(terms) && terms.length <= 100 &&
    terms.every(term => typeof term === 'string' && term.length <= 256 &&
      !/[\0\p{Cs}]/u.test(term) && /[^\p{White_Space}\uFEFF]/u.test(term)) &&
    termLines(terms).length <= limit;
}
