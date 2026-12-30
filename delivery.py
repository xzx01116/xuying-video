"""Self-contained local storyboard export. No network or video operations."""
from html import escape
from zipfile import ZipFile
import json


def gallery(project, manifest):
    title = escape(project["title"])
    checks = [c for s in project["scenes"] for c in s["checks"]]
    retained = sum(c["retained"] for c in checks)
    blocks = []
    for scene in project["scenes"]:
        cards = []
        for shot in scene["shots"]:
            n = shot["number"]
            start = sum(item["seconds"] for item in manifest["items"] if item["number"] < n)
            name = escape(shot["frame"]["file"])
            line = escape(shot["line"]) or "（无对白）"
            cards.append(f"""<article>
<a href="{name}"><img alt="镜头 {n}" src="{name}"></a>
<div><small>SHOT {n:02}　/　{start//60:02}:{start%60:02}</small>
<h3>{escape(shot['camera'])}</h3><p>{escape(shot['motion'])}</p>
<blockquote>{line}</blockquote><details><summary>画面与声音</summary>
<p>{escape(shot['visual'])}</p><p>{escape(shot['sound'])}</p></details></div></article>""")
        blocks.append(f"""<h2>{scene['number']:02}　{escape(scene['title'])}</h2>
<p>{escape(scene['script'])}</p><section>{''.join(cards)}</section>""")
    return f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>叙影 · {title}</title>
<style>
*{{box-sizing:border-box}}body{{max-width:1340px;background:#10111a;color:#f3f2fa;margin:auto;padding:4vw;
font:15px/1.75 "Microsoft Yahei",sans-serif}}small,summary{{color:#bbafff;letter-spacing:1px}}
h1{{font-size:clamp(30px,4vw,54px);margin:4px 0}}h2{{margin:44px 0 4px}}h3{{margin:8px 0}}
p{{color:#c5c7d7;margin:6px 0 20px}}section{{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:18px}}
article{{background:#1d2030;border-radius:14px;overflow:hidden;max-width:760px}}article div{{padding:15px 20px}}
img{{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#07080f}}
blockquote{{margin:12px 0;border-left:3px solid #9581ff;padding-left:12px}}summary{{cursor:pointer}}
@media print{{body,article{{color:#111;background:white}}p,small{{color:#444}}article{{break-inside:avoid}}}}
</style><body><small>叙影　/　文字分镜与静态关键帧　·　原文版本 {project["revision"]}</small>
<h1>{title}</h1><p>{escape(project["logline"])}</p>
<b>{len(blocks)} 场　·　{len(manifest["items"])} 镜　·　计划 {manifest["duration"]} 秒　·　未提交视频任务</b>
<p>文字分镜审核保留 {retained} / {len(checks)} 条选定目标。点击图片可查看原图。</p>
{''.join(blocks)}</body></html>"""


def archive(folder, project, manifest, path):
    from frames import verify
    with ZipFile(path, "w") as out:
        out.writestr("分镜预览.html", gallery(project, manifest))
        out.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        report = dict(logline=project["logline"], cast=project["cast"], options=project["options"],
                      scenes=[{k: v for k, v in s.items() if k != "shots"} for s in project["scenes"]])
        out.writestr("storyboard.json", json.dumps(report, ensure_ascii=False, indent=2))
        for item in manifest["items"]:
            name = item["image"]
            raw = (folder / name).read_bytes()
            verify(raw)
            out.writestr(name, raw)

