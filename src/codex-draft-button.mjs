import {containsCredential, probeLocalModel, readRecentContext, referencesPreviousTurn, rewriteDraft, translateDraft} from "./codex-draft-rewrite.mjs";
import {execFile, spawn} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";

export function installWhenReady(install) {
  if (window !== window.top) return;
  if (document.body) install();
  else document.addEventListener("DOMContentLoaded", install, {once:true});
}

export function installButton(_referencesPreviousTurn, readRecentContext, checkAvailability = false) {
  window.__localDraftButtonCleanup?.();
  window.__localDraftButtonObserver?.disconnect();
  document.querySelectorAll('[data-local-draft-tooltip]').forEach(tooltip => tooltip.remove());
  document.querySelectorAll('[data-local-draft-status]').forEach(status => status.remove());
  document.querySelectorAll('[data-local-draft-rewrite],[data-local-draft-api],[data-local-draft-translate],[data-local-draft-undo]').forEach(button => button.remove());
  document.querySelectorAll('[data-local-draft-actions]').forEach(panel => panel.remove());
  document.querySelectorAll('[data-local-draft-control],[data-local-draft-menu]').forEach(element => element.remove());
  const label = "增强提示词";
  const idleLabel = button => button.hasAttribute("data-local-draft-translate") ? "翻译选中文字" : label;
  document.querySelector("[data-local-draft-ui]")?.remove();
  let pending, undo, menu;
  const modeKey = "codex-prompt-assistant-mode";
  let mode = checkAvailability ? window.localStorage.getItem(modeKey) : null;
  let availability = {};
  const useApi = () => mode === "api" || (mode !== "local" && availability.api === true);
  const localHint = () => ({
    offline:"请启动 Ollama，然后重新打开增强方式",
    error:"Ollama 服务异常，请检查连接",
    "missing-model":"请部署本地模型：ollama pull qwen3.5:9b"
  }[availability.localState] ?? "请检查 Ollama 和本地模型");
  const composer = editor => editor.closest('[class*="ComposerLayoutFooter-"],[data-testid="composer"],form');
  const sendStatus = () => checkAvailability && window.__requestLocalDraftRewrite?.(JSON.stringify({availability:true}));
  function setMode(value) {
    mode = value;
    if (checkAvailability) window.localStorage.setItem(modeKey,value);
    updateAvailability();
  }
  function updateAvailability() {
    for (const button of document.querySelectorAll("[data-local-draft-rewrite]")) {
      const blocked = !useApi() && (availability.local === false || (checkAvailability && availability.local === undefined)) && !button.hasAttribute("aria-busy");
      button.setAttribute("aria-disabled",String(blocked));
      button.style.opacity = blocked ? ".45" : "";
    }
    menu?.refresh();
  }
  window.__localDraftAvailability = (status, saved) => {
    availability = status;
    if (saved) setMode("api");
    else updateAvailability();
  };
  const feedback = new WeakMap();
  const ring = '<svg aria-hidden="true" width="100%" height="100%" viewBox="0 0 24 24" fill="none" style="position:absolute;inset:0;pointer-events:none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-opacity=".2" stroke-width="1.4"/><path data-ring-arc d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" stroke-opacity=".78" stroke-width="1.5" stroke-linecap="round"/></svg>';

  function setLabel(button, value) {
    button.setAttribute("aria-label", value);
    const tooltip = document.querySelector('[data-local-draft-tooltip]');
    if (tooltip?.anchor === button) tooltip.textContent = tooltip.getLabel();
  }
  function attachTooltip(button, getLabel = () => button.getAttribute("aria-label")) {
    let timer;
    let tooltip;
    function hide() {
      clearTimeout(timer);
      tooltip?.remove();
      tooltip = undefined;
    }
    function show() {
      hide();
      timer = setTimeout(() => {
        if (!button.isConnected) return;
        tooltip = document.createElement("div");
        tooltip.dataset.localDraftTooltip = "";
        tooltip.anchor = button;
        tooltip.getLabel = getLabel;
        tooltip.setAttribute("role", "tooltip");
        tooltip.textContent = getLabel();
        const rect = button.getBoundingClientRect();
        Object.assign(tooltip.style, {
          position: "fixed", inset: "auto", margin: "0", left: rect.left + rect.width / 2 + "px",
          top: rect.top - 7 + "px", transform: "translate(-50%, -100%)",
          zIndex: "10000", pointerEvents: "none", whiteSpace: "nowrap",
          padding: "var(--tooltip-padding-block, 5px) var(--tooltip-padding-inline, 8px)",
          border: "1px solid var(--tooltip-border-color, transparent)",
          borderRadius: "var(--tooltip-border-radius, 6px)",
          background: "var(--tooltip-background-color, Canvas)",
          color: "var(--tooltip-text-color, var(--color-text-tooltip-shortcut, CanvasText))",
          fontSize: "var(--tooltip-font-size, 12px)",
          fontWeight: "var(--tooltip-font-weight, 430)",
          letterSpacing: "var(--tooltip-letter-spacing, normal)",
          lineHeight: "var(--tooltip-line-height, 16px)",
          boxShadow: "var(--tooltip-box-shadow, none)"
        });
        tooltip.style.setProperty("corner-shape", "var(--tooltip-corner-shape, round)");
        if (typeof tooltip.showPopover === "function") tooltip.popover = "manual";
        button.after(tooltip);
        if (tooltip.popover === "manual") tooltip.showPopover();
      }, 350);
    }
    button.addEventListener("pointerenter", event => { if (event.pointerType === "mouse") show(); });
    button.addEventListener("pointerleave", hide);
    button.addEventListener("pointercancel", hide);
    button.addEventListener("focus", () => { if (button.matches(":focus-visible")) show(); });
    button.addEventListener("blur", hide);
    button.addEventListener("keydown", event => { if (event.key === "Escape") hide(); });
    button.closest('[class*="ComposerLayoutFooter-"]')?.addEventListener("scroll", hide);
  }
  function chatIdentity(editor) {
    const selected = document.querySelector('[data-app-action-sidebar-thread-selected="true"]');
    const annotation = editor.closest(".thread-scroll-container")?.querySelector("[data-response-annotation-conversation]");
    return JSON.stringify([
      location.href,
      selected?.getAttribute("data-app-action-sidebar-thread-id"),
      annotation?.getAttribute("data-response-annotation-conversation")
    ]);
  }
  function sameChat(request) {
    return request.editor.isConnected && (request.translate || request.button.isConnected) &&
      request.editor.closest(".thread-scroll-container") === request.thread &&
      chatIdentity(request.editor) === request.chat;
  }
  function isPlainDraft(editor) {
    return [...editor.children].every(plainParagraph) &&
      !editor.querySelector('img, video, [contenteditable="false"]');
  }
  function plainParagraph(p) {
    return p?.tagName === "P" && [...p.querySelectorAll("*")].every(node =>
      node.tagName === "SPAN" && !node.matches('[style],[contenteditable],[role],[data-type],[data-node-view-wrapper]'));
  }
  function selectedPart(editor) {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const element = node => node.nodeType === 1 ? node : node.parentElement;
    const paragraph = element(range.startContainer)?.closest("p");
    if (paragraph?.parentElement !== editor || !plainParagraph(paragraph) ||
        element(range.endContainer)?.closest("p") !== paragraph || !range.toString().trim()) return false;
    const before = document.createRange();
    before.selectNodeContents(paragraph);
    before.setEnd(range.startContainer, range.startOffset);
    return {index:[...editor.children].indexOf(paragraph), start:before.toString().length,
      text:range.toString(), paragraph:paragraph.textContent};
  }
  function releasePending() {
    const request = pending;
    pending = undefined;
    clearTimeout(request.timer);
    request.editor.removeEventListener("beforeinput", request.markEdited);
    request.editor.removeEventListener("input", request.markEdited);
    request.button.removeAttribute("aria-busy");
    request.button.innerHTML = request.icon;
    setLabel(request.button, idleLabel(request.button));
    return request;
  }
  function cancel(request) {
    releasePending();
    try { window.__requestLocalDraftRewrite(JSON.stringify({key: request.key, cancel: true})); } catch {}
  }
  function editorText(editor, part, value) {
    const block = node => node.nodeName === "P" || node.nodeName === "DIV";
    const read = node => {
      if (node.nodeType === 3) return node.data;
      if (node.nodeName === "BR") return "\n";
      if (block(node) && node.childNodes.length === 1 && node.firstChild.nodeName === "BR") return "";
      let text = "", previousBlock = false, first = true;
      for (const child of node.childNodes) {
        if (child.nodeType !== 1 && child.nodeType !== 3) continue;
        const isBlock = block(child);
        if (!first && (isBlock || previousBlock)) text += "\n";
        text += child === editor.children[part?.index] && part
          ? part.paragraph.slice(0, part.start) + value + part.paragraph.slice(part.start + part.text.length)
          : read(child);
        first = false;
        previousBlock = isBlock;
      }
      return text;
    };
    return read(editor).replace(/\r\n?/g, "\n");
  }
  function finishRewrite(key, result) {
    if (!pending || pending.key !== key) return;
    const request = releasePending();
    const {editor, draft, button, part} = request;
    if (!sameChat(request)) return;
    if (request.edited || editor.innerText !== request.original || !isPlainDraft(editor)) {
      return flash(editor, button, "草稿已变更");
    }
    const {status, text: candidate} = typeof result === "object" && result ? result : {status: result ? "ok" : "invalid", text: result};
    if (status !== "ok") {
      const message = {offline:"请启动 Ollama", "missing-model":"缺少 qwen3.5:9b", "unsupported-language":"英文增强已停用", timeout:"Ollama 响应超时", "service-error":"Ollama 服务异常", busy:"仍在处理上一条，请稍后重试", cancelled:"已取消", sensitive:"检测到敏感信息，未发送", "low-value":"没有实质改进，已保留原文"}[status] || "优化失败";
      const apiMessage = {"api-config":"请配置 API 地址、模型和密钥","api-auth":"服务商未接受 API 凭据（401）","api-forbidden":"服务商拒绝访问，请检查模型和账号权限（403）","api-rate-limit":"API 请求受限","api-error":"API 请求失败",timeout:"API 增强超时，已保留原文"}[status];
      return flash(editor, button, status === "invalid" ? (request.translate ? "译文校验未通过，已保留原文" : "增强结果校验未通过，已保留原文") : request.api && apiMessage || message, 5000);
    }
    function replace(value, length, expected) {
      const selection = document.getSelection();
      const range = document.createRange();
      if (part) {
        const paragraph = editor.children[part.index];
        if (!plainParagraph(paragraph) || paragraph.textContent !== expected) return false;
        function point(offset) {
          const walker = document.createTreeWalker(paragraph, 4);
          for (let node; (node = walker.nextNode());) {
            if (offset <= node.length) return [node, offset];
            offset -= node.length;
          }
          return [paragraph, paragraph.childNodes.length];
        }
        range.setStart(...point(part.start));
        range.setEnd(...point(part.start + length));
      } else range.selectNodeContents(editor);
      editor.focus();
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand("insertText", false, value);
    }
    if (typeof candidate !== "string" || !candidate.trim() || candidate.trim() === draft) return flash(editor, button, request.translate ? "原文无需翻译" : "原文无需改写");
    const text = part
      ? part.text.match(/^\s*/)[0] + candidate.trim().replace(/[\r\n\u2028\u2029]+\s*/g, ' ') + part.text.match(/\s*$/)[0]
      : candidate;
    if (part && /[\r\n\u2028\u2029]/.test(text)) return flash(editor, button, "选区增强仅支持单段结果");
    const before = editorText(editor);
    const expected = part ? editorText(editor, part, text) : text.replace(/\r\n?/g, "\n");
    try { replace(text, (part?.text ?? request.original).length, part?.paragraph); } catch {}
    const actual = editorText(editor);
    if (actual === expected) {
      offerUndo(request, before, expected);
      return;
    }
    flash(editor, button, actual === before ? "未回填，已保留原文" : "回填结果不一致，请检查草稿");
  }
  function clearUndo() {
    undo?.editor.removeEventListener("input", clearUndo);
    undo?.button.remove();
    undo = undefined;
  }
  function offerUndo(request, before, expected) {
    const {editor} = request;
    const star = composer(editor)?.querySelector("[data-local-draft-rewrite]");
    if (!star) return;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.localDraftUndo = "";
    button.className = star.className;
    button.textContent = "↶";
    setLabel(button, request.translate ? "撤销翻译" : "撤销增强");
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", event => {
      event.preventDefault();
      if (undo?.button !== button) return;
      clearUndo();
      if (pending || !sameChat(request) || editorText(editor) !== expected) return;
      editor.focus();
      if (document.activeElement !== editor) return;
      try { document.execCommand("undo"); } catch {}
      if (editorText(editor) !== before) flash(editor, star, "撤销结果不一致，请检查草稿");
    });
    clearUndo();
    undo = {button, editor, request, expected};
    editor.addEventListener("input", clearUndo, {once:true});
    (star.closest("[data-local-draft-control]") ?? star).after(button);
    attachTooltip(button);
  }
  window.__finishLocalDraftRewrite = finishRewrite;
  let statusTimer;
  function flash(editor, button, message) {
    feedback.set(button, {message, chat: chatIdentity(editor), draft: editor.innerText});
    setLabel(button, message);
    clearTimeout(statusTimer);
    document.querySelector('[data-local-draft-status]')?.remove();
    const status = document.createElement("div");
    status.dataset.localDraftStatus = "";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.textContent = message;
    const rect = button.getBoundingClientRect();
    Object.assign(status.style, {position:"fixed", left:rect.left + rect.width / 2 + "px", top:rect.top - 7 + "px",
      transform:"translate(-50%, -100%)", zIndex:"10001", pointerEvents:"none", whiteSpace:"nowrap",
      padding:"var(--tooltip-padding-block, 5px) var(--tooltip-padding-inline, 8px)",
      border:"1px solid var(--tooltip-border-color, transparent)", borderRadius:"var(--tooltip-border-radius, 6px)",
      background:"var(--tooltip-background-color, Canvas)", color:"var(--tooltip-text-color, CanvasText)",
      fontSize:"var(--tooltip-font-size, 12px)", lineHeight:"var(--tooltip-line-height, 16px)",
      boxShadow:"var(--tooltip-box-shadow, none)"});
    if (typeof status.showPopover === "function") status.popover = "manual";
    button.after(status);
    if (status.popover === "manual") status.showPopover();
    statusTimer = setTimeout(() => status.remove(), 3000);
  }
  function clearStaleFeedback(editor, button) {
    const last = feedback.get(button);
    if (last && (last.chat !== chatIdentity(editor) || last.draft !== editor.innerText)) {
      feedback.delete(button);
      document.querySelector('[data-local-draft-status]')?.remove();
      setLabel(button, idleLabel(button));
    }
  }
  function start(editor, button, translate = false, api = false) {
    if (pending) return;
    const part = selectedPart(editor);
    if (translate && !part) return;
    const original = editor.innerText;
    if (part === false) return flash(editor, button, "请选择同一段内的纯文本");
    if (part && editor.children[part.index]?.textContent !== part.paragraph) return flash(editor, button, "草稿已变更");
    const text = (part?.text ?? original).trim();
    if (!text) return flash(editor, button, "请先输入草稿");
    if (!isPlainDraft(editor)) {
      return flash(editor, button, "仅支持纯文本草稿");
    }
    if (typeof window.__requestLocalDraftRewrite !== "function") {
      return flash(editor, button, "本地连接不可用");
    }
    clearUndo();
    const key = crypto.randomUUID();
    const request = {
      key, editor, translate, api, draft: text, original, part, button, icon:button.innerHTML, chat: chatIdentity(editor),
      thread: editor.closest(".thread-scroll-container"), edited: false
    };
    request.markEdited = event => {
      if (event.type === "beforeinput" || editor.innerText !== original || !isPlainDraft(editor)) {
        request.edited = true;
      }
    };
    request.timer = setTimeout(() => finishRewrite(key, {status:"timeout"}), 95000);
    editor.addEventListener("beforeinput", request.markEdited);
    editor.addEventListener("input", request.markEdited);
    pending = request;
    button.setAttribute("aria-busy", "true");
    setLabel(button, translate ? "翻译中，点击取消" : api ? "API 增强中，点击取消" : "优化中，点击取消");
    const progress = document.createElement("span");
    progress.style.cssText = "position:relative;display:inline-grid;place-items:center;width:1.5em;height:1.5em;flex:none";
    progress.innerHTML = (translate ? "" : request.icon) + ring;
    if (!translate) {
      const star = progress.firstElementChild;
      star.style.width = star.style.height = ".9em";
    }
    button.replaceChildren(progress);
    if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      const arc = progress.querySelector("[data-ring-arc]");
      arc.style.transformOrigin = "12px 12px";
      arc.animate([{transform:"rotate(0turn)"}, {transform:"rotate(1turn)"}], {duration:800, easing:"linear", iterations:Infinity});
    }
    try {
      const context = !translate && !api && sameChat(request) ? readRecentContext(editor) : null;
      if (!sameChat(request)) return cancel(request);
      window.__requestLocalDraftRewrite(JSON.stringify({key, text, ...(translate ? {translate:true} : part ? {selection:true} : {}), ...(api ? {api:true} : {}), ...(context ? {context} : {})}));
    } catch {
      finishRewrite(key, "");
    }
  }
  function closeMenu(restoreFocus = false) {
    if (!menu) return;
    const {panel,trigger} = menu;
    menu = undefined;
    panel.remove();
    trigger.setAttribute("aria-expanded","false");
    if (restoreFocus && trigger.isConnected) trigger.focus();
  }

  function openMenu(editor, button, trigger) {
    if (menu?.trigger === trigger) return closeMenu(true);
    closeMenu();
    if (pending) return;
    const chat = chatIdentity(editor);
    const panel = document.createElement("div");
    panel.dataset.localDraftMenu = "";
    panel.setAttribute("role","menu");
    panel.setAttribute("aria-label","增强方式");
    Object.assign(panel.style,{
      position:"fixed",zIndex:"10000",padding:"4px",borderRadius:"8px",display:"grid",minWidth:"210px",
      background:"var(--color-bg-elevated, Canvas)",color:"var(--color-text-primary, CanvasText)",
      border:"1px solid var(--color-border, GrayText)",boxShadow:"0 6px 18px #0003"
    });
    const rect = trigger.getBoundingClientRect();
    panel.style.left = Math.max(4,Math.min(rect.left,window.innerWidth-230))+"px";
    panel.style.bottom = Math.max(4,window.innerHeight-rect.top+4)+"px";
    const track = document.createElement("div");
    track.style.cssText = "position:relative;display:grid;grid-template-columns:1fr 1fr;isolation:isolate;padding:2px;border-radius:8px;background:#30323a";
    const tint = document.createElement("span");
    tint.style.cssText = "position:absolute;inset:0;border-radius:inherit;pointer-events:none;background:linear-gradient(110deg,#30323a,var(--color-accent,Highlight));opacity:0";
    track.append(tint);
    const thumb = document.createElement("span");
    thumb.setAttribute("aria-hidden","true");
    thumb.style.cssText = "position:absolute;inset:2px auto 2px 2px;width:calc(50% - 2px);border-radius:6px;pointer-events:none;background:repeating-radial-gradient(circle at 50% 58%,transparent 0 2px,#8882 2.5px 3px),#f1f2f5;box-shadow:inset 0 0 0 .5px #8889,0 1px 3px #0005";
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!reducedMotion) thumb.style.transition = "transform 310ms cubic-bezier(.22,1.18,.36,1)";
    track.append(thumb);
    panel.append(track);
    const paint = pressed => {
      thumb.style.transform = "translateX(" + (useApi() ? "100%" : "0") + ") scale(" + (pressed && !reducedMotion ? ".9" : "1") + ")";
      tint.style.opacity = useApi() ? "1" : "0";
    };
    if (!reducedMotion) tint.style.transition = "opacity 250ms ease-out";
    track.addEventListener("pointerdown",event => {
      const target = event.target.closest("button");
      if (!target || target.getAttribute("aria-disabled") === "true") return;
      paint(true);
    });
    track.addEventListener("pointerup",() => paint(false));
    track.addEventListener("pointercancel",() => paint(false));
    track.addEventListener("pointerleave",() => paint(false));
    const items = [
      ["本地增强", () => { if (availability.local !== true) return; setMode("local"); }],
      ["API 增强", () => {
        if (availability.api) {setMode("api");}
        else window.__requestLocalDraftRewrite?.(JSON.stringify({settings:true}));
      }]
    ].map(([text,action]) => {
      const item = document.createElement("button");
      item.type = "button";
      const caption = document.createElement("span");
      caption.textContent = text;
      const mark = document.createElement("strong");
      mark.textContent = "✓";
      mark.style.cssText = "display:inline-block;width:1em;margin-inline-start:.25em;font-weight:900;-webkit-text-stroke:.5px currentColor";
      mark.setAttribute("aria-hidden","true");
      item.append(caption,mark);
      item.setAttribute("role","menuitemradio");
      Object.assign(item.style,{position:"relative",textAlign:"center",padding:"6px 7px",borderRadius:"5px",fontSize:"12px",whiteSpace:"nowrap"});
      item.addEventListener("click",action);
      track.append(item);
      return item;
    });
    const settings = document.createElement("button");
    settings.type = "button";
    settings.setAttribute("role","menuitem");
    settings.style.cssText = "text-align:start;padding:5px 9px;border-radius:5px;font:700 11px/1.4 system-ui,'Microsoft YaHei UI',sans-serif";
    const settingsIcon = document.createElement("span");
    settingsIcon.setAttribute("aria-hidden","true");
    settingsIcon.style.cssText = "display:inline-grid;place-items:center;width:14px;height:14px;margin-inline-end:5px;vertical-align:middle;border-radius:5px;background:linear-gradient(145deg,#fff6,#fff1 55%,transparent);box-shadow:inset 0 0 0 .5px #fff7";
    settingsIcon.innerHTML = '<svg width="10" height="10" viewBox="0 0 16 16" fill="none"><path d="M2.5 6A5.7 5.7 0 0 1 12 4l1.5 2M13.5 3v3h-3M13.5 10A5.7 5.7 0 0 1 4 12l-1.5-2M2.5 13v-3h3" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const settingsLabel = document.createElement("span");
    settings.append(settingsIcon,settingsLabel);
    let openingSettings = false;
    settings.addEventListener("click",async () => {
      if (openingSettings) return;
      openingSettings = true;
      if (!reducedMotion && settingsIcon.animate) await Promise.race([settingsIcon.animate([
        {filter:"brightness(1)",boxShadow:"0 0 0 0 transparent"},
        {filter:"brightness(1.7)",boxShadow:"0 0 5px 3px var(--color-accent,Highlight)",offset:.55},
        {filter:"brightness(1)",boxShadow:"0 0 10px 0 transparent"}
      ],{duration:200,easing:"ease-in"}).finished.catch(() => {}),
        new Promise(resolve => setTimeout(resolve,250))]);
      if (menu?.panel === panel) closeMenu();
      window.__requestLocalDraftRewrite?.(JSON.stringify({settings:true}));
    });
    panel.append(settings);
    items.push(settings);
    function refresh() {
      paint(false);
      items[0].style.color = useApi() ? "white" : "#20232a";
      items[1].style.color = useApi() ? "#20232a" : "white";
      items[0].setAttribute("aria-disabled",String(availability.local !== true));
      items[0].style.opacity = availability.local === true ? "" : ".45";
      items[0].firstElementChild.textContent = availability.local === false ?
        ({offline:"请启动 Ollama",error:"服务异常","missing-model":"请部署 Qwen"}[availability.localState]??"本地不可用") :
        availability.local === undefined ? "本地增强 · 检测中" : "本地增强";
      items[0].title = availability.local === false ? localHint() : "";
      items[0].lastElementChild.style.visibility = !useApi() && availability.local === true ? "visible" : "hidden";
      items[1].lastElementChild.style.visibility = useApi() ? "visible" : "hidden";
      items[0].setAttribute("aria-checked",String(!useApi()));
      items[1].setAttribute("aria-checked",String(useApi()));
      settingsLabel.textContent = availability.api ? "更换 API" : "导入 API";
    }
    panel.addEventListener("keydown",event => {
      const index = items.indexOf(document.activeElement);
      if (event.key === "Escape") { event.preventDefault(); return closeMenu(true); }
      if (event.key === "Tab") return closeMenu();
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      items[(index+(event.key === "ArrowDown" ? 1 : -1)+items.length)%items.length].focus();
    });
    menu = {panel,trigger,editor,chat,refresh};
    refresh();
    sendStatus();
    document.body.append(panel);
    trigger.setAttribute("aria-expanded","true");
    items[0].focus();
  }

  function mountTranslation() {
    const selection = document.getSelection();
    const node = selection?.anchorNode;
    const editor = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('.ProseMirror[contenteditable="true"]');
    const part = editor && composer(editor) && selectedPart(editor);
    for (const toolbar of document.querySelectorAll('[role="dialog"],[role="toolbar"]')) {
      const bold = toolbar.querySelector('button[aria-label="粗体"],button[aria-label="Bold"]');
      const italic = toolbar.querySelector('button[aria-label="斜体"],button[aria-label="Italic"]');
      if (!bold || !italic || toolbar !== bold.closest('[role="dialog"],[role="toolbar"]')) continue;
      const existing = toolbar.querySelector("[data-local-draft-translate]");
      if (!part) { existing?.remove(); continue; }
      if (existing) { existing.editor = editor; clearStaleFeedback(editor, existing); continue; }
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.localDraftTranslate = "";
      button.className = bold.className;
      button.textContent = "译";
      button.editor = editor;
      setLabel(button, "翻译选中文字");
      button.addEventListener("mousedown", event => event.preventDefault());
      button.addEventListener("click", event => {
        event.preventDefault();
        if (pending?.button === button) return cancel(pending);
        feedback.delete(button);
        setLabel(button, "翻译选中文字");
        start(button.editor, button, true);
      });
      const end = [...toolbar.querySelectorAll("button")].at(-1);
      end.after(button);
      attachTooltip(button);
    }
  }
  function mount() {
    if (menu && (!menu.editor.isConnected || chatIdentity(menu.editor) !== menu.chat)) closeMenu();
    if (undo && (!undo.button.isConnected || !sameChat(undo.request) ||
        editorText(undo.editor) !== undo.expected)) clearUndo();
    mountTranslation();
    if (pending && !sameChat(pending)) cancel(pending);
    for (const editor of document.querySelectorAll('.ProseMirror[contenteditable="true"]')) {
      const footer = composer(editor);
      if (!footer || footer.querySelectorAll('.ProseMirror[contenteditable="true"]').length!==1) continue;
      const add = footer.querySelector('button[aria-label="添加文件等内容"], button[aria-label="Add files and more"],button[data-testid="composer-add-attachment"]');
      if (!add) continue;
      const existing = footer.querySelector('[data-local-draft-rewrite]');
      if (existing?.editor===editor) {
        clearStaleFeedback(editor, existing);
        continue;
      }
      existing?.closest("[data-local-draft-control]")?.remove();
      const button = document.createElement("button");
      button.editor=editor;
      button.type = "button";
      button.dataset.localDraftRewrite = "";
      button.className = add.className;
      button.innerHTML = '<svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 24 24" fill="none"><path d="m10 4 2.2 5.2a2 2 0 0 0 1.1 1.1l5.2 2.2-5.2 2.2a2 2 0 0 0-1.1 1.1L10 21l-2.2-5.2a2 2 0 0 0-1.1-1.1L1.5 12.5l5.2-2.2a2 2 0 0 0 1.1-1.1L10 4Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M19 1.5 20 4l2.5 1L20 6l-1 2.5L18 6l-2.5-1L18 4l1-2.5Z" fill="currentColor"/></svg>';
      const nativeIconClass = add.querySelector("svg")?.getAttribute("class");
      if (nativeIconClass) button.querySelector("svg").setAttribute("class", nativeIconClass);
      setLabel(button, label);
      button.addEventListener("mousedown", event => event.preventDefault());
      button.addEventListener("click", event => {
        event.preventDefault();
        if (button.getAttribute("aria-disabled") === "true") return;
        closeMenu();
        if (pending?.button === button) return cancel(pending);
        feedback.delete(button);
        setLabel(button, label);
        start(editor, button, false, useApi());
      });
      const control = document.createElement("span");
      control.dataset.localDraftControl = "";
      control.setAttribute("role","group");
      control.setAttribute("aria-label","增强提示词");
      control.style.display = "inline-flex";
      control.append(button);
      add.after(control);
      editor.addEventListener("input", () => {
        if (button.isConnected) clearStaleFeedback(editor, button);
      }, {signal: lifecycle.signal});
      attachTooltip(button, () => (!useApi() && availability.local === false ? localHint() : feedback.get(button)?.message ??
        (pending ? button.getAttribute("aria-label") : (useApi() ? "API" : "本地") + (selectedPart(editor) ? "增强选中文字" : "增强提示词"))));
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.dataset.localDraftMenuTrigger = "";
      trigger.className = add.className;
      trigger.innerHTML = '<svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 24 24" fill="none"><path d="M19.9 13.7A8.3 8.3 0 0 1 10.3 4.1a8.5 8.5 0 1 0 9.6 9.6Z" fill="currentColor" fill-opacity=".1" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"/><path d="M17.6 3.3c.3 2.3 1 3 3.3 3.3-2.3.3-3 1-3.3 3.3-.3-2.3-1-3-3.3-3.3 2.3-.3 3-1 3.3-3.3Z" fill="currentColor"/></svg>';
      if (nativeIconClass) trigger.querySelector("svg").setAttribute("class", nativeIconClass);
      trigger.setAttribute("aria-haspopup","menu");
      trigger.setAttribute("aria-expanded","false");
      setLabel(trigger,"增强方式与 API 设置");
      trigger.addEventListener("mousedown",event => event.preventDefault());
      trigger.addEventListener("click",() => openMenu(editor,button,trigger));
      control.append(trigger);
      attachTooltip(trigger);
      updateAvailability();
    }
  }
  const lifecycle = new AbortController();
  document.addEventListener("pointerdown",event => {
    if (menu && !menu.panel.contains(event.target) && !menu.trigger.contains(event.target)) closeMenu();
  },{signal:lifecycle.signal});
  document.addEventListener("selectionchange", mountTranslation, {signal:lifecycle.signal});
  window.__localDraftButtonObserver = new MutationObserver(mount);
  window.__localDraftButtonObserver.observe(document.body, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["contenteditable", "aria-label", "data-app-action-sidebar-thread-selected",
      "data-app-action-sidebar-thread-id", "data-response-annotation-conversation"]
  });
  window.__localDraftButtonCleanup = () => {
    clearUndo();
    closeMenu();
    lifecycle.abort();
    if (pending) cancel(pending);
  };
  mount();
  sendStatus();
  window.addEventListener("focus",sendStatus,{signal:lifecycle.signal});
}

const settingsArgs = ["-NoProfile","-STA","-ExecutionPolicy","Bypass","-File",
  fileURLToPath(new URL("./api-settings.ps1",import.meta.url))];

const settingsEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));

async function readApiConfig(signal,mode="Read") {
  const {stdout} = await promisify(execFile)("powershell.exe",[...settingsArgs,"-Mode",mode],
    {env:settingsEnv,signal,timeout:5000,windowsHide:true});
  return JSON.parse(stdout);
}

export function isComposerTarget(target,port) {
  if (target.type!=="page" || !/^app:\/\/-\/index\.html(?:[#?].*)?$/u.test(target.url)) return false;
  try {
    const u=new URL(target.webSocketDebuggerUrl);
    return u.protocol==="ws:" && ["127.0.0.1","localhost"].includes(u.hostname) &&
      Number(u.port)===port && !u.username && !u.password && u.pathname==="/devtools/page/"+target.id;
  } catch {return false;}
}

async function attachButton(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  const send = (method, params) => {
    if (socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify({id: ++id, method, params}));
    return id;
  };
  const evaluate = (expression, contextId) => send("Runtime.evaluate", {expression, contextId});

  const requests = new Map();
  const worlds = new Map();
  let mainFrame, frameRequest, probeId=0;
  let settingsWindow;
  async function publishAvailability(contextId, saved = false) {
    const current=++probeId;
    const [api,localState] = await Promise.all([
      readApiConfig(undefined,"Metadata").then(Boolean,() => false),probeLocalModel()
    ]);
    const local=localState==="ready";
    if ((current===probeId || saved) && worlds.get(contextId)===mainFrame && socket.readyState === WebSocket.OPEN)
      evaluate(`window.__localDraftAvailability?.(${JSON.stringify({api,local,localState})},${saved})`,contextId);
  }
  function openApiSettings(contextId) {
    if (settingsWindow?.pid) {
      const launcher = spawn("powershell.exe",[...settingsArgs,"-Mode","Configure"],{env:settingsEnv,windowsHide:true,stdio:"ignore"});
      launcher.once("error",() => {});
      return;
    }
    settingsWindow = spawn("powershell.exe",[...settingsArgs,"-Mode","Configure"],{env:settingsEnv,windowsHide:true,stdio:"ignore"});
    const clear = () => {settingsWindow = undefined;};
    settingsWindow.once("exit",code => {clear(); if (code === 10) void publishAvailability(contextId,true);});
    settingsWindow.once("error",clear);
  }
  const abortRequests=()=>{requests.forEach(controller=>controller.abort());requests.clear();};
  socket.onclose = abortRequests;
  socket.onmessage = async ({data}) => {
    const message = JSON.parse(data);
    if (message.id && message.id===frameRequest) mainFrame=message.result?.frameTree?.frame?.id;
    if (message.method==="Runtime.executionContextsCleared") {worlds.clear();abortRequests();}
    if (message.method==="Runtime.executionContextDestroyed") {
      if(mainFrame && worlds.get(message.params.executionContextId)===mainFrame) abortRequests();
      worlds.delete(message.params.executionContextId);
    }
    if (message.method==="Runtime.executionContextCreated") {
      const c=message.params.context;
      if (c.auxData?.isDefault && c.origin==="app://-") worlds.set(c.id,c.auxData.frameId);
    }
    if (message.method !== "Runtime.bindingCalled" ||
        message.params.name !== "__requestLocalDraftRewrite" || !mainFrame ||
        worlds.get(message.params.executionContextId)!==mainFrame) return;
    let payload;
    try {
      payload = JSON.parse(message.params.payload);
    } catch {
      return;
    }
    const contextId = message.params.executionContextId;
    if (payload?.availability === true) return publishAvailability(contextId);
    if (payload?.settings === true) return openApiSettings(contextId);
    if (typeof payload?.key !== "string" || payload.key.length !== 36) return;
    const {key, text, context, cancel, translate, api} = payload;
    if (cancel) {
      requests.get(key)?.abort();
      requests.delete(key);
      return;
    }
    if (requests.has(key)) return;
    if (requests.size) {
      evaluate(`window.__finishLocalDraftRewrite?.(${JSON.stringify(key)},{status:"busy"})`,contextId);
      return;
    }
    const controller = new AbortController();
    requests.set(key, controller);
    const options = {detailed:true, signal:controller.signal, selection:payload.selection === true};
    let rewritten;
    try {
      if (typeof text!=="string" || text.length>16000) rewritten={status:"invalid",text:""};
      else if (containsCredential(text)) rewritten={status:"sensitive",text:""};
      else {
        if (api === true && translate !== true) options.api = await readApiConfig(controller.signal);
        if (api === true && translate !== true && !options.api && !controller.signal.aborted) openApiSettings(contextId);
        options.onDecision=reason=>{options.reason=reason;};
        rewritten = api === true && translate !== true && !options.api ? {status:"api-config",text:""} :
          translate === true ? await translateDraft(text, fetch, options) : await rewriteDraft(text, context, fetch, options);
        if (rewritten.status==="invalid" && options.reason==="low-value") rewritten.status="low-value";
      }
    } catch {
      rewritten = {status:"api-config",text:""};
    } finally {
      if(requests.get(key)===controller) requests.delete(key);
    }
    if (controller.signal.aborted || socket.readyState !== WebSocket.OPEN) return;
    evaluate(`window.__finishLocalDraftRewrite?.(${JSON.stringify(key)},${JSON.stringify(rewritten)})`,
      message.params.executionContextId);
  };
  const install = `(${installButton})(${referencesPreviousTurn}, editor => (${readRecentContext})(editor, ${containsCredential}), true)`;
  const bootstrap = `if (location.protocol==="app:" && location.host==="-" && location.pathname==="/index.html") (${installWhenReady})(() => ${install})`;
  frameRequest=send("Page.getFrameTree",{});
  send("Runtime.enable",{});
  send("Runtime.addBinding", {name: "__requestLocalDraftRewrite"});
  send("Page.addScriptToEvaluateOnNewDocument", {
    source: bootstrap
  });
  evaluate(bootstrap);
  return socket;
}

async function monitorWindows(port) {
  const attached=new Map();
  let failures=0;
  do {
    try {
      const response=await fetch(`http://127.0.0.1:${port}/json/list`,{redirect:"error",signal:AbortSignal.timeout(3000)});
      if(!response.ok) throw Error("Codex unavailable");
      const targets=(await response.json()).filter(t=>isComposerTarget(t,port));
      for(const [key,socket] of attached) {
        if(!targets.some(t=>t.id===key) || socket.readyState!==WebSocket.OPEN){
          socket.close(); attached.delete(key);
        }
      }
      for(const target of targets) if(!attached.has(target.id)) {
        try {attached.set(target.id,await attachButton(target));} catch {}
      }
      failures=0;
    } catch {failures++;}
    if (failures>=3) break;
    await new Promise(r=>setTimeout(r,attached.size?5000:1500));
  } while(true);
  for(const socket of attached.values()) socket.close();
}

async function diagnose(port) {
  const response=await fetch("http://127.0.0.1:"+port+"/json/list",{redirect:"error",signal:AbortSignal.timeout(3000)});
  const pages=(await response.json()).filter(target=>isComposerTarget(target,port));
  if(!pages.length) {console.log("Codex page unavailable. Open a conversation and retry.");return;}
  for (const target of pages) {
    const socket=new WebSocket(target.webSocketDebuggerUrl);
    try {
      const state=await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error("No diagnostic response")),4000);
        socket.onerror=()=>reject(Error("Codex is not reachable"));
        socket.onopen=()=>socket.send(JSON.stringify({id:1,method:"Runtime.evaluate",params:{
          returnByValue:true, expression:'('+function(){
            const count=selector=>[...document.querySelectorAll(selector)].filter(e=>e.getClientRects().length).length;
            return {editors:count('.ProseMirror[contenteditable="true"]'),stars:count('[data-local-draft-rewrite]'),
              menus:count('[data-local-draft-menu-trigger]'),busy:count('[data-local-draft-rewrite][aria-busy]'),
              bridge:typeof window.__requestLocalDraftRewrite==="function"};
          }+')()'
        }}));
        socket.onmessage=({data})=>{
          const message=JSON.parse(data);
          if (message.id===1) {clearTimeout(timer);resolve(message.result?.result?.value);}
        };
      });
      if(!state) throw Error("Unable to read composer status");
      const status=!state.editors?"No open composer":!state.bridge?"Bridge not connected":
        !state.stars||!state.menus?"Buttons missing":state.stars!==state.editors||state.stars!==state.menus?"Check button count":
        state.busy?"Enhancement in progress":"Buttons visible";
      console.log(status+" ("+state.editors+" editor, "+state.stars+" enhance, "+state.menus+" menu)");
    } finally {socket.close();}
  }
}
if (import.meta.main) {
  const port=Number(process.argv[2]);
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error("Invalid Codex port");
  if (process.argv[3]==="--diagnose") {
    try {await diagnose(port);} catch {console.error("Could not query Codex. Check the launcher and retry.");process.exitCode=1;}
  } else await monitorWindows(port);
}
