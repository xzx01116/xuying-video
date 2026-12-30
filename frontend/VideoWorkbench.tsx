import {useEffect,useRef,useState} from 'react'
import type {KeyboardEvent,PointerEvent} from 'react'
import {ArrowLeft, ChevronLeft, ChevronRight, Film, Image, Play, RefreshCw} from 'lucide-react'

type Cue={start:number;end:number;text:string}
type CharacterReference={actor:string;name:string;form:string;shots:number[];url?:string;origin?:'library'|'project'}
type Clip={id:string;shots:number[];seconds:number;requested:number;actual?:number;status:string;model:string;file?:string
  error?:string;prompt?:string;subtitles?:{cues:Cue[]};references?:CharacterReference[];opening_reference?:string}
type Export={id:string;shots:number[];status:string;file?:string;actual?:number;error?:string;preview?:boolean;inputs?:{id:string;file:string}[]}
type Workbench={clips:Clip[];exports:Export[]}
type Group={title:string;seconds:number;shots:Shot[]}
type Shot={number:number;seconds:number;camera:string;visual:string;motion:string;line:string;sound:string;image:string|null}
type Playback={key:string;run:number}
type RangeEdge='start'|'end'
const labels:Record<string,string>={submitting:'正在提交',queued:'排队中',running:'生成中',ready:'已完成',
  unknown:'提交待核对',refresh_error:'查询中断',working:'拼接中'}
const pending=(status:string)=>['submitting','queued','running'].includes(status)
const shotRange=(shots:number[])=>shots.length===1?String(shots[0]):`${shots[0]}–${shots[shots.length-1]}`
function defaultPrompt(shots:Shot[]){
  let end=0
  const lines=shots.map(shot=>{
    const start=end;end+=shot.seconds
    let text=`${start}–${end}秒，镜头${shot.number}：${shot.camera}。${shot.visual}。${shot.motion}`
    if(shot.line.trim())text+=`。对白：${shot.line}`
    if(shot.sound.trim())text+=`。声音：${shot.sound}`
    return text
  })
  return '保持首帧角色和环境一致。分时切镜。角色用普通话念出对白，保留现场音效，无文字字幕。\n'+lines.join('\n')
}

export default function VideoWorkbench({base,groups,model,limit,version,reviewed}:{base:string;groups:Group[];model:string;limit:number|null;version:number;reviewed:boolean}){
  const [state,setState]=useState<Workbench>({clips:[],exports:[]})
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const [marked,mark]=useState<string[]>([])
  const [detail,setDetail]=useState<number|null>(null)
  const [playback,setPlayback]=useState<Playback|null>(null)
  const track=useRef<HTMLDivElement>(null)
  const strip=useRef<HTMLDivElement>(null)
  const drag=useRef<{edge:RangeEdge;x:number;pointer:number;lastGroup:number;frame:number}|null>(null)
  const trackPosition=useRef(0)
  const overviewHeading=useRef<HTMLHeadingElement>(null)
  const [rangeStart,setRangeStart]=useState(1)
  const [rangeEnd,setRangeEnd]=useState(1)
  const [editor,setEditor]=useState<{id:string;cues:Cue[]}|null>(null)
  const [recognizing,setRecognizing]=useState('')
  const [references,setReferences]=useState<CharacterReference[]|null>(null)
  const [referenceError,setReferenceError]=useState('')
  const [uploadingReference,setUploadingReference]=useState(false)
  const group=detail===null?undefined:groups[detail]
  const shots=group?.shots??[]
  const groupKeys=groups.map(item=>item.shots.map(shot=>shot.number).join(','))
  const numbers=shots.map(shot=>shot.number)
  const groupKey=numbers.join(',')
  const storeKey='ddw-video-prompt:'+base+':'+groupKey
  const [prompt,setPrompt]=useState('')
  const generatedPrompt=defaultPrompt(shots)
  useEffect(()=>{setPrompt(localStorage.getItem(storeKey)??generatedPrompt)},[storeKey,generatedPrompt])
  const referenceUrl=base+'/references?shots='+encodeURIComponent(groupKey)
  useEffect(()=>{
    const controller=new AbortController()
    setReferences(null)
    setReferenceError('')
    if(groupKey){
      readReferences(referenceUrl,controller.signal).catch(()=>{
        if(!controller.signal.aborted)setReferenceError('角色参考图暂时无法读取。')
      })
    }
    return ()=>controller.abort()
  },[referenceUrl,groupKey])
  async function readReferences(url:string,signal?:AbortSignal){
    const response=await fetch(url,{signal})
    if(!response.ok)throw Error('无法读取角色参考图。')
    const refs=await response.json()
    if(!signal?.aborted)setReferences(refs)
  }
  async function bindReference(ref:CharacterReference,file:File){
    setUploadingReference(true)
    setReferenceError('')
    try{
      const query=new URLSearchParams({actor:ref.actor,form:ref.form})
      const response=await fetch(base+'/references?'+query,{method:'PUT',body:file})
      if(!response.ok){
        const data=await response.json()
        throw Error(typeof data.detail==='string'?data.detail:'参考图保存失败。')
      }
      await readReferences(referenceUrl)
    }catch(e){setReferenceError(e instanceof Error?e.message:'参考图保存失败。')}
    finally{setUploadingReference(false)}
  }
  function editPrompt(value:string){
    setPrompt(value)
    localStorage.setItem(storeKey,value)
  }
  function resetPrompt(){
    localStorage.removeItem(storeKey)
    setPrompt(generatedPrompt)
  }
  const groupClips=state.clips.filter(c=>c.shots.join(',')===numbers.join(','))
  const chosen=groupClips.filter(c=>c.model===model).slice(-1)[0]
  const items=[...groupClips].reverse().filter(c=>c.status!=='failed')
  const readyClips=state.clips.filter(c=>c.status==='ready'&&c.file)
  const selectedClips=readyClips.filter(c=>marked.includes(c.id)).sort((a,b)=>a.shots[0]-b.shots[0])
  const selectionIsContinuous=selectedClips.every((c,i)=>i===0||selectedClips[i-1].shots.slice(-1)[0]+1===c.shots[0])
  const start=Math.min(rangeStart,groups.length||1)
  const end=Math.min(rangeEnd,groups.length||1)
  const readyByGroup=new Map(readyClips.map(c=>[c.shots.join(','),c]))
  const lastByModel=new Map(state.clips.filter(c=>c.model===model).map(c=>[c.shots.join(','),c]))
  const groupVideos=groupKeys.map(key=>readyByGroup.get(key))
  const rangeClips=groupVideos.slice(start-1,end)
  const missingGroups=rangeClips.flatMap((clip,i)=>clip?[]:[start+i])
  const playableRange=rangeClips.filter((clip):clip is Clip=>!!clip)
  const canPlay=rangeClips.length>0&&missingGroups.length===0
  const rangeLabel=start===end?`第 ${start} 组`:`第 ${start}–${end} 组`
  const rangeKey=JSON.stringify(playableRange.map(clip=>({id:clip.id,file:clip.file})))
  const stitched=canPlay&&start!==end?[...state.exports].reverse().find(entry=>JSON.stringify(entry.inputs)===rangeKey):undefined
  const building=stitched?.status==='working'
  const preparing=playback?.key===rangeKey&&(busy||building)
  const pendingClips=state.clips.filter(c=>pending(c.status))
  const polling=pendingClips.length>0||state.exports.some(e=>e.status==='working')
  const guard=useRef(false)
  async function read(signal?:AbortSignal,initial=false){
    const r=await fetch(base,{signal})
    if(!r.ok)throw Error('无法读取视频工作台。')
    const data=await r.json()
    if(signal?.aborted)return
    setState(data)
    if(initial){
      const latest=[...data.exports].reverse().find((e:Export)=>e.status==='ready'&&e.file&&e.shots[0]===1)
      const last=groups.findIndex(g=>g.shots.at(-1)?.number===latest?.shots[1])
      if(last>=0)setRangeEnd(last+1)
    }
  }
  async function change(path:string,method:string,body?:object|Blob){
    if(guard.current)return false
    guard.current=true;setBusy(true);setMessage('')
    try{
      const blob=body instanceof Blob
      const r=await fetch(base+path,{method,headers:blob?{'Content-Type':'application/octet-stream'}:{'Content-Type':'application/json'},
        body:blob?body:body?JSON.stringify(body):undefined})
      const data=await r.json()
      if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'请检查片段与文件。')
      setState(data)
      return true
    }catch(e){setMessage(e instanceof Error?e.message:'操作失败');return false}
    finally{guard.current=false;setBusy(false)}
  }
  useEffect(()=>{
    const controller=new AbortController()
    mark([])
    setDetail(null)
    setPlayback(null)
    setEditor(null)
    setRangeStart(1)
    setRangeEnd(1)
    read(controller.signal,true).catch(()=>{if(!controller.signal.aborted)setMessage('无法读取视频工作台。')})
    return ()=>controller.abort()
  },[base])
  useEffect(()=>{setDetail(null);setPlayback(null)},[model])
  useEffect(()=>()=>{if(drag.current)cancelAnimationFrame(drag.current.frame)},[])
  useEffect(()=>{
    if(!polling||busy)return
    const controller=new AbortController()
    const timer=window.setTimeout(async()=>{
      try{
        for(const clip of pendingClips.filter(c=>c.status!=='submitting')){
          await fetch(base+'/clips/'+clip.id+'/refresh',{method:'POST',signal:controller.signal})
        }
        if(!guard.current)await read(controller.signal)
      }catch{if(!controller.signal.aborted)setMessage('暂时无法查询，可手动刷新状态。')}
    },building?900:4500)
    return ()=>{window.clearTimeout(timer);controller.abort()}
  },[base,state,polling,busy,building])
  const disabled=!group||!reviewed||!shots[0]?.image||limit===null||group.seconds>limit
  const reason=!reviewed?'请先审核分镜。':!shots[0]?.image?'请先生成这组的第一张关键帧。':
    limit===null?'请选择已支持的 Seedance 型号。':group&&group.seconds>limit?'本组超出模型时长上限。':''
  const mediaUrl=(file:string)=>`${base}/files/${encodeURIComponent(file)}`
  function openGroup(index:number|null){
    setDetail(index);setEditor(null);setMessage('');setPlayback(null)
    requestAnimationFrame(()=>{
      if(index===null){
        if(track.current)track.current.scrollLeft=trackPosition.current
        overviewHeading.current?.focus()
      }
      else document.getElementById('video-group-detail')?.focus()
    })
  }
  function play(){
    if(!canPlay||busy||building)return
    setPlayback(old=>({key:rangeKey,run:(old?.run??0)+1}))
    if(start!==end&&stitched?.status!=='ready')
      void change('/exports','POST',{clips:playableRange.map(clip=>clip.id),preview:true})
  }
  function updateRange(edge:RangeEdge,groupNumber:number,reveal=false){
    const next=edge==='start'?Math.max(1,Math.min(groupNumber,end)):Math.min(groups.length,Math.max(groupNumber,start))
    if(edge==='start')setRangeStart(next)
    else setRangeEnd(next)
    setPlayback(null)
    if(!reveal)return
    const rail=track.current
    const cell=strip.current?.children[next-1]
    if(rail&&cell){
      const box=cell.getBoundingClientRect()
      const window=rail.getBoundingClientRect()
      if(box.left<window.left)rail.scrollLeft+=box.left-window.left-8
      else if(box.right>window.right)rail.scrollLeft+=box.right-window.right+8
    }
  }
  function moveRange(edge:RangeEdge,event:KeyboardEvent<HTMLButtonElement>){
    const current=edge==='start'?start:end
    const target=event.key==='ArrowLeft'?current-1:event.key==='ArrowRight'?current+1:
      event.key==='Home'?1:event.key==='End'?groups.length:null
    if(target!==null){event.preventDefault();updateRange(edge,target,true)}
  }
  function groupAtPointer(edge:RangeEdge,x:number){
    const first=strip.current?.children[0]?.getBoundingClientRect()
    if(!first)return null
    const second=strip.current?.children[1]?.getBoundingClientRect()
    const width=second?second.left-first.left:first.width
    const boundary=edge==='start'?first.left:first.right
    return Math.round((x-boundary)/width)+1
  }
  function beginDrag(edge:RangeEdge,event:PointerEvent<HTMLButtonElement>){
    if(event.button!==0||drag.current)return
    event.currentTarget.setPointerCapture(event.pointerId)
    function step(){
      const pointer=drag.current
      const rail=track.current
      if(!pointer||!rail)return
      const window=rail.getBoundingClientRect()
      if(pointer.x<window.left+12)rail.scrollLeft-=9
      else if(pointer.x>window.right-12)rail.scrollLeft+=9
      const groupNumber=groupAtPointer(edge,pointer.x)
      if(groupNumber!==null&&groupNumber!==pointer.lastGroup){
        pointer.lastGroup=groupNumber
        updateRange(edge,groupNumber)
      }
      pointer.frame=requestAnimationFrame(step)
    }
    drag.current={edge,x:event.clientX,pointer:event.pointerId,lastGroup:edge==='start'?start:end,frame:requestAnimationFrame(step)}
  }
  function finishDrag(event:PointerEvent<HTMLButtonElement>){
    const pointer=drag.current
    if(pointer?.pointer!==event.pointerId)return
    if(event.type==='pointerup'){
      const groupNumber=groupAtPointer(pointer.edge,event.clientX)
      if(groupNumber!==null&&groupNumber!==pointer.lastGroup)updateRange(pointer.edge,groupNumber)
    }
    cancelAnimationFrame(pointer.frame)
    drag.current=null
  }
  function scrollTrack(direction:number){
    const rail=track.current
    if(rail)rail.scrollBy({left:direction*rail.clientWidth*0.85,behavior:'smooth'})
  }
  function generate(){
    if(!group)return
    const seconds=Math.max(4,group.seconds)
    if(confirm('使用当前火山方舟模型生成本组 '+seconds+' 秒视频，会产生模型用量。继续吗？'))
      change('/clips','POST',{shots:numbers,revision_version:version,model,retry:!!chosen,prompt:prompt.trim()})
  }
  async function recognize(clip:Clip){
    if(guard.current)return
    guard.current=true;setBusy(true);setRecognizing(clip.id);setMessage('')
    try{
      const response=await fetch(`${base}/clips/${clip.id}/subtitles/recognize`,{method:'POST'})
      const data=await response.json()
      if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'对白识别失败。')
      setEditor({id:clip.id,cues:data.cues})
    }catch(e){setMessage(e instanceof Error?e.message:'对白识别失败。')}
    finally{guard.current=false;setBusy(false);setRecognizing('')}
  }
  function updateCue(index:number,patch:Partial<Cue>){
    setEditor(old=>old&&({...old,cues:old.cues.map((cue,i)=>i===index?{...cue,...patch}:cue)}))
  }
  async function saveSubtitles(id:string,cues:Cue[]){
    if(await change(`/clips/${id}/subtitles`,'PUT',{cues}))setEditor(null)
  }
  function frames(group:Group){
    return <span className="video-group-frames">{group.shots.map(shot=><span className="video-group-frame" key={shot.number}>
      {shot.image?<img src={shot.image} alt={'镜头 '+shot.number+' 关键帧'} loading="lazy"/>:
        <span className="video-frame-empty"><Image aria-hidden="true"/>待生成</span>}
      <span className="video-frame-number">镜头 {shot.number}</span>
    </span>)}</span>
  }
  function referenceCards(items:CharacterReference[],editable=false){
    return <div className="video-reference-grid">{items.map(ref=><article className="video-reference-card" key={ref.actor+':'+ref.form}>
      {ref.url?<img src={ref.url} alt={ref.name+' · '+ref.form}/>:
        <div className="video-reference-empty"><Image aria-hidden="true"/>缺少参考图</div>}
      <b>{ref.name} · {ref.form}</b>
      <small>镜头 {ref.shots.join('、')}{ref.origin==='project'?' · 本方案绑定':''}</small>
      {editable&&<label className="video-reference-upload">
        <span>{ref.url?'更换参考图':'绑定参考图'}</span>
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||uploadingReference}
          aria-label={`${ref.name} ${ref.form}参考图`} onChange={e=>{
            const file=e.currentTarget.files?.[0]
            e.currentTarget.value=''
            if(file)void bindReference(ref,file)
          }}/>
      </label>}
    </article>)}</div>
  }
  const mergeControls=<div className="video-merge">
    <div className="row block-title"><b>拼接导出 · 已选 {selectedClips.length} 段</b>
      <button disabled={busy||!canPlay} onClick={()=>mark(playableRange.map(clip=>clip.id))}>选中播放范围用于拼接</button>
      {selectedClips.length>0&&<button disabled={busy} onClick={()=>mark([])}>取消全选</button>}
      <button className="primary right" disabled={busy||!selectedClips.length||!selectionIsContinuous||state.exports.some(e=>e.status==='working')}
        onClick={()=>change('/exports','POST',{clips:selectedClips.map(c=>c.id)})}>拼接并导出 MP4</button>
    </div>
    {selectedClips.length>0&&<small>已选镜头 {selectedClips.map(c=>shotRange(c.shots)).join('、')}</small>}
    {!selectionIsContinuous&&<p>选中的镜头需要连续且不能重叠。</p>}
    {[...state.exports].reverse().filter(entry=>!entry.preview).map(entry=><div className="row" key={entry.id}>
      <p>镜头 {entry.shots.join('–')} · {labels[entry.status]??entry.status} {entry.error??''}</p>
      {entry.file&&<a href={mediaUrl(entry.file)} download>下载拼接视频</a>}
    </div>)}
  </div>
  if(!group||detail===null){
    const file=start===end?rangeClips[0]?.file:stitched?.status==='ready'?stitched.file:undefined
    const duration=playableRange.reduce((total,clip)=>total+Math.min(clip.actual??clip.seconds,clip.seconds),0)
    function handle(edge:RangeEdge){
      return <button className={`video-track-handle video-track-handle-${edge}`} type="button" role="slider"
        aria-label={edge==='start'?'左框 · 起始组':'右框 · 结束组'} aria-valuemin={edge==='start'?1:start}
        aria-valuemax={edge==='start'?end:groups.length} aria-valuenow={edge==='start'?start:end}
        onKeyDown={e=>moveRange(edge,e)} onPointerDown={e=>beginDrag(edge,e)}
        onPointerMove={e=>{if(drag.current?.pointer===e.pointerId)drag.current.x=e.clientX}}
        onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}>
        {edge==='start'?<ChevronLeft aria-hidden="true"/>:<ChevronRight aria-hidden="true"/>}
      </button>
    }
    return <section className="video-workbench video-overview">
      <div className="row video-group-heading"><div>
        <h3 ref={overviewHeading} tabIndex={-1}>视频轨道</h3>
        <small>{groupVideos.filter(Boolean).length} / {groups.length} 组有成片</small>
      </div>
        <button className="right" disabled={busy} onClick={()=>read().catch(()=>setMessage('无法刷新。'))}><RefreshCw/>刷新状态</button>
      </div>
      {message&&<p role="alert" className="negative">{message}</p>}
      {groups.length===0&&<p>完成分镜后，这里会显示视频分组。</p>}
      {groups.length>0&&<>
      <div className="video-sequence">
        {file?<video key={`${file}:${playback?.run??0}`} controls autoPlay={playback?.key===rangeKey}
          playsInline preload="metadata" src={mediaUrl(file)} aria-label={`${rangeLabel}视频`}/>:
          <div className="video-sequence-empty"><Film aria-hidden="true"/><span role="status">
            {building||preparing?'正在合成所选分组…':stitched?.status==='failed'?'合成失败，可以重试。':
              canPlay?'点击播放，合成所选分组':`所选范围有 ${missingGroups.length} 组待成片`}
          </span></div>}
        <div className="row video-sequence-caption">
          <b>{rangeLabel}</b>
          {canPlay&&<small>{Math.round(stitched?.actual??duration)} 秒</small>}
          {file&&<a href={mediaUrl(file)} download>{start===1&&end===groups.length?'下载整集 MP4':'下载选段'}</a>}
          <button className="primary right" disabled={!canPlay||busy||building} onClick={play}><Play/>{building?'合成中…':start===1&&end===groups.length?'播放整集':'播放所选范围'}</button>
        </div>
      </div>
      <div className="row video-track-nav">
        <small>拖动分组上的左右边框选择播放范围</small>
        <button className="right" onClick={()=>scrollTrack(-1)} aria-label="轨道向左滚动"><ChevronLeft/></button>
        <button onClick={()=>scrollTrack(1)} aria-label="轨道向右滚动"><ChevronRight/></button>
      </div>
      <div className="video-track" role="region" aria-label="视频分组轨道" tabIndex={0} ref={track}
        onScroll={e=>{trackPosition.current=e.currentTarget.scrollLeft}}>
        <div className="video-track-strip" ref={strip}>
        {groups.map((item,index)=>{
          const number=index+1
          const latest=lastByModel.get(groupKeys[index])
          const ready=groupVideos[index]
          const inRange=number>=start&&number<=end
          const status=latest&&pending(latest.status)?labels[latest.status]:ready?'已完成':
            latest?.status==='failed'?'可重试':latest&&labels[latest.status]?labels[latest.status]:
            item.shots[0]?.image?'待生成':'待首帧'
          return <button className="video-track-group" data-in-range={inRange} data-playing={!!file&&inRange}
            key={groupKeys[index]} onClick={()=>openGroup(index)} aria-label={`查看第 ${number} 组`}
            title={`${item.title} · 镜头 ${shotRange(item.shots.map(shot=>shot.number))} · ${item.seconds} 秒`}>
            {item.shots[0]?.image?<img src={item.shots[0].image} alt="" loading="lazy"/>:
              <span className="video-track-placeholder"><Image aria-hidden="true"/></span>}
            <span className="video-track-name"><b>第 {number} 组</b><small>{status}</small></span>
          </button>
        })}
          <div className="video-track-frame" role="group" aria-label="播放范围边框"
            style={{left:`calc(${start-1} * var(--track-step))`,width:`calc(${end-start+1} * var(--track-step) - var(--track-gap))`}}>
            {handle('start')}{handle('end')}
          </div>
        </div>
      </div>
      {mergeControls}
      </>}
    </section>
  }
  return <section className="video-workbench video-group-detail">
    <div className="row video-detail-nav">
      <button disabled={uploadingReference} onClick={()=>openGroup(null)}><ArrowLeft/>返回视频轨道</button>
      <button className="right" disabled={busy||uploadingReference||detail===0} onClick={()=>openGroup(detail-1)}><ChevronLeft/>上一组</button>
      <button disabled={busy||uploadingReference||detail===groups.length-1} onClick={()=>openGroup(detail+1)}>下一组<ChevronRight/></button>
    </div>
    <div className="row video-group-heading"><div>
      <h3 id="video-group-detail" tabIndex={-1}>第 {detail+1} 组 · {group.title}</h3>
      <small>镜头 {shotRange(numbers)} · {group.seconds} 秒 · 以镜头 {numbers[0]} 的关键帧作为首帧</small>
    </div>
      <button className="primary right" disabled={busy||uploadingReference||disabled||!!chosen&&(pending(chosen.status)||['unknown','refresh_error'].includes(chosen.status))}
        onClick={generate}><Film/>{chosen?'重新生成本组':'生成本组视频'}</button>
    </div>
    {frames(group)}
    <div className="video-references">
      <h4>出场角色参考图</h4>
      {referenceError?<p role="alert">{referenceError}</p>:references===null?<small>正在读取角色参考图…</small>:
        references.length>0?<><small>按镜头匹配已定妆角色及形态，随本组视频发送。更换后，本方案后续出场也会沿用。</small>
          {referenceCards(references,true)}</>:<small>本组未匹配到已定妆的角色。</small>}
    </div>
    {reason&&<p>{reason}</p>}
    {!reason&&group.seconds<4&&<p>模型生成至少 4 秒。拼接时会裁到 {group.seconds} 秒。</p>}
    <label>视频生成提示词（修改后自动保存，点「生成本组视频 / 重新生成本组」时提交）
      <textarea rows={8} maxLength={4000} value={prompt} disabled={busy} onChange={e=>editPrompt(e.target.value)}/>
    </label>
    <div className="row"><button disabled={busy} onClick={resetPrompt}>恢复默认提示词</button></div>
    {message&&<p role="alert" className="negative">{message}</p>}
    <div className="row block-title"><b>视频片段</b>
      <button className="right" disabled={busy} onClick={()=>read().catch(()=>setMessage('无法刷新。'))}>刷新状态</button>
    </div>
    {!items.length&&<p>本组还没有成片。</p>}
    {items.map(clip=><article className="video-clip" key={clip.id}>
      <div className="row"><b>镜头 {clip.shots.join('、')} · {labels[clip.status]??clip.status}</b>
        <small>{clip.file?Math.min(clip.actual??clip.seconds,clip.seconds).toFixed(1):clip.requested} 秒</small>
        {clip.status==='ready'&&clip.file&&<label className="row right"><input type="checkbox" checked={marked.includes(clip.id)}
          onChange={e=>{
            const checked=e.target.checked
            mark(old=>checked?[...old.filter(id=>!readyClips.some(c=>c.id===id&&c.shots.join(',')===clip.shots.join(','))),clip.id]:old.filter(id=>id!==clip.id))
          }}/>加入拼接</label>}
      </div>
      {clip.prompt&&<details><summary>本次提交的提示词</summary><pre>{clip.prompt}</pre></details>}
      {!!clip.references?.length&&<details><summary>本次提交的角色参考图 · {clip.references.length} 张</summary>
        {referenceCards(clip.references)}
      </details>}
      {clip.status==='refresh_error'&&<button onClick={()=>change('/clips/'+clip.id+'/refresh','POST')}>重新查询结果</button>}
      {clip.file&&<><video controls preload="metadata" playsInline src={mediaUrl(clip.file)}/>
        <div className="row block-title">
          <a href={mediaUrl(clip.file)} download>{clip.subtitles?'下载带字幕 MP4':'下载片段'}</a>
          <button disabled={busy} onClick={()=>recognize(clip)}>{recognizing===clip.id?'正在识别对白…':'识别对白和时间'}</button>
          <button disabled={busy} onClick={()=>setEditor({id:clip.id,cues:clip.subtitles?.cues??[]})}>编辑字幕</button>
        </div>
        {editor?.id===clip.id&&<div className="subtitle-editor">
          <p>校对对白和起止时间，时间单位为秒。</p>
          {editor.cues.map((cue,index)=><div className="subtitle-cue" key={index}>
            <label>开始秒数<input type="number" min={0} step="0.01" disabled={busy} value={cue.start} onChange={e=>updateCue(index,{start:Number(e.target.value)})}/></label>
            <label>结束秒数<input type="number" min={0} step="0.01" disabled={busy} value={cue.end} onChange={e=>updateCue(index,{end:Number(e.target.value)})}/></label>
            <label>字幕<textarea rows={2} maxLength={240} disabled={busy} value={cue.text} onChange={e=>updateCue(index,{text:e.target.value})}/></label>
            <button disabled={busy} onClick={()=>setEditor({...editor,cues:editor.cues.filter((_,i)=>i!==index)})}>删除</button>
          </div>)}
          {!editor.cues.length&&<p>没有字幕条目，可以手动添加。</p>}
          <div className="row block-title">
            <button disabled={busy} onClick={()=>{
              const last=editor.cues[editor.cues.length-1]?.end??0
              const end=Math.min(clip.actual??clip.seconds,clip.seconds,last+2)
              setEditor({...editor,cues:[...editor.cues,{start:last,end,text:''}]})
            }}>添加字幕</button>
            <button disabled={busy} onClick={()=>setEditor(null)}>关闭</button>
            <button className="primary right" disabled={busy||!editor.cues.length} onClick={()=>saveSubtitles(clip.id,editor.cues)}>导出带字幕 MP4</button>
          </div>
        </div>}
      </>}
    </article>)}
  </section>
}

