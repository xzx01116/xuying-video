import {useEffect, useMemo, useRef, useState} from 'react'
import {
  CheckCheck, ChevronDown, ChevronUp, Download, List,
  Minus, Plus, Save, Search, Upload, X,
} from 'lucide-react'
import {findPassage, inspectText, normalizeLines, type Passage} from './textTools'
import type {Story} from './main'

type Props = {
  draft: Story
  active: boolean
  dirty: boolean
  busy: boolean
  position: Passage | null
  edit: (story: Story) => void
  save: () => void
  onImport: () => void
}

const narrow = matchMedia('(max-width: 1120px)')

// setSelectionRange alone does not reliably scroll a multiline textarea in Chromium.
// Use another textarea with the exact same width, fonts and scrollbar. Even
// one extra wrap per page would hide a late chapter on a phone.
function reveal(input: HTMLTextAreaElement, range: Passage) {
  input.focus({preventScroll: true})
  input.setSelectionRange(range.start, range.end)
  const mirror = input.cloneNode(false) as HTMLTextAreaElement
  mirror.setAttribute('aria-hidden', 'true')
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', pointerEvents: 'none', top: '0',
    width: getComputedStyle(input).width, height: '1px', overflowY: 'scroll',
  })
  mirror.value = input.value.slice(0, range.start)
  input.parentElement!.append(mirror)
  input.scrollTop = mirror.scrollHeight - parseFloat(getComputedStyle(input).lineHeight) - input.clientHeight * 0.25
  mirror.remove()
}

function exportText(draft: Story) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([draft.body], {type: 'text/plain;charset=utf-8'}))
  a.download = (draft.title.trim() || '未命名') + '.txt'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

export default function Editor({draft, active, dirty, busy, position, edit, save, onImport}: Props) {
  const body = useRef<HTMLTextAreaElement>(null)
  const finder = useRef<HTMLInputElement>(null)
  const selectedChapter = useRef<HTMLButtonElement>(null)
  const previous = useRef<Passage | null>(null)
  const [outlineOpen, showOutline] = useState(!narrow.matches)
  const [font, setFont] = useState(() => Number(localStorage.ddwFont) || 16)
  const [searching, showSearch] = useState(false)
  const [term, setTerm] = useState('')
  const [missing, setMissing] = useState(false)
  const [caret, setCaret] = useState(0)
  const text = useMemo(() => normalizeLines(draft.body), [draft.body])
  const [indexed, setIndexed] = useState(text)
  const stats = useMemo(() => inspectText(indexed), [indexed])
  const current = stats.outline.reduce((last, item, i) => item.offset <= caret ? i : last, 0)

  useEffect(() => {
    if (active && outlineOpen) selectedChapter.current?.scrollIntoView({block: 'nearest'})
  }, [active, current, outlineOpen])

  useEffect(() => {
    if (text === indexed) return
    const timer = setTimeout(() => setIndexed(text), dirty ? 280 : 0)
    return () => clearTimeout(timer)
  }, [text, indexed, dirty])

  useEffect(() => {
    function resize() { showOutline(!narrow.matches) }
    narrow.addEventListener('change', resize)
    return () => narrow.removeEventListener('change', resize)
  }, [])

  useEffect(() => {
    if (draft.title && !draft.body) body.current?.focus()
  }, [])

  function jump(range: Passage) {
    if (narrow.matches) showOutline(false)
    setCaret(range.start)
    reveal(body.current!, range)
  }

  useEffect(() => {
    if (!position) return
    showSearch(false)
    jump(position)
  }, [position])

  function startSearch() {
    showSearch(true)
    if (narrow.matches) showOutline(false)
    requestAnimationFrame(() => { finder.current?.focus(); finder.current?.select() })
  }

  useEffect(() => {
    if (!active) return
    function shortcut(event: KeyboardEvent) {
      if (event.isComposing || document.querySelector('dialog[open]')) return
      if (event.key === 'Escape') {
        showSearch(false)
        if (narrow.matches) showOutline(false)
      }
      if (!event.ctrlKey && !event.metaKey) return
      if (event.key.toLowerCase() === 's') {
        event.preventDefault()
        save()
      }
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault()
        startSearch()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [active, save])

  function find(reverse = false) {
    if (!term || busy) return
    const cursor = previous.current ? (reverse ? previous.current.start : previous.current.end) : 0
    const match = findPassage(text, term, cursor, reverse)
    setMissing(!match)
    if (match) {
      previous.current = match
      jump(match)
    }
  }

  function resizeFont(size: number) {
    localStorage.ddwFont = String(size)
    setFont(size)
  }

  return <article hidden={!active} className="editor">
    <div className="bar">
      <button aria-label="章节目录" title="章节目录" aria-pressed={outlineOpen} onClick={() => showOutline(!outlineOpen)}>
        <List/><span>目录</span>
      </button>
      <button title="查找正文 (Ctrl+F)" aria-label="查找正文" aria-pressed={searching}
        onClick={() => searching ? showSearch(false) : startSearch()}><Search/><span>查找</span></button>
      <div className="font-size">
        <button className="icon" aria-label="缩小字号" disabled={font <= 14} onClick={() => resizeFont(font - 1)}><Minus/></button>
        <span title="正文字号">{font}</span>
        <button className="icon" aria-label="放大字号" disabled={font >= 24} onClick={() => resizeFont(font + 1)}><Plus/></button>
      </div>
      <button className="right" disabled={busy} onClick={onImport} aria-label="导入小说" title="导入小说">
        <Upload/><span>导入小说</span>
      </button>
      <button disabled={!draft.body} onClick={() => exportText(draft)} aria-label="导出 TXT" title="导出 TXT">
        <Download/><span>导出 TXT</span>
      </button>
      <span className="divider"/>
      <button className="primary" disabled={busy || !dirty} title="保存原文 (Ctrl+S)" onClick={save}>
        <Save/>保存原文
      </button>
    </div>
    {searching && <div className="find-bar" role="search">
      <Search/><input ref={finder} value={term} placeholder="查找正文，按 Enter 跳转" aria-label="查找关键词"
        onChange={event => {setTerm(event.target.value); previous.current = null; setMissing(false)}}
        onKeyDown={event => {
          if (!event.nativeEvent.isComposing && event.key === 'Enter') {
            // Focus moves to the textarea. Do not insert a newline over the match.
            event.preventDefault()
            find(event.shiftKey)
          }
        }}/>
      {missing && <small role="status">未找到</small>}
      <button className="icon" aria-label="上一处" title="上一处" disabled={busy || !term} onClick={() => find(true)}><ChevronUp/></button>
      <button className="icon" aria-label="下一处" title="下一处" disabled={busy || !term} onClick={() => find()}><ChevronDown/></button>
      <button className="icon" aria-label="关闭查找" onClick={() => showSearch(false)}><X/></button>
    </div>}
    <div className="paper">
      <section className="manuscript">
        <input readOnly={busy} placeholder="输入小说标题" aria-label="小说标题" value={draft.title} onChange={event => edit({...draft, title: event.target.value})}/>
        <textarea ref={body} value={text} readOnly={busy} spellCheck={false} style={{fontSize: font}}
          aria-label="小说正文" placeholder="在这里写下故事，或从上方导入小说 文件…"
          onSelect={event => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={event => {
            if (searching && term && event.key === 'Enter' && !event.nativeEvent.isComposing && previous.current &&
                event.currentTarget.selectionStart === previous.current.start && event.currentTarget.selectionEnd === previous.current.end) {
              event.preventDefault()
              find(event.shiftKey)
            }
          }}
          onChange={event => {
            previous.current = null
            setMissing(false)
            edit({...draft, body: event.target.value})
          }}/>
      </section>
      {outlineOpen && <>
        <div className="outline-shade" onClick={() => showOutline(false)}/>
        <section className="outline" aria-label="目录列表">
          <div className="outline-head">{stats.byChapter ? '章节目录' : '段落导航'}<small>{stats.outline.length}</small>
            <button className="right icon" aria-label="收起目录" onClick={() => showOutline(false)}><X/></button>
          </div>
          <div className="outline-items">
            {stats.outline.map(({title, offset}, i) => <button key={offset} title={title} aria-current={i === current}
              ref={i === current ? selectedChapter : null}
              disabled={busy || indexed !== text} onClick={() => jump({start: offset, end: offset})}>
              <span>{title}</span>
            </button>)}
            {!stats.outline.length && <p>写入正文后自动生成目录</p>}
          </div>
        </section>
      </>}
    </div>
    <footer>
      <small title="不计空白字符和空行">{stats.characters.toLocaleString()} 字符<em>·</em>{stats.paragraphs.toLocaleString()} 段</small>
      <small className="right" role="status">
        {!busy && !dirty && draft.id && <CheckCheck/>}
        {busy ? '处理中…' : dirty ? '未保存' : draft.id ? '已保存' : '新稿'}
      </small>
      {draft.revision && <small className="revision">版本 {draft.revision}</small>}
    </footer>
  </article>
}
