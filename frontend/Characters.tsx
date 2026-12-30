import {useEffect,useState} from 'react'
type Portrait={file:string;form?:string;alternate?:boolean;view?:string;reference?:string}
type FormDetails={appearance:string;evidence:string;offset:number|null;design:string}
type Person={form_details?:Record<string,FormDetails>;id:string;name:string;aliases:string[];role:string;relationships:string;appearance:string;evidence:string;offset:number|null;design:string;episodes:number[];forms:string[];approved:boolean;frame:Portrait|null;versions?:Portrait[]}
type Library={version:number;characters:Person[];busy?:boolean}
export default function Characters({story,revision,episode=0,locate}:{story:number;revision:number;episode?:number;locate:(a:number,b:number,q:string)=>void}){
  const base='/api/characters/'+story+'/'+revision
  const [library,setLibrary]=useState<Library|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [filter,setFilter]=useState(episode)
  const [forms,setForms]=useState<Record<string,number>>({})
  const [editing,setEditing]=useState('')
  const [design,setDesign]=useState('')
  async function request(path='',method='GET',body?:object){
    setBusy(true);setError('')
    try{
      const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
      const d=await r.json()
      if(!r.ok)throw Error(d.detail||'操作失败')
      setLibrary(d);setEditing('')
    }catch(e){setError(e instanceof Error?e.message:'连接失败')}
    finally{setBusy(false)}
  }
  useEffect(()=>{request()},[base])
  useEffect(()=>{
    if(busy||!library?.busy)return
    const timer=window.setTimeout(()=>request(),4000)
    return ()=>window.clearTimeout(timer)
  },[base,busy,library])
  const locked=busy||library?.busy
  const people=library?.characters.filter(c=>!filter||c.episodes.includes(filter))??[]
  return <section className="analysis-card character-library">
    <div className="row"><h2>{episode?"第 "+episode+" 集角色定妆":"全书角色库"}</h2><button disabled={busy} onClick={()=>request()}>刷新</button></div>
    {episode>0&&<p>已筛选本集出场角色。设定与定妆图保存在全书角色库，可在后续各集复用。</p>}
    {error&&<p role="alert">{error}</p>}
    {!library?<><p>豆包根据完整原文整理姓名、关系、外貌依据与出场集数。</p>
      <button className="primary" disabled={busy} onClick={()=>request('','POST')}>{busy?'正在整理…':'整理全书角色'}</button></>:
    <><div className="row"><b>{people.length} / {library.characters.length} 个角色</b>
      <select aria-label="按集筛选角色" value={filter} onChange={e=>setFilter(Number(e.target.value))}>
        <option value={0}>全书角色</option>{[...new Set(library.characters.flatMap(c=>c.episodes))].sort((a,b)=>a-b).map(n=><option key={n} value={n}>第 {n} 集</option>)}
      </select>{locked&&<span role="status">角色图正在生成，请稍候…</span>}</div>
      <div className="cast-grid">{people.map(c=>{
        const formIndex=forms[c.id]??Math.max(0,c.forms.indexOf(c.frame?.form??''))
        const formName=c.forms[formIndex]
        const alternate=!!formName && (c.frame?.form ? formName!==c.frame.form : formIndex!==0)
        const selectedPortrait=alternate
          ? c.versions?.filter(f=>f.alternate&&f.form===formName).slice(-1)[0]
          : c.frame
        const turnaround=c.versions?.filter(f=>f.view==='三视图'&&f.reference===selectedPortrait?.file).slice(-1)[0]
        const details=(formName&&c.form_details?.[formName])||(alternate?null:c)
        const canTurnaround=!!selectedPortrait&&(alternate||c.approved)
        const generateName=selectedPortrait?'重新生成':'生成'
        return <div key={c.id}>
        <h3>{c.name} {c.approved?'· 已定妆':c.frame?'· 待确认':''}</h3><small>{c.aliases.join(' / ')}　{c.episodes.length?'出场于第 '+c.episodes.join('、')+' 集':'仅提及'}</small>
        <p>{c.role}</p><p>{c.relationships}</p>
        {c.forms.length>1&&<div className="row"><label>
          形态<select aria-label={c.name+"定妆形态"} value={formIndex} onChange={e=>setForms({...forms,[c.id]:Number(e.target.value)})}>
            {c.forms.map((f,i)=><option key={f} value={i}>{f}</option>)}
          </select></label></div>}
        {selectedPortrait&&<a href={base+'/images/'+selectedPortrait.file} target="_blank" rel="noreferrer">
          <img style={{width:'100%',borderRadius:8}} src={base+'/images/'+selectedPortrait.file} alt={c.name+'定妆图'}/>
        </a>}
        <div className="row"><button className="primary" disabled={locked||!!editing}
          onClick={()=>request('/'+c.id+'/portrait?version='+library.version+'&form='+formIndex+(alternate?'&alternate=true':''),'POST')}>
          {generateName+(formName?' '+formName+'定妆图':'定妆图')}</button>
          {!alternate&&c.frame&&!c.approved&&<button disabled={locked} onClick={()=>request('/'+c.id+'/approve?version='+library.version,'POST')}>确认形象</button>}
        </div>
        {!!episode&&<details open={!!turnaround}><summary>全身三视图</summary>
          <p>用当前形态的正面图生成正面、侧面、背面全身设定。</p>
          {turnaround&&<a href={base+'/images/'+turnaround.file} target="_blank" rel="noreferrer">
            <img style={{width:'100%',borderRadius:8}} src={base+'/images/'+turnaround.file} alt={c.name+'全身三视图'}/>
          </a>}
          {canTurnaround?<button disabled={locked} onClick={()=>request('/'+c.id+'/portrait?version='+library.version+'&turnaround=true&form='+formIndex+(alternate?'&alternate=true':''),'POST')}>{turnaround?'重新生成三视图':'生成三视图'}</button>:<small>{alternate?"先生成当前形态的正面图。":"确认正脸形象后可生成。"}</small>}
        </details>}
        <details><summary>原文外貌与依据</summary>
          {details?<><p>{details.appearance}</p><blockquote>{details.evidence}</blockquote>
            {details.offset!==null?<button onClick={()=>locate(details.offset!,details.offset!+Array.from(details.evidence).length,details.evidence)}>定位原文</button>:<small>引用待核对</small>}</>:<p>此形态暂无单独记录的外貌依据。</p>}
        </details>
        {alternate&&details?.design&&<details><summary>美术补充建议</summary><p>{details.design}</p></details>}
        {!alternate&&<details open={editing===c.id}><summary>美术补充建议</summary>
          {editing===c.id?<><textarea rows={6} value={design} maxLength={2000} onChange={e=>setDesign(e.target.value)}/>
            <button disabled={locked||!design.trim()} onClick={()=>request('/'+c.id,'PUT',{version:library.version,design})}>保存设定</button>
            <button onClick={()=>setEditing('')}>取消</button></>:<><p>{c.design}</p><button disabled={locked} onClick={()=>{setEditing(c.id);setDesign(c.design)}}>修改设定</button></>}
        </details>}
      </div>})}</div>
      <p>定妆会调用已配置的图像模型。出场集数与美术补充为模型建议，可先核对原文再生成。</p>
    </>}
  </section>
}
