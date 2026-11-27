"""One post-readiness opportunity to prepare the managed V5 Turbo chat reference."""
import asyncio
import hashlib
import json
import os
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path


MIN_FREE_BYTES = 512 * 1024**2
MAX_REFERENCE_BYTES = 8 * 1024**2
MUTATIONS = {"/set_refer_audio", "/set_gpt_weights", "/set_sovits_weights"}


def receipt(event, **fields):
    print("reference_idle " + json.dumps({"event": event, "mono": time.monotonic(), **fields}), flush=True)


@dataclass(frozen=True)
class Reference:
    path: str
    text: str
    lang: str = "zh"

    def matches(self, req):
        # Upstream indexes by the supplied path string. Match its exact semantics.
        return (self.path == req.get("ref_audio_path") and self.text == req.get("prompt_text")
                and self.lang == req.get("prompt_lang") and not req.get("aux_ref_audio_paths"))


def read_reference(settings):
    try:
        config = json.loads(Path(settings).read_text(encoding="utf-8-sig"))
        if config.get("enabled") is not True or config.get("engineModel") != "v5turbo":
            return None
        warm = config["profiles"]["warm"]
        path, text = warm["referenceAudio"], warm["referenceText"]
        if not isinstance(path, str) or not isinstance(text, str) or not text.strip():
            return None
        if not os.path.isabs(path) or path.startswith(("//", "\\\\")):
            return None
        return Reference(path, text)
    except (AttributeError, KeyError, TypeError, ValueError, OSError):
        return None


def fingerprint(path):
    # Only hash the known local warm reference. Same-name edits must be noticed,
    # including replacements that preserve file size and modification time.
    with open(path, "rb") as audio:
        size = os.fstat(audio.fileno()).st_size
        if not 0 < size <= MAX_REFERENCE_BYTES:
            raise ValueError("reference size")
        data = audio.read(size + 1)
    if len(data) != size:
        raise ValueError("reference size changed")
    return hashlib.sha256(data).digest()


class IdleReference:
    def __init__(self, pipeline, settings, torch, splits, *, delay=2.0, log=receipt):
        self.pipeline, self.settings, self.torch, self.splits = pipeline, settings, torch, splits
        self.delay, self.log = delay, log
        self.lock = asyncio.Lock()
        self.used = False
        self.closing = False
        self.task = None
        self.prepared = None
        self.empty = dict(pipeline.prompt_cache)

    def schedule(self):
        if self.task is None:
            self.task = asyncio.create_task(self.run_once())
            self.log("scheduled")

    async def finish(self):
        self.closing = True
        if self.task is not None:
            # Cancelling to_thread would abandon a live CUDA operation.
            await self.task

    def forget(self):
        cache = self.pipeline.prompt_cache
        cache.clear()
        cache.update({key: value.copy() if isinstance(value, list) else value
                      for key, value in self.empty.items()})
        self.prepared = None

    def before_request(self, req):
        # The native engine keys audio only by path. Track the real configured
        # default also when foreground won the race, and after every replacement.
        if self.pipeline.configs.version != "v5turbo":
            return
        warm = read_reference(self.settings)
        key = None
        is_default = warm is not None and warm.matches(req)
        if is_default:
            try:
                key = (warm, fingerprint(warm.path))
            except (OSError, ValueError):
                pass  # Discard any same-path hit; native validation handles the error.
        if key and key == self.prepared:
            return
        native_path = self.pipeline.prompt_cache.get("ref_audio_path")
        unknown_native_cache = is_default and native_path is not None
        if self.prepared or unknown_native_cache:
            self.forget()
            self.log("invalidated", reason="reference_changed")
        self.prepared = key

    def after_request(self, ok):
        if not self.prepared:
            return
        reference, expected = self.prepared
        if ok:
            try:
                if fingerprint(reference.path) == expected:
                    return
            except (OSError, ValueError):
                pass
        self.forget()
        self.log("invalidated", reason="reference_unconfirmed")

    @asynccontextmanager
    async def foreground(self, path):
        self.used = True
        waiting = self.lock.locked()
        if waiting:
            self.log("foreground_wait")
        async with self.lock:
            if waiting:
                self.log("foreground_acquired")
            if path in MUTATIONS and self.prepared:
                self.forget()
                self.log("invalidated", reason="engine_change")
            yield

    async def run_once(self):
        await asyncio.sleep(self.delay)
        config = self.pipeline.configs
        reference = read_reference(self.settings)
        if not reference or config.version != "v5turbo" or not str(config.device).startswith("cuda"):
            self.log("skipped", reason="profile_unavailable")
            return
        for phase in ("audio", "text"):
            if self.used or self.closing:
                self.log("yielded" if self.prepared else "skipped", reason="foreground_or_shutdown")
                return
            # The check and immediate acquisition have no suspension between them
            # on an unlocked asyncio.Lock. A pending foreground sets used first.
            async with self.lock:
                try:
                    if self.torch.cuda.mem_get_info(config.device)[0] < MIN_FREE_BYTES:
                        self.log("skipped", reason="low_vram")
                        return
                    self.log(phase + "_start")
                    await asyncio.to_thread(self.prepare_stage, reference, phase)
                    self.log("audio_ready" if phase == "audio" else "ready")
                except Exception as error:
                    self.forget()
                    self.log("failed", reason=type(error).__name__)
                    return
            await asyncio.sleep(0)

    def prepare_stage(self, reference, phase):
        # Match upstream run()'s no_grad and TF32 settings. Reference encoders
        # are in eval mode; they do not sample or change the synthesis seed.
        cuda = self.torch.backends.cuda.matmul
        cudnn = self.torch.backends.cudnn
        old = (cuda.allow_tf32, cudnn.allow_tf32)
        try:
            cuda.allow_tf32 = cudnn.allow_tf32 = False
            with self.torch.no_grad():
                if phase == "audio":
                    digest = fingerprint(reference.path)
                    self.pipeline.set_ref_audio(reference.path)
                    if digest != fingerprint(reference.path):
                        raise ValueError("reference changed during preparation")
                    self.prepared = (reference, digest)
                else:
                    prompt = reference.text.strip("\n")
                    if prompt[-1] not in self.splits:
                        prompt += "。"
                    phones, features, normalized = self.pipeline.text_preprocessor.segment_and_extract_feature_for_text(
                        prompt, reference.lang, self.pipeline.configs.version)
                    self.pipeline.prompt_cache.update(prompt_text=prompt, prompt_lang=reference.lang,
                        phones=phones, bert_features=features, norm_text=normalized)
                self.torch.cuda.synchronize(self.pipeline.configs.device)
        finally:
            cuda.allow_tf32, cudnn.allow_tf32 = old


class ManagedTtsApp:
    """Serialize native state access until even a streaming response has finished."""
    def __init__(self, app, idle):
        self.app, self.idle = app, idle

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "").rstrip("/")
        if scope["type"] == "http" and (path == "/tts" or path in MUTATIONS):
            async with self.idle.foreground(path):
                if path in MUTATIONS:
                    return await self.app(scope, receive, send)
                ok = False

                async def track_response(message):
                    nonlocal ok
                    if message["type"] == "http.response.start":
                        ok = message["status"] == 200
                    await send(message)

                try:
                    await self.app(scope, receive, track_response)
                except BaseException:
                    ok = False
                    raise
                finally:
                    self.idle.after_request(ok)
                return
        return await self.app(scope, receive, send)
