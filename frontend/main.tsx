import {useEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {
  BookOpen, ChevronRight, Clapperboard, Database, FilePenLine, Moon, PanelLeft,
  Plus, Search, Sparkles, Sun, X,
} from 'lucide-react'
import Models from './Models'
import Analysis from './Analysis'
import Editor from './Editor'
import Studio from './Studio'
import {previewNovel} from './importNovel'
import {evidenceRange, type Passage} from './textTools'
import './style.css'

type Entry = {id: number; title: string; revision: number; updated: string}
export type Story = {id?: number; title: string; body: string; revision?: number}
const blank: Story = {title: '', body: ''}
const libraryUrl = '/api/stories?summary=true'
const isMobile = matchMedia('(max-width: 800px)')

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options)
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '请检查输入内容')
  return data
}

function displayDate(value: string) {
  return new Date(value.replace(' ', 'T') + 'Z').toLocaleDateString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).replaceAll('/', '.')
}

function App() {
  const [page, setPage] = useState<'text'|'analysis'|'studio'>('text')
  const analyzing = page === 'analysis'
  function setAnalyzing(value: boolean) { setPage(value ? 'analysis' : 'text') }
  const [visited, setVisited] = useState(false)
  const [studioVisited, setStudioVisited] = useState(false)
  function showStudio() {
    setError('')
    setStudioVisited(true)
    setPage('studio')
  }
  const [list, setList] = useState<Entry[]>([])
  const [saved, setSaved] = useState<Story>(blank)
  const [draft, setDraft] = useState<Story>(blank)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [query, search] = useState('')
  const [side, toggle] = useState(!isMobile.matches)
  const [dark, theme] = useState(() => (localStorage.ddwTheme ??
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark')
  const [position, setPosition] = useState<Passage | null>(null)
  const [editorKey, setEditorKey] = useState(0)
  const modal = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLInputElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [preview,setPreview]=useState<Awaited<ReturnType<typeof previewNovel>>|null>(null)
  const importDialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{if(preview&&!importDialog.current?.open)importDialog.current?.showModal()},[preview])
  const dirty = draft.title !== saved.title || draft.body !== saved.body
  const canAnalyze = !busy && !dirty && !!draft.id
  const visible = list.filter(s => s.title.toLowerCase().includes(query.trim().toLowerCase()))

  useEffect(() => {
    async function load() {
      try {
        const entries = await request<Entry[]>(libraryUrl)
        setList(entries)
        if (entries.length) {
          const params = new URLSearchParams(location.search)
          const requested = Number(params.get('studio'))
          const analysisId = Number(params.get('analysis'))
          const entry = entries.find(s=>s.id===(analysisId||requested))??entries[0]
          const story = await request<Story>('/api/stories/' + entry.id)
          setDraft(story)
          setSaved(story)
          if(analysisId === entry.id) {setVisited(true); setAnalyzing(true)}
          else if(requested === entry.id) showStudio()
          setEditorKey(key => key + 1)
        }
      } catch {
        setError('无法读取小说库，请检查本地服务后刷新。')
      } finally {
        setBusy(false)
      }
    }
    function resize() { toggle(!isMobile.matches) }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && isMobile.matches) toggle(false)
    }
    load()
    isMobile.addEventListener('change', resize)
    window.addEventListener('keydown', escape)
    return () => {
      isMobile.removeEventListener('change', resize)
      window.removeEventListener('keydown', escape)
    }
  }, [])

  useEffect(() => {
    if (!dirty) return
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function discard() {
    return !dirty || confirm('放弃当前未保存的修改？')
  }

  function open(story: Story) {
    setDraft(story)
    setSaved(story.id ? story : blank)
    setError('')
    setPosition(null)
    setAnalyzing(false)
    setVisited(false)
    setStudioVisited(false)
    setEditorKey(key => key + 1)
    if (!story.id) search('')
    if (isMobile.matches) toggle(false)
  }

  async function select(id: number) {
    if (id === draft.id && !error) {
      setAnalyzing(false)
      if (isMobile.matches) toggle(false)
      return
    }
    if (!discard()) return
    setBusy(true)
    try {
      const story = await request<Entry & {body: string}>('/api/stories/' + id)
      const {body, ...meta} = story
      setList(items => items.map(item => item.id === id ? meta : item))
      open(story)
    } catch {
      setError('读取失败，当前内容已保留，请稍后重试。')
    } finally { setBusy(false) }
  }

  async function save() {
    if (!dirty || busy) return
    if (!draft.title.trim() || !draft.body.trim()) return setError('请填写标题和正文。')
    setBusy(true)
    try {
      const meta = await request<Entry>(libraryUrl, {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(draft),
      })
      const story = {...meta, body: draft.body}
      setList(items => [meta, ...items.filter(item => item.id !== meta.id)])
      setDraft(story)
      setSaved(story)
      if (story.revision !== draft.revision) {setVisited(false);setStudioVisited(false)}
      setError('')
      search('')
    } catch (err) {
      setError(err instanceof Error && !(err instanceof TypeError || err instanceof SyntaxError)
        ? err.message : '保存失败，请检查服务或先导出 TXT 备份。')
    } finally { setBusy(false) }
  }

  async function loadFile(f: File) {
    setBusy(true)
    try {
      setPreview(await previewNovel(f))
    } catch(err) {
      setError(err instanceof Error && /[一-龥]/.test(err.message)?err.message:'读取失败，请确认文件完整且未加密。')
    } finally { setBusy(false) }
  }

  function locate(start: number, end: number, quote: string) {
    const range = evidenceRange(draft.body, start, end, quote)
    if (!range) return setError('引用和原文位置不一致，请返回原文查找。')
    setError('')
    setPosition(range)
    setAnalyzing(false)
  }

  return <div className={dark ? 'shell dark' : 'shell'}>
    <dialog ref={modal} aria-labelledby="create-heading">
      <form onSubmit={e => {
        e.preventDefault()
        const name = title.current!.value.trim()
        if (!name || !discard()) return
        open({title: name, body: ''})
        modal.current!.close()
      }}>
        <h2 id="create-heading">新建小说</h2>
        <input ref={title} aria-label="新小说标题" placeholder="输入小说标题" required pattern=".*\S.*" />
        <p>填写正文并保存后，小说会出现在左侧列表。</p>
        <div><button type="button" onClick={() => modal.current!.close()}>取消</button>
          <button className="primary">开始写作</button></div>
      </form>
    </dialog>
    {preview&&<dialog ref={importDialog} className="import-preview" onClose={()=>setPreview(null)}>
      <h2>导入预览</h2><label>作品标题<input value={preview.title} onChange={e=>setPreview({...preview,title:e.target.value})}/></label>
      <p>{preview.characters.toLocaleString()} 个非空白字符 · {preview.paragraphs} 个非空段落</p>
      {preview.byChapter&&<p>目录　{preview.outline.slice(0,8).map(x=>x.title).join(' / ')}{preview.outline.length>8?' …':''}</p>}
      <pre>{preview.body.slice(0,2400)}{preview.body.length>2400?'…':''}</pre>
      <p>确认后保存为独立作品，可在「小说分析」继续。</p>
      <footer><button onClick={()=>importDialog.current?.close()}>取消</button>
      <button className="primary" disabled={!preview.title.trim()||busy} onClick={async()=>{
        if(!discard())return
        setBusy(true)
        try{
          const meta=await request<Entry>(libraryUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:preview.title,body:preview.body})})
          setList(items=>[meta,...items]);search('');open({...meta,body:preview.body});setPreview(null)
        }catch{setError('保存失败，请重新导入。');setPreview(null)}finally{setBusy(false)}
      }}>确认导入</button></footer></dialog>}
    <input hidden type="file" accept=".txt,.docx" ref={file} onChange={e => {
      const f = e.target.files?.[0]
      e.target.value = ''
      if (f) loadFile(f)
    }}/>
    {side && <>
      <div className="veil" onClick={() => toggle(false)}/>
      <aside>
        <div className="brand"><img src="/mark.svg" alt=""/>叙影<span>DDW STUDIO</span>
          <button className="mobile-close icon right" aria-label="关闭侧栏" onClick={() => toggle(false)}><X/></button>
        </div>
        <button className="primary new-story" disabled={busy} onClick={() => {
          title.current!.value = ''
          modal.current!.showModal()
          title.current!.focus()
        }}><Plus/>新建小说</button>
        <label className="search"><Search/><input aria-label="搜索小说" placeholder="搜索小说" value={query} onChange={e => search(e.target.value)}/>
          {query && <button className="icon" aria-label="清空搜索" onClick={() => search('')}><X/></button>}
        </label>
        <div className="library-label">我的小说<span>{list.length}</span></div>
        <nav aria-label="小说库">
          {visible.map(s => <button key={s.id} disabled={busy} aria-current={draft.id === s.id}
            className={draft.id === s.id ? 'selected' : ''} onClick={() => select(s.id)}>
            <span className={'cover cover-' + (s.id % 3)} aria-hidden="true"><BookOpen/></span>
            <span className="book-meta"><b title={s.title}>{s.title}</b>
              <small>{displayDate(s.updated)}<em>·</em>v{s.revision}</small></span>
            {draft.id === s.id && <ChevronRight className="right"/>}
          </button>)}
          {!visible.length && !busy && <p>{list.length ? '没有匹配的小说' : '保存后，小说会显示在这里'}</p>}
        </nav>
        <div className="landscape" aria-hidden="true"/>
        <div className="library-foot"><Database/>本地小说库<span className="right">SQLite</span></div>
      </aside>
    </>}
    <main>
      <header>
        <button className="icon" aria-label="切换侧栏" title="切换侧栏" aria-expanded={side} onClick={() => toggle(!side)}><PanelLeft/></button>
        <span className="divider"/>
        <button aria-current={page==='text'} onClick={() => setAnalyzing(false)}><FilePenLine/>原文编辑</button>
        <button aria-current={analyzing} disabled={!canAnalyze} title={!canAnalyze ? '保存原文后可分析' : '查看小说分析'}
          onClick={() => {setError(''); setVisited(true); setAnalyzing(true)}}><Sparkles/>小说分析</button>
        <button aria-current={page==='studio'} disabled={!canAnalyze} title={canAnalyze ? '进入制作台' : '请先保存原文'}
          onClick={showStudio}><Clapperboard/>制作台</button>
        <div className="right"><Models/></div>
        <button className="icon" aria-label="切换主题" title={dark ? '切换浅色模式' : '切换深色模式'} onClick={() => {
          localStorage.ddwTheme = dark ? 'light' : 'dark'
          theme(!dark)
        }}>{dark ? <Sun/> : <Moon/>}</button>
      </header>
      {error && <div className="alert" role="alert">{error}
        <button className="icon right" aria-label="关闭提示" onClick={() => setError('')}><X/></button>
      </div>}
      <Editor key={editorKey} {...{draft, dirty, busy, save, position}} active={page==='text'}
        edit={story => {setDraft(story); setError('')}}
        onImport={() => file.current?.click()} />
      {studioVisited && saved.id && saved.revision && <Studio visible={page==='studio'} story={saved.id} revision={saved.revision}
        title={saved.title} locate={locate} analysis={() => {setVisited(true);setAnalyzing(true)}}/>}
      {visited && saved.id && saved.revision && <Analysis visible={analyzing} studio={showStudio}
        storyId={saved.id} revision={saved.revision} title={saved.title} body={saved.body}
        back={() => setAnalyzing(false)} locate={locate}/>}
    </main>
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
