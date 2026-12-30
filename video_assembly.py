"""Local MP4 assembly, with optional recorded/imported dialogue per clip."""
import json
import math
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

FORMATS = "mov,mp3,wav,matroska,webm,ogg,flac,aac"


def run(tool, args, timeout=90, cwd=None):
    binary = shutil.which(tool)
    if not binary:
        raise RuntimeError("请安装 FFmpeg 和 FFprobe 并加入 PATH。")
    try:
        result = subprocess.run([binary, *args], capture_output=True, timeout=timeout, cwd=cwd,
                                creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        result.check_returncode()
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError("媒体处理失败，请检查文件格式、时长和磁盘空间。") from exc
    return result.stdout


def probe(path, media):
    info=json.loads(run("ffprobe",["-v","error","-protocol_whitelist","file,pipe",
                                  "-format_whitelist",FORMATS,"-show_format","-show_streams","-of","json",str(path)],30))
    duration=float(info["format"].get("duration") or 0)
    kinds={s["codec_type"] for s in info["streams"]}
    if media not in kinds or not math.isfinite(duration) or not 0<duration<=600:
        raise RuntimeError("文件缺少有效的媒体轨道或时长超过十分钟。")
    return duration


def has_audio(path):
    info=json.loads(run("ffprobe",["-v","error","-protocol_whitelist","file,pipe",
                                  "-format_whitelist",FORMATS,"-show_streams","-of","json",str(path)],30))
    return any(s.get("codec_type")=="audio" for s in info["streams"])


def join(folder, clips, output):
    """Normalize clips to the same format, trim and concatenate in confirmed order."""
    with TemporaryDirectory(dir=folder) as tmp:
        staged=Path(tmp)
        entries=[]
        for i,clip in enumerate(clips):
            name=f"part-{i:03d}.mp4"
            source=folder/clip["file"]
            trim=min(clip["seconds"],clip["actual"])
            inputs=["-i",str(source)]
            if clip.get("voice"):
                voice=clip["voice"]
                inputs+=["-protocol_whitelist","file,pipe","-format_whitelist",FORMATS,"-i",str(folder/voice["file"])]
                delay=round(1000*voice["offset"])
                audio=["-af",f"adelay={delay}:all=1,apad"]
                amap="1:a:0"
            elif has_audio(source):
                audio=[]
                amap="0:a:0"
            else:
                inputs+=["-f","lavfi","-i","anullsrc=r=48000:cl=stereo"]
                audio=[]
                amap="1:a:0"
            run("ffmpeg",["-nostdin","-v","error","-y",*inputs,"-t",str(trim),
                "-map","0:v:0","-map",amap,"-vf",
                "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24",
                *audio,"-c:v","libx264","-threads","4","-preset","fast","-pix_fmt","yuv420p",
                "-ar","48000","-ac","2","-c:a","aac","-b:a","160k",str(staged/name)])
            entries.append(f"file '{name}'")
        manifest=staged/"clips.txt"
        manifest.write_text("\n".join(entries)+"\n",encoding="ascii")
        temporary=output.with_suffix(".tmp.mp4")
        try:
            run("ffmpeg",["-nostdin","-v","error","-y","-f","concat","-safe","1","-i",str(manifest),
                          "-c","copy","-movflags","+faststart",str(temporary)],180)
            duration=probe(temporary,"video")
            temporary.replace(output)
            return duration
        finally:
            temporary.unlink(missing_ok=True)

