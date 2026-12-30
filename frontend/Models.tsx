import {useEffect,useRef,useState} from 'react'
import {Settings2} from 'lucide-react'

type Info={base:string,model:string,saved:boolean}
const empty:Info={base:'',model:'',saved:false}
const videoModels=[
  {id:'doubao-seedance-2-0-mini-260615',label:'Seedance 2.0 Mini',range:'4–15 秒'},
  {id:'doubao-seedance-2-5-flash-261115',label:'Seedance 2.5 Flash',range:'4–30 秒'},
]
function isArk(base:string){
  try{return new URL(base).hostname.endsWith('.volces.com')}catch{return false}
}
function VideoChoices({model,choose}:{model:string;choose:(id:string)=>void}){
  return <select aria-label="视频模型" value={model} onChange={e=>choose(e.target.value)}>
    {!videoModels.some(item=>item.id===model)&&<option value={model}>{model||'请选择型号'}</option>}
    {videoModels.map(item=><option key={item.id} value={item.id}>{item.label} · {item.range}</option>)}
  </select>
}
export function VideoPreflightModel({onModel}:{onModel?:(model:string)=>void}){
  const [info,setInfo]=useState<Info>()
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    fetch('/api/models',{signal:controller.signal}).then(r=>{
      if(!r.ok)throw Error('无法读取视频模型配置。')
      return r.json()
    }).then(data=>{if(!controller.signal.aborted){setInfo(data.video??empty);onModel?.(data.video?.model??"")}})
      .catch(()=>{if(!controller.signal.aborted)setMessage('无法读取视频模型配置。')})
    return ()=>controller.abort()
  },[onModel])
  async function choose(model:string){
    if(!info||busy)return
    setBusy(true);setMessage('')
    try{
      const r=await fetch('/api/models/video',{method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({base:info.base,model})})
      const data=await r.json()
      if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'保存失败，请到模型配置检查。')
      setInfo(data);onModel?.(data.model);setMessage('当前视频模型已保存。')
    }catch(e){setMessage(e instanceof Error?e.message:'保存失败。')}
    finally{setBusy(false)}
  }
  return <div className="video-model-choice">
    {info&&isArk(info.base)?<fieldset disabled={busy}><label>当前视频模型<VideoChoices model={info.model} choose={choose}/></label></fieldset>
      :<p>视频模型　{info?.model||(info?'未配置':'正在读取…')}</p>}
    <small role="status">{message||'仅保存型号。生成权限与余额尚未验证。'}</small>
  </div>
}

export default function Models(){
 const modal=useRef<HTMLDialogElement>(null)
 const [all,store]=useState<Record<string,Info>>({})
 const [kind,choose]=useState('text')
 const [draft,set]=useState(empty)
 const [key,secret]=useState('')
 const [clear,remove]=useState(false)
 const [busy,lock]=useState(false)
 const [msg,tell]=useState('')
 const current=all[kind]??empty
 const dirty=!!key||clear||draft.base!==current.base||draft.model!==current.model
 function reset(info:Info=empty){set(info);secret('');remove(false);tell('')}
 async function request(action:'load'|'save'|'test'){
   lock(true);tell('')
   try{
     const url='/api/models'
     const r=await (action==='load'?fetch(url):action==='test'?fetch(url+'/'+kind+'/test',{method:'POST'}):
       fetch(url+'/'+kind,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...draft,key,clear})}))
     const data=await r.json()
     if(!r.ok)return tell(typeof data.detail==='string'?data.detail:'请检查配置')
     if(action==='load'){store(data);reset(data[kind])}
     if(action==='save'){store({...all,[kind]:data});reset(data);tell('配置已保存')}
     if(action==='test')tell(data.message)
   }catch{tell('请求失败，请检查本地服务')}finally{lock(false)}
 }
 function close(){if(!busy&&(!dirty||confirm('放弃未保存的配置？'))){reset();modal.current?.close()}}
 return <>
 <button aria-label="模型配置" title="模型配置" onClick={()=>{reset(current);modal.current?.showModal();request('load')}}><Settings2/><span>模型配置</span></button>
 <dialog ref={modal} className="models" aria-labelledby="models-title" onCancel={e=>{e.preventDefault();close()}}>
 <h2 id="models-title">模型配置</h2>
 <div className="tabs">{Object.entries({text:'文本',image:'图像',video:'视频'}).map(([id,name])=>
 <button key={id} disabled={busy} aria-pressed={kind===id} className={kind===id?'selected':''} onClick={()=>{
 if(kind!==id&&(!dirty||confirm('放弃未保存的配置？'))){choose(id);reset(all[id])}
 }}>{name}</button>)}</div>
 <fieldset disabled={busy}>
 <label>接口根地址<input placeholder="https://example.com/v1" value={draft.base} onChange={e=>set({...draft,base:e.target.value})}/></label>
 {kind==="video"&&isArk(draft.base)&&<label>火山方舟视频型号<VideoChoices model={draft.model} choose={model=>set({...draft,model})}/></label>}
 <label>模型 ID<input placeholder="填写服务商提供的模型名称" value={draft.model} onChange={e=>set({...draft,model:e.target.value})}/></label>
 <label>API 密钥<input type="password" autoComplete="off" disabled={clear} placeholder={draft.saved?'已保存，留空保留':'本地免密服务可留空'} value={key} onChange={e=>secret(e.target.value)}/></label>
 {draft.saved&&<label className="clear"><input type="checkbox" checked={clear} onChange={e=>{remove(e.target.checked);secret('')}}/>清除已存密钥</label>}
 </fieldset>
 <p>密钥由 Windows 账户加密。测试仅查询兼容 OpenAI 的 /models 列表，无法验证生成能力。</p>
 <p role="status">{busy?'请求中…':msg}</p>
 <footer><button disabled={busy} onClick={close}>关闭</button><button disabled={busy||dirty||!all[kind]} onClick={()=>request('test')}>测试连接</button>
 <button className="primary" disabled={busy||!dirty} onClick={()=>request('save')}>保存配置</button></footer>
 </dialog></>
}
