import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {models,chooseDevice,downloadModel,resolveModel,createLocal,engineRequest,checkEngine} from './local-engine.mjs';
const bytes=Buffer.from('GGUF-test-model');
const mock={id:'9b',size:bytes.length,sha:createHash('sha256').update(bytes).digest('hex')};
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'prompt-local-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  return {dir,ollama:join(dir,'ollama'),config:join(dir,'settings.json'),engine:join(dir,'engine')};
}
test('discrete VRAM wins over shared iGPU; low-memory recommendation and CPU fallback',()=>{
 const d=chooseDevice(' Vulkan0: AMD Radeon(TM) 610M (16238 MiB, 15426 MiB free)\n Vulkan1: NVIDIA GeForce RTX 4070 Laptop GPU (7948 MiB, 7180 MiB free)');
 assert.equal(d.device,'Vulkan1');assert.equal(d.recommend,'9b');
 assert.equal(chooseDevice('Vulkan0: NVIDIA GTX (4096 MiB, 3210 MiB free)').recommend,'4b');
 assert.equal(chooseDevice('').device,'none');
});
test('download resumes partial bytes, validates digest and never alters user settings',async t=>{
 const paths=await setup(t);
 const file=join(paths.dir,'qwen3.5-9b.gguf');
 await writeFile(file+'.part',bytes.subarray(0,4));
 const get=async (url,{headers})=>{
   assert.equal(headers.Range,'bytes=4-');assert.ok(url.startsWith('https://registry.ollama.ai/'));
   return new Response(bytes.subarray(4),{status:206,headers:{'content-range':'bytes 4-14/15'}});
 };
 await downloadModel(mock,paths,get);
 assert.deepEqual(await readFile(file),bytes);
 await assert.rejects(stat(paths.config),{code:'ENOENT'});
 assert.equal((await resolveModel(mock,paths)).file,file);
});
test('reject invalid ranges, short data, unexpected redirects and bad checksums',async t=>{
 const paths=await setup(t);
 const file=join(paths.dir,'qwen3.5-9b.gguf');
 for(const res of [new Response(bytes,{status:206,headers:{'content-range':'bytes 1-15/16'}}),new Response('short'),Response.redirect('https://example.invalid/model'),new Response('GGUF-badd-model')]){
   await assert.rejects(downloadModel(mock,paths,async()=>res));
   await assert.rejects(stat(file),{code:'ENOENT'});
 }
});
test('resume safely restarts on HTTP 200 and handles a completed partial file offline',async t=>{
 const paths=await setup(t),file=join(paths.dir,'qwen3.5-9b.gguf');
 for(const count of [3,bytes.length]){
   await writeFile(file+'.part',bytes.subarray(0,count));
   let calls=0;await downloadModel(mock,paths,async()=>{calls++;return new Response(bytes)});
   assert.equal(calls,count===3?1:0);assert.deepEqual(await readFile(file),bytes);await rm(file);
 }
});
test('model storage ignores untrusted names and does not overwrite mismatched files',async t=>{
 const paths=await setup(t);const file=join(paths.dir,'qwen3.5-9b.gguf');
 await writeFile(file,'GGUF-user');
 await assert.rejects(downloadModel(mock,paths,async()=>new Response(bytes)));
 assert.equal(await readFile(file,'utf8'),'GGUF-user');
 assert.equal(await resolveModel(mock,paths),null);
 assert.deepEqual(models.map(m=>m.id).sort(),['4b','9b']);
 const local=createLocal(paths);
 await assert.rejects(local.command({action:'download',id:'../x'}));await assert.rejects(stat(paths.config));
 await assert.rejects(checkEngine(paths.engine));
});
test('schema constraints and generation limits survive local conversion',()=>{
 const format={type:'string',enum:['pass','fail']},messages=[{role:'user',content:'示例'}];
 const body=engineRequest({format,messages,options:{num_predict:12}});
 assert.deepEqual(body.json_schema,format);assert.deepEqual(body.messages,messages);
 assert.equal(body.max_tokens,12);assert.equal(body.stream,false);
});

test('existing pinned weights are read-only, relaunch keeps choice and missing selection stays local',async t=>{
 const paths=await setup(t);
 const files=await import('node:fs/promises');
 const model=models[0],file=join(paths.ollama,'blobs','sha256-'+model.sha);
 await files.mkdir(join(paths.ollama,'blobs'),{recursive:true});
 await writeFile(file,bytes);
 assert.equal((await resolveModel(mock,{...paths,dir:join(paths.dir,'missing')})),null);
 const fake={...mock,sha:model.sha};
 assert.equal((await resolveModel(fake,paths)).source,'existing');
 await writeFile(paths.config,JSON.stringify({model:'9b'}));
 const controller=createLocal(paths);
 assert.equal((await controller.state()).selected,'9b');
 const result=await controller.run(()=>{throw Error('unexpected network')});
 assert.equal(result.status,'missing-model');
 assert.deepEqual(await readFile(file),bytes);
});
test('cancellation retains a verified prefix and cannot publish it early',async t=>{
 const paths=await setup(t),abort=new AbortController(),path=join(paths.dir,'qwen3.5-9b.gguf');
 const response=()=>new Response(new ReadableStream({start(c){c.enqueue(bytes.subarray(0,4));c.enqueue(bytes.subarray(4));c.close()}}));
 await assert.rejects(downloadModel(mock,paths,response,abort.signal,n=>{if(n===4)abort.abort()}));
 assert.deepEqual(await readFile(path+'.part'),bytes.subarray(0,4));
 await assert.rejects(stat(path),{code:'ENOENT'});
});
test('a failed engine must not silently switch an explicit preference to Ollama',async t=>{
 const paths=await setup(t);
 await writeFile(paths.config,JSON.stringify({model:'4b'}));
 const local=createLocal(paths);
 assert.equal((await local.state()).selected,'4b');
 await assert.rejects(local.command({action:'use',id:'4b'}));
 assert.equal((await local.state()).selected,'4b');
});
test('shared-only GPU should not be mistaken for a 16GB discrete accelerator',()=>{
 assert.equal(chooseDevice('Vulkan0: AMD Radeon(TM) 610M (16238 MiB, 15001 MiB free)').device,'none');
 assert.equal(chooseDevice('CUDA0: NVIDIA GeForce RTX 4070 Laptop GPU (8188 MiB, 6220 MiB free)').recommend,'9b');
});

test('native generator instructions respect exact placeholders, approval gates and unresolved references',()=>{
 const ask=task=>engineRequest({format:{properties:{prompt:{},quote:{}}},messages:[{role:'system',content:'原有规则'},{role:'user',content:JSON.stringify(task)}],options:{}}).messages[0].content;
 assert.match(ask({draft:'精简说明，保留 {{变量}}。'}),/出现次数/);
 assert.match(ask({draft:'先制定方案，等我批准后再执行。'}),/权衡|比较/);
 assert.equal(ask({draft:'按刚才的方案执行',missing_reference:true}),'原有规则');
 assert.equal(ask({draft:'只检查文件'}),'原有规则');
});

test('partial GGUF survives temporary connection loss and validates resumed content',async t=>{
 const paths=await setup(t);let calls=0;
 await downloadModel(mock,paths,async()=>{
   if(!calls++)throw Object.assign(new TypeError('network'),{cause:{code:'ECONNRESET'}});
   return new Response(bytes);
 });
 assert.equal(calls,2);
 assert.deepEqual(await readFile(join(paths.dir,'qwen3.5-9b.gguf')),bytes);
});
