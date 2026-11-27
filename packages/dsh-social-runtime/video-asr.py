"""Trusted worker only. Independent low-priority CPU ASR; no QQ service lock, network or GPU."""
import os,sys,json,wave
from pathlib import Path
os.environ.update(HF_HUB_OFFLINE='1',MODELSCOPE_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1',OMP_NUM_THREADS='2',MKL_NUM_THREADS='2')
if os.name=='nt':
    import ctypes,threading
    ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(),0x00004000)
    # A force-closed DSH must not leave this CPU worker alive. Watch only our own parent.
    if os.environ.get('VIDEO_PARENT_PID'):
        kernel=ctypes.windll.kernel32
        kernel.OpenProcess.restype=ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes=[ctypes.c_void_p,ctypes.c_uint32]
        handle=kernel.OpenProcess(0x00100000,False,int(os.environ['VIDEO_PARENT_PID']))
        if not handle:os._exit(1)
        def parent_watch():
            kernel.WaitForSingleObject(handle,0xffffffff)
            os._exit(1)
        threading.Thread(target=parent_watch,daemon=True).start()
import numpy as np
import setuptools
import torch
torch.set_num_threads(2)
from funasr import AutoModel
base,source,destination,offset=Path(sys.argv[1]),Path(sys.argv[2]),Path(sys.argv[3]),float(sys.argv[4])
with wave.open(str(source),'rb') as w:
    if w.getframerate()!=16000 or w.getnchannels()!=1 or w.getsampwidth()!=2 or w.getnframes()/16000>1200:raise ValueError('Audio limit')
    samples=np.frombuffer(w.readframes(w.getnframes()),dtype=np.int16).astype(np.float32)/32768
model=AutoModel(model=str(base/'speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-pytorch'),vad_model=str(base/'speech_fsmn_vad_zh-cn-16k-common-pytorch'),punc_model=str(base/'punc_ct-transformer_zh-cn-common-vocab272727-pytorch'),device='cpu',disable_update=True,disable_pbar=True)
segments=[]
for start in range(0,len(samples),45*16000):
    chunk=samples[start:start+45*16000]
    result=model.generate(input=chunk,fs=16000,batch_size_s=15)
    text=str(result[0].get('text','')).strip()[:3000] if result else ''
    if text:segments.append({'from':offset+start/16000,'to':offset+(start+len(chunk))/16000,'text':text})
destination.write_text(json.dumps({'segments':segments},ensure_ascii=False),encoding='utf-8')
