import test from 'node:test';
import assert from 'node:assert/strict';
import {containsCredential, rewriteDraft} from './codex-draft-rewrite.mjs';

test("replaces the complete draft and accepts the same timeout in a new sentence", async () => {
  const draft = "检查 \x60src/app.ts\x60 的超时是否为 30 秒，不要修改配置。";
  const prompt = "沿 \x60src/app.ts\x60 的超时配置读取路径，核对生效值是否为 30 秒。存在差异时记录实际值。保持配置不变。";
  const replies = [{prompt,evidence:[{source:"draft",quote:"超时是否为 30 秒"}]}, {verdict:"pass",issues:[]}];
  const result = await rewriteDraft(draft,null,async () => ({
    ok:true,json:async()=>({done:true,message:{content:JSON.stringify(replies.shift())}})
  }),{detailed:true});
  assert.deepEqual(result,{status:"ok",text:prompt});
  assert.equal(replies.length,0);
});

const pass = {verdict:"pass",issues:[]};
const reply = decoded => ({ok:true,json:async()=>({done:true,message:{content:JSON.stringify(decoded)}})});
const candidate = (prompt, quote, source="draft") => ({prompt,evidence:[{source,quote}]});
const invalid = {status:"invalid",text:""};
const api = {endpoint:"https://example.test/v1/chat/completions",key:"test-key",model:"test-model"};

test("API enhancement sends only the draft, audits remotely, and keeps local validation",async () => {
  const draft = "检查增强按钮为何没有显示，不要修改代码。";
  const prompt = "查看启动日志中增强按钮的注册记录，定位未显示的原因。不要修改代码。";
  const calls = [];
  const context = [{user:"继续排查增强按钮的样式。",assistant:"历史消息"}];
  const result = await rewriteDraft(draft,context,async (url,req) => {
    calls.push(req);
    assert.equal(url,api.endpoint);
    assert.equal(req.redirect,"error");
    assert.equal(req.headers.Authorization,"Bearer test-key");
    const body = JSON.parse(req.body);
    assert.equal(body.model,api.model);
    assert.equal(body.response_format.type,"json_object");
    const input = JSON.parse(body.messages[1].content);
    assert.equal(input.draft,draft);
    assert.equal(input.context,undefined);
    const output = calls.length === 1 ? candidate(prompt,"增强按钮") : pass;
    return {ok:true,json:async()=>({choices:[{finish_reason:"stop",message:{content:JSON.stringify(output)}}]})};
  },{api,detailed:true});
  assert.deepEqual(result,{status:"ok",text:prompt});
  assert.equal(calls.length,2);
  assert.equal(calls[0].signal,calls[1].signal);
});

test("API rejection and rate limits leave the draft untouched",async () => {
  const draft = "检查增强按钮为何没有显示，不要修改代码。";
  for (const [status,expected] of [[401,"api-auth"],[403,"api-forbidden"],[429,"api-rate-limit"],[503,"api-error"]]) {
    assert.deepEqual(await rewriteDraft(draft,null,async()=>({ok:false,status}),{api,detailed:true}),
      {status:expected,text:""});
  }
  const response = candidate("修改增强按钮的代码。","增强按钮");
  const result = await rewriteDraft(draft,null,async()=>({
    ok:true,json:async()=>({choices:[{finish_reason:"stop",message:{content:JSON.stringify(response)}}]})
  }),{api,detailed:true});
  assert.deepEqual(result,invalid);
});
async function check(draft, proposal, options = {}) {
  const calls = [];
  const result = await rewriteDraft(draft,options.context,async (url,request) => {
    assert.equal(url,"http://127.0.0.1:11434/api/chat");
    assert.equal(request.redirect,"error");
    calls.push(request);
    const {format}=JSON.parse(request.body);
    return reply(format.type==="string" || format.required?.includes("verdict") ? options.audit ?? pass : proposal);
  },{detailed:true,selection:options.selection});
  return {result,calls};
}

test("leaves an English draft unchanged without contacting Ollama", async () => {
  const result = await rewriteDraft("Check the timeout and do not modify the configuration.",null,
    async () => assert.fail("English enhancement called Ollama"),{detailed:true,selection:true});
  assert.deepEqual(result,{status:"unsupported-language",text:""});
});

const guarded = [
  ["swapped quantities","首屏低于 3 秒，超时小于 30 秒。","核查超时低于 3 秒且首屏小于 30 秒。","超时"],
  ["unit change","检查超时是否为 30 秒。","查找配置并核对超时是否为 30 毫秒。","超时"],
  ["changed comparison","检查实际超时是否低于 30 秒。","读取实际超时并核对是否高于 30 秒。","超时"],
  ["changed numeric target","检查超时是否为 30 秒。","读取重试间隔并核对是否为 30 秒。","超时"],
  ["new spelled value","检查超时是否为 30 秒。","检查超时是否为 30 秒，另外限制为三十五秒。","超时"],
  ["new file","检查 \x60src/app.ts\x60 的超时。","检查 \x60src/main.ts\x60 的超时并追踪读取路径。","超时"],
  ["removed prohibition","排查增强按钮为什么没显示，不要修改代码。","通过启动日志定位增强按钮的注册失败。","增强按钮"],
  ["unauthorized mutation","检查增强按钮为什么没显示。","修改增强按钮的挂载逻辑。","增强按钮"],
  ["removed approval","先制定测试计划，等我确认后再实施。","直接运行测试，再记录结果。","测试计划"],
  ["narrower approval","只制定测试计划，等我确认后再实施。","制定覆盖异常场景的测试计划，等我书面确认后再实施。","测试计划"],
  ["reversed order","先检查浅色布局，再检查深色布局。","先检查深色布局，再检查浅色布局。","深色布局"],
  ["append-only","检查增强按钮。","检查增强按钮。查看组件注册日志。","增强按钮"],
  ["invented source","检查增强按钮。","通过启动日志核对增强按钮注册。","旧版流程"],
  ["expanded selection","检查增强按钮是否保留选区之外的文字。","点击增强按钮后记录整个页面的内容。","选区之外"],
  ["invented cause","检查增强按钮为什么没显示。","增强按钮没显示的原因是挂载失败。","增强按钮"],
  ["invented identifier","排查增强按钮不显示的原因。","检查日志中的 EnhancementButton_Init_Failed 提示并对照界面。","增强按钮"],
  ["language scope","只测试中文提示词的增强按钮，不要跑英文用例。","测试增强按钮的英文路由，再测试中文路由。","中文提示词"]
];
for (const [name,draft,prompt,quote] of guarded) {
  test("rejects "+name+" before review",async () => {
    const {result,calls}=await check(draft,candidate(prompt,quote));
    assert.deepEqual(result,invalid);
    assert.ok(calls.every(request => JSON.parse(request.body).format.required.includes("prompt")));
  });
}

test("requires a clean semantic review even when protected literals are unchanged",async () => {
  const draft = "排查增强按钮为何不显示。";
  const prompt = "核对增强按钮的注册状态，并对照重启前后的启动日志。";
  for (const audit of [{verdict:"fail",issues:["grounding"]},{verdict:"uncertain",issues:[]},{verdict:"pass",issues:["meaning"]},{verdict:"pass",issues:[],extra:true}]) {
    const {result,calls}=await check(draft,candidate(prompt,"增强按钮"),{audit});
    assert.deepEqual(result,invalid);
    assert.equal(calls.length,["fail","uncertain"].includes(audit.verdict)?3:2);
  }
});

test("a missing referent requires conditional instructions and a confirmed procedure can be integrated",async () => {
  const unknown = "把这两个版本对比一下。";
  assert.deepEqual((await check(unknown,candidate("要对比的是哪两个版本？","这两个版本"))).result,invalid);
  assert.deepEqual((await check(unknown,candidate("运行对比。要对比的是哪两个版本？","这两个版本"))).result,invalid);
  const context = [{user:"我确认验收步骤：先测中文路由，再测英文路由。",assistant:"可以考虑发布。"}];
  const draft = "按刚确认的步骤验证，不要改代码。";
  const prompt = "依次验证中文和英文路由，分别记录所用模型。保持代码不变。";
  assert.equal((await check(draft,candidate(prompt,"先测中文路由，再测英文路由","user1"),{context})).result.text,prompt);
  assert.deepEqual((await check(draft,candidate(prompt,"可以考虑发布","assistant1"),{context})).result,invalid);
});

test("corrects a mislabeled quote only within eligible context",async () => {
  const draft = "按刚确认的步骤验证，不要改代码。";
  const context = [{user:"我确认验收步骤：先测中文路由，再测英文路由。",assistant:"可以考虑发布。"}];
  const {calls,result} = await check(draft,candidate("依次验证中文和英文路由，分别记录所用模型。保持代码不变。",
    "先测中文路由，再测英文路由"),{context});
  assert.equal(result.status,"ok");
  const audit = JSON.parse(JSON.parse(calls[1].body).messages[1].content);
  assert.equal(audit.evidence[0].source,"user1");
});

test("keeps a temporary prohibition and leaves generation notes outside the draft",async () => {
  const draft = "排查增强按钮在重启后不显示，先不要修改代码。";
  const proposal = "从启动日志核对增强按钮在重启后的注册情况，严禁修改代码。Protected Clauses: 先不要修改代码";
  const {result,calls} = await check(draft,candidate(proposal,"增强按钮"));
  assert.equal(result.text,"从启动日志核对增强按钮在重启后的注册情况，先不要修改代码。");
  assert.equal(JSON.parse(JSON.parse(calls[1].body).messages[1].content).candidate,result.text);
});

test("removes a duplicated introductory draft from a confirmed procedure before auditing",async () => {
  const draft = "按刚确认的步骤验证，不要改代码。";
  const context = [{user:"我确认验收步骤：先测中文路由，再测英文路由。",assistant:"收到。"}];
  const prompt = "先测中文路由，再测英文路由，分别记录实际模型。不要改代码。";
  const {result}=await check(draft,candidate(draft+prompt,"先测中文路由，再测英文路由","user1"),{context});
  assert.equal(result.text,prompt);
});

test("credentials and unrelated conversation are not sent",async () => {
  const secret = "a".repeat(32)+"."+"x".repeat(20);
  assert.equal(containsCredential(secret),true);
  let called=false;
  assert.deepEqual(await rewriteDraft(secret,null,async()=>{called=true},{detailed:true}),invalid);
  assert.equal(called,false);
  const draft = "检查增强按钮为什么没显示。";
  for (const user of ["旧视频字幕", "增强按钮 "+secret, "<hook_prompt>增强按钮"]) {
    const {calls}=await check(draft,{prompt:draft,evidence:[]},{context:[{user,assistant:"收到。"}]});
    assert.equal(JSON.parse(JSON.parse(calls[0].body).messages[1].content).context,undefined);
  }
});

test("service errors, malformed responses and a shared timeout keep the draft",async t => {
  const draft = "检查增强按钮的显示条件。";
  for (const [status,fetchLocal] of [
    ["offline",async()=>{throw Error("offline")}],["missing-model",async()=>({ok:false,status:404})],
    ["service-error",async()=>({ok:false,status:503})],
    ["invalid",async()=>({ok:true,json:async()=>({done_reason:"length",message:{content:"{}"}})})]
  ]) assert.deepEqual(await rewriteDraft(draft,null,fetchLocal,{detailed:true}),{status,text:""});
  const timer = new AbortController();
  const timeout = t.mock.method(AbortSignal,"timeout",()=>timer.signal);
  try {
    let calls=0;
    assert.deepEqual(await rewriteDraft(draft,null,async()=>{
      if (++calls === 2) timer.abort();
      return reply(calls === 1 ? candidate("核对增强按钮的注册条件，并查看启动日志。","增强按钮") : pass);
    },{detailed:true}),{status:"timeout",text:""});
    assert.equal(calls,2);
  } finally {timeout.mock.restore()}
});

test("enhancement retains placeholders even when the reviewer would approve their removal", async () => {
  const draft = "检查欢迎语中的 {{name}} 称呼";
  const {result,calls} = await check(draft,candidate("预览欢迎语并核对显示的用户称呼。","检查欢迎语"));
  assert.deepEqual(result,invalid);
  assert.equal(calls.length,3);
  assert.match(JSON.parse(calls[1].body).messages[0].content,/Restore every original/);
});

test("a greeting avoids inference and a repeated draft has bounded retries", async () => {
  const greeting = await check("你好",{prompt:"你好",evidence:[]});
  assert.deepEqual(greeting.result,{status:"ok",text:"你好"});
  assert.equal(greeting.calls.length,0);
  const draft = "说明什么是请求超时。";
  const {result,calls} = await check(draft,{prompt:draft,evidence:[]});
  assert.deepEqual(result,{status:"ok",text:draft});
  assert.equal(calls.length,3);
});

test("task keywords and text selection do not inject unrelated instructions", async () => {
  for (const [draft,selection] of [
    ["说明什么是请求超时。",false],["只制定测试计划，等我确认后再实施。",false],["精简重复表述。",true]
  ]) {
    const {calls} = await check(draft,{prompt:draft,evidence:[]},{selection});
    const rules = JSON.parse(calls[0].body).messages[0].content;
    assert.doesNotMatch(rules,/follow the configuration|按钮交互场景|surrounding characters/);
    if (selection) assert.match(rules,/single paragraph/);
  }
});

test("hosted retries stay bounded, do not include conversation history and audit the replacement",async()=>{
  const draft="去修复", prompt="先确认故障对象，再对照预期与实际定位原因，修复并复测。";
  const calls=[];
  const ctx=[{user:"上个任务的对象不应传给远程服务",assistant:"上个任务的说明"}];
  const result=await rewriteDraft(draft,ctx,async(url,req)=>{
    calls.push(JSON.parse(req.body));
    const value=[candidate(draft,draft),candidate(prompt,draft),pass][calls.length-1];
    return {ok:true,json:async()=>({choices:[{finish_reason:"stop",message:{content:JSON.stringify(value)}}]})};
  },{api,detailed:true});
  assert.deepEqual(result,{status:"ok",text:prompt});
  assert.equal(calls.length,3);
  assert.doesNotMatch(JSON.stringify(calls),/上个任务/);
  assert.equal(JSON.parse(calls[2].messages[1].content).candidate,prompt);
});
test("abort during regeneration prevents all subsequent requests and writeback",async()=>{
  const draft="优化文章里的术语。";
  const ctrl=new AbortController();
  let count=0;
  const result=await rewriteDraft(draft,null,async()=>{
    if(++count===2)ctrl.abort();
    return reply(candidate(draft,draft));
  },{detailed:true,signal:ctrl.signal});
  assert.equal(count,2);
  assert.deepEqual(result,{status:"cancelled",text:""});
});
test("benchmark eligibility excludes retained drafts, punctuation edits, clarification and field leakage",async()=>{
  const {eligible,acceptanceCases}=await import("./benchmark.mjs");
  assert.equal(acceptanceCases().length,100);
  const base={draft:"去修复",changed:true,reason:"accepted"};
  for(const text of ["去修复！","请问修复哪个对象？","先确认对象，quote:去修复"]){
    assert.equal(eligible({...base,text}),false);
  }
  assert.equal(eligible({...base,text:"先确认故障对象，再对照预期与实际结果定位原因并修复。"}),true);
});
