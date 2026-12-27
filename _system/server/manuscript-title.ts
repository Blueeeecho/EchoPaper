// Read literal title arguments only. Never execute TeX or follow input paths.
function group(text: string, start: number, open = '{', close = '}') {
  if (text[start] !== open) return;
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === open) depth++;
    if (text[i] === close && --depth === 0) return {content:text.slice(start + 1, i), end:i + 1};
  }
}

function plainTitle(text: string) {
  let value = text.replace(/\\\\\*?(?:\[[^\]]*\])?|\\(?:newline|linebreak|protect|ignorespaces|unskip)\b|~/g, ' ');
  for (const note of [...value.matchAll(/\\(?:thanks|footnote|titlenote|label)\s*(?=\{)/g)].reverse()) {
    const arg = group(value, note.index! + note[0].length);
    if (arg) value = value.slice(0, note.index) + value.slice(arg.end);
  }
  value = value
    .replace(/\\(?:textbf|textsc|textit|textsf|textrm|texttt|emph|mbox|underline|bfseries|itshape|small|large|Large|scshape|bf)\b\s*/g, '')
    .replace(/\\(?:LaTeX|TeX)\b/g, token => token.slice(1))
    .replace(/\\([&%#$ _])/g, '$1').replace(/[{}]/g,'')
    .replace(/\s+/g,' ').trim().replace(/\s+([:,.?!])/g,'$1');
  if (!value || value.length > 1000 || value.includes('\\') ||
      /^(?:untitled(?: manuscript| paper)?|(?:your |paper |your paper )?title(?: here)?|文章标题|论文标题|未命名(?:论文)?|待定|tbd)$/i.test(value)) return;
  return value;
}

export function extractManuscriptTitle(source: string): string | undefined {
  const tex = source.replace(/(?<!\\)%[^\r\n]*/g, '').replace(/\\begin\{(comment|verbatim\*?|lstlisting)\}[\s\S]*?\\end\{\1\}/g,'')
    .split('\\end{document}', 1)[0];
  for (const cmd of tex.matchAll(/(?<!\\)\\(?:icmltitle|title)\b\s*/g)) {
    let pos = cmd.index! + cmd[0].length;
    const short = group(tex, pos, '[', ']');
    if (short) {
      pos = short.end;
      while (/\s/.test(tex[pos] || '')) pos++;
    }
    const arg = group(tex, pos);
    if (!arg) continue;
    const title = plainTitle(arg.content);
    if (title) return title;
  }
}
