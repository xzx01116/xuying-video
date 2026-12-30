"""Revision-scoped, resumable production workspaces. Last stage is a local preflight."""
from contextlib import closing
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from copy import deepcopy
from datetime import datetime
import json
import os
from pathlib import Path
import re
import sqlite3
from threading import RLock
from time import monotonic
from tempfile import TemporaryDirectory
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from editions import workdir, annotate
import frames
import delivery
import storyboard as board
import causal_plan

LOCK = RLock()
ACTIVE = {}
STEPS = ("plan", "board", "review", "repair", "frame")


class Options(BaseModel):
    adaptive: bool = False
    causal: bool = False
    episode: int | None = Field(default=None, ge=1)
    scenes: int = Field(default=5, ge=1, le=24)
    shots: int = Field(default=12, ge=1, le=causal_plan.MAX_SHOTS)
    seconds: int = Field(default=5, ge=4, le=12)
    style: str = Field(default="日系电影写实，琥珀暖光与低饱和青色，35mm 胶片", min_length=1, max_length=240)
    brief: str = Field(default="", max_length=900)
    partial: bool = False


class Command(BaseModel):
    action: Literal["plan", "board", "review", "repair", "frame", "pause", "edit", "restore", "approve_script", "allocate"]
    slots: int | None = Field(default=None, ge=2, le=causal_plan.MAX_SHOTS)
    locked_chains: list[str] = Field(default_factory=list, max_length=causal_plan.MAX_CHAINS)
    version: int
    number: int = 0
    shot: board.Shot | None = None
    restore: str | None = None
    seconds: int | None = Field(default=None, ge=1, le=120)


def provider(db, kind):
    row = db.execute("SELECT base,model,secret FROM models WHERE kind=?", (kind,)).fetchone()
    if not row:
        raise HTTPException(400, "请先配置" + ("文本" if kind == "text" else "图像") + "模型")
    return row


def source(db, story, revision):
    row = db.execute("SELECT title,revision FROM stories WHERE id=?", (story,)).fetchone()
    if not row or row[1] != revision:
        raise HTTPException(409, "原文已更新，请刷新后再操作。")
    task = db.execute("SELECT status,total,overview,model FROM analysis_jobs WHERE story_id=? AND revision=?",
                      (story, revision)).fetchone()
    return row[0], task


def approved_characters(db, story, revision, episode):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='character_libraries'").fetchone():
        return []
    row = db.execute("SELECT result FROM character_libraries WHERE story=? AND revision=?",
                     (story, revision)).fetchone()
    if not row:
        return []
    return [actor for actor in json.loads(row[0])["characters"]
            if actor["approved"] and actor.get("frame") and
            (not episode or episode in actor["episodes"])]


def prepare(db, story, revision, options):
    title, task = source(db, story, revision)
    if not task or (task[0] != "completed" and not options.partial):
        raise HTTPException(409, "请先完成小说分析，或明确选择仅改编已分析的部分。")
    if options.causal and options.shots < 2:
        raise HTTPException(422, "跨场景规划至少需要两个镜头。")
    if not options.causal and options.shots > 60:
        raise HTTPException(422, "常规方案最多预设 60 镜。")
    if not (options.adaptive or options.causal) and options.scenes > options.shots:
        raise HTTPException(422, "镜头数不能少于场景数。")
    parts = [json.loads(r[0]) for r in db.execute(
        "SELECT result FROM analysis_segments WHERE story_id=? AND revision=? ORDER BY idx", (story, revision))]
    if not parts:
        raise HTTPException(409, "还没有可用的分析片段。")
    body = db.execute("SELECT body FROM stories WHERE id=?", (story,)).fetchone()[0]
    annotate(body, parts)
    episode_text = ""
    if options.episode:
        row = db.execute("SELECT result FROM episode_plans WHERE story=? AND revision=?", (story,revision)).fetchone()
        plan = json.loads(row[0]) if row else {}
        if not plan.get("approved") or options.episode > len(plan["episodes"]):
            raise HTTPException(409,"请先确认整部分集方案并选择有效集数。")
        ep = plan["episodes"][options.episode-1]
        spans = [m for m in re.finditer(r"[^\r\n]+",body) if m.group().strip()]
        start,end = spans[ep["start_paragraph"]-1].start(), spans[ep["end_paragraph"]-1].end()
        episode_text = ep["title"]+"\n"+ep["opening"]+"\n本集收尾："+ep["ending"]+"\n本集原文："+body[start:end]
        for part in parts:
            def inside(u):
                a,b=u["evidence_start"],u["evidence_end"]
                if a is None:
                    ref=u.get("excerpt") or {}
                    a,b=ref.get("start"),ref.get("end")
                return a is not None and b is not None and start<=a<b<=end
            part["units"]=[u for u in part["units"] if inside(u)]
        parts=[part for part in parts if part["units"]]
        title=f"{title} · 第 {options.episode} 集 {ep['title']}"

    # Bound context for a long novel. Prefer verified evidence and important causal facts,
    # retaining candidates from across the length of the novel.
    limit = min(len(parts), 90)
    pool = {}
    for j in range(limit):
        part = parts[round(j * (len(parts) - 1) / max(1, limit - 1))]
        units = sorted(part["units"], key=lambda u: (u["importance"], u["evidence_start"] is not None,
                       u["category"] in ("因果关系", "动机", "事件")), reverse=True)
        # Keep minor premises available for the chain planner on short inputs.
        cap = 60 if options.causal else 16
        for unit in units[:max(3, min(cap, 220 // limit))]:
            pool[unit["id"]] = unit
    if not pool or (not (options.adaptive or options.causal) and len(pool) < options.scenes):
        raise HTTPException(422, "可用语义单元不足，请减少场景数。")
    overview = episode_text or task[2] or " ".join(p["summary"] for p in parts)[:6000]
    return dict(id=uuid4().hex, story=story, revision=revision, title=title, options=options.model_dump(),
                character_assets=approved_characters(db,story,revision,options.episode),
                overview=overview, indexes=[p["index"] for p in parts], total=task[1], units=pool,
                model=task[3], logline="", cast=[], scenes=[], version=0, status="idle",
                step="plan", message="", error="", log=[], created=datetime.now().isoformat(timespec="seconds"))


def folder_for(db, story, revision, key):
    if len(key) != 32 or any(c not in "0123456789abcdef" for c in key):
        raise HTTPException(404, "未找到制作方案")
    return workdir(db, story, revision) / key


def save(folder, project):
    folder.mkdir(parents=True, exist_ok=True)
    project["version"] += 1
    tmp = folder / "project.tmp"
    tmp.write_text(json.dumps(project, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, folder / "project.json")


def load(folder):
    path = folder / "project.json"
    if not path.exists():
        raise HTTPException(404, "未找到制作方案")
    result = json.loads(path.read_text(encoding="utf-8"))
    if result["status"] in ("running", "stopping") and folder not in ACTIVE:
        result.update(status="paused", message="服务已重启，可从未完成的步骤继续")
    return result


def all_shots(p):
    return [shot for scene in p["scenes"] for shot in scene["shots"]]


def find_shot(project, number):
    for scene in project["scenes"]:
        for shot in scene["shots"]:
            if shot["number"] == number:
                return scene, shot
    raise HTTPException(404, "镜头不存在")


def frame_present(folder, frame):
    if not frame:
        return False
    try:
        path = folder / frame["file"]
        return path.is_file() and path.stat().st_size == frame.get("bytes", path.stat().st_size) > 0
    except OSError:
        return False


def preflight(project, folder):
    items = []
    for scene in project["scenes"]:
        for shot in scene["shots"]:
            frame = shot["frame"]
            ready = frame_present(folder, frame)
            items.append(dict(number=shot["number"], scene=scene["title"],
                image=frame["file"] if ready else None,
                seconds=shot.get("seconds",project["options"]["seconds"]), prompt=" · ".join(
                    x for x in (shot["camera"], shot["motion"], shot["sound"], shot["line"]) if x),
                visual=shot["visual"], line=shot["line"], sound=shot["sound"], motion=shot["motion"],
                camera=shot["camera"], image_prompt=frame["prompt"] if ready else None))
    reviewed = all(s["checks"] for s in project["scenes"])
    ready = len(items) == project["options"]["shots"] and reviewed and all(i["image"] for i in items)
    return dict(ready=bool(ready), submitted=False, title=project["title"], revision=project["revision"],
                reviewed=reviewed, missing_targets=[c["id"] for s in project["scenes"] for c in s["checks"] if not c["retained"]],
                duration=sum(i["seconds"] for i in items), items=items)


def output(project, folder):
    return dict(project, preflight=preflight(project, folder))


def pending(p, stage, number, folder):
    scenes = p["scenes"]
    if stage == "plan":
        return [] if scenes else [(None, None)]
    if not scenes:
        raise HTTPException(409, "请先完成场景规划。")
    if stage == "board":
        if (p["options"].get("adaptive") or p["options"].get("causal")) and not p.get("script_approved"):
            raise HTTPException(409,"请先阅读并确认分场剧本。")
        return [(s, None) for s in scenes if not s["shots"]]
    if any(not s["shots"] for s in scenes):
        raise HTTPException(409, "请先完成全部分镜。")
    if stage == "review":
        return [(s, None) for s in scenes if not s["checks"] or s["number"] == number]
    if any(not s["checks"] for s in scenes):
        raise HTTPException(409, "请先完成审核。")
    if stage == "repair":
        return [(s, None) for s in scenes if any(not c["retained"] for c in s["checks"])
                and (not number or s["number"] == number)]
    if stage == "frame":
        return [find_shot(p, number)] if number else [
            (s, shot) for s in scenes for shot in s["shots"] if not frame_present(folder, shot["frame"])]
    raise HTTPException(422, "未知操作")


def render_frames(folder, project, config, queue):
    """Keep at most one request per scene. Only the owner commits completed shots."""
    running = {}
    remaining = list(queue)
    errors = []
    configured = os.getenv("DDW_FRAME_WORKERS", "2")
    workers = min(4, max(1, int(configured))) if configured.isdecimal() else 2
    with ThreadPoolExecutor(max_workers=workers) as pool:
        while remaining or running:
            with LOCK:
                while len(running) < workers and not errors and ACTIVE[folder] != "stop":
                    occupied = {item[0] for item in running.values()}
                    idx = next((i for i, (scene, _) in enumerate(remaining)
                                if scene["number"] not in occupied), None)
                    if idx is None:
                        break
                    scene, shot = remaining.pop(idx)
                    candidate = deepcopy(shot)
                    job = pool.submit(frames.generate, folder, project, scene, candidate, config)
                    running[job] = (scene["number"], shot, candidate, monotonic())
                if not running:
                    break
                numbers = "、".join(str(item[1]["number"]) for item in running.values())
                project["message"] = f"镜头 {numbers} · 已处理 {len(queue)-len(running)-len(remaining)} / {len(queue)}"
                save(folder, project)
            done, _ = wait(running, return_when=FIRST_COMPLETED)
            for future in done:
                _, shot, candidate, start = running.pop(future)
                label = f"镜头 {shot['number']}"
                exc = future.exception()
                if exc:
                    reason = str(exc) if isinstance(exc, RuntimeError) else "生成中断，请检查服务后再试。"
                    errors.append(label + " · " + reason)
                else:
                    shot.update(candidate)
                project["log"].append(dict(step="frame", label=label, model=config[1], success=exc is None,
                    elapsed=round(monotonic()-start, 1), time=datetime.now().isoformat(timespec="seconds")))
                with LOCK:
                    save(folder, project)
    if errors:
        project.update(status="failed", error=" / ".join(errors))
    elif remaining:
        project.update(status="paused", message="已暂停，成功结果已保留")
    else:
        project.update(status="idle", message="关键帧已保存")


def run(folder, project, config, queue):
    stage = project["step"]
    try:
        if stage == "frame":
            render_frames(folder, project, config, queue)
            return
        for i, (scene, shot) in enumerate(queue, 1):
            with LOCK:
                if ACTIVE[folder] == "stop":
                    project.update(status="paused", message="已暂停，成功结果已保留")
                    return
                label = f"镜头 {shot['number']}" if shot else f"场景 {scene['number']}" if scene else "全局规划"
                project["message"] = f"{label} · {i} / {len(queue)}"
                save(folder, project)
            started = monotonic()
            success = False
            try:
                if stage == "plan":
                    board.plan(project, config)
                elif stage == "board":
                    board.direct(project, scene, config)
                elif stage == "review":
                    board.audit(project, scene, config)
                elif stage == "repair":
                    board.compensate(project, scene, config)
                success = True
            finally:
                project["log"].append(dict(step=stage, label=label, model=config[1], success=success,
                    elapsed=round(monotonic()-started, 1), time=datetime.now().isoformat(timespec="seconds")))
            with LOCK:
                save(folder, project)
        project.update(status="idle", message="本步已完成")
    except Exception as err:
        reason = str(err) if isinstance(err, RuntimeError) else "生成中断，请检查服务后再试。"
        project.update(status="failed", error=project["message"] + " · " + reason)
    finally:
        with LOCK:
            ACTIVE.pop(folder, None)
            save(folder, project)


def schedule(folder, p, config, tasks, stage, number=0):
    queue = pending(p, stage, number, folder)
    if not queue:
        raise HTTPException(409, "本步没有待处理的内容。")
    p.update(step=stage, status="running", message="正在准备", error="")
    save(folder, p)
    ACTIVE[folder] = "run"
    tasks.add_task(run, folder, p, config, queue)
    return output(p, folder)


def validate_edit(folder, project, version):
    if folder in ACTIVE:
        raise HTTPException(409, "当前方案正在处理，请稍候。")
    if version != project["version"]:
        raise HTTPException(409, "方案已变化，请刷新后操作。")


def routes(database):
    api = APIRouter(prefix="/api/studio/{story}/{revision}")

    @api.get("")
    def library(story: int, revision: int):
        with closing(sqlite3.connect(database)) as db:
            title, task = source(db, story, revision)
            count = db.execute("SELECT COUNT(*) FROM analysis_segments WHERE story_id=? AND revision=?",
                               (story, revision)).fetchone()[0]
            models = dict(db.execute("SELECT kind,model FROM models"))
        with LOCK:
            projects = [load(file.parent) for file in workdir(database, story, revision).glob("*/project.json")]
        return dict(title=title, completed=count, total=task[1] if task else 0,
                    complete=bool(task and task[0] == "completed"), models=models,
                    projects=[{k:p[k] for k in ("id","created","status","options")}
                              for p in sorted(projects, key=lambda p:p["created"], reverse=True)])

    @api.post("")
    def create(story: int, revision: int, options: Options, tasks: BackgroundTasks):
        with LOCK, closing(sqlite3.connect(database)) as db:
            db.execute("BEGIN")
            p = prepare(db, story, revision, options)
            folder = folder_for(database, story, revision, p["id"])
            if any(f.parent == folder.parent for f in ACTIVE):
                raise HTTPException(409, "已有制作任务运行中，请稍后新建。")
            return schedule(folder, p, provider(db, "text"), tasks, "plan")

    @api.get("/{key}")
    def read(story: int, revision: int, key: str, version: int = -1):
        folder = folder_for(database, story, revision, key)
        with LOCK:
            p = load(folder)
            if version == p["version"] and folder in ACTIVE:
                return Response(status_code=204)
            if ACTIVE.get(folder) == "stop":
                p["status"] = "stopping"
            return output(p, folder)

    @api.get("/{key}/package")
    def package(story: int, revision: int, key: str, version: int, tasks: BackgroundTasks):
        folder = folder_for(database, story, revision, key)
        with LOCK:
            p = load(folder)
            validate_edit(folder, p, version)
            manifest = preflight(p, folder)
        if not manifest["ready"]:
            raise HTTPException(409, "请先完成分镜审核并补齐关键帧。")
        tmp = TemporaryDirectory()
        path = Path(tmp.name) / "storyboard.zip"
        try:
            delivery.archive(folder, p, manifest, path)
        except (OSError, RuntimeError) as exc:
            tmp.cleanup()
            raise HTTPException(409, "打包失败，请检查磁盘空间和关键帧是否完整。") from exc
        except Exception:
            tmp.cleanup()
            raise
        tasks.add_task(tmp.cleanup)
        return FileResponse(path, filename=f"storyboard-{story}-r{revision}.zip", background=tasks)

    @api.post("/{key}")
    def change(story: int, revision: int, key: str, command: Command, tasks: BackgroundTasks):
        folder = folder_for(database, story, revision, key)
        stage, number = command.action, command.number
        with LOCK, closing(sqlite3.connect(database)) as db:
            p = load(folder)
            if stage == "pause" and folder in ACTIVE:
                ACTIVE[folder] = "stop"
                return dict(output(p, folder), status="stopping")
            if stage == "pause":
                return output(p, folder)
            validate_edit(folder, p, command.version)
            source(db, story, revision)
            if stage == "allocate":
                if not p.get("causal", {}).get("allocation") or command.slots is None:
                    raise HTTPException(422, "请先完成跨场景规划，并指定镜头数。")
                if command.seconds is None or not 4 <= command.seconds <= 12:
                    raise HTTPException(422, "每镜时长应为 4 至 12 秒。")
                try:
                    causal_plan.arrange(p, command.slots, command.seconds, command.locked_chains)
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from exc
                p.update(step="plan", status="idle", error="", message="已重新分配，请确认分场剧本")
                save(folder, p)
                return output(p, folder)
            if stage == "approve_script":
                if not p["scenes"]:
                    raise HTTPException(409,"请先生成剧本。")
                p["script_approved"]=True
                save(folder,p)
                return output(p,folder)
            if stage in ("edit", "restore"):
                scene, shot = find_shot(p, number)
                if stage == "edit" and command.shot:
                    if p["options"].get("causal") and command.seconds not in (None, p["options"]["seconds"]):
                        raise HTTPException(422, "跨场景方案已固定每镜时长，无法单独修改。")
                    changes = command.shot.model_dump()
                    if any(shot[k] != changes[k] for k in ("visual","camera")) and shot["frame"]:
                        shot.setdefault("versions", []).append(shot["frame"])
                        shot["frame"] = None
                    shot.update(changes)
                    if command.seconds is not None:
                        shot["seconds"]=command.seconds
                    scene["checks"] = []
                elif stage == "restore":
                    versions = shot.get("versions", [])
                    prior = next((f for f in versions if f["file"] == command.restore), None)
                    if prior is None:
                        raise HTTPException(404, "没有该图片版本。")
                    versions.remove(prior)
                    if shot["frame"]:
                        versions.append(shot["frame"])
                    shot["frame"] = prior
                else:
                    raise HTTPException(422, "未提供镜头内容。")
                p.update(status="idle", error="", message="已保存")
                save(folder, p)
                return output(p, folder)
            if stage == "frame":
                p["character_assets"] = approved_characters(db, story, revision, p["options"].get("episode"))
            return schedule(folder, p, provider(db, "image" if stage == "frame" else "text"),
                            tasks, stage, number)

    @api.put("/{key}/frame/{number}")
    async def upload(story: int, revision: int, key: str, number: int, version: int, request: Request):
        folder = folder_for(database, story, revision, key)
        data = bytearray()
        async for chunk in request.stream():
            data.extend(chunk)
            if len(data) > 24 * 1024 * 1024:
                raise HTTPException(413, "图片不能超过 24 MB")
        with LOCK, closing(sqlite3.connect(database)) as db:
            source(db, story, revision)
            p = load(folder)
            validate_edit(folder, p, version)
            scene, shot = find_shot(p, number)
            try:
                frames.attach(folder, shot, bytes(data), "本地导入", frames.prompt_for(p, scene, shot))
            except RuntimeError as exc:
                raise HTTPException(422, str(exc)) from exc
            save(folder, p)
            return output(p, folder)

    @api.get("/{key}/images/{name}")
    def image(story: int, revision: int, key: str, name: str):
        folder = folder_for(database, story, revision, key)
        with LOCK:
            p = load(folder)
        files = {f["file"] for shot in all_shots(p)
                 for f in [shot["frame"], *shot.get("versions", [])] if f}
        if name not in files or not (folder / name).is_file():
            raise HTTPException(404, "未找到关键帧")
        return FileResponse(folder / name, headers={"Cache-Control":"private, max-age=86400, immutable"})

    return api
