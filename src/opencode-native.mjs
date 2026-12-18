import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createLocal} from "./local-engine.mjs";
import {rewriteDraft,containsCredential} from "./codex-draft-rewrite.mjs";

export function register(ipcMain,local=createLocal()) {
  const jobs = new Map();
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>name.toLowerCase()!=="psmodulepath"));
  const path=fileURLToPath(new URL("./api-settings.ps1",import.meta.url));
  function settings(mode,signal,data) {
    return new Promise((resolve,reject)=>{
      const child=spawn("powershell.exe",["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",path,"-Mode",mode],
        {env,signal,windowsHide:true,stdio:["pipe","pipe","ignore"]});
      let output="";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data",part=>{
        output+=part;
        if(output.length>2_000_000)child.kill();
      });
      child.on("error",reject);
      child.on("close",code=>{
        if(code!==0)return reject(Error("API settings process failed"));
        try{resolve(JSON.parse(output));}catch(error){reject(error);}
      });
      child.stdin.on("error",reject);
      child.stdin.end(data ? JSON.stringify(data) : undefined,"utf8");
    });
  }
  const readProfile=signal=>settings("Metadata",signal ? AbortSignal.any([signal,AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000));
  ipcMain.handle("prompt-assistant:enhance",async (event,input) => {
    if (!event.senderFrame?.url.startsWith("oc://renderer/") ||
        event.senderFrame !== event.sender.mainFrame) return {status:"invalid"};
    if (input?.probe === true) {
      const [api,localState]=await Promise.all([readProfile().then(Boolean,()=>false),local.status().then(s=>s.localState,()=>"error")]);
      return {api,local:localState==="ready",localState};
    }
    const key=event.sender.id;
    if (input?.cancel === true) {jobs.get(key)?.abort();return {status:"cancelled"};}
    if (jobs.has(key) || typeof input?.draft !== "string" || input.draft.length>16000) return {status:"invalid"};
    if (containsCredential(input.draft)) return {status:"sensitive"};
    const controller=new AbortController();
    jobs.set(key,controller);
    const cancel=()=>controller.abort();
    event.sender.once("destroyed",cancel);
    try {
      const api=input.api === true ? await readProfile(controller.signal) : undefined;
      if (input.api === true && !api) return {status:"api-config"};
      const transport=api ? async (url,options)=>{
        const reply=await settings("Request",options.signal,{endpoint:url,model:api.model,body:options.body});
        return {ok:reply.status>=200 && reply.status<300,status:reply.status,json:async()=>JSON.parse(reply.body)};
      } : fetch;
      const rewrite=send=>rewriteDraft(input.draft,api ? null : input.context,send,{
        api:api ? {...api,key:"managed-by-windows"} : undefined,detailed:true,selection:input.selection===true,signal:controller.signal
      });
      return api ? await rewrite(transport) : await local.run(rewrite,controller.signal);
    } catch {
      return {status:controller.signal.aborted ? "cancelled" : "api-error"};
    } finally {
      jobs.delete(key);
      event.sender.removeListener("destroyed",cancel);
    }
  });
}
