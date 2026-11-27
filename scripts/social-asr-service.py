"""Loopback-only, audio bytes in/text out. No filename, URL or command parameter."""
import os,sys,io,subprocess,asyncio,wave,contextlib
from pathlib import Path
engine=Path(sys.argv[1]);os.chdir(engine);os.environ['PATH']=str(engine/'runtime')+os.pathsep+os.environ.get('PATH','')
os.environ.update(HF_HUB_OFFLINE='1',MODELSCOPE_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1')
import setuptools
import numpy as np
import torch
from funasr import AutoModel
from fastapi import FastAPI,Request,HTTPException
import uvicorn
torch.set_num_threads(4)
model=None;gate=asyncio.Lock()
def load():
    global model
    base=engine/'tools/asr/models'
    model=AutoModel(model=str(base/'speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-pytorch'),vad_model=str(base/'speech_fsmn_vad_zh-cn-16k-common-pytorch'),punc_model=str(base/'punc_ct-transformer_zh-cn-common-vocab272727-pytorch'),device='cpu',disable_update=True,disable_pbar=True)
@contextlib.asynccontextmanager
async def lifespan(app):
    await asyncio.to_thread(load)
    yield
app=FastAPI(lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
@app.get('/health')
def health():return {'ready':model is not None,'local_only':True,'engine':'paraformer-cpu'}
def recognize(audio):
    try:
        with wave.open(io.BytesIO(audio),'rb') as f:
            if not 0<f.getnframes()/f.getframerate()<=90:raise ValueError()
        pcm=subprocess.run([str(engine/'runtime/ffmpeg.exe'),'-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','pipe','-i','pipe:0','-t','90','-ac','1','-ar','16000','-f','f32le','pipe:1'],input=audio,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=15,check=True).stdout
        result=model.generate(input=np.frombuffer(pcm,dtype=np.float32).copy(),fs=16000,batch_size_s=30)
        return {'text':str(result[0].get('text',''))[:1800] if result else ''}
    except Exception:raise HTTPException(422,'Audio could not be recognized')
@app.post('/asr')
async def asr(request:Request):
    if request.client.host not in ('127.0.0.1','::1'):raise HTTPException(403)
    if request.headers.get('content-type')!='audio/wav':raise HTTPException(415)
    if gate.locked():raise HTTPException(429,'ASR busy')
    audio=bytearray()
    async for chunk in request.stream():
        audio.extend(chunk)
        if len(audio)>6*1024*1024:raise HTTPException(413)
    async with gate:return await asyncio.to_thread(recognize,bytes(audio))
if __name__=='__main__':uvicorn.run(app,host='127.0.0.1',port=9881,access_log=False,log_level='warning')
