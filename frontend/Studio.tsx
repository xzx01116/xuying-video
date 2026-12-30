import VideoWorkbench from './VideoWorkbench'
import ExperimentBench from './ExperimentBench'
import CausalPanel,{type CausalPlan} from './CausalPanel'
import {VideoPreflightModel} from './Models'
import Characters from './Characters'
import Episodes,{type Episode} from './Episodes'
import {useEffect, useRef, useState} from 'react'
import {
  Activity, ArrowRight, BookOpen, Camera, Check, CheckCircle2, ChevronLeft, ChevronRight, Clapperboard,
  Download, FileCheck2, FlaskConical, Image as ImageIcon, Layers, LayoutGrid, LoaderCircle, LocateFixed, Maximize2, Pause,
  Pencil, Plus, RefreshCw, Save, ScanEye, Sparkles, Upload, Users, X
} from 'lucide-react'
import './studio.css'

type Options = {causal?:boolean;adaptive?:boolean;episode?:number;scenes:number; shots:number; seconds:number; style:string; brief:string; partial:boolean}
type ProjectInfo = {id:string; created:string; options:Options; status:string}
type Library = {completed:number; total:number; complete:boolean; models:Record<string,string>; projects:ProjectInfo[]}
type Unit = {id:string;content:string;importance:number;category:string;evidence:string;evidence_start:number|null;evidence_end:number|null;excerpt?:{start:number;end:number;quote:string}}
type Frame = {file:string; width:number; height:number; provider:string;prompt:string;reference:string|null}
type Fields = {camera:string;visual:string;motion:string;line:string;sound:string}
type Shot = Fields & {seconds?:number;number:number;targets:string[];frame:Frame|null;versions?:Frame[]}
type CheckItem = {id:string;retained:boolean;reason:string;fix:string;shots:number[]}
type Change = {numbers:number[];before:Score;after:Score;accepted:boolean;old:Shot[];new:Shot[]}
type Score = {kept:number;total:number}
type Scene = {number:number;title:string;setting:string;script:string;cast:string[];targets:string[];groups:string[][];shots:Shot[];checks:CheckItem[];history:Change[]}
type Project = ProjectInfo & {
  causal?:CausalPlan
  script_approved?:boolean;story:number;revision:number;title:string;step:string;version:number;error:string;message:string;logline:string;planner?:string
  cast:{name:string;role:string;look:string}[];scenes:Scene[];units:Record<string,Unit>;indexes:number[];total:number
  log:{step:string;label:string;model:string;time:string;elapsed:number;success?:boolean}[];notes?:string[]
  preflight:{ready:boolean;duration:number;items:{number:number;prompt:string;image:string|null;seconds:number;scene:string}[]}
}
type Props = {story:number;revision:number;title:string;visible:boolean;analysis:()=>void;locate:(s:number,e:number,t:string)=>void}
const defaults:Options={scenes:5,shots:12,seconds:6,style:'日系电影写实，琥珀暖光与低饱和青色，35mm 胶片',brief:'',partial:false}
const stages=['分场剧本','剧本分镜','保真审核','关键帧','视频生成','本集角色定妆','基线实验']
const portraitStage=5
const experimentStage=6
const icons=[Users,Clapperboard,ScanEye,ImageIcon,Camera,Users,FlaskConical]
const spoken=(line:string)=>line.replace(/^[^：\n]{1,6}：/,'').replace(/[^\p{L}\p{N}]/gu,'').length
const captions:Record<string,string>={plan:'分场规划',board:'生成分镜',review:'联合审核',repair:'局部补偿',frame:'生成关键帧'}
const fields:Record<keyof Fields,string>={camera:'景别与运镜',visual:'首帧画面',motion:'后续动作',line:'对白或旁白',sound:'现场声音'}
const pad=(n:number)=>String(n).padStart(2,'0')
const duration=(s:number)=>pad(Math.floor(s/60))+':'+pad(s%60)
const score=(s:Score)=>s.total?Math.round(s.kept/s.total*100)+'%':'—'

async function receive(response:Response) {
  const data=await response.json()
  if (!response.ok) throw new Error(typeof data.detail==='string'?data.detail:'请检查输入内容和镜头数量。')
  return data
}
function saveJson(name:string,data:unknown) {
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
  a.download=name+'.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),3000)
}

function EditForm({shot,onSave,close}:{shot:Shot;onSave:(fields:Fields,seconds?:number)=>void;close:()=>void}) {
  const [draft,setDraft]=useState<Fields>({camera:shot.camera,visual:shot.visual,motion:shot.motion,line:shot.line,sound:shot.sound})
  const [length,setLength]=useState(shot.seconds)
  return <form className="shot-form" onSubmit={e=>{e.preventDefault();onSave(draft,length)}}>
    {(Object.keys(fields) as (keyof Fields)[]).map(key=><label key={key}>{fields[key]}
      <textarea rows={key==='visual'?4:2} maxLength={key==='sound'?150:key==='line'?160:650}
        required={key!=='line'&&key!=='sound'} value={draft[key]} onChange={e=>setDraft({...draft,[key]:e.target.value})}/>
    </label>)}
    {length!==undefined&&<label>本镜时长（秒）<input type="number" min={1} max={120} required value={length} onChange={e=>setLength(Number(e.target.value))}/></label>}
    <p>保存后本场需重新审核。改动画面或景别时，原图将移入该镜的历史版本。</p>
    <div className="row"><button type="button" onClick={close}>取消</button><button className="primary"><Save/>保存镜头</button></div>
  </form>
}

export default function Studio(props:Props){
  const [section,setSection]=useState("episodes")
  const [selection,setSelection]=useState<{number:number;ep?:Episode}|null>(null)
  useEffect(()=>{
    const params=new URLSearchParams(location.search)
    const n=Number(params.get('episode'))
    if(Number(params.get('studio'))!==props.story||!Number.isInteger(n)||n<1)return
    const controller=new AbortController()
    fetch('/api/episodes/'+props.story+'/'+props.revision,{signal:controller.signal}).then(receive).then(plan=>{
      if(!controller.signal.aborted&&plan?.approved&&plan.episodes?.[n-1])
        setSelection({number:n,ep:plan.episodes[n-1]})
    }).catch(()=>{})
    return ()=>controller.abort()
  },[props.story,props.revision])
  if(selection)return <Workshop key={selection.number} {...props} episode={selection.number} ep={selection.ep} back={()=>setSelection(null)}/>
  return <article hidden={!props.visible} className="studio">
    <div className="bar"><b>{props.title}</b><small>制作台</small></div>
    <div className="stages"><button aria-pressed={section==="episodes"} onClick={()=>setSection("episodes")}><Layers/>全剧分集</button>
    <button aria-pressed={section==="characters"} onClick={()=>setSection("characters")}><Users/>角色库</button></div>
    <div className="studio-body">{section==="episodes"&&<Episodes story={props.story} revision={props.revision} locate={props.locate} select={(number,ep)=>setSelection({number,ep})}/>}
    {section==="characters"&&<Characters story={props.story} revision={props.revision} locate={props.locate}/>}
    {section==="episodes"&&<div className="scene-block"><h3>独立短片与旧方案</h3>
      <p>无需分集。新建方案时可选「跨场景因果规划」，在固定时长内安排前提、触发和结果。</p>
      <button onClick={()=>setSelection({number:0})}>打开独立短片制作台</button></div>}</div>
  </article>
}
function Workshop({story,revision,title,analysis,locate,visible,episode,ep,back}:Props & {episode:number;ep?:Episode;back:()=>void}) {
  const base='/api/studio/'+story+'/'+revision
  const [library,setLibrary]=useState<Library>()
  const [project,setProject]=useState<Project>()
  const [options,setOptions]=useState<Options>(ep?{...defaults,episode,adaptive:true,style:"国风仙侠漫剧",brief:""}:defaults)
  const [creating,setCreating]=useState(false)
  const [pendingBudget,setPendingBudget]=useState(false)
  const [tab,selectTab]=useState(0)
  const [sceneNo,selectScene]=useState(1)
  const [shotNo,selectShot]=useState(1)
  const [edit,setEdit]=useState(false)
  const [gallery,setGallery]=useState(true)
  const strip=useRef<HTMLDivElement>(null)
  const [waiting,setWaiting]=useState(false)
  const [error,setError]=useState('')
  const content=useRef<HTMLDivElement>(null)
  const preview=useRef<HTMLDialogElement>(null)
  const upload=useRef<HTMLInputElement>(null)
  const projectUrl=base+'/'+project?.id
  const active=project?.status==='running'||project?.status==='stopping'
  const locked=waiting||active
  const planLocked=locked||pendingBudget
  const scenes=project?.scenes??[]
  const shots=scenes.flatMap(s=>s.shots).map(s=>s.frame&&!project?.preflight.items[s.number-1]?.image?{...s,frame:null}:s)
  const images=shots.filter(s=>s.frame)
  const [videoModel,setVideoModel]=useState<string>()
  const model=videoModel??library?.models.video??''
  const modelLimit=model.startsWith('doubao-seedance-2-5')?30:model.startsWith('doubao-seedance-2-0')?15:null
  const checks=scenes.flatMap(s=>s.checks)
  const missed=checks.filter(c=>!c.retained)
  const seconds=(s:Shot)=>s.seconds??project?.options.seconds??6
  const start=(s:Shot)=>shots.filter(x=>x.number<s.number).reduce((n,x)=>n+seconds(x),0)
  const totalSeconds=shots.reduce((n,x)=>n+seconds(x),0)
  const lengthy=shots.filter(x=>spoken(x.line)>4*seconds(x))
  const unverified=scenes.flatMap(s=>s.targets).filter(id=>project!.units[id].evidence_start===null)
  const reviewed=!!scenes.length&&scenes.every(s=>s.checks.length)
  const drawn=!!scenes.length&&scenes.every(s=>s.shots.length>0)
  const selected=shots.find(s=>s.number===shotNo)??shots[0]
  const grouped=scenes.flatMap(owner=>{
    const groups:{title:string;length:number;shots:Shot[]}[]=[]
    for(const shot of shots.filter(s=>owner.shots.some(item=>item.number===s.number))){
      let group=groups[groups.length-1]
      if(!group||modelLimit===null||group.shots.length>=3||group.length+seconds(shot)>modelLimit){
        group={title:owner.title,length:0,shots:[]}
        groups.push(group)
      }
      group.shots.push(shot)
      group.length+=seconds(shot)
    }
    return groups
  })
  const groupIndex=Math.max(0,grouped.findIndex(g=>g.shots.some(s=>s.number===selected?.number)))
  const group=grouped[groupIndex]
  const current=scenes.find(s=>s.number===sceneNo)??scenes[0]
  const scene=scenes.find(s=>s.shots.some(x=>x.number===selected?.number))??current
  const complete=[!!scenes.length,drawn,reviewed,project?.preflight.ready,false]
  const totals=checks.reduce((v,c)=>{
    const n=project!.units[c.id].importance
    return {kept:v.kept+(c.retained?n:0),total:v.total+n}
  },{kept:0,total:0})
  const photo=(f:Frame)=>projectUrl+'/images/'+f.file
  useEffect(()=>{
    strip.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({inline:'nearest',block:'nearest'})
  },[tab,shotNo,gallery])
  function go(step:number) {
    if(pendingBudget)return
    if(edit&&!confirm('放弃本镜未保存的编辑？')) return
    setEdit(false);selectTab(step);content.current?.scrollTo(0,0)
  }
  async function open(id:string,signal?:AbortSignal) {
    const p:Project=await receive(await fetch(base+'/'+id,{signal}))
    if(signal?.aborted)return
    setProject(p);setCreating(false);setError('');selectScene(1);selectShot(1);setEdit(false);setGallery(true)
    selectTab(p.step==='video'?4:p.preflight.ready||p.step==='frame'?3:p.step==='repair'||p.step==='review'?2:p.step==='board'?1:0)
  }
  useEffect(()=>{
    const controller=new AbortController()
    fetch(base,{signal:controller.signal}).then(receive).then(async (data:Library)=>{
      data.projects=data.projects.filter(p=>(p.options.episode??0)===episode)
      setLibrary(data)
      if(data.projects.length) await open(data.projects[0].id,controller.signal)
      else setCreating(true)
    }).catch(()=>{if(!controller.signal.aborted)setError('无法加载制作方案，请刷新重试。')})
    return ()=>controller.abort()
  },[base])

  useEffect(()=>{
    if(!visible||!creating||library?.complete)return
    const controller=new AbortController()
    fetch(base,{signal:controller.signal}).then(receive).then((data:Library)=>{
      if(!controller.signal.aborted)setLibrary({...data,projects:data.projects.filter(p=>(p.options.episode??0)===episode)})
    }).catch(()=>{if(!controller.signal.aborted)setError('无法刷新分析进度，请重试。')})
    return ()=>controller.abort()
  },[visible,creating,library?.complete,base,episode])

  useEffect(()=>{
    if(!active||waiting||!project||!visible) return
    const controller=new AbortController()
    let timer:number
    async function poll(){
      try{
        const r=await fetch(projectUrl+'?version='+project!.version,{signal:controller.signal})
        if(r.status===204){timer=window.setTimeout(poll,2200);return}
        const next=await receive(r)
        if(!controller.signal.aborted){setProject(next);setError('')}
      }catch{
        if(!controller.signal.aborted){setError('暂时无法获取进度，将自动重连。');timer=window.setTimeout(poll,5000)}
      }
    }
    timer=window.setTimeout(poll,1800)
    return ()=>{clearTimeout(timer);controller.abort()}
  },[active,project,projectUrl,waiting,visible])

  async function send(action:string,number=0,extra:object={},file?:File){
    if(waiting)return
    const create=action==='create'
    const billing=(create?options.causal:action==='plan'&&project?.options.causal)?'将素材发送给文本模型，依次生成候选动作和分析跨场因果，完整规划需要两次文本调用':
      create?'将分析摘要和语义记录发送到文本模型进行分场规划':
      action==='frame'?'将分镜提示和同场参考图发送给图像模型，预计生成 '+(number?1:shots.length-images.length)+' 张图片':
      captions[action]?'将相关分镜和语义记录发送给文本模型，执行「'+captions[action]+'」':''
    if(billing&&!confirm(billing+'。会产生模型用量，是否继续？'))return
    setWaiting(true);setError('')
    try{
      const url=create?base:file?projectUrl+'/frame/'+number+'?version='+project!.version:projectUrl
      const r=await fetch(url,file?{method:'PUT',body:file}:{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(create?options:{action,number,version:project?.version,...extra})})
      const next:Project=await receive(r)
      setProject(next);setEdit(false)
      if(action==='allocate'){
        setPendingBudget(false);selectScene(1)
        setLibrary(prev=>prev&&({...prev,projects:prev.projects.map(p=>p.id===next.id?next:p)}))
      }
      if(create){
        setLibrary({...library!,projects:[next,...library!.projects]});setCreating(false);selectTab(0);selectScene(1);selectShot(1)
      }
      if(action==='board')selectTab(1)
      if(action==='review'||action==='repair')selectTab(2)
      if(action==='frame')selectTab(3)
    }catch(err){setError(err instanceof Error?err.message:'操作失败，请刷新重试。')}
    finally{setWaiting(false)}
  }
  function fact(id:string){
    const u=project!.units[id]
    const ref=u.evidence_start!==null&&u.evidence_end!==null?{start:u.evidence_start,end:u.evidence_end,quote:u.evidence}:u.excerpt
    return <div className="fact" key={id}>
      <small><strong>权重 {u.importance}</strong>{u.category} · {id}
        {ref&&<button className="right" onClick={()=>locate(ref.start,ref.end,ref.quote)}><LocateFixed/>{u.excerpt?'核对片段':'定位原文'}</button>}
      </small>
      <p>{u.content}</p>
      <blockquote>{ref?.quote??'原文位置待核对'}</blockquote>
    </div>
  }
  function choose(n:number,step:number){
    if(edit&&!confirm('放弃本镜未保存的编辑？'))return
    setEdit(false);selectShot(n);selectTab(step)
    if(step===3)setGallery(false)
    if(tab!==step||gallery)content.current?.scrollTo(0,0)
    const owner=scenes.find(s=>s.shots.some(x=>x.number===n))
    if(owner)selectScene(owner.number)
  }
  const shotStrip=<div ref={strip} className="shot-strip" aria-label="镜头序列">{(tab===3&&group?group.shots:shots).map(s=>
    <button key={s.number} aria-pressed={selected===s} onClick={()=>choose(s.number,tab)} aria-label={'镜头 '+s.number}>
      {s.frame?<img loading="lazy" src={photo(s.frame)} alt=""/>:<ImageIcon/>}<span>{pad(s.number)}</span>
    </button>)}</div>
  function showGroup(index:number){
    const next=grouped[index]
    if(!next)return
    selectShot(next.shots[0].number)
    setGallery(true)
  }
  function groupNavigation(){
    if(!group)return null
    return <section className="group-navigator">
      <div className="row"><div><small>建议分组 · 第 {groupIndex+1} / {grouped.length} 组</small>
        <h3>{group.title}</h3></div>
        <div className="right row">
          <button disabled={groupIndex===0} onClick={()=>showGroup(groupIndex-1)}><ChevronLeft/>上一组</button>
          <select aria-label="跳到镜头组" value={groupIndex} onChange={e=>showGroup(Number(e.target.value))}>
            {grouped.map((g,index)=><option key={g.shots[0].number} value={index}>第 {index+1} 组 · 镜头 {g.shots[0].number}–{g.shots[g.shots.length-1].number}</option>)}
          </select>
          <button disabled={groupIndex===grouped.length-1} onClick={()=>showGroup(groupIndex+1)}>下一组<ChevronRight/></button>
        </div>
      </div>
      <small>共 {group.shots.length} 镜 · {group.length} 秒 · 全集 {duration(start(group.shots[0]))}–{duration(start(group.shots[0])+group.length)}</small>
      {modelLimit!==null&&group.length>modelLimit&&<p className="negative">本镜超过当前模型的 {modelLimit} 秒上限，生成视频前需拆镜。</p>}
    </section>
  }
  function nextStep(){
    if(!project||active||tab===experimentStage)return null
    if(tab===4&&project.step==='video')return null
    if(!scenes.length)return <button disabled={locked} onClick={()=>send('plan')}>重试规划</button>
    if((project.options.adaptive||project.options.causal)&&!project.script_approved)return <button className="primary" disabled={planLocked} onClick={()=>send("approve_script")}>确认分场剧本</button>
    if(pendingBudget)return <small>请应用或撤销分配</small>
    if(!drawn)return <button className="primary" disabled={locked} onClick={()=>send('board')}><Clapperboard/>{shots.length?'继续分镜':'生成分镜'}</button>
    if(!reviewed)return <button className="primary" disabled={locked||edit} onClick={()=>send('review')}><ScanEye/>审核分镜</button>
    if(tab===2&&missed.length)return <button className="primary" disabled={locked} onClick={()=>send('repair')}><Sparkles/>补偿遗漏</button>
    if(episode>0&&tab===2)return <button className="primary" onClick={()=>go(portraitStage)}><Users/>本集角色定妆</button>
    if(tab===portraitStage)return <button className="primary" onClick={()=>go(3)}>查看关键帧<ArrowRight/></button>
    if(tab<3)return <button className="primary" disabled={edit} onClick={()=>go(tab+1)}>查看{stages[tab+1]}<ArrowRight/></button>
    if(tab===3&&!project.preflight.ready)return null
    if(tab===3)return <button className="primary" onClick={()=>go(4)}>进入视频制作<ArrowRight/></button>
    return <button className="primary" onClick={()=>saveJson(title+'-视频输入',project.preflight)}><Download/>导出清单</button>
  }
  return <article hidden={!visible} className="studio">
    <div className="bar">
      <button disabled={pendingBudget} onClick={back}>全剧分集</button><b title={title}>{ep?"第 "+episode+" 集 · "+ep.title:title}</b><small>版本 {revision}</small>
      {library&&library.projects.length>0&&<select aria-label="选择制作方案" value={project?.id??''} disabled={waiting||edit||pendingBudget}
        onChange={e=>open(e.target.value).catch(()=>setError('方案读取失败'))}>
        {library.projects.map((p,i)=><option value={p.id} key={p.id}>方案 {library.projects.length-i} · {p.options.causal?'因果链 · ':''}{p.options.shots} 镜</option>)}</select>}
      <button className="icon" title="刷新" aria-label="刷新制作方案" disabled={planLocked||edit} onClick={()=>project?open(project.id).catch(()=>setError('读取失败')):location.reload()}><RefreshCw/></button>
      <div className="right row">
        {project&&!creating&&<>
          <button title="新建方案" aria-label="新建方案" className="icon" disabled={planLocked||edit} onClick={()=>setCreating(true)}><Plus/></button>
          <button aria-label="导出制作方案" title="导出制作方案 JSON" className="icon" disabled={pendingBudget} onClick={()=>saveJson(title+'-制作方案',project)}><Download/></button>
          {nextStep()}
        </>}
      </div>
    </div>
    {error&&<div className="notice warning" role="alert">{error}</div>}
    {project&&!creating&&<>
      <div className="stages">{(episode>0?[0,1,2,portraitStage,3,4,experimentStage]:[0,1,2,3,4,experimentStage]).map((i,order)=>{
        const name=stages[i]
        const Icon=icons[i]
        return <button key={name} disabled={pendingBudget} aria-label={i===4?'视频生成':name} aria-current={tab===i} onClick={()=>go(i)}>
          <Icon/><span>{name}</span>{complete[i]?<CheckCircle2 className="done"/>:i<experimentStage&&<small>{i===4?'检查':pad(order+1)}</small>}
        </button>})}</div>
      {(active||project.error||project.status==='paused')&&<div className={'notice '+(project.error?'warning':'')} role="status">
        {active&&<LoaderCircle className="spin"/>}{captions[project.step]} · {project.error||project.message}
        {active&&<button className="right" disabled={waiting||project.status==='stopping'} onClick={()=>send('pause')}><Pause/>{project.status==='stopping'?'等待当前请求结束':'暂停'}</button>}
      </div>}
    </>}
    <div className="studio-body" ref={content}>

    {creating&&library?<div className="new-plan">
      <h2>{ep?"第 "+episode+" 集 · "+ep.title:"新建制作方案"}</h2>
      {ep&&<p><b>本集剧情范围</b>参考时长约 {ep.minutes} 分钟。{ep.opening}　本集收尾：{ep.ending}</p>}
      <label className="row causal-toggle"><input type="checkbox" checked={!!options.causal}
        onChange={e=>setOptions({...options,causal:e.target.checked,shots:e.target.checked&&ep?
          Math.min(240,Math.max(2,Math.round(ep.minutes*60/options.seconds))):e.target.checked?
          Math.max(2,options.shots):Math.min(60,Math.max(options.shots,options.scenes))})}/>
        跨场景因果规划 · 固定时长</label>
      <p>{options.causal?'编剧拆分候选动作，因果分析员关联前提、触发和结果。按预算优先排全重要关系，之后可锁定因果链并在本地重新分配。每镜固定 4–12 秒。':
        options.adaptive?"根据本集完整原文生成含动作与对白的分场剧本。阅读确认后，再设计镜头与各镜时长。":"各制作方案独立保存。"}</p>
      {!library.completed?<button className="primary" onClick={analysis}>前往小说分析</button>:<>
      {!library.complete&&<label className="row"><input type="checkbox" checked={options.partial} onChange={e=>setOptions({...options,partial:e.target.checked})}/>只改编已完成的部分</label>}
      {(options.causal||!options.adaptive)&&<div className="form-grid">{(['scenes','shots','seconds'] as const).map((k,i)=>options.causal&&i===0?
        <label key={k}>总时长<b>{options.shots*options.seconds} 秒</b></label>:
        <label key={k}>{['场景数','总镜头数','每镜秒数'][i]}
        <input type="number" min={[1,options.causal?2:1,4][i]} max={[24,options.causal?240:60,12][i]} value={options[k]||''} onChange={e=>setOptions({...options,[k]:Number(e.target.value)})}/></label>)}</div>}
      <label>画面风格<input value={options.style} maxLength={240} onChange={e=>setOptions({...options,style:e.target.value})}/></label>
      <label>补充要求（选填）<textarea rows={4} maxLength={900} placeholder="可留空。希望重点表现的人物、情节或节奏" value={options.brief} onChange={e=>setOptions({...options,brief:e.target.value})}/></label>
      <div className="row"><small>{options.causal?'2–240 镜 · '+duration(options.shots*options.seconds):options.adaptive?"场景数、镜头数与时长由剧情推导":"预计时长 "+duration(options.shots*options.seconds)}</small>
        {project&&<button onClick={()=>setCreating(false)}>取消</button>}
        <button className="primary right" disabled={locked||(!library.complete&&!options.partial)||(!options.causal&&options.shots<options.scenes)||!options.style.trim()||
          ![options.scenes,options.shots,options.seconds].every((n,i)=>Number.isInteger(n)&&n>=[1,options.causal?2:1,4][i]&&n<=[24,options.causal?240:60,12][i])}
          onClick={()=>send('create')}><Sparkles/>{options.causal?'生成因果规划':options.adaptive?"生成分场剧本":"规划人物与场景"}</button></div>
      </>}
    </div>:project?<>
      {(tab===0||tab===2)&&project.causal?.allocation&&<CausalPanel
        key={project.id+'-'+project.causal.history.length} plan={project.causal} busy={locked}
        editable={tab===0&&!shots.length} showSource={fact} available={new Set(shots.map(s=>s.number))}
        shot={n=>choose(n,1)} checks={checks} dirty={setPendingBudget}
        allocate={(slots,seconds,locked_chains)=>send('allocate',0,{slots,seconds,locked_chains})}/>}
      {tab===0&&<>
        <div className="story-head"><div><small><BookOpen/>故事主线 · 取材 {project.indexes.length}/{project.total} 个片段</small>
          <h2>{project.logline||'正在整理人物与场景'}</h2></div>
          <div className="figures">{[['场景',scenes.length],['镜头',shots.length||'待设计'],['已编排时长',shots.length?duration(totalSeconds):'待设计']].map(([label,n])=><div key={label}><strong>{n}</strong><small>{label}</small></div>)}</div>
        </div>
        {!!current&&<>
          <div className="row block-title"><b><Layers/>场景时间线</b><small>{project.options.causal?'跨场因果优先':project.options.adaptive?'按剧情设计时长':'按权重分配镜头'}</small></div>
          <div className="scene-timeline">{scenes.map(s=><button key={s.number} aria-pressed={s===current} style={{flexGrow:s.groups.length}}
            onClick={()=>selectScene(s.number)}>
            {s.shots.find(x=>x.frame)?.frame&&<img src={photo(s.shots.find(x=>x.frame)!.frame!)} alt=""/>}
            <small>{pad(s.number)}　{duration(project.options.causal?scenes.slice(0,s.number-1).reduce((n,x)=>n+x.groups.length*project.options.seconds,0):scenes.slice(0,s.number-1).flatMap(x=>x.shots).reduce((n,x)=>n+seconds(x),0))}</small>
            <b>{s.title}</b><small>{s.shots.length?s.shots.length+" 镜 · "+s.shots.reduce((n,x)=>n+seconds(x),0)+" 秒":project.options.causal?'计划 '+s.groups.length+' 镜 · '+s.groups.length*project.options.seconds+' 秒':"待设计分镜"}</small>
          </button>)}</div>
          <div className="scene-block"><div className="row"><h3>{current.title}</h3>
            {current.shots.length>0&&<button className="right" onClick={()=>choose(current.shots[0].number,1)}>查看本场分镜<ArrowRight/></button>}</div>
            <small>{current.setting}</small><p>{current.script}</p>
            <div className="row chips">{current.cast.map(name=><span key={name}>{name}</span>)}</div>
            <details><summary>本场语义依据 · {current.targets.length} 条</summary>{current.targets.map(fact)}</details>
          </div>
          <h3>人物设定 · {project.cast.length}</h3>
          <div className="cast-grid">{project.cast.map(c=><div key={c.name}><b>{c.name}</b><p>{c.role}</p><small>{c.look}</small></div>)}</div>
          <p>{project.planner??'文本模型规划'} · {project.options.style}</p>
          {project.notes?.map((note,i)=><p key={i}>{note}</p>)}
        </>}
      </>}
      {tab===1&&selected&&<>
        {shotStrip}
        <div className="row block-title"><b>镜头 {pad(selected.number)} · {scene.title}</b>
          <small>全集 {duration(start(selected))}–{duration(start(selected)+seconds(selected))} · 本镜 {seconds(selected)} 秒</small>
          {!edit&&<button className="right" disabled={locked} onClick={()=>setEdit(true)}><Pencil/>编辑分镜</button>}</div>
        {edit?<EditForm shot={selected} onSave={(shot,seconds)=>send('edit',selected.number,{shot,seconds})} close={()=>setEdit(false)}/>:<>
          {lengthy.includes(selected)&&<p className="negative">本镜对白约 {spoken(selected.line)} 字，按每秒 4 字估算超出 {seconds(selected)} 秒，请核对节奏。</p>}
          <div className="split"><div className="shot-info">
            {selected.frame&&<button className="image-button" onClick={()=>choose(selected.number,3)}><img alt="本镜关键帧" src={photo(selected.frame)}/></button>}
            <h3>{scene.setting}</h3><p>{scene.script}</p>
            <details><summary>分配至本镜的语义 · {selected.targets.length}</summary>{selected.targets.map(fact)}</details>
          </div><div>{(Object.keys(fields) as (keyof Fields)[]).map(k=><div key={k} className="description"><small>{fields[k]}</small><p>{selected[k]||'留白'}</p></div>)}</div></div>
        </>}
      </>}
      {tab===2&&!!checks.length&&<>
        <div className="audit-top">
          <div className="ring" style={{background:'conic-gradient(var(--accent) '+score(totals)+',var(--line) 0)'}}><b>{score(totals)}</b></div>
          <div><h3>加权语义保真度 · {totals.kept} / {totals.total}</h3>
            <p>已审核 {checks.length} 条目标，保留 {checks.length-missed.length} 条，遗漏 {missed.length} 条。</p>
            <small>模型按同场多镜联合判断。每条目标只计一次，分数仅反映已审核的文字分镜。</small>
          </div>
        </div>
        <div className="audit-scenes">{scenes.map(s=>{
          const n=s.checks.filter(c=>!c.retained).length
          return <button key={s.number} aria-pressed={s===current} onClick={()=>selectScene(s.number)}>
            <b>{pad(s.number)}　{s.title}</b>
            <div>{s.checks.map(c=><i className={c.retained?'hit':'miss'} key={c.id} style={{flex:project.units[c.id].importance}}/>)}</div>
            <small>{!s.checks.length?'待审核':n?n+' 条遗漏':'全部保留'}</small>
          </button>})}</div>
        <div className="row block-title"><b>{current.title}</b>
        <button className="right" disabled={locked} onClick={()=>send('review',current.number)}><RefreshCw/>复核本场</button>
        {current.checks.some(c=>!c.retained)&&<button disabled={locked} onClick={()=>send('repair',current.number)}>补偿本场</button>}</div>
        {current.history.map((h,i)=><details key={i} className="repair-log"><summary>第 {i+1} 次补偿　{score(h.before)} → {score(h.after)} · {h.accepted?'已采用':'保留原稿'}</summary>
          {h.numbers.map(n=><div key={n}><b>镜头 {n}</b><div className="split">{[h.old,h.new].map((v,j)=>{
            const s=v.find(x=>x.number===n)!
            return <div key={j}><small>{j?'修改后':'修改前'}</small><p>{s.visual} {s.motion}</p><p>{s.line}</p></div>
          })}</div></div>)}</details>)}
        {current.checks.map(c=><div key={c.id} className="audit-check">
          <div className="row"><strong className={c.retained?'positive':'negative'}>{c.retained?'已保留':'待补偿'}</strong>
            {c.shots.map(n=><button key={n} onClick={()=>choose(n,1)}>镜头 {pad(n)}<ArrowRight/></button>)}</div>
          <p>{c.reason}</p>{!c.retained&&<p>修改建议　{c.fix}</p>}<details><summary>{project.units[c.id].content}</summary>{fact(c.id)}</details>
        </div>)}
      </>}
      {episode>0&&tab===portraitStage&&<Characters story={story} revision={revision} episode={episode} locate={locate}/>}
      {tab===3&&selected&&<>
        {groupNavigation()}
        <div className="row image-title"><b>{gallery?'组内关键帧':'单镜预览'}</b>
          <div className="right row">{!gallery&&<button onClick={()=>setGallery(true)}><LayoutGrid/>返回本组</button>}</div>
        </div>
        {gallery&&group?<><p>先看组首帧。其余镜头按需要补图，点击卡片可查看或生成单镜。</p>
        <div className="frame-grid">{group.shots.map((s,index)=><button key={s.number} onClick={()=>choose(s.number,3)} aria-label={'查看第 '+s.number+' 镜'}>
          {s.frame?<img loading="lazy" decoding="async" src={photo(s.frame)} alt=""/>:<div><ImageIcon/>待出图</div>}
          <span>{pad(s.number)}{index===0?' · 组首帧':''}</span>
          <b>{s.camera}</b><time title="本镜时长">{seconds(s)} 秒</time>
        </button>)}</div>
        {reviewed&&images.length<shots.length&&<details><summary>批量操作</summary>
          <button disabled={locked} onClick={()=>send('frame')}>生成全片缺少的关键帧</button>
        </details>}</>:<>
        <div className="frame-split">
          <button className="screen" disabled={!selected.frame} onClick={()=>preview.current?.showModal()}>
            {selected.frame?<><img src={photo(selected.frame)} alt={'镜头 '+selected.number+' 关键帧'}/><Maximize2/></>:<><ImageIcon/>等待生成或导入图片</>}
            <span>镜头 {pad(selected.number)} · {seconds(selected)} 秒 · 全集 {duration(start(selected))}–{duration(start(selected)+seconds(selected))}</span>
          </button>
          <div className="frame-copy"><small>{scene.title} · 本镜 {seconds(selected)} 秒</small><h3>{selected.camera}</h3>
            <p>{selected.visual}</p><small>{selected.frame?selected.frame.width+' × '+selected.frame.height+' · '+selected.frame.provider:'未生成'}</small>
            <div className="row"><button disabled={locked||!reviewed} onClick={()=>send('frame',selected.number)}><RefreshCw/>{selected.frame?'重绘':'生成本镜'}</button>
            <button disabled={locked} onClick={()=>upload.current?.click()}><Upload/>导入</button>
            {selected.frame&&<a download href={photo(selected.frame)} aria-label="下载关键帧"><Download/></a>}</div>
          </div>
        </div>
        {shotStrip}
        <input type="file" hidden ref={upload} accept="image/png,image/jpeg,image/webp" onChange={e=>{const f=e.target.files?.[0];if(f)send('upload',selected.number,{},f);e.target.value=''}}/>
        {selected.frame&&<details><summary>查看生成提示词</summary><p>{selected.frame.prompt}</p></details>}
        {!!selected.versions?.length&&<div className="row">历史版本{selected.versions.map(v=><button disabled={locked} key={v.file} onClick={()=>send('restore',selected.number,{restore:v.file})}><img height="42" src={photo(v)} alt=""/>恢复</button>)}</div>}
        <dialog ref={preview} className="preview" onClick={()=>preview.current?.close()}>
          <button className="icon" aria-label="关闭大图"><X/></button>
          {selected.frame&&<img src={photo(selected.frame)} alt="放大的关键帧"/>}
        </dialog>
        </>}
      </>}
      {tab===4&&<>
        <div className="story-head"><div><small><FileCheck2/>视频制作</small>
          <h2>按组生成与连续播放</h2>
        </div><div className="figures"><div><strong>{images.length}/{project.options.shots}</strong><small>关键帧</small></div>
          <div><strong>{duration(project.preflight.duration)}</strong><small>预计时长</small></div></div></div>
        <VideoWorkbench key={project.id} base={'/api/video/'+story+'/'+revision+'/'+project.id}
          groups={grouped.map(g=>({title:g.title,seconds:g.length,shots:g.shots.map(s=>({
            number:s.number,seconds:seconds(s),camera:s.camera,visual:s.visual,motion:s.motion,line:s.line,sound:s.sound,
            image:s.frame?photo(s.frame):null
          }))}))}
          model={model} limit={modelLimit} version={project.version} reviewed={reviewed}/>
        {project.preflight.ready&&!locked&&<a className="zip" href={projectUrl+'/package?version='+project.version} download><Download/>下载分镜包 · 原图、离线预览与清单</a>}
        <VideoPreflightModel onModel={setVideoModel}/>
        <div className="preflight-list">
          <button onClick={()=>go(2)}><b>{reviewed?checks.length-missed.length+' / '+checks.length:'待完成'}</b><small>文字目标保留</small></button>
          <button onClick={()=>go(0)}><b>{unverified.length} 条</b><small>原文依据待核对</small></button>
          <button onClick={()=>lengthy.length?choose(lengthy[0].number,1):go(1)}><b>{lengthy.length} 镜</b><small>对白可能超时</small></button>
        </div>
        {!!unverified.length&&<details><summary>核对非逐字匹配的原文依据</summary>{unverified.map(fact)}</details>}
        {!!lengthy.length&&<p>按每秒 4 字估算，请检查第 {lengthy.map(s=>s.number).join('、')} 镜。</p>}
      </>}
      {tab===experimentStage&&<ExperimentBench key={project.id} base={'/api/video/'+story+'/'+revision+'/'+project.id}/>}
      {((tab===1&&!selected)||(tab===2&&!checks.length)||(tab===3&&!selected))&&<div className="blank-step"><Layers/><h3>{stages[tab]}</h3><p>请先完成{!scenes.length?'人物与场景规划':!drawn?'剧本分镜':'分镜审核'}，结果将自动保存在当前方案中。</p></div>}
      {tab<experimentStage&&!!project.log.length&&<details className="task-log"><summary><Activity/>处理记录 · {project.log.length} 次</summary>
        {[...project.log].reverse().map((l,i)=><small key={i}>{l.time.replace('T',' ')}　{captions[l.step]} · {l.label}　{l.elapsed} 秒　{l.model} {l.success===false?'· 未完成':''}</small>)}</details>}
    </>:!error&&<div className="blank-step"><LoaderCircle className="spin"/>正在读取制作方案</div>}
    </div>
  </article>
}
