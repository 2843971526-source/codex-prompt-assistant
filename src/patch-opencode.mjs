import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";

const [source,destination,action="install",previousHash=""]=process.argv.slice(2);
if (!source || !destination || source===destination) throw Error("An archive source and a separate staging file are required");
const archive=readFileSync(source);
const header=JSON.parse(archive.subarray(16,16+archive.readUInt32LE(12)));
const original=archive.subarray(8+archive.readUInt32LE(4));
const chunks=[original];
let offset=original.length;
const entry=path=>path.split("/").reduce((parent,key)=>parent.files[key],header);
const read=path=>{
  const {offset,size}=entry(path);
  return original.subarray(Number(offset),Number(offset)+size).toString("utf8");
};
function replace(path,contents) {
  const pieces=path.split("/");
  const name=pieces.pop();
  const files=pieces.reduce((parent,key)=>parent.files[key],header).files;
  const bytes=Buffer.from(contents);
  const blockSize=4*1024*1024;
  const digest=part=>createHash("sha256").update(part).digest("hex");
  const blocks=[];
  for(let i=0;i<bytes.length;i+=blockSize) blocks.push(digest(bytes.subarray(i,i+blockSize)));
  files[name]={size:bytes.length,offset:String(offset),integrity:{algorithm:"SHA256",hash:digest(bytes),blockSize,blocks}};
  chunks.push(bytes);
  offset+=bytes.length;
}

const manifest=JSON.parse(read("package.json"));
if (!["@opencode-ai/desktop","opencode-desktop"].includes(manifest.name) || !/^1\.19\.\d+$/.test(manifest.version))
  throw Error("Unverified OpenCode Desktop build. No changes made.");
if(!["install","update","remove"].includes(action)) throw Error("Invalid operation");
const marker="/* opencode-prompt-assistant */";
const main="out/main/index.js";
const preload="out/preload/index.js";
const html="out/renderer/index.html";
const mainBlock=`\n${marker}
if (process.env.LOCALAPPDATA) {
  void import("node:url").then(({pathToFileURL}) =>
    import(pathToFileURL(process.env.LOCALAPPDATA + "/OpenCodePromptAssistant/src/opencode-native.mjs").href)
  ).then(({register}) => register(ipcMain)).catch(() => {});
}
`;
const preloadBlock=`\n${marker}
electron.contextBridge.exposeInMainWorld("promptAssistant", {
  enhance: (input) => electron.ipcRenderer.invoke("prompt-assistant:enhance",input)
});
`;
const hooks=[
  [main,mainBlock],[preload,preloadBlock],
  [html,'    <script type="module" src="./assets/opencode-native-renderer.js"></script>\n  ']
];
const renderer="out/renderer/assets/opencode-native-renderer.js";
const ownSource=readFileSync(new URL("./opencode-native-renderer.js",import.meta.url),"utf8");
const digest=text=>createHash("sha256").update(text).digest("hex");
const installed=!!entry(renderer);
if (!read(html).includes("</head>") || !read(preload).includes('require("electron")') || !/\bipcMain\b/u.test(read(main)))
  throw Error("Unexpected OpenCode layout");
if (installed) {
  if (action==="install") throw Error("Already installed");
  const previous=digest(read(renderer));
  const allowed=[digest(ownSource),"6668cfd72dff9aa282512f6d8e8638b1383a71f005609fbf41b53a777daec3ac",previousHash.toLowerCase()];
  if(!allowed.includes(previous)) throw Error("Unknown renderer. Refusing to overwrite.");
  for(const [path,block] of hooks) {
    const text=read(path);
    if(text.split(block).length!==2) throw Error("Unrecognized assistant hooks. Original preserved.");
    if(action==="remove") replace(path,text.replace(block,""));
  }
  if (action==="remove") delete entry("out/renderer/assets").files["opencode-native-renderer.js"];
  else if (previous!==digest(ownSource)) replace(renderer,ownSource);
} else {
  if(action==="remove" || read(main).includes(marker) || read(preload).includes(marker) ||
    read(html).includes("opencode-native-renderer.js")) throw Error("Inconsistent assistant installation");
  for(const [path,block] of hooks) {
    const text=read(path);
    replace(path,path===html ? text.replace("</head>",block+"</head>") : text+block);
  }
  replace(renderer,ownSource);
}
const encoded=Buffer.from(JSON.stringify(header));
const padded=Math.ceil((4+encoded.length)/4)*4;
const out=Buffer.alloc(12+padded);
out.writeUInt32LE(4,0);
out.writeUInt32LE(4+padded,4);
out.writeUInt32LE(padded,8);
out.writeUInt32LE(encoded.length,12);
encoded.copy(out,16);
writeFileSync(destination,Buffer.concat([out,...chunks]),{flag:"wx"});
