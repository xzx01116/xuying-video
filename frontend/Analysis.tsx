import Episodes from './Episodes'
import CausalReference from './CausalReference'
import {useEffect, useMemo, useState} from 'react'
import {ArrowLeft, BookOpen, Sparkles, ChevronDown, Download, Play, Pause, LocateFixed, RefreshCw, Search} from 'lucide-react'

type Unit = {
  id: string
  category: string
  content: string
  importance: number
  evidence: string
  evidence_start: number | null
  evidence_end: number | null
  excerpt?: {start:number; end:number; quote:string}
}
type Segment = {index: number; start: number; end: number; summary: string; units: Unit[]; elapsed_seconds?: number; author?: string}
type Job = {
  status: 'running' | 'stopping' | 'paused' | 'failed' | 'completed'
  revision: number
  model: string
  total: number
  completed: number
  overview: string | null
  error: string | null
  segments: Segment[]
}
type Props = {
  visible: boolean
  studio: () => void
  storyId: number; revision: number; title: string; body: string; back: () => void
  locate: (start: number, end: number, quote: string) => void
}
const statuses = {running:'分析中',stopping:'等待正在处理的片段结束',paused:'已暂停',failed:'分析中断',completed:'分析完成'}

export default function Analysis({visible,storyId,revision,title,body,back,locate,studio}: Props) {
  const length = useMemo(() => body.replace(/[\uDC00-\uDFFF]/g, '').length, [body])
  const [job,setJob] = useState<Job | null>(null)
  const [loading,setLoading] = useState(true)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [connectionError,setConnectionError] = useState('')
  const [category,setCategory] = useState('全部')
  const [query,setQuery] = useState('')
  const [range,setRange] = useState(0)
  const [match,setMatch] = useState<'all'|'exact'|'partial'>('all')
  const [expanded,setExpanded] = useState<number[]>([1])
  const endpoint = '/api/analysis/' + storyId
  const active = job?.status === 'running' || job?.status === 'stopping'

  function refresh() {
    setConnectionError('')
    setLoading(true)
  }

  useEffect(() => {if (visible) refresh()}, [visible])

  useEffect(() => {
    if (!visible || busy || connectionError || (!loading && !active)) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({revision: String(revision)})
      const existing = job?.segments ?? []
      if (!loading) existing.forEach(segment => params.append('known', String(segment.index)))
      try {
        const response = await fetch(endpoint + '?' + params, {signal: controller.signal})
        if (!response.ok) throw Error()
        const data: Job | null = await response.json()
        if (controller.signal.aborted) return
        if (data && existing.length && !loading) {
          data.segments = data.segments.length
            ? [...existing, ...data.segments].sort((a, b) => a.index - b.index) : existing
        }
        setJob(data)
      } catch {
        if (!controller.signal.aborted) setConnectionError('无法获取分析状态，请检查本地服务。')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, loading ? 0 : 3000)
    return () => {clearTimeout(timer); controller.abort()}
  }, [endpoint, revision, job, loading, active, busy, connectionError, visible])

  async function run(pause = false) {
    setBusy(true)
    try {
      const response = await fetch(endpoint + (pause ? '/pause' : ''), {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify({revision}),
      })
      const data = await response.json()
      if (!response.ok) {
        setError(typeof data.detail === 'string' ? data.detail : '分析请求失败')
        return
      }
      setJob(data)
      setConnectionError('')
      setError('')
    } catch {
      setError('请求失败，请检查本地服务。')
    } finally {
      setBusy(false)
    }
  }

  function exportResult() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify({title,...job},null,2)], {type:'application/json'}))
    link.download = title + '-小说分析.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 5000)
  }

  const units = useMemo(() => job?.segments.flatMap(segment => segment.units) ?? [], [job?.segments])
  const matched = units.filter(unit => unit.evidence_start !== null).length
  const partial = units.filter(unit => unit.excerpt).length
  const categories = ['全部', ...new Set(units.map(unit => unit.category))]
  const keyword = query.trim().toLowerCase()
  const filtered = useMemo(() => job?.segments.flatMap(segment => {
    if (range && segment.index !== range) return []
    const visible = segment.units.filter(unit => (category === '全部' || unit.category === category)
      && (match==='all'||(match==='exact'?unit.evidence_start!==null:!!unit.excerpt))
      && (!keyword || unit.content.toLowerCase().includes(keyword) || unit.evidence.toLowerCase().includes(keyword)))
    return visible.length ? [{...segment, units: visible}] : []
  }) ?? [], [job?.segments, category, keyword, range, match])
  const percentage = job ? Math.round(job.completed / job.total * 100) : 0

  return <article hidden={!visible} className="analysis-workspace">
    <div className="bar"><button onClick={back}><ArrowLeft/>返回原文</button>
      <button title="刷新分析状态" aria-label="刷新分析状态" disabled={busy || loading}
        onClick={refresh}><RefreshCw/>刷新</button>
      <button className="right" disabled={!job?.completed} onClick={exportResult}><Download/>导出 JSON</button>
    </div>
    <div className="analysis-content">
      <div className="analysis-intro">
        <div className="analysis-title">
          <h1>{title}</h1>
          <small>{length.toLocaleString()} 字符（含空白） · 版本 {revision}</small>
        </div>
        {!job && <p>按原文顺序提取人物、动机、事件、场景和因果关系，标注重要程度，保留原文依据。</p>}
        <div className="analysis-actions">
          {active
            ? <button disabled={busy || job?.status === 'stopping'} onClick={() => run(true)}><Pause/>暂停分析</button>
            : job?.status !== 'completed' && <button className="primary" disabled={loading || busy || !!connectionError} onClick={() => run()}><Play/>{job ? '继续分析' : '开始分析'}</button>}
          <small>{job ? statuses[job.status] + '　·　' + job.model : '将分段发送原文至已配置的文本模型，会产生模型用量。'}</small>
          {!!job?.completed && <button className="primary right" onClick={studio}>进入制作台</button>}
        </div>
        {(connectionError || error || job?.error) && <p className="analysis-error" role="alert">{connectionError || error || job?.error}</p>}
      </div>
      <CausalReference key={storyId+'-'+revision} story={storyId} revision={revision} visible={visible} locate={locate}/>
      {job?.status==='completed'&&<Episodes key={storyId+'-'+revision} story={storyId} revision={revision} locate={locate}/>}
      {job && <>
        <div className="progress-panel" aria-live="polite">
          <div><b>分析进度</b><span>{job.completed} / {job.total} 片段　{percentage}%</span></div>
          <progress aria-label="分段分析进度" value={job.completed} max={job.total}/>
          {active && job.completed === job.total && <small>片段已提取完毕，正在整理全局摘要。</small>}
        </div>
        <div className="analysis-metrics">
          <button aria-pressed={match==='all'} onClick={()=>setMatch('all')}><strong>{units.length}</strong><small>语义单元</small></button>
          <button aria-pressed={match==='exact'} onClick={()=>setMatch(match==='exact'?'all':'exact')}><strong>{matched}</strong><small>逐字匹配</small></button>
          <button aria-pressed={match==='partial'} onClick={()=>setMatch(match==='partial'?'all':'partial')}><strong>{partial}</strong><small>部分匹配 · 待核对</small></button>
        </div>
        {units.length > matched + partial && <p>另有 {units.length - matched - partial} 条暂无可靠定位，需人工核对。</p>}
        {job.segments.length > 0 && <div className="coverage-chart">
          <div><b>各段语义分布</b><small>图高为记录数，强调色为重要度 3</small>
          {range > 0 && <button onClick={()=>setRange(0)}>查看全部片段</button>}</div>
          <div className="segment-bars">{job.segments.map(s => {
            const core = s.units.filter(u=>u.importance===3).length
            return <button key={s.index} aria-pressed={s.index===range}
              title={'第 '+s.index+' 段 · '+s.units.length+' 条语义 · '+core+' 条核心信息'}
              onClick={()=>{setRange(range===s.index?0:s.index);setExpanded([s.index])}}>
              <i style={{height:Math.max(4,s.units.length * 1.5)}}><i style={{height:(core/s.units.length*100)+'%'}}/></i>
              <small>{s.index}</small></button>
          })}</div>
        </div>}
        {job.overview && !range && <details className="analysis-card"><summary><BookOpen/>全局故事摘要</summary><p className="summary-copy">{job.overview}</p></details>}
        <div className="analysis-filter"><b>语义记录 · {filtered.reduce((n,s)=>n+s.units.length,0)}</b>
          {(match!=='all'||range>0||keyword||category!=='全部')&&<button onClick={()=>{setMatch('all');setRange(0);setQuery('');setCategory('全部')}}>重置筛选</button>}
          <label className="search right"><Search/><input type="search" aria-label="查找语义或原文依据"
            placeholder="查找语义或原文依据" value={query} onChange={event => setQuery(event.target.value)}/></label>
          <select aria-label="语义类别" value={category} onChange={event => setCategory(event.target.value)}>{categories.map(value => <option key={value}>{value}</option>)}</select>
        </div>
        {!filtered.length && job.completed > 0 && <p>没有匹配的记录，请更换关键词或类别。</p>}
        {filtered.map(segment => {
          const visible = segment.units
          const open = expanded.includes(segment.index)
          return <div className="analysis-card segment" key={segment.index}>
            <button className="segment-toggle" aria-expanded={open} onClick={() => setExpanded(previous => open ? previous.filter(x => x !== segment.index) : [...previous,segment.index])}>
              <span>第 {segment.index} 段</span><small>{segment.author && segment.author + ' · '}{(segment.start + 1).toLocaleString()}–{segment.end.toLocaleString()} 字符 · {visible.length} 条语义{segment.elapsed_seconds !== undefined ? ' · ' + segment.elapsed_seconds + ' 秒' : ''}</small><ChevronDown className={open ? 'flipped' : ''}/>
            </button>
            {open && <div className="segment-detail">
              <p className="summary-copy">{segment.summary}</p>
              {visible.map(unit => <div className="semantic-unit" key={unit.id}>
                <div><small>{unit.id} · {unit.category} · 重要度 {unit.importance}/3</small>
                  {unit.evidence_start !== null && unit.evidence_end !== null
                    ? <button onClick={() => locate(unit.evidence_start!, unit.evidence_end!, unit.evidence)}><LocateFixed/>定位原文</button>
                    : unit.excerpt ? <button onClick={() => locate(unit.excerpt!.start,unit.excerpt!.end,unit.excerpt!.quote)}>部分匹配 · 定位核对</button>
                    : <small className="analysis-error">原文依据待核对</small>}
                </div>
                <p>{unit.content}</p>
                <blockquote>{unit.evidence_start===null ? '模型提供的依据（待核对）　':''}{unit.evidence}</blockquote>
                {unit.excerpt && <p className="exact-quote">原文片段　{unit.excerpt.quote}</p>}
              </div>)}
            </div>}
          </div>
        })}
      </>}
      {!job && !loading && !connectionError && <div className="analysis-empty"><Sparkles/><h3>等待开始分析</h3><p>分析完成后，可在这里查看语义单元、原文定位及全局摘要。</p></div>}
    </div>
  </article>
}
