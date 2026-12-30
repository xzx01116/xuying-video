import {useEffect, useRef, useState} from 'react'
import {ChevronLeft, ChevronRight, Clapperboard, Download, Film, Image, Layers, Play, RefreshCw} from 'lucide-react'
import './video-preview.css'

type Frame = {number:number; image:string|null; caption:string}
type Group = {scene:string; frames:Frame[]}
type Clip = {id:string; shots:number[]; status:string; file?:string; actual?:number; seconds:number}
type Export = {id:string; shots:number[]; status:string; file?:string; actual?:number; error?:string}
type Workbench = {clips:Clip[]; exports:Export[]}

const number = (value:number) => String(value).padStart(2,'0')
const range = (shots:number[]) => shots.length===1 ? number(shots[0]) : `${number(shots[0])}–${number(shots[shots.length-1])}`
const time = (seconds:number) => `${number(Math.floor(seconds/60))}:${number(Math.floor(seconds%60))}`

export default function VideoPreview({base,title,groups}:{base:string;title:string;groups:Group[]}) {
  const [state,setState] = useState<Workbench>({clips:[],exports:[]})
  const [selection,setSelection] = useState<{group:number;frame:number}|null>(null)
  const [exportId,setExportId] = useState<string>()
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [autoplay,setAutoplay] = useState(false)
  const [mediaError,setMediaError] = useState(false)
  const rail = useRef<HTMLDivElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const firstFrame = groups[0]?.frames[0]?.number
  const lastGroup = groups[groups.length-1]
  const lastFrame = lastGroup?.frames[lastGroup.frames.length-1]?.number
  const groupClips = new Map(state.clips.filter(c=>c.status==='ready'&&c.file).map(c=>[c.shots.join(','),c]))
  const clips = groups.map(g=>groupClips.get(g.frames.map(f=>f.number).join(',')))
  const ready = clips.filter((clip):clip is Clip=>!!clip)
  const fullExport = [...state.exports].reverse().find(e=>e.status==='ready'&&e.file&&e.shots[0]===firstFrame&&e.shots[1]===lastFrame)
  const exportJob = state.exports.find(e=>e.status==='working')
  const selectedGroup = selection?.group ?? (fullExport ? null : clips.findIndex(Boolean))
  const selectedFrame = selection?.frame
  const clip = selectedGroup===null ? undefined : clips[selectedGroup]
  const media = selectedGroup===null ? fullExport : clip
  const shotCount = groups.reduce((count,g)=>count+g.frames.length,0)
  const sceneStarts = groups.flatMap((g,i)=>i===0||g.scene!==groups[i-1].scene?[{index:i,title:g.scene}]:[])
  const mediaUrl = (file:string) => `${base}/files/${encodeURIComponent(file)}`

  async function refresh(signal?:AbortSignal) {
    const response = await fetch(base,{signal})
    if(!response.ok)throw Error('无法读取视频片段。')
    const data:Workbench = await response.json()
    if(!signal?.aborted)setState(data)
    return data
  }

  useEffect(()=>{
    const controller = new AbortController()
    refresh(controller.signal).catch(()=>{if(!controller.signal.aborted)setError('无法读取视频片段。')})
    return ()=>controller.abort()
  },[base])

  useEffect(()=>{
    if(!exportJob)return
    const controller = new AbortController()
    const timer = window.setInterval(async()=>{
      try {
        const data = await refresh(controller.signal)
        if(controller.signal.aborted||!exportId)return
        const job = data.exports.find(e=>e.id===exportId)
        if(job?.status==='ready') {
          setSelection(null);setAutoplay(true);setMediaError(false);setExportId(undefined)
          if(firstFrame!==undefined)focusFrame(firstFrame)
        } else if(job?.status==='failed') {
          setError(job.error||'拼接失败，请重试。');setExportId(undefined)
        }
      } catch {
        if(!controller.signal.aborted)setError('暂时无法刷新拼接状态。')
      }
    },2200)
    return ()=>{controller.abort();window.clearInterval(timer)}
  },[base,exportJob?.id,exportId,firstFrame])

  function focusFrame(frame:number) {
    const track = rail.current
    const card = track?.querySelector<HTMLButtonElement>(`[data-frame="${frame}"]`)
    if(!track||!card)return
    const view = track.getBoundingClientRect()
    const bounds = card.getBoundingClientRect()
    if(bounds.left<view.left||bounds.right>view.right)
      track.scrollBy({left:bounds.left-view.left-(track.clientWidth-card.offsetWidth)/2,behavior:'smooth'})
  }

  function pick(index:number,frame=groups[index]?.frames[0]?.number) {
    if(frame===undefined)return
    if(index===selectedGroup)void player.current?.play().catch(()=>{})
    setSelection({group:index,frame});setAutoplay(true);setMediaError(false)
    focusFrame(frame)
  }

  async function assemble() {
    if(busy||exportJob||!groups.length||ready.length!==groups.length)return
    setBusy(true);setError('')
    try {
      const response = await fetch(`${base}/exports`,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({clips:ready.map(c=>c.id)})})
      const data = await response.json()
      if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'无法拼接视频。')
      setExportId(data.exports[data.exports.length-1].id)
      setState(data)
    } catch (cause) {
      setError(cause instanceof Error?cause.message:'无法拼接视频。')
    } finally {setBusy(false)}
  }

  const activeIndex = selectedGroup!==null&&selectedGroup>=0 ? selectedGroup : 0
  const active = selectedFrame===undefined?undefined:groups[activeIndex]?.frames.find(f=>f.number===selectedFrame)

  return <section className="screening-room" aria-label="视频预览">
    <header className="screening-heading">
      <div><h2>{title}</h2><div className="screening-stats">{shotCount} 个镜头 <span>·</span> {ready.length} / {groups.length} 组已完成{fullExport?.actual!==undefined&&<> <span>·</span> {time(fullExport.actual)}</>}</div></div>
      <div className="screening-actions">
        {fullExport&&<button className="screening-button" aria-pressed={selectedGroup===null} onClick={()=>{
          if(selectedGroup===null)void player.current?.play().catch(()=>{})
          setSelection(null);setAutoplay(true);setMediaError(false)
          if(firstFrame!==undefined)focusFrame(firstFrame)
        }}><Play/>播放整集</button>}
        <button className="screening-button screening-primary" disabled={busy||!!exportJob||!groups.length||ready.length!==groups.length} onClick={assemble}>
          <Layers/>{busy||exportJob?'正在拼接…':'拼接并播放'}</button>
        <button className="screening-button screening-icon" aria-label="刷新视频" onClick={()=>{
          setError('');refresh().catch(()=>setError('无法读取视频片段。'))
        }}><RefreshCw/></button>
      </div>
    </header>

    <div className="screening-stage">
      {media?.file?<video ref={player} key={media.file} src={mediaUrl(media.file)} controls autoPlay={autoplay} playsInline preload="metadata"
        poster={groups[activeIndex]?.frames[0]?.image??undefined}
        aria-label={selectedGroup===null?'整集成片':`第 ${activeIndex+1} 组视频`} onError={()=>setMediaError(true)}/>:<div className="screening-empty">
        {active?.image&&<img src={active.image} alt={`镜头 ${active.number} 的关键帧`}/>}
        <span><Clapperboard/>{selection?`第 ${activeIndex+1} 组还没有成片`:'有成片后即可预览'}</span>
      </div>}
      {mediaError&&<div className="screening-media-error" role="alert">视频暂时无法播放，可以刷新或下载后查看。</div>}
    </div>
    <div className="screening-status">
      <div><Film/><strong>{selectedGroup===null?'整集成片':selectedGroup>=0?`第 ${activeIndex+1} 组`:'视频预览'}</strong>
        {clip&&<span>镜头 {range(clip.shots)} · {time(Math.min(clip.seconds,clip.actual??clip.seconds))}</span>}</div>
      <div>
        {groups.length>0&&<select aria-label="切换视频组" value={selectedGroup!==null&&selectedGroup>=0?String(selectedGroup):''} onChange={e=>{if(e.target.value!=='')pick(Number(e.target.value))}}>
          <option value="" disabled>切换视频组</option>
          {groups.map((g,i)=><option value={i} key={g.frames[0].number}>第 {i+1} 组 · {range(g.frames.map(f=>f.number))}{clips[i]?'':'（待生成）'}</option>)}
        </select>}
        {media?.file&&<a className="screening-button screening-icon" href={mediaUrl(media.file)} download aria-label="下载当前视频"><Download/></a>}
      </div>
    </div>
    {error&&<div className="screening-error" role="alert">{error}</div>}

    <div className="screening-timeline">
      <header><h3>关键帧时间轴</h3>
        {sceneStarts.length>1&&<nav className="screening-scenes" aria-label="按场景定位">{sceneStarts.map(({index,title},i)=>{
          const current=selection&&activeIndex>=index&&activeIndex<(sceneStarts[i+1]?.index??groups.length)
          return <button className="screening-button" key={index} aria-pressed={!!current} onClick={()=>pick(index)}>{title}</button>
        })}</nav>}
        <div className="screening-actions">
          <button className="screening-button screening-icon" aria-label="向左滚动关键帧" onClick={()=>rail.current?.scrollBy({left:-540,behavior:'smooth'})}><ChevronLeft/></button>
          <button className="screening-button screening-icon" aria-label="向右滚动关键帧" onClick={()=>rail.current?.scrollBy({left:540,behavior:'smooth'})}><ChevronRight/></button>
        </div>
      </header>
      <div className="screening-rail" ref={rail} aria-label="按镜号排列的关键帧" tabIndex={0}>
        {groups.map((g,i)=><section className="screening-group" key={g.frames[0].number} aria-label={`第 ${i+1} 组`}>
          <button className="screening-group-title" aria-pressed={selectedGroup===i} onClick={()=>pick(i)}>
            <span>第 {number(i+1)} 组</span>{clips[i]&&<Play/>}
          </button>
          <div className="screening-frames">{g.frames.map(f=><button key={f.number} data-frame={f.number} className="screening-frame"
            aria-pressed={f.number===selectedFrame} aria-label={`镜头 ${number(f.number)}，第 ${i+1} 组`} title={f.caption} onClick={()=>pick(i,f.number)}>
            {f.image?<img src={f.image} alt="" loading="lazy" decoding="async"/>:<div className="screening-placeholder"><Image/></div>}
            <span>{number(f.number)}</span>
          </button>)}</div>
        </section>)}
      </div>
    </div>
  </section>
}
