import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {installButton} from "./codex-draft-button.mjs";
import {containsCredential, readRecentContext, referencesPreviousTurn, rewriteDraft, translateDraft} from "./codex-draft-rewrite.mjs";

test("only explicit references in the draft request conversation context", () => {
  for (const draft of ["继续改，按钮还是没跟着主题变色", "按刚才那版继续", "这个增强提示词的按钮能不能更聪明", "Continue from the last change"]) {
    assert.equal(referencesPreviousTurn(draft), true, draft);
  }
  for (const draft of [
    "解释这个报错，先别改代码",
    "写一篇继续教育的通知",
    "用「按刚才那版」当示例",
    "解释这个例子：\n> 继续改，按钮还是没变色",
    "解释这段代码：\n\x60\x60\x60js\n// 继续改\n\x60\x60\x60",
    "解释 \"same as above\" 的含义"
  ]) {
    assert.equal(referencesPreviousTurn(draft), false, draft);
  }
});

function verifyRendererFixture(document, window, install, references, readContext) {
  document.body.innerHTML = `
    <div data-app-action-sidebar-thread-selected="true" data-app-action-sidebar-thread-id="test-a"></div>
    <div class="thread-scroll-container">
      <div class="transcriptContent-test">
        <div data-local-conversation-user-anchor><div data-user-message-bubble>旧问题</div></div>
        <div data-local-conversation-final-assistant><div data-markdown-text-style="assistant-message">旧答复</div></div>
        <div data-local-conversation-user-anchor><div data-user-message-bubble>按钮想跟随主题<button>附件按钮</button></div></div>
        <div data-tool-output>工具输出</div>
        <div data-local-conversation-final-assistant><div data-markdown-text-style="assistant-message">按钮沿用原生样式</div></div>
        <div data-local-conversation-user-anchor><div data-user-message-bubble>&lt;hook_prompt hook_run_id="test"&gt;内部指令</div></div>
        <div data-local-conversation-final-assistant><div data-markdown-text-style="assistant-message">内部回复</div></div>
      </div>
      <div class="ComposerLayoutFooter-test">
        <div class="ProseMirror" contenteditable="true"><p>初始草稿</p></div>
        <button aria-label="添加文件等内容">+</button>
      </div>
    </div>`;
  const editor = document.querySelector(".ProseMirror");
  const transcript = document.querySelector(".transcriptContent-test");
  const sidebar = document.querySelector("[data-app-action-sidebar-thread-selected]");
  const calls = [], replacements = [];
  window.__requestLocalDraftRewrite = payload => calls.push(JSON.parse(payload));
  document.execCommand = (command, _ui, result) => {
    replacements.push({command, result});
    editor.querySelector("p").textContent = result;
    return true;
  };

  install(references, readContext);
  const button = document.querySelector("[data-local-draft-rewrite]");
  function click(draft) {
    document.getSelection().removeAllRanges();
    editor.querySelector("p").textContent = draft;
    button.click();
    return calls.at(-1);
  }
  const recentContext = readContext(editor);
  const standalone = click("解释这个报错，先别改代码");
  window.__finishLocalDraftRewrite(standalone.key, "");

  const contextual = click("继续改，按钮还是没跟着主题变色");
  editor.querySelector("p").textContent = "用户的新内容";
  editor.dispatchEvent(new Event("input"));
  editor.querySelector("p").textContent = contextual.text;
  window.__finishLocalDraftRewrite(contextual.key, "不要覆盖用户编辑");

  const moved = click("继续改");
  sidebar.setAttribute("data-app-action-sidebar-thread-id", "test-b");
  window.__finishLocalDraftRewrite(moved.key, "不要覆盖另一个聊天");

  const userBody = transcript.querySelectorAll("[data-user-message-bubble]")[1];
  const assistantBody = transcript.querySelectorAll('[data-markdown-text-style="assistant-message"]')[1];
  userBody.textContent = "😀".repeat(600);
  assistantBody.textContent = "主题".repeat(800);
  const bounded = readContext(editor);

  const unfinished = document.createElement("div");
  unfinished.setAttribute("data-local-conversation-user-anchor", "");
  unfinished.innerHTML = "<div data-user-message-bubble>尚未回复的新问题</div>";
  transcript.append(unfinished);
  const noContext = click("接着改");
  editor.querySelector("p").setAttribute("data-normalized", "");
  editor.dispatchEvent(new Event("input"));
  window.__finishLocalDraftRewrite(noContext.key, "合法改写结果");
  const reviewed = click("别改代码");
  window.__finishLocalDraftRewrite(reviewed.key, {status:"invalid", text:"直接修复"});
  const guarded = editor.innerText === "别改代码" && !document.querySelector("[data-local-draft-actions]");
  const cancelled = click("取消后的结果不能回填");
  button.click();
  window.__finishLocalDraftRewrite(cancelled.key, "迟到的结果");
  const cancelledLocally = calls.at(-1)?.cancel === true && !button.hasAttribute("aria-busy");
  const original = click("这是原稿");
  window.__finishLocalDraftRewrite(original.key, {status:"ok", text:"改写稿"});
  window.__localDraftButtonObserver.disconnect();

  return {
    recentContext, sentContext: contextual.context, standaloneHasContext: "context" in standalone,
    unavailableHasContext: "context" in noContext, replacements, buttonType: button.type, guarded, cancelledLocally,
    boundedLengths: [Array.from(bounded.at(-1).user).length, Array.from(bounded.at(-1).assistant).length]
  };
}

const port = process.env.CODEX_DRAFT_TEST_PORT;
async function verifyRecovery(document,window,install,references,readContext){
  document.body.innerHTML='<form><div class="ProseMirror" contenteditable="true"><p>原稿</p></div><button aria-label="Add files and more">+</button></form>';
  const footer=document.querySelector("form");
  const calls=[];
  window.__requestLocalDraftRewrite=p=>calls.push(JSON.parse(p));
  install(references,readContext);
  const trigger=footer.querySelector("[data-local-draft-menu-trigger]");
  if(!trigger) return "not mounted";
  trigger.click();
  const labels=[];
  for(const localState of ["offline","missing-model","error","ready"]){
    window.__localDraftAvailability({local:localState==="ready",localState,api:false});
    labels.push(document.querySelector('[role="menuitemradio"]').textContent);
  }
  trigger.click();
  const old=footer.querySelector(".ProseMirror");
  const editor=old.cloneNode(true);
  editor.firstChild.textContent="新编辑器";
  old.replaceWith(editor);
  await new Promise(r=>setTimeout(r,50));
  const stars=footer.querySelectorAll("[data-local-draft-rewrite]");
  stars[0]?.click();
  const result={labels,count:stars.length,draft:calls.at(-1)?.text};
  window.__localDraftButtonCleanup?.();
  return result;
}
test("fallback composer remounts when editor changes and differentiates model states",{skip:!port},async()=>{
  const r=await renderFixture(verifyRecovery);
  assert.equal(r.count,1);
  assert.equal(r.draft,"新编辑器");
  assert.match(r.labels[0],/启动|未连接/);
  assert.match(r.labels[1],/部署|缺少|下载/);
  assert.match(r.labels[2],/异常|失败/);
  assert.doesNotMatch(r.labels[3],/启动|部署|异常/);
});
test("unrelated editors must never receive a prompt button",{skip:!port},async()=>{
  assert.equal(await renderFixture(function(document,window,install,references,readContext){
    document.body.innerHTML='<form><div class="ProseMirror" contenteditable="true"></div><button aria-label="Save"></button></form>';
    install(references,readContext);
    return document.querySelectorAll("[data-local-draft-rewrite]").length;
  }),0);
});
async function renderFixture(fixture, timeoutMs = 8000, openCodeSource = "") {
  const targets = await (await fetch(`http://127.0.0.1:${Number(port)}/json/list`)).json();
  const target = targets.find(item => item.type === "page" && item.url === "app://-/index.html");
  assert.ok(target, "Codex renderer must be running with the local debug endpoint");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Renderer fixture timed out")), timeoutMs);
      socket.onerror = () => { clearTimeout(timer); reject(new Error("Renderer unavailable")); };
      socket.onmessage = ({data}) => {
        const reply = JSON.parse(data);
        if (reply.id !== 1) return;
        clearTimeout(timer);
        if (reply.error || reply.result?.exceptionDetails) {
          reject(new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails)));
        } else {
          resolve(reply.result.result.value);
        }
      };
      socket.onopen = () => socket.send(JSON.stringify({
        id: 1, method: "Runtime.evaluate", params: {returnByValue: true, awaitPromise:true, expression: `(async () => {
          const frame = globalThis.document.createElement("iframe");
          frame.style.cssText = "position:fixed;left:-2000px;width:320px;height:300px;border:0";
          globalThis.document.body.append(frame);
          try {
            const document = frame.contentDocument;
            const window = frame.contentWindow;
            const location = {href: "app://-/index.html"};
            return await (${fixture})(document, window, (${installButton}), (${referencesPreviousTurn}),
              editor => (${readRecentContext})(editor, ${containsCredential}),
              localStorage => { ${openCodeSource} });
          } finally { frame.remove(); }
        })()`}
      }));
    });
  } finally {
    socket.close();
  }
}

test("renderer pairs the latest real messages and ignores stale or failed rewrites", {skip: !port}, async () => {
  const context = [{user:"旧问题",assistant:"旧答复"},{user:"按钮想跟随主题",assistant:"按钮沿用原生样式"}];
  assert.deepEqual(await renderFixture(verifyRendererFixture), {
    recentContext: context, sentContext: context, standaloneHasContext: true,
    unavailableHasContext: false, replacements: ["合法改写结果", "改写稿"].map(result => ({command:"insertText", result})),
    guarded: true, cancelledLocally: true,
    buttonType: "button", boundedLengths: [500, 1500]
  });
});

function verifySelectedRewrite(document, window, install, references, readContext) {
  document.body.innerHTML = '<div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p>相同，相同。</p><p>下一段</p></div><button aria-label="添加文件等内容">+</button></div>';
  const editor = document.querySelector(".ProseMirror");
  const requests = [];
  window.__requestLocalDraftRewrite = payload => requests.push(JSON.parse(payload));
  install(references, readContext);
  const button = document.querySelector("[data-local-draft-rewrite]");
  const select = (start, end, last = editor.firstChild.firstChild) => {
    const range = document.createRange();
    range.setStart(editor.firstChild.firstChild, start);
    range.setEnd(last, end);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  };
  editor.focus();
  select(3, 5);
  button.click();
  const sent = requests.at(-1);
  select(0, 2);
  window.__finishLocalDraftRewrite(sent.key, {status:"ok", text:"改写"});
  const changed = editor.firstChild.textContent;
  document.execCommand("undo");
  const restored = editor.firstChild.textContent;
  select(3, 5);
  button.click();
  window.__finishLocalDraftRewrite(requests.at(-1).key, {status:"ok", text:"相同"});
  const noUndo = editor.firstChild.textContent === restored && button.getAttribute("aria-label") === "原文无需改写";
  select(3, 5);
  button.click();
  const cancelled = requests.at(-1);
  button.click();
  window.__finishLocalDraftRewrite(cancelled.key, {status:"ok", text:"迟到"});
  const cancelProtected = requests.at(-1).cancel === true && editor.firstChild.textContent === restored;
  select(3, 5);
  button.click();
  const stale = requests.at(-1);
  editor.firstChild.firstChild.appendData("编辑");
  editor.dispatchEvent(new Event("input"));
  window.__finishLocalDraftRewrite(stale.key, {status:"ok", text:"迟到"});
  const notOverwritten = editor.firstChild.textContent.endsWith("编辑");
  const count = requests.length;
  select(0, 1, editor.lastChild.firstChild);
  button.click();
  return {sent:sent.text, changed, restored, noUndo, notOverwritten, cancelProtected, crossParagraphBlocked: requests.length === count};
}

test("rewrites and restores only the selected occurrence", {skip: !port}, async () => {
  assert.deepEqual(await renderFixture(verifySelectedRewrite), {
    sent:"相同", changed:"相同，改写。", restored:"相同，相同。",
    noUndo:true, notOverwritten:true, cancelProtected:true, crossParagraphBlocked:true
  });
});

function verifyMultilineSelection(document, window, install, references, readContext) {
  document.body.innerHTML = '<div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p>前文 选中文字 后文</p></div><button aria-label="添加文件等内容">+</button></div>';
  const editor = document.querySelector('.ProseMirror'); let request;
  window.__requestLocalDraftRewrite = payload => { request = JSON.parse(payload); };
  install(references, readContext);
  const range = document.createRange(); range.setStart(editor.firstChild.firstChild,3); range.setEnd(editor.firstChild.firstChild,7);
  editor.focus(); document.getSelection().removeAllRanges(); document.getSelection().addRange(range);
  document.querySelector('[data-local-draft-rewrite]').click();
  window.__finishLocalDraftRewrite(request.key,{status:'ok',text:'第一步检查\n第二步验证'});
  return editor.innerText;
}

test('multiline enhancement of a selection stays in its paragraph', {skip: !port}, async () => {
  assert.equal(await renderFixture(verifyMultilineSelection), '前文 第一步检查 第二步验证 后文');
});

function verifySafetyAndUndo(document, window, install, references, readContext) {
  document.body.innerHTML = '<div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p>Please check the log now.</p></div><button aria-label="添加文件等内容">+</button></div>';
  const editor = document.querySelector('.ProseMirror');
  const calls = [];
  window.__requestLocalDraftRewrite = payload => calls.push(JSON.parse(payload));
  install(references, readContext);
  const button = document.querySelector('[data-local-draft-rewrite]');
  const range = document.createRange();
  range.setStart(editor.firstChild.firstChild, 6);
  range.setEnd(editor.firstChild.firstChild, 17);
  editor.focus();
  document.getSelection().removeAllRanges();
  document.getSelection().addRange(range);
  button.click();
  window.__finishLocalDraftRewrite(calls.at(-1).key, {status:'ok',text:'inspect the'});
  const rewritten = editor.innerText;
  const undo = document.querySelector('[data-local-draft-undo][aria-label="撤销增强"]');
  undo?.click();
  const restored = editor.innerText;
  editor.innerHTML = '<p>Keep <strong>bold</strong> and <em>italic</em>.</p>';
  document.getSelection().removeAllRanges();
  const before = editor.innerHTML;
  const count = calls.length;
  button.click();
  const richBlocked = calls.length === count && editor.innerHTML === before && button.getAttribute('aria-label') === '仅支持纯文本草稿';
  const visible = document.querySelector('[data-local-draft-status]')?.textContent;
  editor.innerHTML = '<p>检查问题</p>';
  editor.dispatchEvent(new Event('input'));
  button.click();
  window.__finishLocalDraftRewrite(calls.at(-1).key, {status:'invalid',text:''});
  return {rewritten,hasUndo:!!undo,restored,richBlocked,visible,review:button.getAttribute('aria-label'),reviewVisible:document.querySelector('[data-local-draft-status]')?.textContent};
}

test('selection preserves spaces, rich text is protected, and review is visible with undo', {skip: !port}, async () => {
  assert.deepEqual(await renderFixture(verifySafetyAndUndo), {
    rewritten:'Please inspect the log now.',hasUndo:true,restored:'Please check the log now.',
    richBlocked:true,visible:'仅支持纯文本草稿',review:'增强结果校验未通过，已保留原文',reviewVisible:'增强结果校验未通过，已保留原文'
  });
});

function verifyOneButton(document, window, install, references, readContext) {
  document.body.innerHTML = '<div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p>测试</p></div><button aria-label="添加文件等内容">+</button></div>';
  window.__requestLocalDraftRewrite = () => {};
  install(references, readContext);
  const button = document.querySelector("[data-local-draft-rewrite]");
  const icon = button.innerHTML;
  button.click();
  const busy = button.hasAttribute("aria-busy") && Boolean(button.querySelector("[data-ring-arc]")) &&
    button.firstElementChild.firstElementChild.outerHTML.includes("m10 4");
  const single = document.querySelectorAll("[data-local-draft-control]").length === 1 &&
    Boolean(button.closest("[data-local-draft-control]").querySelector("[data-local-draft-menu-trigger]")) &&
    !document.querySelector("[data-local-draft-api],[data-local-draft-actions]");
  button.click();
  return {busy, single, reset:!button.hasAttribute("aria-busy") && button.innerHTML === icon};
}

test("progress and cancellation use only the existing button", {skip: !port}, async () => {
  assert.deepEqual(await renderFixture(verifyOneButton), {busy:true, single:true, reset:true});
});

async function verifyProviderMenu(document, window, install, references) {
  document.body.innerHTML = '<div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p>检查按钮</p></div><button aria-label="添加文件等内容">+</button></div>';
  const calls = [];
  window.__requestLocalDraftRewrite = payload => calls.push(JSON.parse(payload));
  install(references, () => []);
  const trigger = document.querySelector("[data-local-draft-menu-trigger]");
  const star = document.querySelector("[data-local-draft-rewrite]");
  const items = () => [...document.querySelector("[data-local-draft-menu]").querySelectorAll("button")];
  window.__localDraftAvailability({local:false,api:false});
  trigger.click();
  const disabled = items()[0].getAttribute("aria-disabled") === "true" && star.getAttribute("aria-disabled") === "true";
  items()[0].click();
  star.click();
  const blocked = calls.length === 0;
  items()[1].click();
  const configure = calls.at(-1).settings === true;
  window.__localDraftAvailability({local:false,api:true},true);
  const selected = items()[1].getAttribute("aria-checked") === "true";
  const replace = items()[2].textContent === "更换 API";
  star.click();
  const apiRequest = calls.at(-1);
  window.__finishLocalDraftRewrite(apiRequest.key,{status:"api-auth"});
  window.__localDraftAvailability({local:true,api:true});
  trigger.click();
  items()[0].click();
  star.click();
  const localRequest = calls.at(-1);
  window.__finishLocalDraftRewrite(localRequest.key,{status:"unchanged"});
  trigger.click();
  const settings = items()[2];
  settings.click();
  settings.click();
  await new Promise(resolve => setTimeout(resolve,350));
  const settingsOpened = calls.filter(call => call.settings).length === 2 &&
    !document.querySelector("[data-local-draft-menu]");
  return {disabled,blocked,configure,selected,replace,settingsOpened,
    api:apiRequest.api === true && apiRequest.text === "检查按钮",
    local:!localRequest.api && localRequest.text === "检查按钮"};
}

test("provider menu disables unavailable local inference and makes a saved API the default", {skip:!port}, async () => {
  assert.deepEqual(await renderFixture(verifyProviderMenu),{
    disabled:true,blocked:true,configure:true,selected:true,replace:true,settingsOpened:true,api:true,local:true
  });
});

function verifyWriteback(document, window, install, references, readContext) {
  document.body.innerHTML = '<div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p>原稿</p></div><button aria-label="添加文件等内容">+</button></div>';
  const editor = document.querySelector(".ProseMirror");
  let request;
  window.__requestLocalDraftRewrite = payload => { request = JSON.parse(payload); };
  install(references, readContext);
  const button = document.querySelector("[data-local-draft-rewrite]");
  function run(actual, returned) {
    editor.firstChild.textContent = "原稿";
    document.getSelection().removeAllRanges();
    document.execCommand = () => { editor.firstChild.textContent = actual; return returned; };
    button.click();
    window.__finishLocalDraftRewrite(request.key,{status:"ok",text:"新稿"});
    return [editor.innerText,button.getAttribute("aria-label")];
  }
  return [run("原稿",true),run("部分文字",true),run("新稿",false)];
}

test("writeback reports the actual editor contents, not the command flag", {skip: !port}, async () => {
  assert.deepEqual(await renderFixture(verifyWriteback), [
    ["原稿","未回填，已保留原文"], ["部分文字","回填结果不一致，请检查草稿"], ["新稿","增强提示词"]
  ]);
});

async function verifyHoverFeedback(document, window, install, references, readContext) {
  document.body.innerHTML = '<div data-app-action-sidebar-thread-selected="true" data-app-action-sidebar-thread-id="1"></div><div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p>原稿</p></div><button aria-label="添加文件等内容">+</button></div>';
  let request;
  window.__requestLocalDraftRewrite = payload => { request = JSON.parse(payload); };
  install(references, readContext);
  const button = document.querySelector("[data-local-draft-rewrite]");
  const editor = document.querySelector(".ProseMirror");
  const enter = () => button.dispatchEvent(new PointerEvent("pointerenter", {pointerType:"mouse"}));
  const leave = () => button.dispatchEvent(new PointerEvent("pointerleave", {pointerType:"mouse"}));
  const tip = () => document.querySelector("[data-local-draft-tooltip]");
  const wait = () => new Promise(resolve => setTimeout(resolve, 420));
  const finish = () => window.__finishLocalDraftRewrite(request.key,{status:"ok",text:"原稿"});
  enter();
  await wait();
  const initial = tip();
  button.click();
  const busy = tip()?.textContent;
  finish();
  const same = tip() === initial;
  const outcome = tip()?.textContent;
  button.click();
  leave();
  finish();
  await wait();
  const noPopup = !tip();
  enter();
  await wait();
  const later = tip()?.textContent;
  editor.firstChild.textContent = "新草稿";
  editor.dispatchEvent(new Event("input"));
  const cleared = tip()?.textContent;
  editor.firstChild.textContent = "原稿";
  button.click();
  finish();
  document.querySelector("[data-app-action-sidebar-thread-id]").setAttribute("data-app-action-sidebar-thread-id","2");
  await Promise.resolve();
  return {busy,same,outcome,noPopup,later,cleared,switched:tip()?.textContent};
}

test("feedback updates the existing hover without reopening after pointerleave", {skip: !port}, async () => {
  assert.deepEqual(await renderFixture(verifyHoverFeedback), {
    busy:"优化中，点击取消",same:true,outcome:"原文无需改写",noPopup:true,
    later:"原文无需改写",cleared:"本地增强提示词",switched:"本地增强提示词"
  });
});

test("translation preserves protected text and never sends conversation context", async () => {
  const mock = prompt => async (_url, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content);
    if (input.candidate) {
      assert.deepEqual(input,{source:"保留 __KEEP_0__，等待 __KEEP_1__ 秒",candidate:prompt});
      return {ok:true,json:async()=>({done:true,message:{content:'{"verdict":"pass","issues":[]}'}})};
    }
    assert.deepEqual(input, {text:"保留 __KEEP_0__，等待 __KEEP_1__ 秒",target:"English"});
    return {ok:true,json:async()=>({done:true,message:{content:JSON.stringify({prompt})}})};
  };
  const draft = "保留 `src/app.ts`，等待 30 秒";
  assert.deepEqual(await translateDraft(draft,mock("Keep __KEEP_0__, wait __KEEP_1__ seconds.")), {status:"ok",text:"Keep `src/app.ts`, wait 30 seconds."});
  assert.equal((await translateDraft(draft,mock("Keep the file."))).status,"invalid");
});

test("English translation requires an explicit clean review", async () => {
  for (const [draft,prompt,verdict,issue] of [
    ["可能是缓存问题","The cache is the root cause.","fail","certainty"],
    ["已确认是缓存问题","It might be the cache.","fail","certainty"],
    ["回滚这个版本","Restart this version.","fail","terminology"],
    ["等我确认后再执行","Execute it now.","fail","action_boundary"],
    ["暂时不要部署","Do not deploy yet.","uncertain","readability"],
    ["暂时不要部署","Do not deploy yet.","pass","facts"]
  ]) {
    let calls = 0;
    const fetchLocal = async () => {
      const result = ++calls === 1 ? {prompt} : {verdict,issues:[issue]};
      return {ok:true,json:async()=>({done:true,message:{content:JSON.stringify(result)}})};
    };
    assert.deepEqual(await translateDraft(draft,fetchLocal),{status:"invalid",text:""},prompt);
    assert.equal(calls,2);
  }
});

test("cancellation during English review prevents writeback", async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetchLocal = async (_url, {signal}) => ({
    ok:true, json:async() => {
      if (++calls === 1) return {done:true,message:{content:'{"prompt":"Do not deploy yet."}'}};
      controller.abort();
      assert.equal(signal.aborted,true);
      return {done:true,message:{content:'{"verdict":"pass","issues":[]}'}};
    }
  });
  assert.deepEqual(await translateDraft("暂时不要部署",fetchLocal,{signal:controller.signal}),{status:"cancelled",text:""});
});

test("English review shares the time budget started before translation", async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal,"timeout",() => deadline.signal);
  let calls = 0;
  const fetchLocal = async (_url, {signal}) => ({
    ok:true,json:async() => {
      if (++calls === 1) return {done:true,message:{content:'{"prompt":"Roll back this version."}'}};
      deadline.abort();
      assert.equal(signal.aborted,true);
      return {done:true,message:{content:'{"verdict":"pass","issues":[]}'}};
    }
  });
  assert.deepEqual(await translateDraft("回滚这个版本",fetchLocal),{status:"timeout",text:""});
  assert.equal(calls,2);
});

test("translation into Chinese still uses a single request", async () => {
  let calls = 0;
  const fetchLocal = async () => {
    calls++;
    return {ok:true,json:async()=>({done:true,message:{content:'{"prompt":"暂时不要部署。"}'}})};
  };
  assert.deepEqual(await translateDraft("Do not deploy yet.",fetchLocal),{status:"ok",text:"暂时不要部署。"});
  assert.equal(calls,1);
});

test("English unit mismatches cannot be approved by the model", async () => {
  for (const [source,prompt,status] of [
    ["等待 30 秒","Wait __KEEP_0__ milliseconds.","invalid"],
    ["设为 30 秒超时","Set a __KEEP_0__-second timeout.","ok"],
    ["不要超过 30 毫秒","Do not exceed __KEEP_0__ ms.","ok"],
    ["限制为 16 MB","Limit it to __KEEP_0__ GB.","invalid"]
  ]) {
    let calls = 0;
    const fetchLocal = async () => ({ok:true,json:async()=>({
      done:true,message:{content:JSON.stringify(++calls === 1 ? {prompt} : {verdict:"pass",issues:[]})}
    })});
    assert.equal((await translateDraft(source,fetchLocal)).status,status,prompt);
  }
});

function verifyTranslateSelection(document, window, install, references, readContext) {
  document.body.innerHTML = '<div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p>按钮，<span>按钮</span>。</p></div><button aria-label="添加文件等内容">+</button></div><div role="dialog" aria-label="文本格式"><div><button aria-label="粗体"></button><button aria-label="斜体"></button></div></div>';
  const editor = document.querySelector(".ProseMirror");
  let payload;
  window.__requestLocalDraftRewrite = value => { payload = JSON.parse(value); };
  install(references,readContext);
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor.querySelector("span"));
  document.getSelection().removeAllRanges();
  document.getSelection().addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  const button = document.querySelector("[data-local-draft-translate]");
  button.click();
  const toolbar = button.closest('[role="dialog"]');
  toolbar.remove();
  window.__finishLocalDraftRewrite(payload.key,{status:"ok",text:"button"});
  const changed = editor.textContent;
  document.querySelector('[data-local-draft-undo][aria-label="撤销翻译"]').click();
  return {selected:payload.text,translate:payload.translate,context:"context" in payload,changed,undo:editor.textContent};
}

test("format bar translates only the selected occurrence and preserves native undo", {skip:!port}, async () => {
  assert.deepEqual(await renderFixture(verifyTranslateSelection), {
    selected:"按钮",translate:true,context:false,changed:"按钮，button。",undo:"按钮，按钮。"
  });
});

test("routes Chinese and short ambiguous drafts to Qwen", async () => {
  for (const [draft, model] of [
    ["检查 Codex 按钮为何没显示。", "qwen3.5:9b"],
    ["Codex", "qwen3.5:9b"],
    ["`git status --short`", "qwen3.5:9b"]
  ]) {
    const result = await rewriteDraft(draft, {user:"Previous English request", assistant:"Done"},
      async (_url, request) => {
        assert.equal(JSON.parse(request.body).model, model);
        return {ok:false, status:404};
      }, {detailed:true});
    assert.equal(result.status, "missing-model");
  }
});

async function openCodeFixture(document,window,_install,_references,_readContext,mount) {
  document.body.innerHTML='<article data-timeline-row="UserMessage" data-message-id="m"><div data-slot="user-message-text">登录页按钮消失。</div></article>'+
    '<article data-timeline-row="AssistantPart" data-message-id="m"><span data-component="text-part"><div data-slot="text-part-body"><div data-component="markdown">检查登录页按钮。</div></div></span></article>'+
    '<div data-component="session-prompt-dock"><form><div data-component="prompt-input" contenteditable="true">前文去修复后文</div><button data-action="prompt-submit" type="button">send</button></form></div>';
  const results=[],requests=[];
  let mode="local",done;
  // Fixture IPC uses promises only. Background windows throttle wall-clock timers.
  const next=async()=>{for(let i=0;i<8;i++) await Promise.resolve();};
  window.promptAssistant={enhance:async request=>{
    if(request.probe)return {api:true,local:true,localState:"ready"};
    if(request.cancel){done({status:"cancelled"});return;}
    requests.push(request);
    return await new Promise(r=>done=r);
  }};
  mount({getItem:()=>mode,setItem:(_k,v)=>{mode=v;}});
  await next();
  const editor=document.querySelector('[contenteditable]');
  const group=document.querySelector("[data-prompt-assistant]");
  const [button,picker,menu]=group.children;
  picker.click();
  results.push(menu.matches(":popover-open"));
  picker.click();
  results.push(!menu.matches(":popover-open"));
  editor.focus();
  const range=document.createRange();
  range.setStart(editor.firstChild,2);
  range.setEnd(editor.firstChild,5);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  button.click();
  await next();
  results.push(requests[0]?.draft,requests[0]?.context?.[0]?.user,requests[0]?.selection);
  done({status:"ok",text:"排查登录页按钮消失的原因并修复"});
  await next();
  results.push(editor.innerText);
  window.getSelection().removeAllRanges();
  picker.click();menu.querySelectorAll("button")[1].click();
  button.click();await next();
  results.push(requests[1]?.api,!Object.hasOwn(requests[1],"context"));
  editor.innerText="用户新输入";
  editor.dispatchEvent(new window.Event("input"));
  done({status:"ok",text:"不能覆盖"});
  await next();
  results.push(editor.innerText);
  button.click();await next();button.click();await next();
  results.push(!button.hasAttribute("aria-busy"),editor.innerText);
  const replacement=editor.cloneNode(true);
  editor.replaceWith(replacement);
  await next();
  results.push(document.querySelectorAll("[data-prompt-assistant]").length,document.querySelector("[data-prompt-assistant]").editor===replacement);
  return results;
}

test("OpenCode composer retains selection, privacy, cancellation, newer input, and menu toggling",{skip:!port},async()=>{
  const src=readFileSync(new URL("./opencode-native-renderer.js",import.meta.url),"utf8");
  assert.deepEqual(await renderFixture(openCodeFixture,8000,src),[
    true,true,"去修复","登录页按钮消失。",true,"前文排查登录页按钮消失的原因并修复后文",
    true,true,"用户新输入",true,"用户新输入",1,true
  ]);
});

async function verifyLiveEnhancement(document, window, install, references, readContext) {
  const host = window.parent;
  const send = host.__requestLocalDraftRewrite;
  const finish = host.__finishLocalDraftRewrite;
  if (typeof send !== "function" || typeof finish !== "function") throw new Error("Live enhancer is not attached");
  const focused = host.document.activeElement;
  const requests = new Set();
  const relay = (key, result) => {
    if (requests.has(key)) window.__finishLocalDraftRewrite?.(key,result);
    else finish(key,result);
  };
  host.__finishLocalDraftRewrite = relay;
  window.__requestLocalDraftRewrite = payload => {
    const {key} = JSON.parse(payload);
    requests.add(key);
    send(payload);
  };
  try {
    document.body.innerHTML = '<div class="ComposerLayoutFooter-test"><div class="ProseMirror" contenteditable="true"><p></p></div><button aria-label="Add files and more">+</button></div>';
    install(references,readContext);
    const editor = document.querySelector(".ProseMirror");
    const paragraph = editor.firstElementChild;
    const button = document.querySelector("[data-local-draft-rewrite]");
    const results = [];
    for (const [draft,prefix,suffix] of [
      ["排查增强按钮为什么在重启后没显示，先不要修改代码。","",""],
      ["检查 `src/app.ts` 的超时是否为 30 秒，不要修改配置。","前文。","后文。"],
      ["Check whether the enhancement button is visible.","",""]
    ]) {
      const before = prefix + draft + suffix;
      paragraph.textContent = before;
      editor.focus();
      const selection = document.getSelection();
      selection.removeAllRanges();
      if (prefix) {
        const range = document.createRange();
        range.setStart(paragraph.firstChild,prefix.length);
        range.setEnd(paragraph.firstChild,prefix.length+draft.length);
        selection.addRange(range);
      }
      button.click();
      if (button.hasAttribute("aria-busy")) await new Promise(resolve => {
        const observer = new window.MutationObserver(() => {
          if (!button.hasAttribute("aria-busy")) {observer.disconnect();resolve();}
        });
        observer.observe(button,{attributes:true,attributeFilter:["aria-busy"]});
      });
      const after = editor.innerText;
      const undo = document.querySelector("[data-local-draft-undo]");
      undo?.click();
      results.push({before,after,restored:editor.innerText,feedback:button.getAttribute("aria-label"),undo:!!undo});
    }
    return results;
  } finally {
    window.__localDraftButtonCleanup?.();
    window.__localDraftButtonObserver?.disconnect();
    if (host.__finishLocalDraftRewrite === relay) host.__finishLocalDraftRewrite = finish;
    focused?.focus({preventScroll:true});
  }
}

test("live Codex button enhances and undoes Chinese drafts and selections, and preserves English drafts",
  {skip: !port || process.env.CODEX_DRAFT_LIVE_TEST !== "1", timeout:200000}, async () => {
    const [zh,selected,en] = await renderFixture(verifyLiveEnhancement,195000);
    assert.notEqual(zh.after,zh.before,JSON.stringify(zh));
    assert.ok(!zh.after.startsWith(zh.before),JSON.stringify(zh));
    assert.match(selected.after,/^前文。.+后文。$/,JSON.stringify(selected));
    assert.notEqual(selected.after,selected.before,JSON.stringify(selected));
    assert.equal(en.after,en.before);
    assert.equal(en.undo,false);
    assert.equal(en.feedback,"英文增强已停用");
    for (const result of [zh,selected]) {
      assert.ok(result.undo,JSON.stringify(result));
      assert.equal(result.restored,result.before);
      assert.doesNotMatch(result.after,/先确认原稿|identify the requested target and outcome/iu);
    }
  });

test("native models stay in the moon menu and only emit allowlisted actions",{skip:!port},async()=>{
  const actual=await renderFixture(function(document,window,install,references){
    document.body.innerHTML='<form><div class="ProseMirror" contenteditable="true"><p>保留草稿</p></div><button aria-label="添加文件等内容">+</button></form>';
    const calls=[];
    window.__requestLocalDraftRewrite=x=>calls.push(JSON.parse(x));
    install(references,()=>[]);
    const native={selected:"9b",preferred:"9b",device:"RTX 4070",backend:"Vulkan0",loaded:true,ollama:true,
      items:[{id:"9b",source:"existing",size:5629109120},{id:"4b",size:2648593216,partial:1024}]};
    const update=()=>window.__localDraftAvailability({local:true,api:false,native});
    update();
    const trigger=document.querySelector("[data-local-draft-menu-trigger]");
    trigger.click();
    document.querySelector("[data-local-models]").click();
    const get=id=>document.querySelector('[data-local-model="'+id+'"]');
    const menu=document.querySelector("[data-local-draft-menu]");
    const resume=get("4b").textContent.includes("继续");
    get("4b").click();
    native.progress={id:"4b",received:1324296608};
    update();
    const progress=menu.textContent.includes("50%");
    get("4b").click();
    native.progress=null;
    update();
    get("ollama").click();
    get("release").click();
    trigger.click();
    return {calls:calls.map(c=>c.modelAction),resume,progress,closed:!menu.isConnected,draft:document.querySelector(".ProseMirror").innerText};
  });
  assert.deepEqual(actual,{calls:[{action:"download",id:"4b"},{action:"pause",id:"4b"},{action:"use",id:"ollama"},{action:"release"}],
    resume:true,progress:true,closed:true,draft:"保留草稿"});
});

test("moon menu handles a fresh PC without Ollama and recovers after the first download",{skip:!port},async()=>{
  const actual=await renderFixture(function(document,window,install,references){
    document.body.innerHTML='<form><div class="ProseMirror" contenteditable="true"><p>未发送</p></div><button aria-label="添加文件等内容">+</button></form>';
    const requests=[];
    window.__requestLocalDraftRewrite=payload=>requests.push(JSON.parse(payload));
    install(references,()=>[]);
    const native={selected:"ollama",preferred:"4b",device:"CPU",backend:"none",loaded:false,ollama:false,
      items:[{id:"9b",size:5629109120},{id:"4b",size:2648593216}]};
    window.__localDraftAvailability({local:false,localState:"offline",api:false,native});
    const find=selector=>document.querySelector("[data-local-"+selector+"]");
    find("draft-menu-trigger").click();
    find("models").click();
    const wasDisabled=find("draft-rewrite").getAttribute("aria-disabled");
    const hidden=find('model="ollama"').hidden;
    const start=find('model="4b"');
    start.click();
    window.__localDraftModels({...native,selected:"4b",items:[native.items[0],{...native.items[1],source:"managed"}]});
    const ready=find("draft-rewrite").getAttribute("aria-disabled");
    return {wasDisabled,hidden,ready,calls:requests.map(r=>r.modelAction),selected:start.textContent.includes("✓"),draft:document.querySelector(".ProseMirror").innerText};
  });
  assert.deepEqual(actual,{wasDisabled:"true",hidden:true,ready:"false",calls:[{action:"download",id:"4b"}],selected:true,draft:"未发送"});
});
