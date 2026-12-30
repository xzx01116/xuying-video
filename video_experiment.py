"""Run and retain a local single-episode consistency measurement."""
import json
import logging
import os
from threading import RLock

from fastapi import APIRouter, BackgroundTasks, HTTPException

from production import folder_for, load
import video_consistency


def episode_inputs(folder):
    state_path = folder / 'video' / 'workbench.json'
    if not state_path.is_file():
        raise HTTPException(409, '请先拼接并导出整集。')
    state = json.loads(state_path.read_text('utf-8'))
    project = load(folder)
    owners = {shot['number']: scene['number'] for scene in project['scenes'] for shot in scene['shots']}
    if not owners:
        raise HTTPException(409, '请先完成分镜。')
    extent = [min(owners), max(owners)]
    export = next((e for e in reversed(state['exports']) if e['status'] == 'ready' and e['shots'] == extent), None)
    if not export or not (state_path.parent / export['file']).is_file():
        raise HTTPException(409, '请先拼接并导出整集。')
    timeline = export.get('timeline')
    if timeline is None:
        latest = {tuple(c['shots']): c for c in state['clips'] if c['status'] == 'ready' and c.get('file')}
        timeline = [dict(shots=c['shots'], seconds=min(c['seconds'], c['actual']))
                    for c in sorted(latest.values(), key=lambda c: c['shots'][0])]
    if [n for item in timeline for n in item['shots']] != sorted(owners):
        raise HTTPException(409, '当前成片与分镜表不匹配。请重新拼接后再试。')

    ranges = []
    elapsed = 0.0
    for item in timeline:
        scene = owners[item['shots'][0]]
        if any(owners[n] != scene for n in item['shots']):
            raise HTTPException(409, '发现跨场景的视频组。请按场景重新分组。')
        end = elapsed + item['seconds']
        if ranges and ranges[-1][0] == scene:
            ranges[-1] = (scene, ranges[-1][1], end)
        else:
            ranges.append((scene, elapsed, end))
        elapsed = end
    if abs(elapsed - export['actual']) > 0.6:
        raise HTTPException(409, '成片时长与当前片段不匹配。请重新拼接后再试。')
    return state_path.parent, export, ranges


def routes(database):
    api = APIRouter(prefix='/api/video/{story}/{revision}/{key}/consistency')
    lock = RLock()
    active = set()

    def result_path(folder, export):
        return folder / f"consistency-{export['id']}.json"

    def save(path, data):
        staged = path.with_suffix('.tmp')
        staged.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        os.replace(staged, path)

    def measure(folder, export, ranges):
        path = result_path(folder, export)

        def progress(done, total):
            save(path, dict(status='running', file=export['file'], done=done, total=total))

        try:
            result = video_consistency.evaluate(folder / export['file'], ranges, progress)
            save(path, dict(status='ready', file=export['file'], result=result))
        except Exception as exc:
            logging.exception('Local ViCLIP evaluation failed')
            detail = str(exc) if isinstance(exc, RuntimeError) else 'ViCLIP 评测失败，请检查本机模型和依赖安装。'
            save(path, dict(status='failed', file=export['file'], error=detail))
        finally:
            with lock:
                active.discard(path)

    @api.get('')
    def get(story:int, revision:int, key:str):
        folder, export, _ = episode_inputs(folder_for(database, story, revision, key))
        path = result_path(folder, export)
        with lock:
            if not path.is_file():
                return dict(status='idle', file=export['file'])
            report = json.loads(path.read_text('utf-8'))
            if report['status'] == 'running' and path not in active:
                return dict(status='failed', file=export['file'], error='评测已中断，可以重新测量。')
            return report

    @api.post('')
    def start(story:int, revision:int, key:str, tasks:BackgroundTasks):
        folder, export, ranges = episode_inputs(folder_for(database, story, revision, key))
        try:
            video_consistency.validate_installation()
        except RuntimeError as exc:
            raise HTTPException(409, str(exc)) from exc
        path = result_path(folder, export)
        with lock:
            if active:
                raise HTTPException(409, '本机已有一个评测任务正在运行。')
            data = dict(status='running', file=export['file'], done=0, total=0)
            save(path, data)
            active.add(path)
            tasks.add_task(measure, folder, export, ranges)
            return data

    return api
