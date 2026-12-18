import {test} from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {register} from "./opencode-native.mjs";
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

test("OpenCode uses selected local context and never passes sensitive drafts",async t=>{
  let request, handler;
  register({handle:(_,fn)=>handler=fn},{run:task=>task(fetch)});
  const sender=new EventEmitter();
  sender.id=3;sender.mainFrame={url:"oc://renderer/index.html"};
  const event={sender,senderFrame:sender.mainFrame};
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    request=JSON.parse(JSON.parse(options.body).messages[1].content);
    return {ok:false,status:503};
  });
  const context=[{user:"清空搜索按钮不起作用。",assistant:"建议排查点击事件。"}];
  await handler(event,{draft:"去修复",context});
  assert.equal(request.context?.user1,context[0].user);
  request=null;
  assert.equal((await handler(event,{draft:"检查 DB_PASSWORD=test_example",api:true})).status,"sensitive");
  await handler({...event,senderFrame:{url:"oc://renderer/index.html"}},{draft:"测试"});
  assert.equal(request,null);
});

test("updating and removing only our integration keeps later edits and refuses unknown layouts",t=>{
  const dir=mkdtempSync(join(tmpdir(),"assistant-fixture-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const files={
    "package.json":JSON.stringify({version:"1.19.7",name:"opencode-desktop"}),
    "out/main/index.js":"const ipcMain = require('electron').ipcMain;",
    "out/preload/index.js":'const electron = require("electron");',
    "out/renderer/index.html":"<html><head></head></html>",
    "out/renderer/assets/settings.js":"custom"
  };
  const src=join(dir,"test.asar");
  function build(){
    const h={files:{}};let data="";
    for(const [path,text] of Object.entries(files)){
      const parts=path.split("/"),name=parts.pop();let parent=h;
      for(const p of parts)parent=parent.files[p]??={files:{}};
      parent.files[name]={size:text.length,offset:String(data.length)};
      data+=text;
    }
    const str=JSON.stringify(h);
    const header=Buffer.alloc(16+str.length);
    header.writeUInt32LE(header.length-8,4);
    header.writeUInt32LE(str.length,12);
    header.write(str,16);writeFileSync(src,Buffer.concat([header,Buffer.from(data)]));
  }
  function inspect(archive,path) {
    const buf=readFileSync(archive);
    const headers=JSON.parse(buf.subarray(16,16+buf.readUInt32LE(12)));
    const node=path.split("/").reduce((o,k)=>o?.files?.[k],headers);
    if(!node)return null;
    const pos=8+buf.readUInt32LE(4)+Number(node.offset);
    return buf.subarray(pos,pos+node.size).toString();
  }
  const patch=(from,to,action="install")=>spawnSync(process.execPath,
    [fileURLToPath(new URL("./patch-opencode.mjs",import.meta.url)),from,to,action],{encoding:"utf8",windowsHide:true});
  const installed=join(dir,"installed.asar"),updated=join(dir,"updated.asar"),restored=join(dir,"restored.asar");
  build();
  const first=patch(src,installed);
  assert.equal(first.status,0,first.stderr);
  assert.match(inspect(installed,"out/main/index.js"),/opencode-prompt-assistant/);
  const buf=readFileSync(installed);
  buf.write("edited",buf.indexOf("custom"));writeFileSync(installed,buf);
  assert.equal(patch(installed,updated,"update").status,0);
  assert.equal(patch(updated,restored,"remove").status,0);
  for (const [p,v] of Object.entries(files)) assert.equal(inspect(restored,p),p.endsWith("settings.js")?"edited":v);
  assert.equal(inspect(restored,"out/renderer/assets/opencode-native-renderer.js"),null);
  files["out/main/index.js"]="unknown";
  build();assert.notEqual(patch(src,join(dir,"bad.asar")).status,0);
});
