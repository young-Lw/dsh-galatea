// Isolate the codec from the DSH event loop. Only PCM crosses back.
import {parentPort,workerData} from 'node:worker_threads';
import {decode} from 'silk-wasm';
const result=await decode(workerData,16000);
if(!result.data?.byteLength||result.data.byteLength>90*32000)throw Error('WEIXIN_AUDIO');
parentPort.postMessage(result.data);
