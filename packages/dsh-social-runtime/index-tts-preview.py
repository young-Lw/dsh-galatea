"""Offline IndexTTS 2.5 worker. Audio travels over a private length-prefixed pipe."""
import io
import json
import os
from pathlib import Path
import sys
import wave


def load(request):
    source = Path(request["sourceRoot"])
    weights = Path(request["modelDir"])
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", MODELSCOPE_OFFLINE="1",
                      HF_HUB_DISABLE_TELEMETRY="1")

    def offline(event, args):
        if event in ("socket.connect", "socket.sendto", "socket.getaddrinfo"):
            raise RuntimeError("Offline speech synthesis")

    sys.addaudithook(offline)
    sys.path.insert(0, str(source))
    try:
        import torch
        from indextts.infer_v2_5 import IndexTTS2
        if not torch.cuda.is_available():
            raise SystemExit(3)
        free_bytes, _ = torch.cuda.mem_get_info()
        model = IndexTTS2(cfg_path=str(weights / "config.yaml"), model_dir=str(weights),
                          device="cuda:0", use_bf16=torch.cuda.is_bf16_supported(), use_cuda_kernel=False)
        if model.low_vram or free_bytes < 6 * 1024**3:
            # The speaker embedding is reused across turns. Compute it on CPU
            # when other applications already occupy much of the display GPU.
            model.semantic_model.cpu()
            model.semantic_mean = model.semantic_mean.cpu()
            model.semantic_std = model.semantic_std.cpu()
            torch.cuda.empty_cache()
            torch.set_num_threads(min(4, torch.get_num_threads()))
            encode = model.get_emb

            def encode_on_cpu(features, attention_mask):
                return encode(features.cpu(), attention_mask.cpu()).to(model.device)

            model.get_emb = encode_on_cpu
            # The acoustic decoder no longer needs GPT once its speech codes
            # exist. Keep the current stage on the GPU and reuse the same weights.
            flow = model.s2mel.models["cfm"]
            decode = flow.inference
            vocoder = model.bigvgan.cpu()
            model.bigvgan = lambda mel: vocoder(mel.cpu())

            def decode_codes(*args, **kwargs):
                model.gpt.cpu()
                torch.cuda.empty_cache()
                try:
                    return decode(*args, **kwargs)
                finally:
                    model.gpt.to(model.device)

            flow.inference = decode_codes
        return model
    except Exception as exc:
        print("VOICE_PHASE model", type(exc).__name__, file=sys.stderr, flush=True)
        raise SystemExit(3)


# Native IndexTTS order: happy, angry, sad, afraid, disgust, melancholy, surprise, calm.
STYLE_EMOTIONS = {
    "warm": [0.14, 0, 0, 0, 0, 0, 0, 0.25],
    "neutral": [0, 0, 0, 0, 0, 0, 0, 0.34],
    "happy": [0.38, 0, 0, 0, 0, 0, 0.08, 0],
    "shy": [0.04, 0, 0, 0.10, 0, 0, 0, 0.23],
    "soft": [0, 0, 0, 0, 0, 0.05, 0, 0.36],
    "teasing": [0.23, 0, 0, 0, 0, 0, 0.14, 0],
}


def render(model, request):
    import numpy as np
    import soundfile as sf
    import torch

    ref = Path(request["referencePath"])
    try:
        info = sf.info(str(ref))
        if (info.format not in ("WAV", "WAVEX") or info.channels not in (1, 2)
                or not 1 <= info.duration <= 30 or info.samplerate < 16000
                or ref.stat().st_size > 8 * 1024 * 1024):
            raise SystemExit(4)
    except (OSError, RuntimeError):
        raise SystemExit(4)
    text, lang = request["text"], request["language"]
    if lang not in ("zh", "ja", "en") or not text.strip() or len(text) > 160:
        raise SystemExit(2)
    # The upstream speaker cache uses only the filename. Invalidate it if the
    # user replaced the recording at the same path while the worker was warm.
    stat = ref.stat()
    signature = (ref, stat.st_size, stat.st_mtime_ns)
    if getattr(model, "_galatea_reference", None) != signature:
        model.cache_spk_audio_prompt = model.cache_emo_audio_prompt = None
        model._galatea_reference = signature
    with torch.inference_mode():
        rate, samples = model.infer(spk_audio_prompt=str(ref), text=text, lang=lang, output_path=None,
                                    duration_factor=1.0 / request.get("speed", 1.0),
                                    emo_vector=STYLE_EMOTIONS.get(request.get("style")))
    pcm = np.asarray(samples)
    if (rate != 22050 or pcm.dtype != np.int16 or pcm.ndim not in (1, 2)
            or pcm.ndim == 2 and pcm.shape[1] != 1 or not 0 < pcm.size <= rate * 30 or not pcm.any()):
        raise SystemExit(6)
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        wav.writeframes(pcm.astype("<i2", copy=False).tobytes())
    return out.getvalue()


if __name__ == "__main__":
    with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as audio:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
        model = None
        for line in iter(lambda: sys.stdin.buffer.readline(65536), b""):
            request = json.loads(line)
            if model is None:
                model = load(request)
            wav = b"" if request.get("warmup") else render(model, request)
            audio.write(len(wav).to_bytes(4, "big") + wav)
            audio.flush()
