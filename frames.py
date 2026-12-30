"""Still-frame generation. This module never submits a video job."""
import base64
import re
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from PIL import Image, UnidentifiedImageError
import win32crypt
from storyboard import character_notes


def prompt_for(project, scene, shot, reference_look=None):
    visual = re.split(r"[，。；\n]*(?:画面后期|后期叠加|后期补入|可在后期|为.{0,18}预留可读区域)", shot["visual"], maxsplit=1)[0]
    roles = "；".join(a["name"] + "：" + a["look"] for a in character_notes(project, scene)
                     if a["name"] in shot["visual"])
    if reference_look:
        roles = reference_look
    return (f"原创电影单幅剧照，16:9 横向构图，{project['options']['style']}。"
            f"景别：{shot['camera']}。拍摄环境：{scene['setting']}。关键帧：{visual}。"
            f"角色设定（只画本镜明确入画的人，切勿添加其他角色）：{roles}。"
            "不复刻已有电影造型，人物自然，服饰符合年代，保持光向、五官、发型和服装连贯。"
            "如有参考图仅参考同一角色造型或同一场地，不照抄构图。所有后期字幕、人物名牌及地图上的可读字迹都留给后期。只画本镜可见人物和明确写出的道具。无字幕、无拼贴、无边框、无水印。")


def verify(data):
    if len(data) > 24 * 1024 * 1024:
        raise RuntimeError("单张关键帧超过 24 MB。")
    try:
        with Image.open(BytesIO(data), formats=("PNG", "JPEG", "WEBP")) as img:
            width, height = img.size
            fmt = img.format
            img.verify()
        if width * height > 24000000 or min(width, height) < 320:
            raise RuntimeError("图片尺寸不适合作为关键帧。")
        with Image.open(BytesIO(data)) as img:
            img.load()
    except (OSError, UnidentifiedImageError, ValueError, Image.DecompressionBombError) as exc:
        raise RuntimeError("无法解码关键帧，请使用完整的 PNG、JPEG 或 WebP 图片。") from exc
    return width, height, fmt.lower()


def attach(folder, shot, data, provider, prompt, reference=None):
    width, height, ext = verify(data)
    name = f"shot-{shot['number']:03d}-{uuid4().hex[:12]}.{ext}"
    (folder / name).write_bytes(data)
    if shot.get("frame"):
        shot.setdefault("versions", []).append(shot["frame"])
    shot["frame"] = dict(file=name, width=width, height=height, provider=provider, bytes=len(data),
                         prompt=prompt, reference=reference)


def image_request(config, prompt, reference=None):
    base, model, secret = config
    headers = {}
    if secret:
        try:
            token = win32crypt.CryptUnprotectData(secret, None, None, None, 1)[1].decode()
        except Exception as exc:
            raise RuntimeError("当前账户无法读取图像密钥，请重新保存图像模型配置。") from exc
        headers["Authorization"] = "Bearer " + token
    ark = (urlsplit(base).hostname or "").endswith(".volces.com")
    payload = dict(model=model, prompt=prompt, size="2560x1440" if ark else "1536x1024",
                   response_format="url")
    if ark:
        payload.update(watermark=False)
        if reference:
            encoding = "jpeg" if reference.suffix == ".jpeg" else reference.suffix[1:]
            payload["image"] = f"data:image/{encoding};base64," + base64.b64encode(reference.read_bytes()).decode()
    try:
        response = httpx.post(base + "/images/generations", json=payload, headers=headers,
                              timeout=httpx.Timeout(260, connect=18), follow_redirects=False)
        if response.status_code != 200:
            error = f"图像接口返回 HTTP {response.status_code}"
            try:
                code = str(response.json()["error"]["code"])
                if code.replace(".", "").replace("_", "").isalnum():
                    error += " · " + code[:80]
            except (KeyError, ValueError, TypeError):
                pass
            raise RuntimeError(error + "。请检查模型权限、额度和提示词。")
        item = response.json()["data"][0]
        if item.get("b64_json"):
            return base64.b64decode(item["b64_json"], validate=True)
        url = item["url"]
        if urlsplit(url).scheme != "https":
            raise RuntimeError("图片下载地址必须为 HTTPS。")
        # Do not forward model credentials to the storage host.
        with httpx.stream("GET", url, timeout=90, follow_redirects=False) as download:
            download.raise_for_status()
            raw = bytearray()
            for chunk in download.iter_bytes():
                raw.extend(chunk)
                if len(raw) > 24 * 1024 * 1024:
                    raise RuntimeError("关键帧文件过大。")
            return bytes(raw)
    except httpx.HTTPError as exc:
        raise RuntimeError("图像请求或文件下载失败，请检查网络后单独重试该镜。") from exc
    except (KeyError, ValueError, IndexError, TypeError) as exc:
        raise RuntimeError("图像接口没有返回可用图片，请检查模型输出。") from exc


def character_reference(folder, project, scene, shot):
    """Match a visible character and form before choosing its framing reference."""
    visual = shot["visual"]
    scene_names = set(scene["cast"])
    assets = project.get("character_assets", [])
    # Resolve visual forms first. A statue shot may say only “金像” without the actor name.
    for actor in assets:
        names = {name for name in [actor["name"], *actor["aliases"]] if name}
        if not names & scene_names:
            continue
        for form in actor.get("forms", []):
            gold_statue = "金" in form and "神像" in form and "金像" in visual
            if form in visual or gold_statue:
                choices = [v for v in actor.get("versions", [])
                           if v.get("alternate") and v.get("form") == form]
                if choices:
                    return choose_reference(folder, shot, actor, choices[-1])
    for actor in assets:
        names = {name for name in [actor["name"], *actor["aliases"]] if name}
        if names & scene_names and any(name in visual for name in names):
            primary = actor.get("frame")
            if primary:
                return choose_reference(folder, shot, actor, primary)
    return None


def choose_reference(folder, shot, actor, portrait):
    camera = shot["camera"]
    visual = shot["visual"]
    view = ""
    if any(term in visual for term in ("背影", "背对镜头", "从背后")):
        view = "右侧背面"
    elif any(term in camera for term in ("全景", "远景", "全身")):
        view = "左侧正面"
    elif "侧面" in camera or "侧拍" in camera:
        view = "中间侧面"
    root = folder.parent / "characters"
    sheet = next((f for f in reversed(actor.get("versions", []))
                  if f.get("view") == "三视图" and f.get("reference") == portrait["file"]
                  and (root / f["file"]).is_file()), None)
    frame = sheet if view and sheet else portrait
    path = root / frame["file"]
    if not path.is_file():
        return None
    form = portrait.get("form") or actor["name"]
    if frame is sheet:
        instruction = f"参考图是{form}的三视图，只采用{view}的造型依据。成图为一个镜头，严禁复刻三栏或重复角色。"
    else:
        instruction = f"参考图只用于锁定{form}的面部与衣饰或铸造材质，人物位置和动作按分镜安排。"
    details = actor.get("form_details", {}).get(form, {})
    look = details.get("appearance", actor.get("appearance", ""))
    design = details.get("design", actor.get("design", ""))
    return path, f'角色库/{actor["name"]}/{form}/{frame["file"]}', instruction, f"{form}。{look}。{design}"


def generate(folder: Path, project, scene, shot, config):
    prompt = prompt_for(project, scene, shot)
    # A scene can span different decades and characters. Avoid contaminating a cut
    # to an unrelated location with the previous shot's subjects.
    actors = [c["name"] for c in character_notes(project, scene) if c["name"] in shot["visual"]]
    reference = next((s["frame"]["file"] for s in reversed(scene["shots"])
                      if s["number"] < shot["number"] and s["frame"]
                      and any(name in s["visual"] for name in actors)
                      and not ("少年" in s["visual"] and "中年" in shot["visual"])
                      and (folder / s["frame"]["file"]).is_file()), None)
    reference_path=folder / reference if reference else None
    matched = character_reference(folder, project, scene, shot)
    if matched:
        reference_path, reference, direction, look = matched
        prompt = prompt_for(project, scene, shot, reference_look=look) + direction
    data = image_request(config, prompt, reference_path)
    attach(folder, shot, data, config[1], prompt, reference)

