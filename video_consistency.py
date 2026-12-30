"""Measure ViCLIP shot-pair consistency on a locally assembled episode."""
from functools import lru_cache
from itertools import combinations
import json
import math
import os
from pathlib import Path
import re
from statistics import mean
import sys

from video_assembly import run

MODEL = 'OpenGVLab/ViCLIP-B-16-hf'
SAMPLE_COUNT = 8
CUT_THRESHOLD = 0.26
FRAME_SIZE = 224
FRAME_BATCH = 80  # FFmpeg 8.x 的表达式解析器对超长 select 表达式有词元上限，抽帧需按批拆分。


def model_directory():
    default = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'DDWStudio' / 'models' / 'viclip'
    return Path(os.environ.get('DDW_VICLIP_MODEL_DIR', str(default)))


def validate_installation():
    from importlib.util import find_spec

    if not all(find_spec(name) for name in ('torch', 'safetensors', 'numpy', 'timm', 'einops')):
        raise RuntimeError('请先安装 ViCLIP 评测依赖（requirements-eval.txt）。')
    directory = model_directory()
    if not all((directory / name).is_file() for name in ('viclip_vision.py', 'model.safetensors', 'revision.txt')):
        raise RuntimeError(f'ViCLIP 权重尚未安装到 {directory}。')


@lru_cache(maxsize=1)
def encoder():
    from importlib.util import module_from_spec, spec_from_file_location
    from safetensors import safe_open
    import torch

    torch.set_num_threads(min(6, os.cpu_count() or 1))
    directory = model_directory().resolve()
    spec = spec_from_file_location('ddw_viclip_vision', directory / 'viclip_vision.py')
    vision = module_from_spec(spec)
    sys.modules[spec.name] = vision
    try:
        spec.loader.exec_module(vision)
    except Exception:
        sys.modules.pop(spec.name, None)
        raise
    model = vision.clip_joint_b16(num_frames=SAMPLE_COUNT)
    prefix = 'vision_encoder.'
    with safe_open(directory / 'model.safetensors', framework='pt', device='cpu') as weights:
        model.load_state_dict({key[len(prefix):]: weights.get_tensor(key)
                               for key in weights.keys() if key.startswith(prefix)})
    return model.eval()


def find_shots(file, scene_ranges):
    info = json.loads(run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
                                     'stream=nb_frames,r_frame_rate', '-of', 'json', str(file)]))['streams'][0]
    numerator, denominator = map(int, info['r_frame_rate'].split('/'))
    fps = numerator / denominator
    frame_count = int(info['nb_frames'])
    raw = run('ffmpeg', ['-nostdin', '-v', 'error', '-i', str(file), '-an', '-vf',
                        f"scale=320:-2,select='gt(scene,{CUT_THRESHOLD})',metadata=mode=print:key=lavfi.scene_score:file=-",
                        '-f', 'null', '-'], timeout=180).decode('ascii', errors='replace')
    cuts = sorted({round(float(stamp) * fps) for stamp in re.findall(r'pts_time:([\d.]+)', raw)})
    boundaries = [0]
    for _, _, end in scene_ranges[:-1]:
        expected = round(end * fps)
        closest = min(cuts, key=lambda frame: abs(frame - expected), default=expected)
        edge = closest if abs(closest - expected) <= round(fps * 0.30) else expected
        if not boundaries[-1] < edge < frame_count:
            raise RuntimeError('场景边界与视频不匹配。请重新拼接当前成片。')
        boundaries.append(edge)
    boundaries.append(frame_count)

    shots = []
    min_frames = max(SAMPLE_COUNT, round(fps * 0.40))
    for (scene, _, _), start, end in zip(scene_ranges, boundaries, boundaries[1:]):
        edges = [start]
        for cut in cuts:
            if cut - edges[-1] >= min_frames and end - cut >= min_frames:
                edges.append(cut)
        edges.append(end)
        shots.extend((scene, a, b) for a, b in zip(edges, edges[1:]))
    return fps, shots


def sample_frames(file, shots):
    import numpy as np

    indices = [tuple(min(end - 1, start + int((end - start) * (i + 0.5) / SAMPLE_COUNT))
                     for i in range(SAMPLE_COUNT)) for _, start, end in shots]
    unique = sorted({frame for frames in indices for frame in frames})
    # Feed the filter graph through a file, and split the plan into batches so each select
    # expression stays within FFmpeg's parser token limit while covering all sampled frames.
    from tempfile import TemporaryDirectory
    with TemporaryDirectory() as temp:
        images = {}
        for batch_index, offset in enumerate(range(0, len(unique), FRAME_BATCH)):
            batch = unique[offset:offset + FRAME_BATCH]
            graph = Path(temp) / f'frames-{batch_index}.ffgraph'
            terms = '+'.join(f'eq(n,{frame})' for frame in batch)
            graph.write_text(f"[0:v]select='{terms}',scale={FRAME_SIZE}:{FRAME_SIZE}:flags=bilinear[out]", encoding='ascii')
            raw = run('ffmpeg', ['-nostdin', '-v', 'error', '-i', str(file), '-filter_complex_script', str(graph),
                                '-map', '[out]', '-an', '-fps_mode', 'passthrough', '-threads', '1',
                                '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], timeout=180)
            frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, FRAME_SIZE, FRAME_SIZE, 3)
            if len(frames) != len(batch):
                raise RuntimeError('实际解码帧数与采样计划不一致。')
            images.update(zip(batch, frames))
    return (np.stack([images[frame] for frame in segment]) for segment in indices)


def score_pairs(features, scenes):
    vectors = [tuple(float(x) for x in feature) for feature in features]
    if len(vectors) != len(scenes) or not vectors or len({len(v) for v in vectors}) != 1:
        raise RuntimeError('镜头特征和场景编号不匹配。')
    lengths = [math.sqrt(sum(x*x for x in v)) for v in vectors]
    if any(not math.isfinite(length) or length == 0 for length in lengths):
        raise RuntimeError('ViCLIP 返回了无效的镜头特征。')
    within, between = [], []
    for a, b in combinations(range(len(vectors)), 2):
        similarity = sum(x*y for x,y in zip(vectors[a], vectors[b])) / (lengths[a]*lengths[b])
        values = within if scenes[a] == scenes[b] else between
        values.append(max(-1.0, min(1.0, similarity)))
    return {metric: {'value': mean(values) if values else None, 'pairs': len(values)}
            for metric, values in [('cc', between), ('ic', within), ('gc', within + between)]}


def evaluate(file, scene_ranges, progress):
    import numpy as np
    import torch

    fps, shots = find_shots(file, scene_ranges)
    progress(0, len(shots))
    model = encoder()
    rgb_mean = np.array([.485, .456, .406], dtype=np.float32)
    rgb_std = np.array([.229, .224, .225], dtype=np.float32)
    features = []
    for index, frames in enumerate(sample_frames(file, shots), 1):
        normalized = ((frames.astype(np.float32) / 255.0 - rgb_mean) / rgb_std).transpose(3, 0, 1, 2)
        tensor = torch.from_numpy(normalized.copy()).unsqueeze(0)
        with torch.inference_mode():
            features.append(model(tensor)[0].float().cpu().tolist())
        progress(index, len(shots))
    return {'metrics': score_pairs(features, [s[0] for s in shots]), 'shots': len(shots), 'scenes': len(scene_ranges),
            'segments': [{'scene': s, 'start': a / fps, 'end': b / fps} for s, a, b in shots],
            'evaluator': MODEL, 'revision': (model_directory() / 'revision.txt').read_text(encoding='ascii').strip(),
            'sampling': f'FFmpeg 硬切阈值 {CUT_THRESHOLD}；每镜头均匀抽取 {SAMPLE_COUNT} 帧；RGB 224 × 224'}
