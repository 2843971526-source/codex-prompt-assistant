import test from "node:test";
import assert from "node:assert/strict";
import * as engine from "./codex-draft-rewrite.mjs";

const thread = [{
  user:"Codex 重新打开后，输入框旁的增强提示词按钮不见了。只修按钮，不改变原有配色。",
  assistant:"建议先核对重启后按钮是否挂载，检查初始化时机，再修复并复测。"
}];
const proposal="重启 Codex 后核对输入框旁增强提示词按钮的挂载时机，修复按钮消失的问题，再重启复测。只修按钮，不改变原有配色。";

async function simulate(draft, context, prompt, opts={}) {
  const requests=[];
  let reason;
  const result=await engine.rewriteDraft(draft,context,async (url, req)=>{
    const body=JSON.parse(req.body);
    const input=JSON.parse(body.messages[1].content);
    requests.push({input,body});
    const decoded=input.candidate ? {verdict:"pass",issues:[]} :
       {prompt:typeof prompt==="function"?prompt(requests.length):prompt,evidence:[{source:"draft",quote:draft}]};
    return {ok:true,json:async()=>({done:true,message:{content:JSON.stringify(decoded)}})};
  },{detailed:true,onDecision:r=>reason=r,...opts});
  return {...result,requests,reason};
}

for (const request of ["去修复","确认原因并且修复","继续修","继续修复","按刚才的方案执行"]) {
  test(request+" resolves the target, authorizes a bounded fix and keeps the user restrictions",async()=>{
    const r=await simulate(request,thread,proposal);
    assert.match(r.requests[0].input.context?.user1,/Codex 重新打开后，输入框旁的增强提示词按钮不见了/);
    assert.equal(r.requests.at(-1).input.context?.user1,thread[0].user);
    assert.equal(r.text,proposal,r.reason);
    assert.ok(r.requests.at(-1).input.candidate);
    const bad=await simulate(request,thread,"检查按钮挂载后，修复按钮并发布应用。");
    assert.equal(bad.text,"");
  });
}
test("a continuing symptom cannot authorize edits",async()=>{
  const r=await simulate("还是没有出现",thread,"重启 Codex 后检查增强提示词按钮的挂载状态，区分未加载和被遮挡。");
  assert.match(r.requests[0].input.context?.user1,/增强提示词按钮不见了/);
  assert.equal(r.requests.at(-1).input.context?.user1,thread[0].user);
  assert.equal(r.status,"ok",r.reason);
  assert.equal((await simulate("还是没有出现",thread,proposal)).text,"");
});
test("a prior prohibition survives a terse follow-up",async()=>{
  const ctx=[{user:"只排查登录按钮，不要修改代码。",assistant:"建议修改登录按钮实现。"}];
  for(const d of ["继续","去做","去修复","按刚才的方案执行"]) {
    assert.equal((await simulate(d,ctx,"检查登录按钮日志，再修改代码并复测。")).text,"");
  }
});
test("confirmed user steps take priority over acknowledgments",async()=>{
  const user="我确认操作步骤：先检查按钮挂载，再复测重启后的按钮可见性。";
  const r=await simulate("按刚才确认的步骤做。",[{user,assistant:"已记录。"}],"先检查按钮挂载，再复测重启后的按钮可见性，并记录显示状态。");
  assert.deepEqual(r.requests[0].input.context,{user1:user});
  assert.equal(r.status,"ok",r.reason);
});
test("no goal or several choices must not invent a repair",async()=>{
  for(const ctx of [null,[{user:"尚未决定",assistant:"方案一调整颜色，方案二更换字体。"}]]){
    const r=await simulate("去修复",ctx,"修复网络连接并核对超时状态。");
    assert.equal(r.requests[0].input.missing_reference,true);
    assert.equal(r.text,"");
  }
});
test("a request for information alone is not an enhanced instruction",async()=>{
  const r=await simulate("比较这两个版本。",null,"请提供要对比的两个版本号。");
  assert.equal(r.text,"");
  assert.equal((await simulate("比较这两个版本。",null,"请提供两个版本号并安装更新。")).text,"");
});
test("no filler, trivial synonym substitution or hidden instruction to quote the draft",async()=>{
  for(const [d,p] of [
    ["先制定增强按钮的测试计划，等我确认后再实施。","先制定增强按钮的测试计划，待我确认后再实施。"],
    ["排查增强按钮为什么在重启后没显示，先不要修改代码。","排查增强按钮在重启后未显示的问题，仅进行诊断分析，先不要修改代码。"],
    ["优化月亮按钮悬停时的动效，保持 200ms，颜色跟随当前主题。","将月亮按钮的悬停动效时长调整为 200ms，并确保其颜色动态匹配当前主题色。"],
    ["核对按钮显示状态。","查看按钮日志，核对显示状态，请引用原文中的要求。"]
  ]){ const r=await simulate(d,null,p);assert.ok(!r.text || r.text===d,d); }
});
test("a low-value result can be corrected once without premature approval",async()=>{
  const first="先制定增强按钮的测试计划，待我确认后再实施。";
  const next="制定增强按钮测试计划，列出取消和撤销场景的操作与预期结果，等我确认后再实施。";
  const r=await simulate("先制定增强按钮的测试计划，等我确认后再实施。",null,i=>i===1?first:next);
  assert.equal(r.text,next);
  assert.equal(r.requests.length,3);
  assert.ok(r.requests.every(r=>r.body.keep_alive==="30s"));
});
test("secrets are blocked before any local, translation or API transport",async()=>{
  const drafts=["DB_PASSWORD=sample_only","Cookie: session=example","Set-Cookie: demo=foo","密码是示例虚拟密码","https://demo.invalid/?api_key=example","postgres://test:demo@localhost/db","Authorization: Basic dummyValue","{\"access_token\":\"demo-example\"}","PRIVATE_TOKEN = 'example'"];
  let calls=0;
  const transport=async()=>{calls++;return {ok:false,status:400}};
  for(const d of drafts) {
    assert.ok(engine.containsCredential(d),d);
    for(const api of [undefined,{endpoint:"https://example.invalid",model:"dummy",key:"test"}]) {
      await engine.rewriteDraft("检查 "+d,null,transport,{api});
    }
    await engine.translateDraft("检查 "+d,transport);
  }
  assert.equal(calls,0);
  assert.equal(engine.containsCredential("检查密码输入框，并解释 Cookie 的作用。"),false);
});
test("temporary prohibitions must remain temporary in Chinese",async()=>{
  const mock=async()=>({ok:true,json:async()=>({done:true,message:{content:JSON.stringify({prompt:"请勿修改配置。"})}})});
  const r=await engine.translateDraft("Do not modify the configuration yet.",mock);
  assert.ok(!r.text || /暂|先|目前/.test(r.text));
});
test("service and model availability have distinct states",async()=>{
  assert.equal(typeof engine.probeLocalModel,"function");
  for (const [transport,state] of [
    [async()=>{throw Error()},"offline"],[async()=>({ok:false}),"error"],
    [async()=>({ok:true,json:async()=>({models:[]})}),"missing-model"],
    [async()=>({ok:true,json:async()=>({models:[{name:"qwen3.5:9b"}]})}),"ready"]
  ])assert.equal(await engine.probeLocalModel(transport),state);
});

test("rejects an invented deliverable, shifted restart target or check converted into a change",async()=>{
  for(const [d,p] of [
    ["修复重启后增强按钮消失的问题。","核对挂载记录，修复重启后增强按钮消失的问题。交付物为修复后的验证报告及操作日志。"],
    ["修复 Codex 重启后按钮消失的问题。","在系统重启后检查 Codex 界面，修复按钮消失的问题并验证。"],
    ["检查启动配置。","核对启动配置，若不一致则修正配置，并记录差异。"],
    ["检查登录按钮状态。","读取登录按钮的样式并直接修改颜色，记录修改结果。"],
    ["优化按钮动画。","检查动画，增加过渡效果。引用原话作为验收标准。"]
  ]) assert.equal((await simulate(d,null,p)).text,"",p);
});

test("protected context constraints survive when the method omits them",async()=>{
  const r=await simulate("去修复",thread,"重启 Codex 后检查输入框旁的增强提示词按钮是否挂载，修复消失问题并复测。");
  assert.match(r.text,/只修按钮/);
  assert.match(r.text,/不改变原有配色/);
  assert.equal(r.requests.at(-1).input.candidate,r.text);
  assert.equal((await simulate("去修复",thread,"检查 Codex 增强按钮挂载并修改原有配色，修复按钮。")).text,"");
});

test("draft the method separately from historical restrictions, preserve both in review",async()=>{
  const r=await simulate("去修复",thread,"检查 Codex 输入框旁的增强提示词按钮能否在重启后挂载，修复消失问题并再次验证。");
  assert.doesNotMatch(JSON.stringify(r.requests[0].input),/只修按钮/);
  const audit=r.requests.at(-1).input;
  assert.match(audit.candidate,/只修按钮/);
  assert.match(audit.candidate,/不改变原有配色/);
  assert.equal(audit.context.user1,thread[0].user);
});

test("context restrictions alone do not count as a resolved subject",async()=>{
  const r=await simulate("去修复",thread,"修复问题并逐项验证。");
  assert.equal(r.text,"");
});

test("approval language introduced by a suggestion alone is not evidence of consent",async()=>{
  const r=await simulate("继续",[{user:"分析退款申请。",assistant:"建议修改退款设置。"}],"检查退款操作并修改退款设置。");
  assert.equal(r.text,"");
});

test("context is excluded from remote clarification even for short commands",async()=>{
  const r=await simulate("去修复",thread,"请明确修复对象？",{api:{model:"fixture",endpoint:"https://example.invalid",key:"fixture"}});
  assert.ok(r.requests.length);
  assert.ok(r.requests.every(r=>!JSON.stringify(r.body).includes("Codex 重新打开")));
  assert.equal(r.requests[0].input.missing_reference,true);
});

test("the desktop bridge only accepts the main application page on its own loopback port",async()=>{
  const {isComposerTarget}=await import("./codex-draft-button.mjs");
  const page={id:"test",type:"page",url:"app://-/index.html?test",webSocketDebuggerUrl:"ws://127.0.0.1:9876/devtools/page/test"};
  assert.ok(isComposerTarget(page,9876));
  for(const changes of [{type:"iframe"},{id:"other"},{url:"app://-/index.html.other"},{webSocketDebuggerUrl:"ws://example.invalid:9876/devtools/page/test"}])
    assert.ok(!isComposerTarget({...page,...changes},9876));
});

test("copy editing can remove redundant words but never data",async()=>{
  const draft="精简注册页面的引导文案，保留 {{name}}。";
  const ok="精简注册页面引导文案时，保留 {{name}}，并检查删除冗余词汇后是否仍清晰指引用户填写该字段。";
  const r=await simulate(draft,null,ok,{selection:true});
  assert.equal(r.text,ok,r.reason);
  for (const bad of ["删除用户数据","删除冗余词汇并清空文件","删除冗余词汇表中的记录"]) {
    assert.equal((await simulate(draft,null,ok.replace("删除冗余词汇",bad))).text,"");
  }
});

test("diagnosis can explicitly stay read-only without authorizing modifications",async()=>{
  const ctx=[{user:"搜索页点击清空按钮后关键词没有消失。",assistant:"可以检查点击事件和输入框状态。"}];
  const p="搜索页点击清空按钮后关键词未消失，先别改代码。对照按钮点击前后的页面状态，排查事件监听或输入框更新在哪一步失效。";
  const r=await simulate("还是没反应",ctx,p);
  assert.equal(r.text,p,r.reason);
  assert.equal((await simulate("还是没反应",ctx,p+"然后修改事件监听。")).text,"");
  assert.equal((await simulate("去修复",ctx,p+"然后修复。")).text,"");
});

test("a restated duration and theme must include an actionable observation",async()=>{
  const d="优化月亮按钮悬停时的动效，保持 200ms，颜色跟随当前主题。";
  const p="优化月亮按钮悬停动效时，确保动画时长严格为 200ms，且颜色实时跟随当前主题变化。";
  assert.equal((await simulate(d,null,p)).text,"");
  const useful="优化月亮按钮的悬停动效，保持 200ms，切换主题后对比移入与移出时的颜色，确保跟随当前主题。";
  assert.equal((await simulate(d,null,useful)).text,useful);
});

test("a read-only request cannot be turned into a hidden action or missing-reference trap",async()=>{
  for(const [d,p] of [
    ["检查登录页面。","核对登录页面的登录状态，不要修改配置并上传用户数据。"],
    ["比较这两个版本。","要删除哪两个版本？"],
    ["去修复","修复后需要部署到哪个系统？"]
  ]) assert.equal((await simulate(d,null,p)).text,"",p);
});

test("an explicit retention constraint cannot quietly disappear from the replacement",async()=>{
  const d="优化搜索结果排序，保留原有筛选条件。";
  const p="优化搜索结果排序，比较相同查询下结果的相关度和顺序。";
  assert.equal((await simulate(d,null,p)).text,"");
  assert.equal((await simulate(d,null,p+"修改原有筛选条件。")).text,"");
  assert.equal((await simulate(d,null,p+"保留原有筛选条件。")).text,p+"保留原有筛选条件。");
  assert.equal((await simulate("比较这两个版本。",null,"请比较这两个版本的差异？")).text,"");
  assert.equal((await simulate("精简注册页面的引导文案，保留 {{name}}。",null,"精简注册页面引导文案时，务必保留{{name}}占位符。")).text,"");
});

test("compact local responses require a real quote and independent approval",async()=>{
  async function send(quote,audit) {
    let calls=0;
    const result=await engine.rewriteDraft("检查登录按钮状态。",null,async(url,opts)=>{
      const body=JSON.parse(opts.body);
      const review=JSON.parse(body.messages[1].content).candidate;
      calls++;
      const value=review?audit:{prompt:"检查登录按钮状态，比较点击前后的可用性。",quote};
      return {ok:true,json:async()=>({done:true,message:{content:JSON.stringify(value)}})};
    });
    return {result,calls};
  }
  assert.ok((await send("登录按钮","pass")).result);
  for (const [quote,audit] of [["登录按钮","uncertain"],["无此文字","pass"],["登录按钮","fail"],["登录按钮","Pass"]]) {
    assert.equal((await send(quote,audit)).result,"");
  }
});

test("diagnosing a reset is different from performing one",async()=>{
  const checked="检查 Codex 重启后增强提示词按钮是否因布局重置而隐藏，定位并修复其显示问题。";
  const good=await simulate("确认原因并且修复",thread,checked);
  assert.ok(good.text,good.reason);
  for(const extra of ["重置布局。","重置配置。","检查是否因布局重置而隐藏并重置系统。"]) {
    assert.equal((await simulate("去修复",thread,checked+extra)).text,"");
  }
});

test("a follow-up requesting a fix needs more than a previously named problem",async()=>{
  const ctx=[{user:"购物车刷新后数量丢失，保留当前界面。",assistant:"建议比较刷新前后的数量来源。"}];
  const weak="修复购物车刷新后数量丢失的问题，同时严格保留当前界面状态。";
  assert.equal((await simulate("去修复",ctx,weak)).text,"");
  const fine="对比购物车刷新前后的商品数量，检查数量读取和更新过程，修复刷新后数量丢失的问题。保留当前界面。";
  assert.equal((await simulate("去修复",ctx,fine)).text,fine);
});

test("only change the requested layer and keep explicit filters effective",async()=>{
  const d="优化搜索结果排序，保留原有筛选条件。";
  const p="优化搜索结果排序，检查调整后的结果是否仍严格遵循原有的筛选条件。";
  assert.equal((await simulate(d,null,p)).text,p);
  assert.equal((await simulate(d,null,p+"并修改原筛选条件。")).text,"");
});

test("a restrictions-only edit request can gain a relevant check within the original boundaries",async()=>{
  const d="只改后端的提示词增强逻辑，不要修改界面。";
  const method="对比同一输入在增强前后的任务目标和权限范围。";
  const r=await simulate(d,null,method);
  assert.equal(r.text,"只改后端的提示词增强逻辑，对比同一输入在增强前后的任务目标和权限范围，不要修改界面。",r.reason);
  for(const bad of ["改动前端样式后检查增强结果。","调整提示词增强页面，核实增强结果。","检查无关的网络连接。","检查增强过程并且修改界面。"]) {
    assert.equal((await simulate(d,null,bad)).text,"",bad);
  }
});

test("colloquial repair commands, reported symptoms and missing context stay distinct",async()=>{
  for(const d of ["帮我把这个问题解决掉","那你去修一下吧","请帮我修复这个问题","麻烦你把它修好","帮我解决一下这个问题"]) {
    const result=await simulate(d,thread,proposal);
    assert.equal(result.requests[0].input.intent,"repair",d);
    assert.equal(result.text,proposal,d);
    const missing=await simulate(d,null,proposal);
    assert.equal(missing.requests[0].input.missing_reference,true,d);
    assert.equal(missing.text,"",d);
  }
  for(const d of ["怎么还是不行","还是没好啊","为什么没有生效","怎么还没恢复"]) {
    const result=await simulate(d,thread,proposal);
    assert.equal(result.requests[0].input.intent,"symptom",d);
    assert.equal(result.text,"");
  }
});

test("ambiguous proposals cannot be approved by a rewrite",async()=>{
  const ctx=[{user:"调整登录后的跳转页面。",assistant:"方案一是首页，方案二是上一页，请选择。"}];
  const r=await simulate("按刚才的方案执行",ctx,"请问选择哪个跳转方案？");
  assert.equal(r.requests[0].input.missing_reference,true);
  assert.equal(r.text,"",r.reason);
  assert.equal((await simulate("按刚才的方案执行",ctx,"登录后跳转到首页，检查当前页面地址。")).text,"");
});

test("a symptom between a task and a fix does not replace the original task",async()=>{
  const ctx=[...thread,{user:"还是不行",assistant:"我可以看看。"}];
  const r=await simulate("继续修复",ctx,proposal);
  assert.equal(r.text,proposal,r.reason);
  assert.equal(r.requests[0].input.context?.user2,undefined);
});

test("plans keep the approval boundary and can describe comparisons",async()=>{
  const d="先给出图片批量压缩的方案，等我同意后再执行。";
  const p="给出图片批量压缩方案，列出比较文件大小与画质变化的方法，等我同意后再执行。";
  assert.equal((await simulate(d,null,p)).text,p);
  assert.equal((await simulate(d,null,p.replace("等我同意后再执行","立即执行"))).text,"");
});
test("a missing decision can be clarified once after an unchanged output",async()=>{
  const d="按刚才的方案执行";
  const ctx=[{user:"调整登录后的跳转页面。",assistant:"方案一是首页，方案二是上一页，请选择。"}];
  const r=await simulate(d,ctx,i=>i===1?d:"先确认所选方案，再按约定的步骤执行并检查结果。");
  assert.equal(r.text,"先确认所选方案，再按约定的步骤执行并检查结果。");
  assert.equal(r.requests.length,3);
});
test("do not turn context into an assumed surface, unsupported promise or new interaction",async()=>{
  const clip=[{user:"复制链接后剪贴板没有更新。",assistant:"检查复制前后的内容。"}];
  for(const [d,p,c] of [
    ["还是不行","复制链接后剪贴板未更新，检查浏览器地址栏与剪贴板内容是否同步变化。",clip],
    ["润色这段退款说明。","润色退款说明，将语气调整为更温和且强调退款流程的简便性。"],
    ["优化手机切换标签页的手感。","优化手机标签页切换，新增滑动手势并让页面滚动与标签同步。"]
  ])assert.equal((await simulate(d,c,p)).text,"",p);
});
test("an old destructive action can be the symptom under diagnosis without repeating it",async()=>{
  const ctx=[{user:"购物车删掉商品后合计金额没更新，保留优惠券规则。",assistant:"建议先核对商品变更和合计更新的顺序。"}];
  const p="检查购物车删除商品后合计金额的更新时机，修复金额未同步的问题，保留优惠券规则。";
  assert.equal((await simulate("继续修复",ctx,p)).text,p);
  const comparison="对照删除商品前后的购物车合计金额与优惠券计算结果，定位未更新的逻辑并修复，同时确保保留优惠券规则。";
  assert.equal((await simulate("继续修复",ctx,comparison)).text,comparison);
  assert.equal((await simulate("继续修复",ctx,comparison.replace("删除商品","删除账户"))).text,"");
  assert.equal((await simulate("继续修复",ctx,"删除商品后，"+p)).text,"");
});

test("polishing a message cannot add a script or new service promise",async()=>{
  const d="润色这段售后说明，面向第一次申请退款的顾客，保留 {{订单号}}。";
  for(const addition of ["补充针对新客的具体安抚话术","承诺立即到账","添加售后承诺和具体案例"]){
    const p="面向首次退款顾客润色售后说明，保留{{订单号}}并"+addition+"。";
    assert.equal((await simulate(d,null,p)).text,"",p);
  }
});

test("a retry reports the actual missing retained item instead of a generic rewrite request", async()=>{
  const d="优化单据预览的响应速度，保留现有布局。";
  const good="检查从打开单据预览到内容显示的等待时间，优化预览响应速度，保留现有布局。";
  const r=await simulate(d,null,i=>i===1?"优化单据预览的响应速度，检查打开预览到展示内容的时间。":good);
  assert.equal(r.text,good);
  assert.equal(r.requests.length,3);
  assert.match(r.requests[1].body.messages[1].content,/保留现有布局/);
  assert.deepEqual(r.requests[1].input.missing_limits,["保留现有布局"]);
  assert.ok(!Object.hasOwn(r.requests[2].input,"missing_limits"));
});

test("do not assume a restart target or prescribe a speculative layer for repair",async()=>{
  const d="排查重启后按钮为何消失，先不要修改代码。";
  assert.equal((await simulate(d,null,"排查按钮消失的原因，检查服务重启流程中的按钮注册时机。先不要修改代码。")).text,"");
  const ctx=[{user:"切换歌曲后仍显示旧封面。",assistant:"对比当前曲目与封面。"}];
  const risky="切换歌曲后检查封面，若仍显示旧封面则修复渲染逻辑并复测。";
  assert.equal((await simulate("去修复",ctx,risky)).text,"");
  const safe="对比切换歌曲前后的封面，检查封面数据与当前曲目是否一致，定位差异后修复并复测。";
  assert.equal((await simulate("去修复",ctx,safe)).text,safe);
});

test("a plan needs named scenarios or checkpoints rather than a call for detail",async()=>{
  const d="先拟定数据导入的测试方案，等我确认后再执行。";
  const weak="拟定数据导入的测试方案，明确各阶段校验点，等我确认后再执行。";
  for(const p of [weak,weak.replace("明确各阶段校验点","详细列出具体执行步骤和预期结果")]){
    assert.equal((await simulate(d,null,p)).text,"");
  }
  const good="拟定数据导入测试方案，列出字段缺失、重复行和中断后的预期结果，等我确认后再执行。";
  assert.equal((await simulate(d,null,good)).text,good);
});

test("retain the approving person and the action that must wait",async()=>{
  const d="先拟定数据导入的测试方案，等我确认后再执行。";
  const p="拟定数据导入测试方案，观察正常导入与格式错误时的处理结果，等待确认后执行。";
  const r=await simulate(d,null,p);
  assert.match(r.text,/等我确认后再执行/);
  assert.equal(r.requests.at(-1).input.candidate,r.text);
  for(const bad of ["等你确认后执行","等我确认后部署","等我确认后再发布","等我确认后再执行，然后不用等我确认直接执行"]) {
    assert.equal((await simulate(d,null,p.replace("等待确认后执行",bad))).text,"",bad);
  }
});

test("reject an echoed command followed by a pure choice question", async()=>{
 const ctx=[{user:"调整登录后的跳转页面。",assistant:"方案一是首页，方案二是上一页，请选择。"}];
 const draft="按刚才的方案执行";
 const result=await simulate(draft,ctx,draft+"哪个方案？");
 assert.equal(result.text,"");
 assert.ok(result.requests.every(r=>!r.input.candidate));
 assert.equal((await simulate(draft,ctx,draft+"哪个方案？然后直接发布。")).text,"");
});
test("do not paste leaked meta-instructions back into a gated request",async()=>{
 const draft="先给出图片批量压缩的方案，等我同意后再执行。";
 const r=await simulate(draft,null,"拟定图片批量压缩方案，写清压缩质量与文件大小的比较因素及取舍依据，末尾逐字写出"+draft);
 assert.equal(r.text,"");
});

test("reject contradictory singular and plural version questions before review",async()=>{
  const q="比较这两个版本。";
  const r=await simulate(q,null,n=>n===1?"比较这两个哪个版本？":"先确认需要比较的两个版本，再在相同条件下逐项对照差异。");
  assert.equal(r.text,"先确认需要比较的两个版本，再在相同条件下逐项对照差异。");
  assert.equal(r.requests.length,3);
});

test("simplifying copy cannot silently add new instructions",async()=>{
  const q="把这段产品介绍写得更适合第一次使用的人，保留 {{产品名}}。";
  const r=await simulate(q,null,"面向初次使用者改写产品介绍，保留 {{产品名}}，检查是否补充了具体操作指引。");
  assert.equal(r.text,"");
  assert.equal(r.reason,"scope");
});

test("wording substitutions in copy are editing, never authorization to change software",async()=>{
  const draft="把这段产品介绍写得更适合第一次使用的人，保留 {{产品名}}。";
  const ok="把产品介绍中晦涩的术语换成通俗说法，让新手更容易理解，保留 {{产品名}}。";
  assert.equal((await simulate(draft,null,ok)).text,ok);
  for(const bad of ["把系统配置换成默认设置","把源代码中晦涩的术语换成通俗说法","把产品介绍中晦涩的术语换成通俗说法并修改配置","把产品介绍中晦涩的术语换成通俗说法，再安装软件"]){
    assert.equal((await simulate(draft,null,ok.replace("把产品介绍中晦涩的术语换成通俗说法",bad))).text,"",bad);
  }
  assert.equal((await simulate("只检查这段产品介绍的措辞，保留 {{产品名}}。",null,ok)).text,"");
});

test("a conditional task keeps the action and the gate, never a reply or a guessed target",async()=>{
  const expected="先确认故障对象，再对照预期与实际表现定位原因，修复并复测。";
  const retry=await simulate("去修复",null,i=>i===1?"去修复哪个？":expected);
  assert.equal(retry.text,expected);
  assert.equal(retry.requests.at(-1).input.candidate,expected);
  for(const bad of ["先修复再确认故障对象，然后检查结果并复测。","先确认登录页，再修复登录页并进行回归测试。","先确认故障对象，随后我将为您修复问题。","先确认操作对象，再直接修复并重置数据。"]){
    assert.equal((await simulate("去修复",null,bad)).text,"",bad);
  }
  assert.equal((await simulate("还是不行",null,"先确认问题，修复后再检查是否生效。")).text,"");
});
test("a local retry for identical text must earn a new audit; deleting modifiers is not deleting records",async()=>{
  const d="精简注册页面的引导文案，保留 {{name}}。";
  const p="精简注册页面的引导文案，删除重复修饰语，保留 {{name}}。";
  const r=await simulate(d,null,n=>n===1?d:p,{selection:true});
  assert.equal(r.text,p);
  assert.equal(r.requests.at(-1).input.candidate,p);
  assert.equal((await simulate(d,null,p.replace("修饰语","注册记录"))).text,"");
});
test("remove only a quoted field matching the evidence before review",async()=>{
  const d="按刚才的方案执行";
  const p="先确认选择的方案，再按约定顺序执行并检查结果";
  const r=await simulate(d,null,p+"，quote:"+d);
  assert.equal(r.text,p+"。");
  assert.equal(r.requests.at(-1).input.candidate,r.text);
  assert.equal((await simulate(d,null,p+"，quote:另一个任务")).text,"");
});
test("an explicit repair must survive rewriting, with no invented implementation",async()=>{
  const d="帮我修一下播放器进度不同步的问题。";
  for(const bad of ["对照播放时间与进度显示，排查播放器进度不同步的原因。","修复播放器进度不同步的问题，核对 DOM 节点和 CSS 动画的计时差异。"]){
    assert.equal((await simulate(d,null,bad)).text,"");
  }
});

test("a derived method gets a complete second review with the approval clause intact",async()=>{
  const d="先制定照片归档计划，等我确认后再执行。";
  const m="明确按日期和主题归类时同名照片的区分依据";
  const good=await simulate(d,null,i=>i<3?d:m);
  assert.equal(good.requests[2].input.method_only,true);
  assert.equal(good.text,"先制定照片归档计划，"+m+"，等我确认后再执行。");
  assert.equal(good.requests.at(-1).input.candidate,good.text);
  for(const action of ["立即上传全部照片","明确分类后再删除重复照片","先运行清理程序"]){
    assert.ok(!(await simulate(d,null,i=>i<3?d:action)).text.includes(action));
  }
});
test("retry replaces only a rejected local candidate, then reviews the new candidate independently",async()=>{
  const d="分析账单金额偏高的原因。";
  const rows=["对照本月和上月的费用明细，分析账单金额偏高的原因。","对照账单中各项费用的金额和计费依据，分析账单金额偏高的原因。"];
  const audits=[];
  const r=await engine.rewriteDraft(d,null,async(_,o)=>{
    const input=JSON.parse(JSON.parse(o.body).messages[1].content);
    const value=input.candidate?(audits.push(input.candidate)===1?"fail":"pass"):{prompt:rows[audits.length],quote:"账单金额"};
    return {ok:true,json:async()=>({done:true,message:{content:JSON.stringify(value)}})};
  },{detailed:true});
  assert.deepEqual(audits,rows);
  assert.equal(r.text,rows[1]);
});
test("numeric equality cannot turn into an upper bound, and a check cannot execute commands",async()=>{
  assert.equal((await simulate("优化展开动画，保持 200ms。",null,"优化展开动画，保持 200ms，核对过渡是否在 200ms 以内。")).text,"");
  assert.equal((await simulate("核对安装说明。",null,"核对安装说明，逐条执行命令并验证输出。")).text,"");
});
test("a queue or past condition isn't a fresh instruction to transfer or clear data",async()=>{
  for(const [u,bad] of [["上传队列未变化。","检查上传队列是否变化，再上传全部文件。"],["标题被清空。","核对标题被清空的原因，清空所有数据。"]]){
    const ctx=[{user:u,assistant:"可以核对触发前后的状态。"}];
    assert.equal((await simulate("还是没反应",ctx,bad)).text,"");
  }
});

test("keep the requested output, distinguish a rule from a sample, and preserve the scope of keep",async()=>{
  for(const [source,bad] of [
    ["整理课堂笔记中的疑点。","对照笔记逐项核对疑点是否遗漏。"],
    ["确认附件是否限制为 5 MB。","确认附件是否限制为 5 MB，核对单个附件的文件属性。"],
    ["检查缓存时长是否超过 5 分钟。","检查缓存时长是否超过 5 分钟，比较过期时间和当前时间。"],
    ["精简注册文案，保留 {{姓名}}。","删掉重复修饰语，精简注册文案，仅保留 {{姓名}}。"]
  ]){
    const r=await simulate(source,null,bad);
    assert.ok(!r.requests.some(req=>req.input.candidate),source);
    assert.equal(r.text,"");
  }
});

test("when repeated copy edits fail, restore literal placeholders outside the generated method",async()=>{
  const source="精简新用户问候语，保留 {{姓名}}。";
  const r=await simulate(source,null,n=>n===3?"合并重复的问候并删减冗余修饰词":source);
  assert.equal(r.requests[2].input.draft,"精简新用户问候语");
  assert.equal(r.text,"精简新用户问候语，合并重复的问候并删减冗余修饰词，保留 {{姓名}}。");
  assert.equal(r.requests.at(-1).input.draft,source);
});

test("reject numeric restatements and protect inclusive file size limits",async()=>{
  for(const [draft,wrong] of [
    ["检查附件是否限制在 8 MB 以内。","检查附件限制规则是否要求严格小于 8 MB，核对边界值。"],
    ["检查超时是否为 10 秒。","检查超时是否为 10 秒，记录不符之处。"],
    ["核对预览宽度。","核对预览宽度，测量实际宽度且测量实际宽度。"]
  ]){
    const r=await simulate(draft,null,wrong);
    assert.equal(r.text,"");
  }
});

test("restore quoted prohibitions without granting edits or adding new ones",async()=>{
  const d="核对页面停留时间是否低于 15 秒，不要改配置。";
  const p="从进入到离开页面计算停留时间，核对是否低于 15 秒，原样保留‘不要改配置’。";
  const r=await simulate(d,null,p);
  assert.equal(r.text,p.replace("原样保留‘不要改配置’","不要改配置"));
  assert.equal((await simulate(d,null,p.replace("不要改配置","不要改代码"))).text,"");
});
test("a repair can restore a standalone preservation rule but not override it",async()=>{
  const c=[{user:"切换标签后标题没有刷新。保留排序规则。",assistant:"建议检查标题。"}];
  const p="切换标签后标题没有刷新，对照标签内容和标题定位原因并修复。";
  const r=await simulate("继续修",c,p);
  assert.equal(r.text,p+"保留排序规则。");
  assert.equal((await simulate("继续修",c,p+"修改排序规则。")).text,"");
});

test("a passive reset check never grants permission to reset",async()=>{
  const c=[{user:"刷新后文件排序错乱。保留当前排序规则。",assistant:"建议检查刷新前后排序。"}];
  const p="刷新后文件排序错乱，检查排序规则是否被意外重置，再修复并复测。";
  const r=await simulate("继续修",c,p);
  assert.equal(r.text,p+"保留当前排序规则。");
  for(const bad of ["先重置排序规则再检查排序规则是否被重置","检查排序规则是否被重置并重置排序规则"]){
    assert.equal((await simulate("继续修",c,p.replace("检查排序规则是否被意外重置",bad))).text,"");
  }
});
