// JSON.parse has already validated the grammar. Only these tokens are needed
// to check duplicate keys, nesting, Unicode and literal number spellings.
export function* jsonTokens(source: string) {
  const tokens = /"|[{}[\]]|-?\d[\d.eE+-]*/g;
  let match;
  while ((match = tokens.exec(source)) !== null) {
    if (match[0] !== '"') {
      yield match[0];
      continue;
    }

    // Consume escapes once, without retrying matches at embedded quotes.
    let end = tokens.lastIndex;
    while (end < source.length && source[end] !== '"') {
      end += source[end] === '\\' ? 2 : 1;
    }
    end++;
    while (end < source.length && /\s/.test(source[end])) end++;
    if (source[end] === ':') end++;
    tokens.lastIndex = end;
    yield source.slice(match.index, end);
  }
}
