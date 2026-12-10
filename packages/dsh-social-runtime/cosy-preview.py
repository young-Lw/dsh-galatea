"""Render one local CosyVoice 3 request. Stdout carries only a PCM16 WAV."""
import io
import faulthandler
import json
import os
from pathlib import Path
import random
import re
import sys
import unicodedata
import wave


def configure(request):
    cache = Path(request["cacheDir"])
    for variable, child in (("HF_HOME", "hf"), ("MODELSCOPE_CACHE", "ms"),
                            ("MPLCONFIGDIR", "mpl"), ("TORCH_HOME", "torch"),
                            ("NUMBA_CACHE_DIR", "numba"), ("GDOWN_CACHE_DIR", "gdown")):
        os.environ[variable] = str(cache / child)
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", MODELSCOPE_OFFLINE="1",
                      HF_HUB_DISABLE_TELEMETRY="1", OMP_NUM_THREADS="4", MKL_NUM_THREADS="4")
    if request["device"] == "cpu":
        os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    source = Path(request["sourceRoot"])
    if not ((source / "cosyvoice/cli/cosyvoice.py").is_file()
            and (Path(request["modelDir"]) / "cosyvoice3.yaml").is_file()):
        raise SystemExit(3)
    sys.path[:0] = [str(source), str(source / "third_party/Matcha-TTS")]
    if request.get("packageDir"):
        sys.path.insert(0, request["packageDir"])
    # The optional fused attention extension in some Windows installs is GPU-only.
    # Use the same native PyTorch attention path as the local reference auditions.
    sys.modules["flash_attn"] = None

    def offline(event, args):
        if event in ("socket.connect", "socket.sendto", "socket.getaddrinfo"):
            raise RuntimeError("Offline audition")
    sys.addaudithook(offline)


def chinese_digits(match):
    digits = "零一二三四五六七八九"
    sign, whole, decimals, punctuation = match.groups()
    if len(whole) > 4 or whole.startswith("0"):
        spoken = "".join(digits[int(c)] for c in whole)
    else:
        spoken = ""
        pending_zero = False
        for position, c in enumerate(whole):
            if c == "0":
                pending_zero = True
                continue
            if pending_zero:
                spoken += "零"
                pending_zero = False
            place = len(whole) - position - 1
            spoken += digits[int(c)] + ("", "十", "百", "千")[place]
        if spoken.startswith("一十"):
            spoken = spoken[1:]
    fraction = ("点" + "".join(digits[int(c)] for c in decimals)) if decimals else ""
    return {"-": "负", "+": "正", "": ""}[sign] + spoken + fraction + punctuation


def target_text(text, language):
    normalized = unicodedata.normalize("NFKC", text).strip()
    if language == "zh":
        if any(unicodedata.name(c, "").startswith("CJK UNIFIED IDEOGRAPH") for c in text):
            return text
        # With the model's text frontend disabled, a stand-alone number has no
        # language context. Write its reading; keep leading zeros in digit strings.
        number = re.fullmatch(r"([+-]?)([0-9]+)(?:\.([0-9]+))?([.!?。…,，~]*)", normalized)
        if number:
            return chinese_digits(number)
        if re.fullmatch(r"[A-Z][A-Z0-9]{0,9}[.!?。…~]*", normalized):
            return normalized
        raise SystemExit(2)
    if language == "en":
        outer = re.sub(r'“[^”]*”|「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|`[^`]*`', ' ', normalized)
        visible = outer if any(c.isalnum() for c in outer) else normalized
        han = sum(unicodedata.name(c, "").startswith("CJK UNIFIED IDEOGRAPH") for c in visible)
        words = re.findall(r"[a-zA-Z]+", visible)
        if (not re.search(r"[a-zA-Z0-9]", visible) or re.search(r"[\u3040-\u30ff]", visible)
                or han and (len(words) < 3 or len(words) < han)):
            raise SystemExit(2)
        return normalized
    if language != "ja":
        raise SystemExit(2)
    if not any(c.isalnum() for c in normalized):
        raise SystemExit(2)
    # The v3 Japanese example uses spaced katakana readings. Preserve authored
    # katakana and punctuation directly; natural kanji/kana uses a local lexicon.
    if all("\u30a0" <= c <= "\u30ff" or c.isspace() or unicodedata.category(c).startswith("P") for c in normalized):
        return normalized
    try:
        import pyopenjtalk
        if not Path(os.fsdecode(pyopenjtalk.OPEN_JTALK_DICT_DIR)).is_dir():
            raise SystemExit(5)
        tokens = pyopenjtalk.run_frontend(normalized)
    except (ImportError, OSError, RuntimeError):
        raise SystemExit(5)
    readings = []
    for token in tokens:
        word = token["string"]
        if token["pos"] == "記号":
            readings.append(word)
        else:
            reading = token["pron"].replace("’", "")
            if reading in ("", "*"):
                raise SystemExit(2)
            readings.append(reading)
    return " ".join(readings)


def load_model(request):
    configure(request)
    try:
        import torch
        from cosyvoice.cli.cosyvoice import AutoModel
    except (ImportError, OSError) as exc:
        category = "MemoryPressure" if getattr(exc, "winerror", None) in (8, 14, 1455) else type(exc).__name__
        print("COSY_PHASE imports", category, file=sys.stderr, flush=True)
        raise SystemExit(3)
    torch.set_num_threads(4)
    torch.set_num_interop_threads(1)
    if request["device"] == "cuda" and not torch.cuda.is_available():
        print("COSY_PHASE cuda unavailable", file=sys.stderr, flush=True)
        raise SystemExit(3)
    try:
        model = AutoModel(model_dir=request["modelDir"], fp16=False, load_vllm=False, load_trt=False)
    except Exception as exc:
        category = "MemoryPressure" if isinstance(exc, MemoryError) or getattr(exc, "winerror", None) in (8, 14, 1455) else type(exc).__name__
        print("COSY_PHASE model", category, file=sys.stderr, flush=True)
        raise SystemExit(3)
    if model.__class__.__name__ != "CosyVoice3" or model.sample_rate != 24000:
        raise SystemExit(3)
    return model


STYLE_INSTRUCTIONS = {
    "warm": "请用自然、温和的语气说。",
    "neutral": "请用平静、日常的语气说。",
    "happy": "请用开心、略带雀跃的语气说。",
    "shy": "请用稍微害羞、但自然的语气说。",
    "soft": "请用轻柔、放松的语气说。",
    "teasing": "请用俏皮、稍带笑意的语气说。",
}


def render(request, model):
    import numpy as np
    import soundfile as sf
    import torch
    from cosyvoice.utils.frontend_utils import spell_out_number

    text = target_text(request["text"], request["language"])
    if not text.strip() or len(text) > 1000:
        raise SystemExit(2)
    ref = Path(request["referencePath"])
    try:
        if not ref.is_file() or ref.stat().st_size > 8 * 1024 * 1024:
            raise SystemExit(4)
        info = sf.info(ref)
        if (info.format not in ("WAV", "WAVEX") or not 1 <= info.duration <= 30
                or info.samplerate < 16000 or info.channels not in (1, 2)):
            raise SystemExit(4)
    except (OSError, RuntimeError):
        raise SystemExit(4)
    if request["language"] == "en":
        text = spell_out_number(text, model.frontend.inflect_parser)
    random.seed(817)
    np.random.seed(817)
    torch.manual_seed(817)
    with torch.inference_mode():
        options = dict(stream=False, speed=request.get("speed", 1.0), text_frontend=False)
        instruction = STYLE_INSTRUCTIONS.get(request.get("style"))
        prompt = "You are a helpful assistant."
        if instruction:
            result = list(model.inference_instruct2(text, prompt + " " + instruction + "<|endofprompt|>", str(ref), **options))
        else:
            result = list(model.inference_cross_lingual(prompt + "<|endofprompt|>" + text, str(ref), **options))
    if len(result) != 1:
        raise SystemExit(6)
    samples = result[0]["tts_speech"].detach().cpu().numpy().reshape(-1)
    if (not 0 < len(samples) <= 30 * model.sample_rate or not np.isfinite(samples).all()
            or np.max(np.abs(samples)) < 1e-4):
        raise SystemExit(6)
    pcm = np.clip(np.rint(samples * 32768), -32768, 32767).astype("<i2")
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setparams((1, 2, model.sample_rate, 0, "NONE", "not compressed"))
        wav.writeframes(pcm.tobytes())
    return output.getvalue()


if __name__ == "__main__":
    faulthandler.enable()
    # Native dependencies can print to file descriptor 1, so isolate it before
    # importing them. No intermediary file contains the reference or spoken text.
    with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as audio:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
        if "--chat" in sys.argv:
            model = None
            for line in iter(lambda: sys.stdin.buffer.readline(65536), b""):
                request = json.loads(line)
                if model is None:
                    model = load_model(request)
                wav = b"" if request.get("warmup") else render(request, model)
                audio.write(len(wav).to_bytes(4, "big"))
                audio.write(wav)
                audio.flush()
        else:
            request = json.loads(sys.stdin.buffer.read(65536))
            audio.write(render(request, load_model(request)))
