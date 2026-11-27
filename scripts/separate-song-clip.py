"""Local administrator worker. Use the external GPT-SoVITS installation's UVR5.

separate-song-clip.py ENGINE SOURCE JOB_DIR SECONDS START_OR_AUTO [clip|segment|full]
"""
import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

FORMATS = {".mp3": "mp3", ".wav": "wav", ".flac": "flac", ".oga": "ogg", ".ogg": "ogg"}
class FullDurationError(ValueError):
    pass


def tool(root, name):
    return str(root / "runtime" / (name + (".exe" if os.name == "nt" else "")))


def input_duration(engine, source, fmt):
    raw = subprocess.check_output([tool(engine, "ffprobe"), "-v", "error", "-protocol_whitelist", "file",
                                   "-f", fmt, "-show_entries", "format=duration", "-of", "csv=p=0",
                                   str(source)], timeout=25)
    seconds = float(raw.strip())
    if not math.isfinite(seconds) or seconds < 3 or seconds > 3600:
        raise ValueError("Expected a 3 second to 1 hour recording")
    return seconds


def load_separator(engine):
    import torch
    torch.set_num_threads(3)
    from bsroformer import Roformer_Loader
    weights = engine/'tools/uvr5/uvr5_weights/model_bs_roformer_ep_317_sdr_12.9755.ckpt'
    return Roformer_Loader(str(weights),str(weights.with_suffix('.yaml')),"cpu",False)


def select_window(voice, rate, length, offset, automatic):
    """Choose among already separated windows; do not mistake leading silence for a guide."""
    size = min(len(voice), round(rate * length))
    maximum = len(voice) - size
    target = min(maximum, max(0, round(offset*rate)))
    candidates = {target}
    if automatic:
        candidates.update(range(0, maximum+1, max(1,rate//8)))
    best = None
    for i in candidates:
        samples = voice[i:i+size]
        hop = max(1, rate//25)
        frames = samples[:len(samples)//hop*hop].reshape(-1,hop)
        energy = np.sqrt(np.mean(frames*frames,axis=1))
        peak = np.quantile(energy,.95)
        active = np.mean(energy > max(.007,peak*.10))
        if peak < .012 or active < .23:
            continue
        edges = (energy[0]+energy[-1]) / max(peak,.012)
        score = float(active - .12*min(edges,3) - .008*abs(i-target)/rate)
        if best is None or score > best[0]:
            best = (score,i)
    return None if best is None else (best[1],size)


def prepare(engine, source, job, seconds, start, mode="clip"):
    fmt = FORMATS.get(source.suffix.lower())
    limits = {"clip": 30, "segment": 90, "full": 360}
    if mode not in limits or not source.is_file() or not fmt or not job.is_dir() or not 3 <= seconds <= limits[mode]:
        raise ValueError("Invalid recording, output or sample length")
    outputs = ["guide.wav","backing.wav","selection.json"]
    if any(os.path.lexists(job/name) for name in outputs):
        raise FileExistsError("Output already exists")
    full = mode == "full"
    automatic = not full and start == "auto"
    if full:
        if start != "auto":
            raise ValueError("Full recording has an offset")
        anchors = [0]
    else:
        duration = input_duration(engine,source,fmt)
        begin = duration*.30 if automatic else float(start)
        if not math.isfinite(begin) or begin < 0 or (not automatic and begin >= duration-2.99):
            raise ValueError("Start outside recording")
        seconds = min(seconds,duration if automatic else duration-begin)
        anchors = [min(begin,duration-seconds)]
        if automatic:
            alternate=min(duration*.60,duration-seconds)
            if alternate > anchors[0]+seconds:
                anchors.append(alternate)

    os.environ.update(CUDA_VISIBLE_DEVICES="-1",HF_HUB_OFFLINE="1",OMP_NUM_THREADS="3",MKL_NUM_THREADS="3")
    os.chdir(engine)
    sys.path[:0] = [str(engine),str(engine/'tools/uvr5'),str(engine/'GPT_SoVITS')]
    separator = None
    for anchor in anchors:
        if full:
            left,seek = 0,[]
            # Count decoded, resampled audio from the start through EOF.
            # The one guard sample distinguishes an exact-limit recording
            # from a longer recording. Container durations can be estimates.
            frame_limit = limits[mode]*44100
            window = ['-af','aresample=44100,atrim=end_sample='+str(frame_limit+1)]
        else:
            left = max(0,anchor-(3 if automatic else 1))
            right = min(duration,anchor+seconds+(4 if automatic else 1))
            seek,window = ['-ss',str(left)],['-t',str(right-left)]
        with tempfile.TemporaryDirectory(dir=job,prefix='extract-') as tmp:
            work=Path(tmp)
            source_clip = work/'source.wav'
            subprocess.run([tool(engine,'ffmpeg'),'-nostdin','-v','error','-protocol_whitelist','file',
                            *seek,'-f',fmt,'-i',str(source),*window,'-vn',
                            '-map','0:a:0','-ac','2','-ar','44100','-c:a','pcm_s16le',str(source_clip)],
                           check=True,timeout=45)
            decoded = sf.info(source_clip)
            if full and decoded.frames > frame_limit:
                raise FullDurationError("Decoded recording exceeds six minutes")
            if decoded.samplerate != 44100 or decoded.frames < 44100*2.99:
                raise ValueError("Incomplete decoded recording")
            if separator is None:
                separator = load_separator(engine)
            vocals,others=work/'vocals',work/'others'
            vocals.mkdir();others.mkdir()
            separator._path_audio_(str(source_clip),str(others),str(vocals),'wav')
            voice,sr=sf.read(vocals/'source_vocals.wav',always_2d=True,dtype='float32')
            bed,sr_b=sf.read(others/'source_other.wav',always_2d=True,dtype='float32')
            if sr!=44100 or sr_b!=sr or len(bed)!=len(voice) or len(voice)<sr*2.99:
                raise ValueError("Incomplete, mismatched stems")
            voice=np.mean(voice,axis=1)
            if full:
                if abs(len(voice)-decoded.frames)>sr//4 or np.max(np.abs(voice)) < .012:
                    raise ValueError("Incomplete or silent full-length vocal stem")
                where=(0,len(voice))
            else:
                where=select_window(voice,sr,seconds,anchor-left,automatic)
            if where is None:
                continue
            first,frames=where
            fade=np.ones(frames,dtype=np.float32)
            n=min(sr//25,frames//2)
            fade[:n]=np.linspace(0,1,n);fade[-n:]=np.linspace(1,0,n)
            sf.write(work/outputs[0],voice[first:first+frames]*fade,sr,subtype="PCM_16")
            sf.write(work/outputs[1],bed[first:first+frames]*fade[:,None],sr,subtype="PCM_16")
            selection={"start":round(left+first/sr,4),"seconds":round(frames/sr,4)}
            (work/outputs[2]).write_text(json.dumps(selection),encoding='utf8')
            for name in outputs:
                os.rename(work/name,job/name)
            return selection
    raise ValueError("No usable separated voice in selected window")


if __name__ == "__main__":
    if len(sys.argv) not in (6,7):
        raise SystemExit(__doc__)
    engine,source,job=(Path(arg).resolve(strict=True) for arg in sys.argv[1:4])
    try:
        print(json.dumps(prepare(engine,source,job,float(sys.argv[4]),sys.argv[5],sys.argv[6] if len(sys.argv)==7 else "clip")))
    except FullDurationError as exc:
        print(exc,file=sys.stderr)
        sys.exit(4)
