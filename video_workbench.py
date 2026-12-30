"""Explicit per-group Ark jobs and local dialogue/assembly for a studio project."""
import base64
from contextlib import closing
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import sqlite3
from threading import RLock
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from fastapi.responses import FileResponse
import httpx
from pydantic import BaseModel, Field
import win32crypt

import frames
from production import approved_characters, folder_for, load, preflight, provider, source
import video_assembly
import video_subtitles

LIMITS={"doubao-seedance-2-0-mini-260615":15,"doubao-seedance-2-5-flash-261115":30}
REFERENCE_LIMITS={"doubao-seedance-2-0-mini-260615":9,"doubao-seedance-2-5-flash-261115":10}
PENDING={"submitting","queued","running"}


class Generate(BaseModel):
    shots: list[int] = Field(min_length=1,max_length=3)
    model: str
    revision_version: int
    retry: bool=False
    prompt: str|None = Field(default=None,max_length=4000)


class Cut(BaseModel):
    clips: list[str] = Field(min_length=1,max_length=120)
    preview: bool=False


class SubtitleCue(BaseModel):
    start: float = Field(ge=0, le=600)
    end: float = Field(gt=0, le=600)
    text: str = Field(min_length=1, max_length=240)


class Subtitles(BaseModel):
    cues: list[SubtitleCue] = Field(min_length=1, max_length=120)


def image_input(image, role):
    mime={"jpeg":"jpeg","jpg":"jpeg","png":"png","webp":"webp"}.get(image.suffix.lower()[1:])
    if not mime or not image.is_file() or image.stat().st_size>=30*1024*1024:
        raise ValueError("参考图须为小于 30 MB 的 JPEG、PNG 或 WebP 文件。")
    encoded=base64.b64encode(image.read_bytes()).decode("ascii")
    return dict(type="image_url",image_url=dict(url=f"data:image/{mime};base64,{encoded}"),role=role)


def visible_forms(shots, scene, actors):
    found={}
    for actor in actors:
        names={actor["name"],*actor.get("aliases",[])}-{""}
        if not names.intersection(scene.get("cast",[])):
            continue
        primary=actor.get("frame") or {}
        default=primary.get("form") or next(iter(actor.get("forms",[])),"默认形象")
        forms=actor.get("forms",[]) or [default]
        for shot in shots:
            visual=shot["visual"]+"\n"+shot.get("motion","")
            named=any(name in visual for name in names)
            local=visual
            for name in sorted(names,key=len,reverse=True):
                local=local.replace(name,"人物")
            explicit=[form for form in forms if form in local or
                      ("神像" in form and any(word in local for word in ("神像","金像","金手","金臂"))) or
                      (named and "本体" in form and any(word in local for word in ("本体","肉身")))]
            for form in explicit or ([default] if named else []):
                key=(actor["id"],form)
                found.setdefault(key,dict(actor=actor["id"],name=actor["name"],form=form,shots=[]))
                found[key]["shots"].append(shot["number"])
    return list(found.values())


def request_data(group, image, model, prompt=None, references=()):
    end=0
    lines=[]
    for shot in group:
        start=end
        end+=shot["seconds"]
        text=f"{start}–{end}秒，镜头{shot['number']}：{shot['camera']}。{shot['visual']}。{shot['motion']}"
        if shot.get("line","").strip():
            text+=f"。对白：{shot['line']}"
        if shot.get("sound","").strip():
            text+=f"。声音：{shot['sound']}"
        lines.append(text)
    text=(prompt or "").strip() or "保持首帧角色和环境一致。分时切镜。角色用普通话念出对白，保留现场音效，无文字字幕。\n"+"\n".join(lines)
    role="reference_image" if references else "first_frame"
    payload=dict(model=model,duration=max(4,end),resolution="720p",generate_audio=True,watermark=False,
                 content=[dict(type="text",text=text),image_input(image,role)])
    if references:
        if len(references)+1>REFERENCE_LIMITS.get(model,0):
            raise ValueError("本组的出场形态超过模型参考图上限，请拆分视频组。")
        bindings=["@图像1 是开场构图参考。"]
        for index,(ref,path) in enumerate(references,2):
            shots="、".join(str(n) for n in ref["shots"])
            bindings.append(f"@图像{index} 是{ref['name']}的{ref['form']}造型参考，对应镜头 {shots}。")
            payload["content"].append(image_input(path,role))
        payload["content"][0]["text"]="\n".join(bindings)+"\n"+text
        payload["ratio"]="16:9"
        if model=="doubao-seedance-2-5-flash-261115":
            payload["omni_reference_task_type"]="reference"
    return payload


def ark(base, secret, method, suffix="", payload=None):
    if not secret or urlsplit(base).scheme!="https" or not (urlsplit(base).hostname or "").endswith(".volces.com"):
        raise RuntimeError("请先保存火山方舟视频地址与密钥。")
    try:
        key=win32crypt.CryptUnprotectData(secret,None,None,None,1)[1].decode()
    except Exception as exc:
        raise RuntimeError("当前 Windows 账户无法读取视频密钥，请重新保存配置。") from exc
    response=httpx.request(method,base+"/contents/generations/tasks"+suffix,
                           headers={"Authorization":"Bearer "+key},json=payload,
                           timeout=httpx.Timeout(25,connect=12),follow_redirects=False)
    if response.is_error:
        code=""
        try:
            code=re.sub(r"[^A-Za-z0-9_.-]","",str(response.json()["error"]["code"]))[:80]
        except (ValueError,KeyError,TypeError):
            pass
        raise RuntimeError(f"方舟返回 HTTP {response.status_code} {code}。请检查权限、余额和输入。")
    return response.json()


def archive_result(url, folder, clip):
    parts=urlsplit(url)
    if parts.scheme!="https" or not (parts.hostname or "").endswith(".volces.com") or parts.username or parts.password:
        raise RuntimeError("方舟未返回可保存的视频地址。")
    name=f"clip-{clip['id']}.mp4"
    target=folder/name
    temp=target.with_suffix(".tmp")
    try:
        with httpx.stream("GET",url,timeout=70,follow_redirects=False) as stream:
            stream.raise_for_status()
            size=0
            with temp.open("wb") as dest:
                for chunk in stream.iter_bytes():
                    size+=len(chunk)
                    if size>300*1024*1024:
                        raise RuntimeError("视频文件超过 300 MB。")
                    dest.write(chunk)
        length=video_assembly.probe(temp,"video")
        os.replace(temp,target)
        return dict(file=name,actual=length,status="ready",error="")
    finally:
        temp.unlink(missing_ok=True)


def routes(database):
    api=APIRouter(prefix="/api/video/{story}/{revision}/{key}")
    lock=RLock()
    active=set()
    subtitle_jobs=set()

    def workspace(story,revision,key):
        project_dir=folder_for(database,story,revision,key)
        if not (project_dir/"project.json").is_file():
            raise HTTPException(404,"制作方案不存在。")
        return project_dir/"video"

    def read(folder):
        path=folder/"workbench.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else dict(clips=[],exports=[])

    def save(folder,state):
        folder.mkdir(parents=True,exist_ok=True)
        temp=folder/"workbench.tmp"
        temp.write_text(json.dumps(state,ensure_ascii=False,indent=2),encoding="utf-8")
        os.replace(temp,folder/"workbench.json")

    def group_references(folder, state, group, scene, actors, story, revision, key):
        library=folder.parent.parent/"characters"
        bindings=state.get("reference_bindings",{})
        by_id={actor["id"]:actor for actor in actors}
        refs=[]
        for entry in visible_forms(group,scene,actors):
            actor=by_id[entry["actor"]]
            form=entry["form"]
            primary=actor.get("frame") or {}
            options=[primary,*reversed(actor.get("versions",[]))]
            custom=bindings.get(actor["id"],{}).get(form)
            if custom and (folder/custom).is_file():
                entry.update(file=custom,origin="project",
                             url=f"/api/video/{story}/{revision}/{key}/files/{custom}")
                refs.append((entry,folder/custom))
                continue
            frame=next((item for item in options if item.get("file") and
                        item.get("form",form if item is primary else "")==form and
                        item.get("view")!="三视图" and (library/item["file"]).is_file()),None)
            if frame:
                file=frame["file"]
                entry.update(file=file,origin="library",url=f"/api/characters/{story}/{revision}/images/{file}")
                refs.append((entry,library/file))
            else:
                refs.append((entry,None))
        return refs

    def find(items,cid):
        item=next((item for item in items if item["id"]==cid),None)
        if item is None:
            raise HTTPException(404,"找不到该片段。")
        return item

    def result(folder,collection,cid,changes):
        with lock:
            state=read(folder)
            find(state[collection],cid).update(changes)
            save(folder,state)
            active.discard((folder,cid))

    def submit(folder,clip,config,payload):
        result_patch={}
        try:
            res=ark(config[0],config[2],"POST",payload=payload)
            task=res["id"]
            if not isinstance(task,str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}",task):
                raise ValueError("无效任务号")
            result_patch.update(task=task,status="queued",error="")
        except RuntimeError as exc:
            result_patch.update(status="failed",error=str(exc))
        except (httpx.HTTPError,ValueError,KeyError,TypeError):
            result_patch.update(status="unknown",error="未收到提交回执。请到方舟任务列表确认是否已扣量。")
        finally:
            result(folder,"clips",clip["id"],result_patch)

    def refresh_clip(folder,clip,config):
        patch={}
        try:
            res=ark(config[0],config[2],"GET","/"+clip["task"])
            status=res["status"]
            if status=="succeeded":
                patch=archive_result(res["content"]["video_url"],folder,clip)
            elif status in ("failed","expired","cancelled","canceled"):
                code=re.sub(r"[^A-Za-z0-9_.-]","",str((res.get("error") or {}).get("code","")))[:80]
                patch=dict(status="failed",error="方舟任务已结束 "+code)
            else:
                patch=dict(status="queued" if status=="queued" else "running",error="")
        except (RuntimeError,httpx.HTTPError,ValueError,KeyError,TypeError,OSError):
            patch=dict(status="refresh_error",error="暂时无法查询或保存结果。检查视频配置和网络后可重新查询。")
        finally:
            result(folder,"clips",clip["id"],patch)

    @api.get("")
    def get(story:int,revision:int,key:str):
        folder=workspace(story,revision,key)
        with lock:
            state=read(folder)
            for clip in state["clips"]:
                if clip["status"]=="submitting" and (folder,clip["id"]) not in active:
                    clip.update(status="unknown",error="服务在提交时中断，请先到方舟任务列表核对。")
            for export in state["exports"]:
                if export["status"]=="working" and (folder,export["id"]) not in active:
                    export.update(status="failed",error="本地合并已中断，可重新导出。")
            return state

    @api.get("/references")
    def references(story:int,revision:int,key:str,shots:str):
        if not re.fullmatch(r"[1-9][0-9]*(?:,[1-9][0-9]*){0,2}",shots):
            raise HTTPException(422,"请选择有效的镜头组。")
        numbers={int(n) for n in shots.split(",")}
        folder=workspace(story,revision,key)
        with lock,closing(sqlite3.connect(database)) as db:
            source(db,story,revision)
            p=load(folder.parent)
            for scene in p["scenes"]:
                group=[shot for shot in scene["shots"] if shot["number"] in numbers]
                if len(group)==len(numbers):
                    actors=approved_characters(db,story,revision,p["options"].get("episode"))
                    refs=group_references(folder,read(folder),group,scene,actors,story,revision,key)
                    return [entry for entry,_ in refs]
        raise HTTPException(422,"请选择同一场的镜头组。")

    @api.put("/references")
    async def bind_reference(story:int,revision:int,key:str,actor:str,form:str,request:Request):
        folder=workspace(story,revision,key)
        data=bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data)>24*1024*1024:
                raise HTTPException(413,"参考图不能超过 24 MB。")
        try:
            _,_,ext=frames.verify(data)
        except RuntimeError as exc:
            raise HTTPException(422,str(exc)) from exc
        with lock,closing(sqlite3.connect(database)) as db:
            source(db,story,revision)
            p=load(folder.parent)
            actors=approved_characters(db,story,revision,p["options"].get("episode"))
            match=next((item for item in actors if item["id"]==actor),None)
            if not match or form not in (match.get("forms") or ["默认形象"]):
                raise HTTPException(422,"角色或形态未在本集定妆库中确认。")
            state=read(folder)
            file=f"reference-{uuid4().hex}.{ext}"
            folder.mkdir(parents=True,exist_ok=True)
            (folder/file).write_bytes(data)
            state.setdefault("reference_bindings",{}).setdefault(actor,{})[form]=file
            save(folder,state)
            return dict(file=file)

    @api.post("/clips")
    def generate(story:int,revision:int,key:str,command:Generate,tasks:BackgroundTasks):
        folder=workspace(story,revision,key)
        with lock,closing(sqlite3.connect(database)) as db:
            source(db,story,revision)
            p=load(folder.parent)
            if p["version"]!=command.revision_version:
                raise HTTPException(409,"制作方案有更新，请刷新页面。")
            manifest=preflight(p,folder.parent)
            group=[item for item in manifest["items"] if item["number"] in command.shots]
            if not manifest["reviewed"] or not group or [i["number"] for i in group]!=command.shots or any(
                b["number"]!=a["number"]+1 for a,b in zip(group,group[1:])):
                raise HTTPException(409,"请选择一组已审核且镜号连续的分镜。")
            owners=[s for s in p["scenes"] if any(x["number"] in command.shots for x in s["shots"])]
            if len(owners)!=1 or not group[0]["image"]:
                raise HTTPException(409,"请选择同一场的镜头，并先准备组首帧。")
            config=provider(db,"video")
            seconds=sum(i["seconds"] for i in group)
            if config[1]!=command.model:
                raise HTTPException(409,"视频模型已变更，请刷新。")
            if seconds>LIMITS.get(command.model,0):
                raise HTTPException(422,"当前模型无法生成该组时长，请调整分组或型号。")
            state=read(folder)
            earlier=[c for c in state["clips"] if c["shots"]==command.shots and c["model"]==command.model]
            if any(c["status"] in PENDING or c["status"]=="refresh_error" for c in earlier):
                raise HTTPException(409,"此组已有任务，请查询原任务。")
            if earlier and earlier[-1]["status"]=="unknown":
                raise HTTPException(409,"上次提交结果未知，请先在方舟控制台核对。")
            if earlier and not command.retry:
                return state
            actors=approved_characters(db,story,revision,p["options"].get("episode"))
            refs=group_references(folder,state,group,owners[0],actors,story,revision,key)
            assigned=[(entry,path) for entry,path in refs if path]
            try:
                payload=request_data(group,folder.parent/group[0]["image"],command.model,command.prompt,assigned)
            except (ValueError,OSError) as exc:
                raise HTTPException(422,"无法使用本组参考图。"+(str(exc) if isinstance(exc,ValueError) else "")) from exc
            clip=dict(id=uuid4().hex,shots=command.shots,seconds=seconds,requested=payload["duration"],
                      model=command.model,base=config[0],status="submitting",prompt=payload["content"][0]["text"],
                      references=[entry for entry,_ in assigned],
                      opening_reference=group[0]["image"],dialogue=[
                          dict(number=i["number"],text=i["line"],start=sum(j["seconds"] for j in group[:idx]))
                          for idx,i in enumerate(group) if i["line"].strip()],error="")
            state["clips"].append(clip)
            save(folder,state)
            active.add((folder,clip["id"]))
            tasks.add_task(submit,folder,clip,config,payload)
            return state

    @api.post("/clips/{cid}/refresh")
    def refresh(story:int,revision:int,key:str,cid:str,tasks:BackgroundTasks):
        folder=workspace(story,revision,key)
        with lock,closing(sqlite3.connect(database)) as db:
            state=read(folder)
            clip=find(state["clips"],cid)
            if clip["status"] not in ("queued","running","refresh_error") or (folder,cid) in active:
                return state
            config=provider(db,"video")
            if config[0]!=clip["base"]:
                raise HTTPException(409,"请恢复任务提交时使用的方舟地址。")
            active.add((folder,cid))
            tasks.add_task(refresh_clip,folder,clip,config)
            return state

    def subtitle_input(folder, cid):
        clip=find(read(folder)["clips"],cid)
        if clip["status"]!="ready" or not clip.get("file"):
            raise HTTPException(409,"请等视频片段生成完成。")
        if (folder,cid) in subtitle_jobs:
            raise HTTPException(409,"字幕正在处理，请稍后再试。")
        source=clip.get("subtitles",{}).get("source",clip["file"])
        if not (folder/source).is_file():
            raise HTTPException(404,"找不到用于加字幕的原始片段。")
        return clip,source

    @api.post("/clips/{cid}/subtitles/recognize")
    def recognize_subtitles(story:int,revision:int,key:str,cid:str):
        folder=workspace(story,revision,key)
        with lock:
            clip,source=subtitle_input(folder,cid)
            duration=min(clip["seconds"],clip["actual"])
            subtitle_jobs.add((folder,cid))
        try:
            return {"cues":video_subtitles.transcribe(folder/source,duration)}
        except (RuntimeError,OSError,ValueError) as exc:
            raise HTTPException(422,str(exc)) from exc
        finally:
            with lock:
                subtitle_jobs.discard((folder,cid))

    @api.put("/clips/{cid}/subtitles")
    def apply_subtitles(story:int,revision:int,key:str,cid:str,command:Subtitles):
        folder=workspace(story,revision,key)
        with lock:
            clip,source=subtitle_input(folder,cid)
            duration=min(clip["seconds"],clip["actual"])
            cues=[]
            for cue in command.cues:
                start,end=round(cue.start,2),round(cue.end,2)
                if not cue.text.strip() or end>round(duration,2) or end<=start or (cues and start<cues[-1]["end"]):
                    raise HTTPException(422,"请按时间顺序填写字幕。每条须有文字和有效时段，且时段不能重叠或超出片段。")
                cues.append(dict(start=start,end=end,text=cue.text.strip()))
            subtitle_jobs.add((folder,cid))
        output=f"caption-{cid}-{uuid4().hex[:8]}.mp4"
        try:
            actual=video_subtitles.render(folder/source,folder/output,cues)
            with lock:
                state=read(folder)
                find(state["clips"],cid).update(file=output,actual=actual,subtitles=dict(source=source,cues=cues))
                save(folder,state)
                return state
        except (RuntimeError,OSError,ValueError) as exc:
            raise HTTPException(422,str(exc)) from exc
        finally:
            with lock:
                subtitle_jobs.discard((folder,cid))

    @api.put("/clips/{cid}/voice")
    async def voice(story:int,revision:int,key:str,cid:str,request:Request,
                    offset:float=0):
        folder=workspace(story,revision,key)
        with lock:
            clip=find(read(folder)["clips"],cid)
            if clip["status"]!="ready" or not 0<=offset<min(clip["seconds"],clip["actual"]):
                raise HTTPException(422,"请使用有效片段，并把配音起点放在片段时长内。")
        name=f"voice-{uuid4().hex}.audio"
        temp=folder/name
        saved=False
        try:
            with temp.open("xb") as dest:
                size=0
                async for chunk in request.stream():
                    size+=len(chunk)
                    if size>50*1024*1024:
                        raise HTTPException(413,"单段配音不能超过 50 MB。")
                    dest.write(chunk)
            from starlette.concurrency import run_in_threadpool
            duration=await run_in_threadpool(video_assembly.probe,temp,"audio")
            with lock:
                state=read(folder)
                clip=find(state["clips"],cid)
                clip["voice"]=dict(file=name,offset=offset,duration=duration)
                save(folder,state)
                saved=True
                return state
        except (RuntimeError,ValueError,KeyError) as exc:
            raise HTTPException(422,"无法读取这段配音，请上传 WAV、MP3、M4A 或 WebM。") from exc
        finally:
            if not saved:
                temp.unlink(missing_ok=True)

    def merge(folder,export,clips):
        try:
            name=f'export-{export["id"]}.mp4'
            seconds=video_assembly.join(folder,clips,folder/name)
            result(folder,"exports",export["id"],dict(status="ready",file=name,actual=seconds))
        except (RuntimeError,OSError,ValueError,KeyError) as exc:
            result(folder,"exports",export["id"],dict(status="failed",error=str(exc) if isinstance(exc,RuntimeError)
                                                       else "无法写入视频，请检查本地文件和磁盘空间。"))

    @api.post("/exports")
    def export(story:int,revision:int,key:str,command:Cut,tasks:BackgroundTasks):
        folder=workspace(story,revision,key)
        with lock:
            state=read(folder)
            clips=sorted([find(state["clips"],cid) for cid in command.clips],key=lambda c:c["shots"][0])
            if any(c["status"]!="ready" or not (folder/c["file"]).is_file() for c in clips):
                raise HTTPException(409,"请先等选中的视频片段生成完成。")
            if any(a["shots"][-1]+1 != b["shots"][0] for a,b in zip(clips,clips[1:])):
                raise HTTPException(422,"请勾选顺序连续且没有重叠的片段。")
            inputs=[dict(id=c["id"],file=c["file"]) for c in clips]
            existing=next((e for e in reversed(state["exports"]) if e.get("inputs")==inputs and
                           ((e["status"]=="ready" and (folder/e["file"]).is_file()) or
                            (e["status"]=="working" and (folder,e["id"]) in active))),None)
            if existing:
                if existing.get("preview") and not command.preview:
                    existing["preview"]=False
                    save(folder,state)
                return state
            if any(e["status"]=="working" and (folder,e["id"]) in active for e in state["exports"]):
                raise HTTPException(409,"正在合并，请稍后再试。")
            entry=dict(id=uuid4().hex,status="working",shots=[clips[0]["shots"][0],clips[-1]["shots"][-1]],
                       inputs=inputs,preview=command.preview,
                       timeline=[dict(shots=c["shots"],seconds=min(c["seconds"],c["actual"])) for c in clips])
            state["exports"].append(entry)
            save(folder,state)
            active.add((folder,entry["id"]))
            tasks.add_task(merge,folder,entry,deepcopy(clips))
            return state

    @api.get("/files/{name}")
    def media(story:int,revision:int,key:str,name:str):
        folder=workspace(story,revision,key)
        state=read(folder)
        allowed={x.get("file") for x in state["clips"]+state["exports"]}
        allowed.update(c["voice"]["file"] for c in state["clips"] if c.get("voice"))
        allowed.update(file for forms in state.get("reference_bindings",{}).values() for file in forms.values())
        allowed.update(r["file"] for clip in state["clips"] for r in clip.get("references",[]) if r["origin"]=="project")
        if name not in allowed or not (folder/name).is_file():
            raise HTTPException(404,"找不到该媒体文件。")
        return FileResponse(folder/name)
    return api

