import faulthandler
import os
import sys
from pathlib import Path

# Embedded Python may omit the launcher directory from sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from idle_reference import IdleReference, ManagedTtsApp

engine = Path(sys.argv[1]).resolve()
config = Path(sys.argv[2]).resolve()
port = int(sys.argv[3]) if len(sys.argv) > 3 else 9880
settings = Path(sys.argv[4]).resolve() if len(sys.argv) > 4 else config.with_name("voice-settings.json")

os.chdir(engine)
sys.path.insert(0, str(engine))
os.environ["PATH"] = str(engine / "runtime") + os.pathsep + os.environ.get("PATH", "")
os.environ.update(HF_HUB_OFFLINE="1", MODELSCOPE_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
import setuptools
import torch

if port == 9890:
    torch.set_num_threads(4)
sys.argv = ["api_v2.py", "-a", "127.0.0.1", "-p", str(port), "-c", str(config)]

import api_v2 as api
import uvicorn
from GPT_SoVITS.TTS_infer_pack.text_segmentation_method import splits

idle = IdleReference(api.tts_pipeline, settings, torch, splits)
native_handle = api.tts_handle


async def managed_tts_handle(req):
    req = dict(req)
    req.update(use_cuda_graph=False, use_flash_attention=False, parallel_infer=False)
    api.tts_pipeline.configs.max_sec = min(api.tts_pipeline.configs.max_sec, 30)
    idle.before_request(req)
    faulthandler.dump_traceback_later(45, repeat=False)
    try:
        return await native_handle(req)
    finally:
        faulthandler.cancel_dump_traceback_later()


class ManagedServer(uvicorn.Server):
    async def startup(self, sockets=None):
        await super().startup(sockets=sockets)
        if self.started:
            idle.schedule()

    async def shutdown(self, sockets=None):
        await idle.finish()
        await super().shutdown(sockets=sockets)


api.tts_handle = managed_tts_handle
app = ManagedTtsApp(api.APP, idle)
server = ManagedServer(uvicorn.Config(app, host="127.0.0.1", port=port, workers=1))
server.run()
if not server.started:
    sys.exit(3)
