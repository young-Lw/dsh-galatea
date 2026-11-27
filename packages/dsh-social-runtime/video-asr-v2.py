"""Lazy persistent CPU VAD + multilingual ASR. Trusted local paths; offline only."""
import os,sys,json,wave,re,contextlib
from pathlib import Path
os.environ.update(HF_HUB_OFFLINE='1',MODELSCOPE_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1',OMP_NUM_THREADS='2',MKL_NUM_THREADS='2',CUDA_VISIBLE_DEVICES='')
if os.name=='nt':
    import ctypes,threading
    kernel=ctypes.windll.kernel32
    kernel.SetPriorityClass(kernel.GetCurrentProcess(),0x00004000)
    if os.environ.get('VIDEO_PARENT_PID'):
        kernel.OpenProcess.restype=ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes=[ctypes.c_void_p,ctypes.c_uint32]
        handle=kernel.OpenProcess(0x00100000,False,int(os.environ['VIDEO_PARENT_PID']))
        if not handle:os._exit(1)
        def parent_watch():
            kernel.WaitForSingleObject(handle,0xffffffff)
            os._exit(1)
        threading.Thread(target=parent_watch,daemon=True).start()

class Engine:
    def __init__(self,base,language_model=''):
        self.base=Path(base);self.language_model=language_model;self.vad=None;self.asr=None
    def transcribe(self,source,destination,offset):
        import numpy as np
        import setuptools
        import torch
        torch.set_num_threads(2)
        from funasr import AutoModel
        with wave.open(str(source),'rb') as w:
            duration=w.getnframes()/16000
            if w.getframerate()!=16000 or w.getnchannels()!=1 or w.getsampwidth()!=2 or duration>1200:raise ValueError('Audio limit')
            samples=np.frombuffer(w.readframes(w.getnframes()),dtype=np.int16).astype(np.float32)/32768
        options=dict(device='cpu',disable_update=True,disable_pbar=True,trust_remote_code=False)
        if self.vad is None:self.vad=AutoModel(model=str(self.base/'speech_fsmn_vad_zh-cn-16k-common-pytorch'),**options)
        vad=self.vad.generate(input=samples,fs=16000,cache={},disable_pbar=True)
        intervals=[]
        for item in vad:
            for lo,hi in item.get('value',[]):
                lo=max(0,float(lo)/1000);hi=min(duration,float(hi)/1000)
                if hi>lo:intervals.append((lo,hi))
        speech=sum(hi-lo for lo,hi in intervals)
        result={'version':2,'engine':'sensevoice-small' if self.language_model else 'paraformer-chinese','speechSeconds':round(speech,3),'speechDetected':speech>=.5,'languages':[],'segments':[],'warnings':[],'timeBasis':'VAD intervals; not word-aligned'}
        if speech<.5:result['status']='no-speech'
        else:
            if self.asr is None:
                if self.language_model:self.asr=AutoModel(model=self.language_model,**options)
                else:self.asr=AutoModel(model=str(self.base/'speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-pytorch'),punc_model=str(self.base/'punc_ct-transformer_zh-cn-common-vocab272727-pytorch'),**options)
            languages=set();previous=''
            for lo,hi in intervals:
                start=lo
                while start<hi:
                    end=min(hi,start+20)
                    raw=self.asr.generate(input=samples[int(start*16000):int(end*16000)],fs=16000,cache={},language='auto',use_itn=True,batch_size_s=20,disable_pbar=True)
                    tagged=str(raw[0].get('text','')) if raw else ''
                    langs=re.findall(r'<\|(zh|en|yue|ja|ko)\|>',tagged)
                    lang=langs[0] if langs else ('zh-unverified' if not self.language_model else 'unknown')
                    text=re.sub(r'<\|[^|]+\|>','',tagged).strip()[:3000]
                    if '<|nospeech|>' in tagged:text=''
                    if text:
                        languages.add(lang)
                        if start>lo:
                            for n in range(min(30,len(previous),len(text)),3,-1):
                                if previous.endswith(text[:n]):text=text[n:];break
                        if text:result['segments'].append({'from':round(offset+start,3),'to':round(offset+end,3),'text':text,'language':lang})
                        previous=text
                    if end>=hi:break
                    start=end-.25
            result['languages']=sorted(languages)
            result['status']='transcribed' if result['segments'] else 'speech-unrecognized'
            normal=[re.sub(r'\W','',s['text']) for s in result['segments']]
            if any(len(s)>5 and normal.count(s)>=3 for s in normal):result['warnings'].append('REPEATED_TEXT_CHECK_REQUIRED')
            if 'unknown' in languages or 'zh-unverified' in languages:result['warnings'].append('LANGUAGE_UNCERTAIN')
        destination.write_text(json.dumps(result,ensure_ascii=False),encoding='utf-8')

if len(sys.argv)>1 and sys.argv[1]=='--serve':
    root=Path(sys.argv[2]).resolve(strict=True);engine=Engine(sys.argv[3],sys.argv[4] if len(sys.argv)>4 else '')
    def local(value):
        p=Path(value)
        if p.is_symlink() or root not in p.resolve().parents:raise ValueError('Worker path boundary')
        if p.parent.is_symlink() or p.resolve().parent.parent!=root:raise ValueError('Cache depth')
        return p
    for line in sys.stdin:
        request={}
        try:
            request=json.loads(line)
            if set(request)!={'id','wav','out','offset'} or not isinstance(request['offset'],(int,float)) or not 0<=request['offset']<=86400:raise ValueError('Worker arguments')
            source=local(request['wav']);destination=local(request['out'])
            if source.name!='asr-input.wav' or destination.name!='asr-result.json':raise ValueError('Worker filename')
            with contextlib.redirect_stdout(sys.stderr):engine.transcribe(source,destination,request['offset'])
            print(json.dumps({'id':request['id'],'ok':True}),flush=True)
        except Exception:
            print(json.dumps({'id':request.get('id'),'ok':False,'code':'VIDEO_ASR_FAILED'}),flush=True)
else:
    with contextlib.redirect_stdout(sys.stderr):Engine(sys.argv[1],sys.argv[5] if len(sys.argv)>5 else '').transcribe(Path(sys.argv[2]),Path(sys.argv[3]),float(sys.argv[4]))
