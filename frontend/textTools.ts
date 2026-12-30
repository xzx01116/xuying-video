export type Chapter = {title: string; offset: number}
export type Passage = {start: number; end: number}

// Textareas use UTF-16 offsets and normalize all line endings to LF.
export function normalizeLines(body: string) {
  return body.replace(/\r\n?/g, '\n')
}

const heading = /^(?:第[零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾\d０-９]{1,12}[章回节卷篇部集]|(?:前情提要|正文|序章|序言|前言|楔子|引子|尾声|后记|终章|番外)(?=$|[\s：:·—])|chapter\s+\d+\b|[一二三四五六七八九十百〇\d]{1,6}$)/i

export function inspectText(body: string) {
  const chapters: Chapter[] = []
  const blocks: Chapter[] = []
  let characters = 0, paragraphs = 0, offset = 0
  while (offset < body.length) {
    const newline = body.indexOf('\n', offset)
    const end = newline < 0 ? body.length : newline
    const line = body.slice(offset, end).trim()
    if (line) {
      if (paragraphs % 50 === 0) blocks.push({title: '第 ' + (paragraphs + 1) + ' 段', offset})
      paragraphs++
      if (line.length <= 80 && heading.test(line)) chapters.push({title: line, offset})
      // Remove low surrogate halves from the count without allocating a character array.
      characters += line.replace(/[\s\uDC00-\uDFFF]/g, '').length
    }
    offset = end + 1
  }
  if (chapters.length && chapters[0].offset > 0 && body.slice(0, chapters[0].offset).trim()) {
    chapters.unshift({title: '正文开头', offset: 0})
  }
  return {characters, paragraphs, outline: chapters.length ? chapters : blocks, byChapter: !!chapters.length}
}

// Evidence offsets from Python count Unicode code points in the unmodified source.
// Refuse stale offsets, including incorrect matches against a repeated phrase.
export function evidenceRange(source: string, start: number, end: number, quote: string): Passage | null {
  if (start < 0 || end <= start || !quote) return null
  let codePoints = 0, offset = 0
  while (codePoints < start && offset < source.length) {
    offset += source.codePointAt(offset)! > 0xffff ? 2 : 1
    codePoints++
  }
  if (!source.startsWith(quote, offset) || Array.from(quote).length !== end - start) return null
  const from = normalizeLines(source.slice(0, offset)).length
  return {start: from, end: from + normalizeLines(quote).length}
}

export function findPassage(body: string, term: string, cursor: number, reverse: boolean): Passage | null {
  if (!term) return null
  let start = reverse
    ? (cursor > 0 ? body.lastIndexOf(term, cursor - 1) : -1)
    : body.indexOf(term, cursor)
  if (start < 0) start = reverse ? body.lastIndexOf(term) : body.indexOf(term)
  return start < 0 ? null : {start, end: start + term.length}
}
