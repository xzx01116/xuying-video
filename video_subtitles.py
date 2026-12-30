"""Local dialogue transcription and burn-in for generated video clips."""
import os
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory

from video_assembly import has_audio, probe, run


@lru_cache(maxsize=1)
def speech_model():
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise RuntimeError('请先安装 requirements.txt 中的 faster-whisper 字幕识别依赖。') from exc

    default_dir = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'DDWStudio' / 'models' / 'faster-whisper-base'
    model_dir = Path(os.environ.get('DDW_SUBTITLE_MODEL_DIR', str(default_dir)))
    if not (model_dir / 'model.bin').is_file():
        raise RuntimeError(f'请将 faster-whisper-base 模型下载到 {model_dir}。')
    return WhisperModel(str(model_dir), device='cpu', compute_type='int8', cpu_threads=4, local_files_only=True)


def transcribe(source, duration):
    if not has_audio(source):
        return []
    cues = []

    def append(start, end, text):
        start = round(max(start, cues[-1]['end'] if cues else 0), 2)
        end = round(min(duration, end), 2)
        if end > start and text.strip():
            cues.append(dict(start=start, end=end, text=text.strip()[:240]))

    model = speech_model()
    segments, _ = model.transcribe(str(source), language='zh', word_timestamps=True, vad_filter=True,
                                  vad_parameters={'min_silence_duration_ms': 320, 'speech_pad_ms': 120},
                                  condition_on_previous_text=False)
    for segment in segments:
        if not segment.words:
            append(segment.start, segment.end, segment.text)
            continue
        start = segment.words[0].start
        end = start
        text = ''
        for word in segment.words:
            if text and (word.start - end > 0.45 or len(text) >= 22 or text.endswith(('。', '！', '？', '；'))):
                append(start, end, text)
                start, text = word.start, ''
            text += word.word
            end = word.end
        append(start, end, text)
    return cues


def ass_time(value):
    minutes, centiseconds = divmod(round(value * 100), 6000)
    hours, minutes = divmod(minutes, 60)
    return f'{hours}:{minutes:02d}:{centiseconds // 100:02d}.{centiseconds % 100:02d}'


ASS_HEADER = '''[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Dialogue,Microsoft YaHei,38,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,72,72,45,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
'''


def render(source, output, cues):
    with TemporaryDirectory(dir=output.parent) as temp:
        folder = Path(temp)
        staged = folder / 'subtitled.mp4'
        lines = []
        for cue in cues:
            text = cue['text'].translate(str.maketrans({'{': '｛', '}': '｝', '\\': '＼'}))
            text = r'\N'.join(text.splitlines())
            lines.append(f"Dialogue: 0,{ass_time(cue['start'])},{ass_time(cue['end'])},Dialogue,,0,0,0,,{text}")
        (folder / 'cues.ass').write_text(ASS_HEADER + '\n'.join(lines) + '\n', encoding='utf-8-sig')
        run('ffmpeg', ['-nostdin', '-v', 'error', '-i', str(source.resolve()), '-vf', 'ass=cues.ass',
                       '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-threads', '4', '-preset', 'fast',
                       '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', str(staged)],
            timeout=120, cwd=folder)
        duration = probe(staged, 'video')
        os.replace(staged, output)
        return duration
