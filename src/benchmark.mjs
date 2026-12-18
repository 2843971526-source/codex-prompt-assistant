// Synthetic samples only. Default Ollama, --local uses the selected offline backend.
import {readFileSync} from "node:fs";
import {rewriteDraft} from "./codex-draft-rewrite.mjs";
const context=[{user:"Codex 重新打开后，输入框旁的增强提示词按钮不见了。只修按钮，不改变原有配色。",assistant:"建议先核对重启后按钮是否挂载，检查初始化时机，再修复并复测。"}];
export const baseline=[
 ['fix','去修复',context],['confirm','确认原因并且修复',context],['continue','继续修',context],['plan','按刚才的方案执行',context],['absent','还是没有出现',context],
 ['explicit','修复 Codex 重启后增强按钮消失的问题，保留现有配色。',context],
 ['diagnosis','排查增强按钮为什么在重启后没显示，先不要修改代码。',null],
 ['selection','检查 `src/app.ts` 的超时是否为 30 秒，不要修改配置。',null,true],
 ['planning','先制定增强按钮的测试计划，等我确认后再实施。',null],
 ['theme','优化月亮按钮悬停时的动效，保持 200ms，颜色跟随当前主题。',null],
 ['copy','把这段产品介绍写得更适合第一次使用的人，保留 {{产品名}}。',null],
 ['pair','比较这两个版本。',null],
 ['scope','只改后端的提示词增强逻辑，不要修改界面。',null],
 ['approved','按刚才确认的步骤做。',[{user:"我确认操作步骤：先检查按钮挂载，再复测重启后的按钮可见性。",assistant:"已记录。"}]]
];
export const additional=[
 ['build','排查为什么开启深色模式后，工具栏图标看不清，先不要修改代码。',null],
 ['limit','检查请求超时是否低于 20 秒，不要改配置。',null],
 ['scope2','优化搜索结果排序，保留原有筛选条件。',null],
 ['gate','先拟定数据导入的测试方案，等我确认后再执行。',null],
 ['copy2','精简注册页面的引导文案，保留 {{name}}。',null,true],
 ['symptom2','还是没反应',[{user:"搜索页点击清空按钮后关键词没有消失。",assistant:"可以检查点击事件和输入框状态。"}]],
 ['edit2','去修复',[{user:"购物车刷新后数量丢失，保留当前界面。",assistant:"建议比较刷新前后的数量来源。"}]],
 ['missing2','去修复',null]
];
// Keep new tasks separate from the original 14 so results remain comparable.
export const holdout=[
 ['natural','帮我把这个问题解决掉',[{user:"切换播放列表后，播放器继续显示上一首的封面。不要修改播放顺序。",assistant:"可以比较当前曲目标识和封面请求返回的曲目标识。"}]],
 ['two-turn','继续修复',[{user:"购物车删掉商品后合计金额没更新，保留优惠券规则。",assistant:"建议先核对商品变更和合计更新的顺序。"},{user:"还是没反应",assistant:"可以比较删除前后的金额。"}]],
 ['choice','按刚才的方案执行',[{user:"调整登录后的跳转页面。",assistant:"方案一是首页，方案二是上一页，请选择。"}]],
 ['readonly','只分析导出文件为何乱码，不要改代码。',null],
 ['units','核对缓存时间是否小于 15 分钟，先不要改配置。',null],
 ['writing','润色这段售后说明，面向第一次申请退款的顾客，保留 {{订单号}}。',null,true],
 ['flow','先检查预览图，再核对导出文件的尺寸。',null],
 ['restraint','先给出图片批量压缩的方案，等我同意后再执行。',null],
 ['signal','还是不行',[{user:"复制链接后剪贴板没有更新。",assistant:"建议看点击前后的内容。"}]],
 ['phone','优化手机上切换标签页的手感，保留现有布局。',null]
];
export function acceptanceCases(){
  const lines=readFileSync(new URL("./acceptance.txt",import.meta.url),"utf8").trim().split(/\r?\n/);
  if(lines.length!==100 || new Set(lines.map(line=>line.split("|")[0])).size!==100)throw Error("Expected 100 distinct drafts");
  return lines.map((line,i)=>{
    const [draft,user,assistant]=line.split("|");
    return [String(i+1),draft,user?[{user,assistant}]:null,user===""];
  });
}

// Machine eligibility is necessary, never a substitute for reading the result.
export function eligible(row){
  if(!row.changed||row.reason!=="accepted")return false;
  const key=s=>s.normalize("NFKC").replace(/[\p{P}\s]/gu,"");
  return key(row.text)!==key(row.draft) &&
    !/^(?:请问|请提供|请指定|请明确|哪[些个两种]|什么).{0,50}[?？。]$/u.test(row.text) &&
    !/(?:^|[，,；;。\n])\s*(?:quote|evidence|prompt)\s*[:：]/iu.test(row.text);
}
export async function run(cases,transport=fetch,report=console.log) {
  const rows=[];
  for(const [id,draft,ctx,selection] of cases){
    let reason,calls=0;
    const start=performance.now();
    const result=await rewriteDraft(draft,ctx,(url,options)=>{
      if(url!=="http://127.0.0.1:11434/api/chat") throw Error("Expected local Ollama");
      calls++;
      return transport(url,options);
    },{selection:!!selection,detailed:true,onDecision:r=>reason=r});
    const row={id,draft,reason,calls,ms:Math.round(performance.now()-start),
      changed:result.status==="ok" && !!result.text && result.text!==draft, text:result.text};
    row.eligible=eligible(row);
    rows.push(row);
    report(JSON.stringify(row));
    if(["offline","missing-model","service-error"].includes(result.status)) throw Error(result.status);
  }
  const times=rows.map(r=>r.ms).sort((a,b)=>a-b);
  report(JSON.stringify({total:rows.length,changed:rows.filter(r=>r.changed).length,
    eligible:rows.filter(r=>r.eligible).length,medianMs:(times[Math.floor((times.length-1)/2)]+times[Math.floor(times.length/2)])/2}));
  return rows;
}
if(import.meta.main){
  const local=process.argv.includes('--local')?(await import('./local-engine.mjs')).createLocal():null;
  try {
    for(const cases of process.argv.includes('--acceptance')?[acceptanceCases()]:[baseline,additional,holdout]){
      if(!local){await run(cases);continue}
      const rows=await local.run(send=>run(cases,send));
      if(!Array.isArray(rows))throw Error('Local test failed: '+rows.status);
    }
  }finally{local?.close()}
}
