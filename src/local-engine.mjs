// Pinned text-only GGUF layers from registry.ollama.ai/v2/library/qwen3.5/manifests/{4b,9b}.
// No package manager, daemon, template, projector, user-supplied URL or executable is used for downloads.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createReadStream,existsSync} from 'node:fs';
import {lstat,statfs,open,mkdir,readFile,writeFile,rename,unlink,readdir,link} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {basename,dirname,join,isAbsolute} from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {probeLocalModel} from './codex-draft-rewrite.mjs';

export const models=[
  {id:'9b',size:5629109120,sha:'02d45dc1cf451ba2475ac33b301c2dd8f985abe4c182ce04a1f2f5bf0260278d'},
  {id:'4b',size:2648593216,sha:'a9d0a3e1d8c91732a3812becd31f8d4a8ff57414903f226306069f0437e2ac50'}
];
const root=join(process.env.LOCALAPPDATA||homedir(),'CodexPromptAssistant');
const ollama=process.env.OLLAMA_MODELS||join(homedir(),'.ollama','models');
const storage=process.env.PROMPT_ASSISTANT_MODELS||
  (/^[a-z]:[\\/]/i.test(ollama)&&basename(dirname(ollama)).toLowerCase()==='ollama'&&basename(ollama)==='models'?
    join(dirname(dirname(ollama)),'PromptAssistant','models'):null);
export const defaultPaths={
  dir:storage && isAbsolute(storage)?storage:join(root,'models'),
  ollama,
  config:join(root,'local-model.json'),
  cuda:fileURLToPath(new URL('../runtime/cuda/',import.meta.url)),
  engine:fileURLToPath(new URL('../runtime/engine/',import.meta.url))
};
const hashFile=async(file,signal)=>{
  const sha=createHash('sha256');
  for await(const chunk of createReadStream(file,{signal,highWaterMark:4*1024*1024}))sha.update(chunk);
  return sha.digest('hex');
};
async function info(file){
  try{return await lstat(file)}catch(e){if(e.code!=='ENOENT')throw e;return null}
}
const filename=(m,paths)=>join(paths.dir,'qwen3.5-'+m.id+'.gguf');
export async function resolveModel(m,paths){
  for(const [source,file] of [['managed',filename(m,paths)],['existing',join(paths.ollama,'blobs','sha256-'+m.sha)]]){
    const s=await info(file);
    if(s?.isFile() && s.size===m.size)return {source,file};
  }
  return null;
}
const fail=code=>{throw Object.assign(new Error(code),{code})};
async function modelResponse(m,start,get,signal){
  let url=new URL('https://registry.ollama.ai/v2/library/qwen3.5/blobs/sha256:'+m.sha);
  for(let redirects=0;redirects<=4;redirects++){
    if(url.protocol!=='https:'||url.username||url.password||url.port||
       (url.hostname!=='registry.ollama.ai'&&!url.hostname.endsWith('.r2.cloudflarestorage.com')))fail('origin');
    const r=await get(url.href,{headers:{Range:'bytes='+start+'-','Accept-Encoding':'identity'},signal,redirect:'manual',credentials:'omit'});
    if(![301,302,303,307,308].includes(r.status))return r;
    await r.body?.cancel();
    if(!r.headers.has('location'))fail('origin');
    url=new URL(r.headers.get('location'),url);
  }
  fail('origin');
}
export async function downloadModel(m,paths,get=fetch,signal,onProgress=()=>{}){
  for(let attempt=0;;attempt++){
    try{return await receive(m,paths,get,signal,onProgress)}
    catch(e){
      if(signal?.aborted||attempt>=2||!(e.cause?.code||e.name==='AbortError'||e.code==='short'||e.code==='retry'))throw e;
      await wait(700*(attempt+1),undefined,{signal});
    }
  }
}
async function receive(m,paths,get,signal,onProgress){
  const file=filename(m,paths),part=file+'.part';
  await mkdir(paths.dir,{recursive:true});
  if(!(await lstat(paths.dir)).isDirectory()||await info(file))fail('conflict');
  const s=await info(part);
  if(s && (!s.isFile()||s.nlink!==1||s.size>m.size))fail('conflict');
  let start=s?.size||0;
  const disk=await statfs(paths.dir);
  if(disk.bavail*disk.bsize<m.size-start+32*1024*1024)fail('space');
  if(start<m.size){
    const abort=new AbortController();
    const combined=signal?AbortSignal.any([signal,abort.signal]):abort.signal;
    let timer;
    const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>abort.abort(),45000);timer.unref()};
    try{
      reset();
      const r=await modelResponse(m,start,get,combined);
      if(r.status>=500||r.status===408)fail('retry');
      if(r.status===200)start=0;
      else if(r.status!==206 || r.headers.get('content-range')!=='bytes '+start+'-'+(m.size-1)+'/'+m.size)fail('range');
      if(r.headers.has('content-length') && Number(r.headers.get('content-length'))!==m.size-start)fail('range');
      const handle=await open(part,s?'r+':'wx');
      try{
        if(!start)await handle.truncate(0);
        onProgress(start);
        for await(const chunk of r.body){
          reset();combined.throwIfAborted();
          if(start+chunk.length>m.size)fail('range');
          let offset=0;
          while(offset<chunk.length){
            const {bytesWritten}=await handle.write(chunk,offset,chunk.length-offset,start);
            if(!bytesWritten)fail('io');
            start+=bytesWritten;offset+=bytesWritten;
          }
          onProgress(start);
        }
        if(start!==m.size)fail('short');
        await handle.sync();
      }finally{await handle.close()}
    }finally{clearTimeout(timer);abort.abort()}
  }
  onProgress(start,true);
  if(await hashFile(part,signal)!==m.sha){await unlink(part);fail('digest')}
  signal?.throwIfAborted();
  // Exclusive publish on NTFS. Never replace a user file, even if it appeared mid-download.
  await link(part,file);
  await unlink(part);
}

export function chooseDevice(text){
  const cards=[];
  for(const line of text.split(/\r?\n/)){
    const match=line.match(/\b(Vulkan\d+|CUDA\d+): (.+?) \((\d+) MiB, (\d+) MiB free\)/);
    if(!match||/Radeon\(TM\) (?:\d+M|Graphics)|Intel.*(?:UHD|Iris)|llvmpipe|SwiftShader/i.test(match[2]))continue;
    cards.push({device:match[1],name:match[2],total:+match[3],free:+match[4]});
  }
  const best=cards.sort((a,b)=>Number(/NVIDIA/.test(b.name))-Number(/NVIDIA/.test(a.name))||b.free-a.free)[0];
  return best?{...best,recommend:best.total>=7400?'9b':'4b'}:{device:'none',name:'CPU',total:0,free:0,recommend:'4b'};
}
const checked=new Map();
export async function checkEngine(dir,accelerated=false){
  const bytes=await readFile(new URL(accelerated?'./cuda-files.json':'./engine-files.json',import.meta.url));
  const pin=accelerated?'102501f50bce15fefab048779cba405d6e04be7c7f187c0dbb4156712a93c16a':'2447bd356f65914cfbaa7a3d28ca738822989a1618cf9a8edfc2a86bf1993245';
  if(createHash('sha256').update(bytes).digest('hex')!==pin)fail('engine');
  const manifest=JSON.parse(bytes);
  if(!(await lstat(dir)).isDirectory())fail('engine');
  const entries=await readdir(dir);
  if(entries.length!==Object.keys(manifest).length)fail('engine');
  for(const entry of entries){
    const file=join(dir,entry);
    const s=await lstat(file,{bigint:true});
    if(!Object.hasOwn(manifest,entry)||!s.isFile())fail('engine');
    const stamp=[manifest[entry],s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
    if(checked.get(file)!==stamp){
      if(await hashFile(file)!==manifest[entry])fail('engine');
      checked.set(file,stamp);
    }
  }
  return join(dir,'llama-server.exe');
}
function childOptions(dir){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|windir|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|ProgramData|ProgramFiles)$/i.test(k)));
  return {env,cwd:dir,windowsHide:true};
}
async function detect(dir,accelerated=false){
  const exe=await checkEngine(dir,accelerated);
  const {stdout,stderr}=await promisify(execFile)(exe,['--list-devices'],{...childOptions(dir),timeout:12000});
  return chooseDevice(stdout+'\n'+stderr);
}
export function engineRequest({messages,format,options}){
  // Only condition the compact generator, never edit the evidence, reviewer or translation.
  if(format.properties?.quote && messages[0]?.role==='system'){
    const task=JSON.parse(messages[1].content);
    const hints=[];
    if(!task.missing_reference && !task.method_only){
      if(/\{\{[^{}]+\}\}/u.test(task.draft)){
        hints.push('双花括号变量连同括号逐字复制，出现次数与原文相同。未要求添加内容时只改表达，不要扩写。');
        if(/文案|润色|写得更适合/u.test(task.draft))hints.push('把原稿中要求保留变量的短语放在最后。前面只写如何调整用词、句式或删减冗余，不要提及变量，不要补充指引或示例。');
        if(/精简|缩短/u.test(task.draft)&&/文案/u.test(task.draft))hints.push('这是编辑任务。只优化表达方式，说明怎样把原话写得更易读，保留原文中的操作信息。变量作为受保护内容，不是核对对象。');
      }
      if(task.intent==='repair'&&task.context)hints.push('从故障触发点与实际结果的对照入手写，首句点明要排查的差异，不要以原稿开头。');
      if(/只(?:改|修改|调整)/u.test(task.draft)&&messages[0].content.includes('只写一个关联任务对象'))hints.push('比较相同输入在新旧版本中的输出差异，点明观察对象。禁止使用“修改”二字。');
      if(!/测试|验证|验收/u.test(task.draft)&&/方案|计划/u.test(task.draft)&&/(?:等|待).{1,10}(?:同意|确认|批准)/u.test(task.draft))hints.push('只拟定方案。针对任务本身指出方案需要权衡的具体因素，写出比较依据。保留等待授权的原句，不得提前操作。');
    }
    if(hints.length)messages=[{...messages[0],content:[messages[0].content,...hints].join('\n')},messages[1]];
  }
  return {messages,json_schema:format,stream:false,temperature:0,max_tokens:options.num_predict??1024,
    chat_template_kwargs:{enable_thinking:false}};
}
async function getPort(){
  const server=createServer();
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{
      const {port}=server.address();
      server.close(err=>err?reject(err):resolve(port));
    });
  });
}

// A separate Node owner receives an IPC disconnect even if a Windows upgrade forcibly
// closes the bridge. This prevents leaving a listener or VRAM allocation behind.
if(import.meta.main && process.argv[2]==='--owner' && process.send){
  let server;
  process.once('disconnect',()=>server?.kill());
  process.once('message',({exe,args,token})=>{
    if(!process.connected)return;
    const opts=childOptions(dirname(exe));
    opts.env.LLAMA_API_KEY=token;
    server=spawn(exe,args,{...opts,stdio:'ignore'});
    server.once('error',()=>process.exit(1));
    server.once('exit',()=>process.exit());
  });
}

function startServer(exe,file,card,m,port){
  const token=randomBytes(32).toString('hex'),alias=randomUUID();
  const device=card.device;
  const layers=device==='none'?0:m.id==='9b' && device.startsWith('Vulkan') && card.total<9000?24:null;
  const args=['-m',file,'--offline','--host','127.0.0.1','--port',String(port),'--alias',alias,
    '--parallel','1','--ctx-size','4096','-t','6','-tb','8','--batch-size','512','--ubatch-size','256',
    '--no-webui','--no-slots','--no-agent','--no-mmproj','--no-warmup','--log-disable','--reasoning','off',
    '--sleep-idle-seconds','45','--device',device,'--fit-target','640','-fa','on'];
  if(layers!==null)args.push('-ngl',String(Math.min(layers,Math.max(0,Math.floor((card.free-700)/160)))));
  const node=fileURLToPath(new URL('../runtime/node.exe',import.meta.url));
  const owner=spawn(existsSync(node)?node:process.execPath,[fileURLToPath(import.meta.url),'--owner'],
    {...childOptions(dirname(exe)),stdio:['ignore','ignore','ignore','ipc']});
  const base='http://127.0.0.1:'+port+'/v1/';
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const stop=()=>{if(owner.connected)owner.disconnect()};
  owner.on('error',stop);
  owner.send({exe,args,token},err=>{if(err)stop()});
  return {file,owner,stop,async ready(signal){
    for(let i=0;i<350 && owner.connected;i++){
      signal?.throwIfAborted();
      try{
        const res=await fetch(base+'models',{headers,redirect:'error',signal:AbortSignal.timeout(1200)});
        if(res.ok && (await res.json()).data?.[0]?.id===alias)return;
        await res.body?.cancel().catch(()=>{});
      }catch{}
      await wait(150,undefined,{signal});
    }
    fail('startup');
  },async send(input,signal){
    const response=await fetch(base+'chat/completions',{method:'POST',headers,signal,redirect:'error',body:JSON.stringify(engineRequest(input))});
    if(!response.ok){await response.body?.cancel();fail('inference')}
    const choice=(await response.json())?.choices?.[0];
    if(choice?.finish_reason!=='stop'||typeof choice.message?.content!=='string')fail('inference');
    return {ok:true,status:200,json:async()=>({message:{content:choice.message.content},done:true,done_reason:'stop'})};
  }};
}

export function createLocal(paths=defaultPaths,{idleMs=30000,download=fetch,onChange=()=>{}}={}){
  let hardware,instance,timer,busy=false,transfer,warning='',verified;
  const stop=()=>{clearTimeout(timer);instance?.stop();instance=null};
  const device=()=>hardware??=(async()=>{
    if(paths.cuda && existsSync(paths.cuda)){
      const card=await detect(paths.cuda,true).catch(()=>null);
      if(card?.device.startsWith('CUDA'))return card;
    }
    return detect(paths.engine);
  })().catch(()=>null);
  async function preference(){
    try{
      const {model}=JSON.parse(await readFile(paths.config,'utf8'));
      return models.some(m=>m.id===model)||model==='ollama'?model:null;
    }catch{return null}
  }
  async function state(){
    const [card,preferenceId,items]=await Promise.all([device(),preference(),Promise.all(models.map(async m=>{
      const source=(await resolveModel(m,paths))?.source;
      const partial=source?0:(await info(filename(m,paths)+'.part'))?.size||0;
      return {id:m.id,size:m.size,source,partial};
    }))]);
    const available=items.filter(it=>it.source);
    const selected=preferenceId??(card && (available.find(it=>it.id===card.recommend)??available[0])?.id)??'ollama';
    return {selected,items,device:card?.name,backend:card?.device,preferred:card?.recommend,loaded:!!instance?.owner.connected,
      busy,warning,progress:transfer?.progress};
  }
  async function status(){
    const native=await state();
    const ollama=await probeLocalModel();
    const localState=native.selected==='ollama'?ollama:!native.device?'error':
      native.items.some(it=>it.id===native.selected&&it.source)?'ready':'missing-model';
    return {localState,native:{...native,ollama:ollama==='ready'}};
  }
  async function command({action,id}={}){
    if(action==='release'){
      if(busy)fail('busy');
      stop();warning='';onChange();return;
    }
    if(action==='pause' && transfer && transfer.progress.id===id){transfer.abort.abort();return}
    const m=models.find(x=>x.id===id);
    if(action==='use'){
      if(busy)fail('busy');
      if(id==='ollama'){
        if(await probeLocalModel()!=='ready')fail('offline');
      }else if(!m||!await resolveModel(m,paths)||!await device())fail('missing');
      const tmp=paths.config+'.'+randomUUID()+'.tmp';
      await mkdir(dirname(paths.config),{recursive:true});
      await writeFile(tmp,JSON.stringify({model:id}),{flag:'wx'});
      try{await rename(tmp,paths.config)}finally{await unlink(tmp).catch(()=>{})}
      if(!busy)stop();
      warning='';onChange();return;
    }
    if(action!=='download'||!m||transfer)fail('invalid');
    const abort=new AbortController();
    transfer={progress:{id,received:0},abort};
    warning='';onChange();
    let last=0;
    try{
      if(await resolveModel(m,paths))fail('conflict');
      await downloadModel(m,paths,download,abort.signal,(received,checking=false)=>{
        transfer.progress={id,received,checking};
        if(checking||Date.now()-last>=450){last=Date.now();onChange()}
      });
    }catch(e){
      warning=abort.signal.aborted?'已暂停，可继续下载':({
        space:'可用空间不足',ENOSPC:'可用空间不足',conflict:'模型文件冲突，请检查目录',
        digest:'校验失败，请重新下载',origin:'下载地址未通过验证'
      }[e.code]||'下载中断，请重试');
    }finally{transfer=null;onChange()}
  }
  async function run(task,signal){
    if(busy)return {status:'busy',text:''};
    busy=true;clearTimeout(timer);
    let failed;
    try{
      const {selected}=await state();
      if(selected==='ollama')return await task(fetch);
      const m=models.find(x=>x.id===selected);
      const source=await resolveModel(m,paths);
      if(!source)return {status:'missing-model',text:''};
      const {file}=source;
      const transport=async(url,opt)=>{
        if(url!=='http://127.0.0.1:11434/api/chat')fail('route');
        const sig=opt.signal??signal;
        try{
          sig?.throwIfAborted();
          if(instance?.file!==file||!instance?.owner.connected){
            stop();
            const meta=await lstat(file,{bigint:true});
            const stamp=[file,meta.ino,meta.size,meta.mtimeNs,meta.ctimeNs].join(':');
            if(verified!==stamp){
              if(await hashFile(file,sig)!==m.sha)fail('digest');
              verified=stamp;
            }
            const card=await device();
            if(!card)fail('engine');
            const cuda=card.device.startsWith('CUDA');
            const exe=await checkEngine(cuda?paths.cuda:paths.engine,cuda).catch(()=>fail('engine'));
            const port=await getPort();
            sig?.throwIfAborted();
            instance=startServer(exe,file,card,m,port);
            await instance.ready(sig);
          }
          return await instance.send(JSON.parse(opt.body),sig);
        }catch(e){
          stop();failed=e.code==='digest'?'model-digest':e.code==='engine'?'engine-error':'native-error';
          throw e;
        }
      };
      const result=await task(transport);
      return failed && !signal?.aborted && result.status!=='timeout'?{status:failed,text:''}:result;
    }catch{return {status:signal?.aborted?'cancelled':'native-error',text:''}}
    finally{
      busy=false;
      if(signal?.aborted)stop();
      if(instance)timer=setTimeout(()=>{stop();onChange()},idleMs);
      onChange();
    }
  }
  return {status,state,command,run,close:()=>{transfer?.abort.abort();stop()}};
}
if(import.meta.main && process.argv[2]==='--status'){
  const local=createLocal();console.log(JSON.stringify(await local.status()));local.close();
}
