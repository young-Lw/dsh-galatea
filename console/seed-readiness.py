"""Inspect the local Seed-VC v1 singing environment without loading a model."""
import importlib.util
import json
import re
import sys
from pathlib import Path


def cache_snapshot(cache, repo):
    if not isinstance(repo, str) or not re.fullmatch(r"[\w.-]+/[\w.-]+", repo):
        return None
    root = cache / ("models--" + repo.replace("/", "--"))
    try:
        ref = (root / "refs/main").read_text().strip()
    except OSError:
        return None
    return root / "snapshots" / ref if re.fullmatch(r"[0-9a-f]{40}", ref) else None


def present(file):
    return file is not None and file.is_file() and file.stat().st_size > 0


def check(config_path):
    import yaml
    cfg = json.loads(config_path.read_text(encoding="utf-8-sig"))
    base = Path.cwd()
    cache = base / "checkpoints"
    issues = []
    missing = [m for m in ("torch","torchaudio","librosa","transformers","soundfile","huggingface_hub","munch")
               if importlib.util.find_spec(m) is None]
    if missing:
        issues.append("歌唱 Python 缺少依赖：" + "、".join(missing))
    if cfg.get("checkpoint") or cfg.get("modelConfig"):
        weights = config_path.parent / cfg["checkpoint"]
        model_config = config_path.parent / cfg["modelConfig"]
    else:
        model = cache_snapshot(cache,"Plachta/Seed-VC")
        weights = model and model / "DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema_v2.pth"
        model_config = model and model / "config_dit_mel_seed_uvit_whisper_base_f0_44k.yml"
    if not present(weights):
        issues.append("缺少歌声转换主权重（V1、44.1 kHz、F0）")
    if not present(model_config):
        issues.append("缺少歌声转换模型配置")
    else:
        spec = yaml.safe_load(model_config.read_text(encoding="utf-8"))["model_params"]
        whisper = cache_snapshot(cache/"hf_cache",spec["speech_tokenizer"].get("name"))
        vocoder = cache_snapshot(cache/"hf_cache",spec["vocoder"].get("name"))
        if spec["speech_tokenizer"].get("type") != "whisper" or spec["vocoder"].get("type") != "bigvgan":
            issues.append("这个模型配置超出当前 Whisper / BigVGAN 歌声预检范围")
        else:
            if not (whisper and present(whisper/"config.json") and present(whisper/"preprocessor_config.json")
                    and any(present(whisper/name) for name in ("model.safetensors","pytorch_model.bin"))):
                issues.append("缺少 Whisper 离线模型或配置")
            if not (vocoder and present(vocoder/"bigvgan_generator.pt") and present(vocoder/"config.json")):
                issues.append("缺少 BigVGAN 离线权重或配置")
    for label,repo,name in [("音高检测 RMVPE","lj1995/VoiceConversionWebUI","rmvpe.pt"),
                            ("音色编码 CAMPPlus","funasr/campplus","campplus_cn_common.bin")]:
        folder = cache_snapshot(cache,repo)
        if not (folder and present(folder/name)):
            issues.append("缺少" + label + "权重")
    return issues


if __name__ == "__main__":
    try:
        problems = check(Path(sys.argv[1]))
    except (ValueError, OSError, TypeError, KeyError, ImportError):
        problems = ["请核对歌唱 Python 的依赖、模型配置和离线缓存"]
    print(json.dumps({"issues":problems},ensure_ascii=True))
