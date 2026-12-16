(() => {
  const invoke=window.promptAssistant?.enhance;
  if (!invoke) return;
  const styles=document.createElement("style");
  styles.textContent=`
    [data-enhancement-menu] {
      opacity:0; transform:translateY(4px) scale(.98); transform-origin:bottom right;
      transition:opacity 150ms ease-out,transform 190ms cubic-bezier(.2,.8,.2,1),
        display 190ms allow-discrete,overlay 190ms allow-discrete;
    }
    [data-enhancement-menu]:popover-open {opacity:1;transform:translateY(0) scale(1)}
    @starting-style {[data-enhancement-menu]:popover-open {opacity:0;transform:translateY(4px) scale(.98)}}
    @media (prefers-reduced-motion:reduce) {
      [data-enhancement-menu] {transition:none;transform:none}
    }
  `;
  document.head.append(styles);
  const descriptions={invalid:"增强结果未通过校验",sensitive:"检测到敏感信息，未发送",offline:"请启动 Ollama","missing-model":"请部署 qwen3.5:9b",error:"Ollama 服务异常",
    "api-config":"请先保存 API 配置","api-error":"API 请求失败","api-auth":"API 凭据被拒绝",
    "api-forbidden":"API 无访问权限","api-rate-limit":"API 请求受限",timeout:"增强超时",cancelled:"已取消",
    "unsupported-language":"当前草稿语言不支持增强"};
  const star='<svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m10 3 2.5 6.5L19 12l-6.5 2.5L10 21l-2.5-6.5L1 12l6.5-2.5L10 3Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="m19 1 1.2 2.8L23 5l-2.8 1.2L19 9l-1.2-2.8L15 5l2.8-1.2L19 1Z" fill="currentColor"/></svg>';
  let availability;
  let pending=false;
  let cancelled=false;
  const mode=()=>localStorage.getItem("prompt-assistant-mode") ?? (availability?.api ? "api" : "local");
  const probe=()=>invoke({probe:true}).then(value=>{availability=value;return value;}).catch(()=>null);
  // Pair only visible, completed turns by the host's message id. No sidebar,
  // reasoning, tool output, attachments, API history or stored chat snapshots.
  function recentContext(editor) {
    if (!editor.closest('[data-component="session-prompt-dock"]') ||
        document.querySelectorAll('[data-component="session-prompt-dock"]').length!==1) return null;
    const rows=[...document.querySelectorAll('[data-timeline-row][data-message-id]')].filter(
      r=>r.getClientRects().length && !r.closest('[hidden],[inert],[aria-hidden="true"]'));
    const turns=[];
    let last=rows.length;
    for(let i=last-1;i>=0 && turns.length<2;i--){
      if(rows[i].dataset.timelineRow!=="UserMessage") continue;
      const row=rows[i];
      const user=row.querySelector('[data-slot="user-message-text"]')?.innerText?.trim();
      const answers=rows.slice(i+1,last).filter(r=>r.dataset.messageId===row.dataset.messageId &&
        r.dataset.timelineRow==="AssistantPart").flatMap(r=>[...r.querySelectorAll('[data-component="text-part"] [data-slot="text-part-body"] [data-component="markdown"]')]);
      const assistant=answers.at(-1)?.innerText?.trim();
      if(!user || !assistant || user.length>500 || assistant.length>1500) break;
      turns.unshift({user,assistant}); last=i;
    }
    return turns.length?turns:null;
  }
  function mount() {
    for(const editor of document.querySelectorAll('[data-component="prompt-input"][contenteditable="true"]')) {
      const form=editor.closest('[data-component="prompt-input-v2"]') ?? editor.closest("form");
      const send=form?.querySelector('[data-action="prompt-submit"]');
      if(!send)continue;
      const mounted=form.querySelector("[data-prompt-assistant]");
      if(mounted?.editor===editor){
        if(mounted.nextElementSibling!==send)send.before(mounted);
        continue;
      }
      mounted?.closeMenu?.();
      mounted?.remove();
      const group=document.createElement("span");
      group.dataset.promptAssistant="true";
      group.editor=editor;
      group.style.cssText="display:inline-flex;align-items:center;gap:2px;position:relative";
      const button=document.createElement("button");
      button.type="button";
      button.innerHTML=star;
      button.style.cssText="display:grid;place-items:center;width:28px;height:28px;border-radius:6px;color:var(--text-base,currentColor);cursor:pointer";
      const picker=document.createElement("button");
      picker.type="button";
      picker.innerHTML = '<svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 24 24" fill="none"><path d="M19.9 13.7A8.3 8.3 0 0 1 10.3 4.1a8.5 8.5 0 1 0 9.6 9.6Z" fill="currentColor" fill-opacity=".1" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"/><path d="M17.6 3.3c.3 2.3 1 3 3.3 3.3-2.3.3-3 1-3.3 3.3-.3-2.3-1-3-3.3-3.3 2.3-.3 3-1 3.3-3.3Z" fill="currentColor"/></svg>';
      picker.style.cssText="display:grid;place-items:center;width:24px;height:28px;border-radius:6px;cursor:pointer";
      picker.title="增强方式";
      picker.setAttribute("aria-label","增强方式");
      const menu=document.createElement("div");
      menu.popover="manual";
      menu.dataset.enhancementMenu="";
      menu.style.cssText="position:fixed;inset:auto;margin:0;padding:6px;border-radius:10px;border:1px solid var(--border-base,ButtonBorder);background:var(--background-base,Canvas);color:var(--text-base,CanvasText);box-shadow:0 6px 18px color-mix(in srgb,CanvasText 18%,transparent)";
      menu.setAttribute("role","menu");
      picker.setAttribute("aria-haspopup","menu");
      picker.setAttribute("aria-expanded","false");
      const track=document.createElement("div");
      track.style.cssText="position:relative;display:grid;grid-template-columns:1fr 1fr;isolation:isolate;padding:2px;border-radius:8px;background:var(--background-base,Canvas);background:color-mix(in srgb,var(--text-base,CanvasText) 12%,var(--background-base,Canvas))";
      const tint=document.createElement("span");
      tint.style.cssText="position:absolute;inset:0;border-radius:inherit;pointer-events:none;background:linear-gradient(110deg,transparent,color-mix(in srgb,var(--icon-interactive-base,Highlight) 24%,transparent));opacity:0";
      const thumb=document.createElement("span");
      thumb.style.cssText="position:absolute;inset:2px auto 2px 2px;width:calc(50% - 2px);border-radius:6px;pointer-events:none;background:repeating-radial-gradient(circle at 50% 58%,transparent 0 2px,color-mix(in srgb,var(--text-base,CanvasText) 8%,transparent) 2.5px 3px),var(--background-base,Canvas);box-shadow:inset 0 0 0 .5px var(--border-base,ButtonBorder),0 1px 3px color-mix(in srgb,CanvasText 22%,transparent)";
      track.append(tint,thumb);
      menu.append(track);
      const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
      if(!reduced){
        thumb.style.transition="transform 280ms cubic-bezier(.22,1,.36,1)";
        tint.style.transition="opacity 250ms ease-out";
      }
      const paint=(pressed=false)=>{
        const api=mode()==="api";
        thumb.style.transform=`translateX(${api?"100%":"0"}) scale(${pressed&&!reduced?".94":"1"})`;
        tint.style.opacity=api?"1":"0";
      };
      const refresh=(message)=>{button.title=message ?? (mode()==="api" ? "API 增强提示词" : "本地增强提示词");button.setAttribute("aria-label",button.title);};
      const options=[["local","本地增强"],["api","API 增强"]].map(([id,label])=>{
        const option=document.createElement("button");
        option.type="button";
        option.setAttribute("role","menuitemradio");
        option.style.cssText="position:relative;padding:6px 9px;border-radius:5px;font-size:12px;white-space:nowrap;cursor:pointer";
        option.append(label);
        const mark=document.createElement("strong");
        mark.textContent="✓";
        mark.setAttribute("aria-hidden","true");
        mark.style.cssText="display:inline-block;width:1em;margin-inline-start:.25em;font-weight:900;-webkit-text-stroke:.5px currentColor";
        option.append(mark);
        option.addEventListener("click",()=>{
          if(option.getAttribute("aria-disabled")==="true")return;
          localStorage.setItem("prompt-assistant-mode",id);
          update();
          refresh();
        });
        track.append(option);
        return {id,option,mark};
      });
      function update(){
        paint();
        for(const {id,option,mark} of options){
          const selected=mode()===id;
          const disabled=id==="local" && availability?.local===false;
          option.setAttribute("aria-disabled",String(disabled));
          option.setAttribute("aria-checked",String(selected));
          option.style.color=selected?"var(--text-base,CanvasText)":"var(--text-weak,var(--text-base,CanvasText))";
          option.style.opacity=disabled?".5":"";
          option.title=disabled?(descriptions[availability?.localState]??"本地模型不可用"):"";
          mark.style.visibility=selected?"visible":"hidden";
        }
      }
      track.addEventListener("pointerdown",event=>{
        const item=event.target.closest("button");
        if(item && item.getAttribute("aria-disabled")!=="true")paint(true);
      });
      for(const event of ["pointerup","pointercancel","pointerleave"])track.addEventListener(event,()=>paint());
      let dismiss;
      function closeMenu(){
        dismiss?.abort();
        if(menu.matches(":popover-open"))menu.hidePopover();
      }
      group.closeMenu=closeMenu;
      menu.addEventListener("beforetoggle",event=>{if(event.newState==="closed")dismiss?.abort();});
      picker.addEventListener("click",()=>{
        update();
        const rect=picker.getBoundingClientRect();
        menu.style.right=Math.max(8,innerWidth-rect.right)+"px";
        menu.style.bottom=Math.max(8,innerHeight-rect.top+6)+"px";
        if(menu.matches(":popover-open")){closeMenu();return;}
        menu.showPopover();
        dismiss=new AbortController();
        const {signal}=dismiss;
        document.addEventListener("pointerdown",event=>{
          if(!group.isConnected || !event.composedPath().some(node=>node===picker || node===menu))closeMenu();
        },{capture:true,signal});
        document.addEventListener("keydown",event=>{
          if(event.key==="Escape"){
            event.preventDefault();
            event.stopPropagation();
            closeMenu();
            picker.focus();
          }
        },{capture:true,signal});
        void probe().then(update);
      });
      menu.addEventListener("toggle",()=>picker.setAttribute("aria-expanded",String(menu.matches(":popover-open"))));
      menu.addEventListener("keydown",event=>{
        if(!["ArrowLeft","ArrowRight"].includes(event.key))return;
        event.preventDefault();
        options[event.key==="ArrowLeft"?0:1].option.focus();
      });
      for(const control of [button,picker,menu])control.addEventListener("mousedown",e=>e.preventDefault());
      refresh();
      void probe().then(()=>{update();if(!pending)refresh();});
      button.addEventListener("click",async ()=>{
        if(pending){cancelled=true;void invoke({cancel:true}).catch(()=>{});return;}
        closeMenu();
        const plain=()=>!editor.querySelector('img,[contenteditable="false"],[data-type],a');
        const original=editor.innerText;
        if(!plain())return refresh("草稿含引用或附件，请仅增强纯文本");
        const selection=window.getSelection();
        const range=selection?.rangeCount && !selection.isCollapsed && editor.contains(selection.getRangeAt(0).commonAncestorContainer)
          ? selection.getRangeAt(0).cloneRange() : null;
        const draft=range ? range.toString() : original;
        if(!draft.trim())return refresh("请先输入提示词");
        const route=location.href;
        let edited=false;
        const change=()=>{edited=true;};
        editor.addEventListener("input",change);
        pending=true;
        cancelled=false;
        button.setAttribute("aria-busy","true");
        const busy=document.createElement("span");
        busy.style.cssText="position:absolute;width:23px;height:23px;border:1px solid currentColor;border-bottom-color:transparent;border-radius:50%;pointer-events:none";
        button.append(busy);
        if(!matchMedia("(prefers-reduced-motion: reduce)").matches)busy.animate([{transform:"rotate(0turn)"},{transform:"rotate(1turn)"}],{duration:800,iterations:Infinity});
        refresh("增强中，点击取消");
        try {
          if (!availability) await probe();
          if(cancelled)return refresh("已取消");
          const api=mode()==="api";
          if(availability && !api && !availability.local)return refresh(descriptions[availability.localState]??"本地模型不可用");
          const result=await invoke({draft,api,selection:!!range,...(api?{}:{context:recentContext(editor)})});
          if(cancelled)return refresh("已取消");
          if(result?.status!=="ok")return refresh(descriptions[result?.status] ?? "增强失败");
          if(!result.text || result.text.trim()===draft.trim())return refresh("原文无需改写");
          if(edited || !editor.isConnected || location.href!==route || editor.innerText!==original || !plain())return refresh("草稿已变化，未覆盖");
          const target=range ?? document.createRange();
          if(!range)target.selectNodeContents(editor);
          if(range && (!editor.contains(range.commonAncestorContainer) || range.toString()!==draft))return refresh("选区已变化，未覆盖");
          editor.focus();
          selection.removeAllRanges();
          selection.addRange(target);
          const text=range ? draft.match(/^\s*/)[0]+result.text.trim().replace(/[\r\n]+/gu," ")+draft.match(/\s*$/)[0] : result.text;
          const prefix=document.createRange();
          prefix.selectNodeContents(editor);
          prefix.setEnd(target.startContainer,target.startOffset);
          const start=range?prefix.toString().length:0;
          const expected=range?original.slice(0,start)+text+original.slice(start+draft.length):text;
          document.execCommand("insertText",false,text);
          refresh(editor.innerText===expected ? "已增强 · Ctrl+Z 撤销" : "未确认写回，请检查草稿");
        }catch{refresh("增强失败，已保留原文");}
        finally{editor.removeEventListener("input",change);pending=false;button.removeAttribute("aria-busy");busy.remove();}
      });
      group.append(button,picker,menu);
      send.before(group);
    }
  }
  new MutationObserver(mount).observe(document.body,{subtree:true,childList:true});
  mount();
})();
