import {POLICY,GateError,requireGate,blank,skuKey,validateInventory} from './v3-core.mjs';
import {COMBO_TRIAL_CAPTURE_MODE,validateComboTrialInventory} from './v3-erp-combo-stock.mjs';
import {buildFieldMapFromSchema} from './v3-category-schema.mjs';

// UI ground truth: live-v3-20261202/{bra-form-dom,sku-one-row-dom}.json.
// No private application stores, business endpoints, submit, or save operations.
export const COMMON_FIELDS=Object.freeze({
  title:{fieldId:'title',kind:'input',inputSelector:'input:not([type=checkbox]):not([type=hidden])'},
  price:{fieldId:'price',kind:'input',numeric:true},
  merchantCode:{fieldId:'outerId',kind:'input'},
  guideTitle:{fieldId:'shopping_title',kind:'input',maxUnits:30,lengthMode:'double-byte'},
  style:{fieldId:'p-13021751',kind:'input'}
});
export const OBSERVED_BRA_FIELDS=Object.freeze({
  wire:{fieldId:'p-5260022',kind:'select',optionsMap:{'无钢圈':'无'}},
  shoulder:{fieldId:'p-122216591',kind:'select'},
  detail:{fieldId:'p-122216588',kind:'multi'},
  cup:{fieldId:'p-122216483',kind:'select'},
  season:{fieldId:'p-8560225',kind:'select'},
  mall:{fieldId:'p-129498239',kind:'select'},
  functions:{fieldId:'p-20019',kind:'multi'},
  supportStructure:{fieldId:'p-576572798',kind:'input'},
  sideMaterial:{fieldId:'p-576573975',kind:'select',requiresOptionMappingApproval:true},
  liningMaterial:{fieldId:'p-122216587',kind:'multi',requiresOptionMappingApproval:true},
  tagPrice:{fieldId:'p-344943689',kind:'input',numeric:true,maxUnits:10},
  claspRows:{fieldId:'p-122508284',kind:'select'},
  cupThickness:{fieldId:'p-1627875',kind:'select'},
  breastShape:{fieldId:'p-576591457',kind:'multi'},
  paddingDesign:{fieldId:'p-1627879',kind:'select'}
});
export const EXTENDED_BRA_FIELDS=Object.freeze({
  innerCupStructure:{fieldId:'p-576590863',kind:'select'},
  sewingProcess:{fieldId:'p-576591456',kind:'select'},
  claspMaterial:{fieldId:'p-576590862',kind:'select'},
  wireMaterial:{fieldId:'p-428504574',kind:'select'},
  strapMaterial:{fieldId:'p-576573980',kind:'select'},
  moldCupFabric:{fieldId:'p-18413611',kind:'select'},
  applicableStage:{fieldId:'p-576593902',kind:'select'},
  applicableAge:{fieldId:'p-576593901',kind:'select'},
  series:{fieldId:'p-33111',kind:'input'},
  cupStructureType:{fieldId:'p-576592712',kind:'select'},
  cupOuterMaterial:{fieldId:'p-1627863',kind:'select'}
});
export const OBSERVED_PANTY_FIELDS=Object.freeze({
  mall:{fieldId:'p-148380063',kind:'select'},
  season:{fieldId:'p-8560225',kind:'select'},
  waistType:{fieldId:'p-20677',kind:'select'},
  pantyStyle:{fieldId:'p-20608',kind:'select'},
  pattern:{fieldId:'p-20603',kind:'select'},
  applicableGender:{fieldId:'p-24477',kind:'select'},
  fabric:{fieldId:'p-20021',kind:'select'},
  crotchMaterial:{fieldId:'p-122276390',kind:'select'},
  detail:{fieldId:'p-122216588',kind:'multi'},
  functions:{fieldId:'p-20019',kind:'multi'},
  packCount:{fieldId:'p-166332348',kind:'select'},
  tagPrice:{fieldId:'p-344943689',kind:'input',numeric:true,maxUnits:10},
  antibacterial:{fieldId:'p-575026400',kind:'select'},
  seamProcess:{fieldId:'p-575156751',kind:'select'},
  waistDesign:{fieldId:'p-575157157',kind:'select'},
  cuffDesign:{fieldId:'p-575402808',kind:'select'},
  series:{fieldId:'p-575157155',kind:'input'}
});
export function fieldMapForCategory(leafId,categorySchema=null){
  const baseMap=String(leafId)==='201774302'
    ?{...OBSERVED_PANTY_FIELDS}
    :{...OBSERVED_BRA_FIELDS,...EXTENDED_BRA_FIELDS};
  return buildFieldMapFromSchema(leafId,categorySchema,baseMap);
}
export const OBSERVED_SKU_UI=Object.freeze({
  wrapper:'#sell-field-sku',
  headers:'.sell-sku-thead .sell-sku-head-cell',
  rows:'table.sell-sku-body-table tbody > tr.sku-table-row',
  page:'.page-pad',pageKind:'row-progress',
  colorInputs:'#sell-field-saleProp input[placeholder="主色(必选)"]',
  sizeInputs:'#sell-field-saleProp input[placeholder="请选择尺码"]',
  colorAdd:'.sell-color-item-container button.add',sizeAdd:'.size-option-add-btn',
  columns:{color:['颜色分类','颜色'],size:['尺码'],price:['价格（元）'],qty:['数量'],code:['商家编码']}
});
const text=v=>String(v??'').trim();
const css=s=>'loc=css:'+s;
const sort=a=>[...a].sort();
const arr=v=>Array.isArray(v)?v:[v];
const same=(a,b)=>JSON.stringify(sort(a))===JSON.stringify(sort(b));
const stageBoundary=ctx=>ctx?.verificationPolicy==='stage-boundary';
const issue=(code,key,detail)=>({code,key,...(detail===undefined?{}:{detail})});
const fieldSelector=m=>m.selector||'#sell-field-'+m.fieldId;
const inputSelector=m=>fieldSelector(m)+' '+(m.inputSelector||'input:not([type=checkbox]):not([type=radio]):not([type=hidden])');
const ACTIVE_POPUP='[data-qnv3-active-popup="1"]';
const CLOSE_MARKER='data-qnv3-owned-close';
const clockNow=ctx=>ctx.now||Date.now;
function needBudget(ctx,key,phase,minimum=1){
  const time=ctx.deadlineAt==null?Infinity:ctx.deadlineAt-clockNow(ctx)();
  requireGate(!ctx.signal?.aborted&&time>=minimum,'FIELD_ACTION_BUDGET_GUARD',[{key,phase,minimum}]);
  return time;
}
function uncertainField(scope,key,value,phase,error){
  const detail={key,value,phase,cause:String(error?.code||error?.message||'UNCONFIRMED').slice(0,200)};
  const e=new GateError(scope,[detail]);e.mayHaveLateEffects=true;e.executionStopped=false;return e;
}
function makeTiming(ctx){
  const entries=[],clock=ctx.timingNow||(()=>performance.now());
  return {entries,async run(stage,key,fn){const started=clock();let outcome='ok';try{return await fn();}catch(e){outcome=e.code||e.message||'error';e.timings=entries;throw e;}finally{
    const entry={stage,key,durationMs:Math.max(0,Math.round((clock()-started)*100)/100),outcome};entries.push(entry);
    if(ctx.onTiming)try{await ctx.onTiming(entry);}catch(e){entry.telemetryError=e.code||e.message;}
  }}};
}
const timed=(ctx,stage,key,fn)=>{ctx.onStep?.({operation:stage,slot:String(key)});return ctx._formTiming?ctx._formTiming.run(stage,key,fn):fn();};
async function batchTiming(ctx,name,fn){const timer=makeTiming(ctx);const result=await timer.run('batch',name,()=>fn({...ctx,_formTiming:timer}));return {...result,timings:timer.entries};}
export function fieldTextUnits(value,m){return [...String(value)].reduce((n,c)=>n+(m.lengthMode==='double-byte'&&c.codePointAt(0)>127?2:1),0);}
export function visibleAttributePopupReady(selector){
  return [...document.querySelectorAll(selector)].filter(e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden'&&e.getAttribute?.('aria-hidden')!=='true'&&!/(?:^|\s)(?:fadeOut|zoomOut|expandOut)\w*(?=\s|$)/.test(String(e.className??''))).length===1;
}
export function markVisibleAttributePopup({popupSelector,option,value}){
  for(const e of document.querySelectorAll('[data-qnv3-active-popup]'))e.removeAttribute('data-qnv3-active-popup');
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
  const panels=[...document.querySelectorAll(popupSelector)].filter(e=>visible(e)&&e.getAttribute?.('aria-hidden')!=='true'&&!/(?:^|\s)(?:fadeOut|zoomOut|expandOut)\w*(?=\s|$)/.test(String(e.className??'')));
  if(panels.length!==1)return {panels:panels.length};
  const p=panels[0];p.setAttribute('data-qnv3-active-popup','1');
  return {panels:1,search:!!p.querySelector('.options-search input'),found:[...p.querySelectorAll(option)].filter(e=>e.getAttribute('title')===value&&visible(e)).length};
}
export function clearAttributePopupMarker(){
  for(const e of document.querySelectorAll('[data-qnv3-active-popup]'))e.removeAttribute('data-qnv3-active-popup');
  for(const e of document.querySelectorAll('[data-qnv3-owned-close]'))e.removeAttribute('data-qnv3-owned-close');
  for(const e of document.querySelectorAll('[data-qnv3-attribute-caption]'))e.removeAttribute('data-qnv3-attribute-caption');
}
export function attributePopupState({target,popupSelector}){
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility==='visible';
  const input=target&&document.querySelector(target),panels=[...document.querySelectorAll(popupSelector)].filter(e=>visible(e)&&e.getAttribute?.('aria-hidden')!=='true'&&!/(?:^|\s)(?:fadeOut|zoomOut|expandOut)\w*(?=\s|$)/.test(String(e.className??'')));
  const trigger=input?.closest('[aria-haspopup]'),panel=panels[0];
  const linked=[input,trigger].filter(Boolean).some(e=>['aria-controls','aria-owns'].some(k=>
    panel?.id&&e.getAttribute(k)?.split(/\s+/).includes(panel.id)));
  const expanded=input?.getAttribute('aria-expanded')==='true'||trigger?.getAttribute('aria-expanded')==='true';
  const competing=[...document.querySelectorAll('.sell-o-select[aria-expanded="true"]')].some(el=>el!==trigger&&visible(el));
  const blocked=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],iframe')].some(e=>{
    if(!visible(e)||panel?.contains(e))return false;
    return e.tagName!=='IFRAME'||/captcha|verify|punish|baxia|nocaptcha/i.test([e.id,e.title,e.getAttribute('src')].join(' '));
  });
  return {count:panels.length,targetExpanded:panels.length===1&&!!input&&!competing&&(linked||expanded),blocked};
}

export function prepareOwnedAttributeClose({target,popupSelector,marker}){
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility==='visible';
  const panels=[...document.querySelectorAll(popupSelector)].filter(e=>visible(e)&&e.getAttribute?.('aria-hidden')!=='true'&&!/(?:^|\s)(?:fadeOut|zoomOut|expandOut)\w*(?=\s|$)/.test(String(e.className??''))),input=document.querySelector(target),trigger=input?.closest('[aria-haspopup]');
  if(panels.length!==1||!trigger)return false;
  const p=panels[0];
  if(!(input.getAttribute('aria-expanded')==='true'||trigger.getAttribute('aria-expanded')==='true'))return false;
  if([...document.querySelectorAll('.sell-o-select[aria-expanded="true"]')].some(e=>e!==trigger&&visible(e)))return false;
  p.setAttribute(marker,'1');
  return true;
}

export function findAttributeNeutralPoint({target,popupSelector,marker}){
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility==='visible';
  const panels=[...document.querySelectorAll(popupSelector)].filter(e=>visible(e)&&e.getAttribute?.('aria-hidden')!=='true'&&!/(?:^|\s)(?:fadeOut|zoomOut|expandOut)\w*(?=\s|$)/.test(String(e.className??''))),p=panels[0],input=document.querySelector(target);
  if(panels.length!==1||p.getAttribute(marker)!=='1'||!input)return null;
  const trigger=input.closest('[aria-haspopup]');
  if([...document.querySelectorAll('.sell-o-select[aria-expanded="true"]')].some(e=>e!==trigger&&visible(e)))return null;
  if([...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],iframe')].some(e=>visible(e)&&!p.contains(e)&&
    (e.tagName!=='IFRAME'||/captcha|verify|punish|baxia|nocaptcha/i.test([e.id,e.title,e.getAttribute('src')].join(' ')))))return null;
  const focused=document.activeElement;
  // Do not blur a draft value. A blank editable picker with no committed
  // value still needs the same harmless close path as a readonly picker.
  const isPickerSearch=focused?.matches('.options-search input')&&p.contains(focused);
  if(focused?.matches('input:not([readonly]),textarea,[contenteditable="true"]')&&!isPickerSearch&&
      String(focused.value??focused.textContent??'').trim())return null;
  const root=input.closest('[id^="sell-field-"]'),layout=root?.parentElement;
  const interactive='a,button,input,select,textarea,label,[role="button"],[role="link"],[role="checkbox"],[role="option"],[tabindex],[onclick],[contenteditable],[aria-haspopup],[class*="recommend"],[class*="suggest"],[class*="ai-fill"],[class*="smart"]';
  const hasRecommend=el=>!el||/平台推荐值|推荐值/.test(el.innerText||'')||!!el.closest(interactive);
  for(const el of [root?.querySelector('.sell-component-info-wrapper-label-wrap'),root,layout]){
    if(!el||!visible(el)||el.closest(interactive))continue;
    const r=el.getBoundingClientRect(),l=Math.max(0,r.left),t=Math.max(0,r.top),a=Math.min(innerWidth,r.right),b=Math.min(innerHeight,r.bottom);
    if(a-l<10||b-t<10)continue;
    const points=[[a-4,t+4],[l+4,t+4],[a-4,b-4],[l+4,b-4],[(l+a)/2,(t+b)/2]];
    if(el===layout&&visible(root)){
      const rb=root.getBoundingClientRect();
      if([rb.left,rb.top,rb.right,rb.bottom].every(Number.isFinite)&&rb.left<rb.right&&rb.top<rb.bottom&&
          rb.left<a&&rb.right>l&&rb.top<b&&rb.bottom>t){
        // The upward dropdown can cover the field itself while leaving a small gap between fields.
        points.push([rb.right+8,rb.bottom-10],[rb.right+12,rb.top+10],[rb.right+8,(rb.top+rb.bottom)/2],
          [rb.left+20,rb.bottom+6],[(rb.left+rb.right)/2,rb.bottom+8],
          [rb.left-8,rb.bottom-10],[rb.left-8,rb.top+10],[rb.left+20,rb.top-6]);
      }
    }
    const rootHasRecommend=/平台推荐值|推荐值/.test(String(root?.innerText||''));
    for(const [x,y] of points){
      if(!(x>=l+1&&x<=a-1&&y>=t+1&&y<=b-1))continue;
      // Use only bare field layout, never child labels, controls, recommend bars, or another pane.
      const hit=document.elementFromPoint(x,y);
      if(hit!==el||hasRecommend(hit))continue;
      if(rootHasRecommend&&el===layout&&visible(root)){
        const rb=root.getBoundingClientRect();
        if(y>rb.bottom)continue;
      }
      return {x,y};
    }
  }
  return null;
}

function knownAttributePopupClosed(selector){
  return ![...document.querySelectorAll(selector)].some(e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden'&&e.getAttribute?.('aria-hidden')!=='true'&&!/(?:^|\s)(?:fadeOut|zoomOut|expandOut)\w*(?=\s|$)/.test(String(e.className??'')));
}
const isObservationTimeout=e=>/timeout|timed out/i.test(String(e?.code||'')+' '+String(e?.message||''));

/** Close an owned dropdown with at most one Escape and one verified blank click.
 * Reconcile observation timeouts before attempting the other close method. */
export async function cleanupKnownPopup(page,{popupSelector='.sell-o-select-popup-overlay',targetSelector,timeoutMs=1800,allowNeutral=false,preferNeutral=false,ctx={},key='attribute',budget}={}){
  const scope={target:targetSelector,popupSelector};
  const inspect=async()=>{
    const state=await page.evaluate(attributePopupState,scope);
    requireGate(!state.blocked&&state.count<=1,'ATTRIBUTE_POPUP_SCOPE_CHANGED',[key]);
    if(state.count===1&&targetSelector)requireGate(state.targetExpanded,'ATTRIBUTE_POPUP_SCOPE_CHANGED',[key]);
    return state;
  };
  const finish=async (method,dismissed=!!method)=>{
    await page.evaluate(clearAttributePopupMarker);
    return {dismissed,markerCleared:true,...(method?{method}:{})};
  };
  if((await inspect()).count===0)return finish();
  const closeScope={...scope,marker:CLOSE_MARKER};
  const owned=allowNeutral&&page.mouse?.click&&targetSelector&&await page.evaluate(prepareOwnedAttributeClose,closeScope);
  const time=()=>Math.min(timeoutMs,needBudget(ctx,key,'attribute-close'),budget?budget(timeoutMs):Infinity);
  const wait=async()=>{
    const timeout=time();
    try{await page.waitForFunction(knownAttributePopupClosed,popupSelector,{timeout});return true;}
    catch(e){if(!isObservationTimeout(e))throw e;return false;}
  };
  const escape=async()=>{
    // Do not refocus/scroll a distant input just to close a known live panel.
    time();
    if(page.keyboard?.press)await page.keyboard.press('Escape');else await page.press(css(targetSelector),'Escape');
  };
  const blankPoint=()=>page.evaluate(findAttributeNeutralPoint,closeScope);
  const clickBlank=(point,stage,label)=>timed(ctx,stage,key,async()=>{
    time();
    await page.mouse.click(point.x,point.y,{label});
    return wait();
  });
  const unconfirmed=attempt=>{throw new GateError('ATTRIBUTE_POPUP_CLOSE_UNCONFIRMED',[{popupSelector,timeoutMs,attempt}]);};

  if(preferNeutral&&owned){
    const point=await blankPoint();
    if(point){
      const observedClosed=await clickBlank(point,'attribute-close-commit-neutral','只在当前属性空白处收起选项');
      if((await inspect()).count===0)return finish('commit-neutral');
      // A clean observation that later disagrees is not permission to send another action.
      if(observedClosed)unconfirmed('commit-neutral');
      await escape();
      await wait();
      if((await inspect()).count===0)return finish('escape');
      unconfirmed('commit-neutral-escape');
    }
    if((await inspect()).count===0)return finish('already-closed');
  }
  await escape();
  if(await wait())return finish(undefined,true);
  if(owned){
    if((await inspect()).count===0)return finish('escape');
    const point=await blankPoint();
    if(point){
      const observedClosed=await clickBlank(point,'attribute-close-neutral','关闭当前属性下拉框');
      if((await inspect()).count===0)return finish('neutral');
      unconfirmed(observedClosed?'neutral-readback':'neutral');
    }
  }
  unconfirmed('escape');
}

export async function dismissKnownColorHover(page,{selector='#sell-field-saleProp .sell-component-info-wrapper-label',timeoutMs=1500}={}){
  const count=await page.evaluate(function colorHoverCloseTarget(selector){return document.querySelectorAll(selector).length;},selector);
  requireGate(count===1,'COLOR_HOVER_CLOSE_TARGET_CHANGED',[selector,count]);
  // Observed successful neutral click in round-31/42. Do this at boundaries,
  // not once per color/SKU, and never toggle the unrelated phone preview.
  await page.click(css(selector),{label:'关闭已知颜色图片悬浮',timeout:timeoutMs});return {dismissedKnownHover:true};
}

export function attributeValueSelected({selector,value,kind,expected}){
  const e=document.querySelector(selector);if(!e)return false;
  const tags=[...e.querySelectorAll('.next-tag-body')].map(x=>x.innerText.trim()).filter(Boolean);
  if(kind==='multi'&&Array.isArray(expected))return tags.length===expected.length&&new Set(tags).size===tags.length&&tags.every(x=>expected.includes(x));
  if(tags.includes(value))return true;
  // Some single-select controls (observed on Shoulder) expose only the
  // committed text input value, with no rendered tags or select-values node.
  if(kind!=='select')return false;
  if(e.querySelector('.next-select-values')?.innerText.trim()===value)return true;
  const inputs=[...e.querySelectorAll('input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio])')]
    .filter(i=>i.getClientRects().length);
  return inputs.length===1&&inputs[0].value.trim()===value;
}

export function exactAttributeOptionState(input){
  const scope=typeof input==='string'?null:input,selector=scope?.selector||input;
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility==='visible';
  const items=[...document.querySelectorAll(selector)].filter(visible),e=items[0];
  if(items.length!==1)return {count:items.length};
  const flags=['aria-selected','aria-checked'].map(k=>e.getAttribute(k)).filter(v=>v!==null);
  const checkbox=e.querySelector('input[type="checkbox"]');
  if(checkbox)flags.push(String(checkbox.checked));
  function visualMarks(row){
    const marks=['selected','checked','next-selected','options-item-selected','options-item-checked']
      .filter(k=>row.classList.contains(k)).map(k=>'class:'+k);
    for(const icon of ['.next-icon-check','.next-icon-select']){
      if(row.querySelector(icon)&&[...(row.querySelectorAll?.(icon)||[])].some(visible))marks.push('icon:'+icon);
    }
    const text=(row.innerText||'').trim();
    if(/(?:^|\s)[✓✔](?:\s|$)/u.test(text))marks.push('check-glyph');
    return marks;
  }
  const markers=visualMarks(e);
  if(markers.length)flags.push('true');
  const disabled=e.getAttribute('aria-disabled')==='true'||e.matches('[disabled],.disabled,.next-disabled');
  const busy=!!e.closest('[aria-busy="true"]');
  function hittable(node){
    const r=node.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
    const hit=x>=0&&x<innerWidth&&y>=0&&y<innerHeight?document.elementFromPoint(x,y):null;
    return !!hit&&node.contains(hit);
  }
  const result={count:1,disabled,busy,selected:flags.includes('true'),explicitOff:flags.length>0&&flags.every(x=>x==='false'),hittable:hittable(e)};
  if(!scope)return result;
  const popupSelector=scope.popupSelector,option=scope.option,panels=[...document.querySelectorAll(popupSelector)].filter(e=>visible(e)&&e.getAttribute?.('aria-hidden')!=='true'&&!/(?:^|\s)(?:fadeOut|zoomOut|expandOut)\w*(?=\s|$)/.test(String(e.className??'')));
  const panel=panels[0],field=document.querySelector(scope.field),target=document.querySelector(scope.target);
  const trigger=target?.closest('[aria-haspopup]');
  const competing=[...document.querySelectorAll('.sell-o-select[aria-expanded="true"]')].some(n=>n!==trigger&&visible(n));
  const expanded=[target,trigger].filter(Boolean).some(n=>n.getAttribute('aria-expanded')==='true'||
    (panel?.id&&['aria-controls','aria-owns'].some(k=>n.getAttribute(k)?.split(/\s+/).includes(panel.id))));
  const hasBlockingDialog=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],iframe')].some(n=>
    visible(n)&&!panel?.contains(n)&&(n.tagName!=='IFRAME'||/captcha|verify|punish|baxia|nocaptcha/i.test([n.id,n.title,n.getAttribute('src')].join(' '))));
  const candidate=panel?.contains(e)&&e.getAttribute('title')===scope.value;
  if(panels.length!==1||!field||!target||!expanded||competing||hasBlockingDialog||!candidate||panel.getAttribute('data-qnv3-active-popup')!=='1')
    return {...result,owned:false};
  const chips=[...field.querySelectorAll('.next-tag-body')].filter(visible).map(n=>n.innerText.trim());
  const baseline=scope.baseline;
  const baselineStable=Array.isArray(baseline)&&!chips.includes(scope.value)&&new Set(chips).size===chips.length&&
    JSON.stringify([...chips].sort())===JSON.stringify([...baseline].sort());
  let calibratedOff=false;
  // Legacy multiselects may expose only a visual selection marker. Absence
  // alone is not OFF: require the same live popup to expose that exact
  // marker on EVERY committed sibling read from this field's visible chips.
  if(!result.selected&&!result.explicitOff&&!disabled&&!busy&&!flags.length&&baselineStable&&chips.length&&
      popupSelector==='.sell-o-select-popup-overlay'&&option==='.options-item'){
    const rows=[...panel.querySelectorAll(option)].filter(visible);
    const siblings=chips.map(value=>rows.filter(n=>n.getAttribute('title')===value));
    if(siblings.every(group=>group.length===1&&group[0].tagName===e.tagName)){
      const marks=siblings.map(([n])=>visualMarks(n));
      calibratedOff=marks[0].some(mark=>marks.every(set=>set.includes(mark)));
    }
  }
  for(const n of panel.querySelectorAll('[data-qnv3-attribute-caption]'))n.removeAttribute('data-qnv3-attribute-caption');
  let captionHittable=false;
  if(baselineStable&&(result.explicitOff||calibratedOff)&&!result.selected&&!disabled&&!busy){
    // A fallback action may use the exact visible caption, not an offset or
    // padded row center. Do not choose nested links, controls or handlers.
    const captions=[...e.querySelectorAll('span,div')].filter(n=>visible(n)&&n.childElementCount===0&&
      n.innerText.trim()===scope.value&&hittable(n)&&!n.closest('a,button,input,textarea,select,[role="button"],[onclick]'));
    if(captions.length===1){captions[0].setAttribute('data-qnv3-attribute-caption','1');captionHittable=true;}
  }
  return {...result,owned:true,baselineStable,calibratedOff,captionHittable};
}

async function attributeValues(page,b,key,m,wanted,profile,ctx,issues,{repairOnly=null}={}){
  const target=inputSelector(m),popupSelector=m.popupSelector||'.sell-o-select-popup-overlay',option=m.optionSelector||'.options-item';
  const now=clockNow(ctx),deadline=Math.min(ctx.deadlineAt??Infinity,now()+(ctx.attributeFieldMs??6000));
  const left=max=>{const remaining=deadline-now();requireGate(!ctx.signal?.aborted&&remaining>0,'ATTRIBUTE_FIELD_DEADLINE',[key]);return Math.max(1,Math.min(max,remaining));};
  const state=()=>page.evaluate(attributePopupState,{target,popupSelector});
  const close=allowNeutral=>cleanupKnownPopup(page,{popupSelector,targetSelector:target,allowNeutral,
    preferNeutral:false,ctx,key,budget:left});
  let writes=0;
  for(const value of repairOnly?[repairOnly]:wanted){
    const current=(await lightGuard(page,b,ctx,{field:m})).targetField;
    requireGate(current?.present&&current.values.every(v=>wanted.includes(v)),'MANUAL_FIELD_CONFLICT',[key,current?.values,wanted]);
    if(current.values.includes(value))continue;
    let popup=await state();
    requireGate(popup.count<=1,'ATTRIBUTE_POPUP_AMBIGUOUS',[key,popup]);
    requireGate(!popup.blocked,'ATTRIBUTE_POPUP_SCOPE_CHANGED',[key]);
    if(!(popup.count===1&&popup.targetExpanded)){
      // Never refocus or close another field's dropdown to reach this one.
      requireGate(!popup.count,'ATTRIBUTE_POPUP_SCOPE_CHANGED',[key]);
      await timed(ctx,'attribute-open',key,async()=>{
        await page.click(css(target),{label:'打开当前商品属性选项',timeout:left(1500)});
        await page.waitForFunction(visibleAttributePopupReady,popupSelector,{timeout:left(1200)});
      });
      popup=await state();
    }
    requireGate(!popup.blocked&&popup.count===1&&popup.targetExpanded,'ATTRIBUTE_POPUP_SCOPE_CHANGED',[key]);
    const found=await page.evaluate(markVisibleAttributePopup,{popupSelector,option,value});requireGate(found.panels===1,'ATTRIBUTE_POPUP_AMBIGUOUS',[key]);
    const chosen=ACTIVE_POPUP+' '+option+'[title='+JSON.stringify(value)+']';
    if(found.found!==1&&found.search){
      await timed(ctx,'attribute-search',key+':'+value,async()=>{
        await page.fill(css(ACTIVE_POPUP+' .options-search input'),value);
        try{await page.waitForFunction(function searchedAttributeOption({popup,option,value}){
          return [...document.querySelectorAll(popup+' '+option)].some(e=>e.getAttribute('title')===value&&e.getClientRects().length);
        },{popup:ACTIVE_POPUP,option,value},{timeout:left(900)});}catch(e){if(!/timeout|timed out/i.test(e.message))throw e;}
      });
    }
    const optionScope={selector:chosen,target,field:fieldSelector(m),popupSelector,option,value,baseline:current.values};
    const exact=await page.evaluate(exactAttributeOptionState,optionScope);
    if(exact.count!==1){issues.push(issue('EXACT_OPTION_MISSING',key,value));continue;}
    requireGate(exact.owned&&!exact.disabled&&!exact.busy&&!exact.selected,'ATTRIBUTE_OPTION_STATE_UNCONFIRMED',[key,value]);
    if(repairOnly)requireGate(false,'ATTRIBUTE_REPAIR_OFF_STATE_UNPROVEN',[key,value]);
    const intent={kind:'attribute-option',key,option:value,before:[...current.values],
      expected:m.kind==='multi'?[...current.values,value]:[value]};
    const slot=key+':'+value,args={selector:fieldSelector(m),value,kind:m.kind,expected:intent.expected};
    const journal=action=>{if(m.kind==='multi')ctx.onAttributeIntent?.({state:action,...intent});};
    let intended=false,invoked=false,remark;
    let useCaption=m.kind==='multi'&&exact.captionHittable===true&&exact.baselineStable===true&&
      (exact.explicitOff||exact.calibratedOff);
    for(let attempt=0;attempt<2;attempt++){
      let answered=false,phase='click',dispatched=false;
      try{
        await timed(ctx,attempt?'attribute-click-retry':'attribute-click',slot,async()=>{
          left(1500);
          if(!intended){journal('dispatch');intended=true;}
          const timeout=left(1500);dispatched=true;invoked=true;
          const selectedTarget=useCaption?chosen+' [data-qnv3-attribute-caption="1"]':chosen;
          await page.click(css(selectedTarget),{label:'选择已确认精确属性值',timeout});
        });
        answered=true;phase='readback';
        await timed(ctx,'attribute-value-visible',slot,async()=>{
          left(650);
          if(await page.evaluate(attributeValueSelected,args))return;
          await page.waitForFunction(attributeValueSelected,args,{timeout:left(650)});
        });
        journal('confirmed');writes++;break;
      }catch(e){
        if(!dispatched&&!invoked){if(intended)journal('not-dispatched');throw e;}
        if(ctx.signal?.aborted||now()>=deadline){
          throw uncertainField('ATTRIBUTE_WRITE_OUTCOME_UNKNOWN',key,value,phase,e);
        }
        // Only already-observed chips recover a click whose transport was
        // ambiguous. An unresolved field must never be toggled a second time.
        let after,post,entry;
        try{
          after=await timed(ctx,'attribute-recheck',slot,()=>lightGuard(page,b,ctx,{field:m}));
          post=await state();
          if(!post.blocked&&after.targetField?.present&&same(after.targetField.values,intent.expected)){
            journal('confirmed');writes++;break;
          }
          if(!repairOnly&&attempt===0&&m.kind==='multi'&&!post.blocked&&post.count===1&&post.targetExpanded&&
              after.targetField?.present&&same(after.targetField.values,current.values)&&
              (answered&&isObservationTimeout(e)||e.notDispatched===true||e.actionDispatched===false)){
            // A rerender can replace the option DOM; locate it again only
            // within the currently owned panel and require explicit OFF.
            const owner=await page.evaluate(markVisibleAttributePopup,{popupSelector,option,value});
            if(owner.panels===1&&owner.found===1)entry=await page.evaluate(exactAttributeOptionState,{
              selector:chosen,target,field:fieldSelector(m),popupSelector,option,value,baseline:current.values
            });
          }
        }catch(check){throw uncertainField('ATTRIBUTE_WRITE_OUTCOME_UNKNOWN',key,value,'recheck',check);}
        if(entry?.count===1&&entry.owned===true&&entry.baselineStable===true&&!entry.selected&&
            (entry.explicitOff||entry.calibratedOff)&&(entry.captionHittable||entry.hittable)&&!entry.busy&&!entry.disabled){
          useCaption=entry.captionHittable===true;
          remark=entry.explicitOff?'explicit-off':'calibrated-visual-off';
          left(1);continue;
        }
        const error=uncertainField('ATTRIBUTE_WRITE_OUTCOME_UNKNOWN',key,value,phase,e);
        error.details[0].recovery=remark||'no-proven-off-state';
        throw error;
      }
    }
  }
  // An inspected field with no matching option must also get out of the way.
  // The fallback still needs this particular live panel's ownership and an inert hit.
  await timed(ctx,'attribute-close',key,()=>close(true));
  if(false&&!repairOnly&&writes>0&&!issues.some(x=>x.key===key&&x.code==='EXACT_OPTION_MISSING')){
    const readClosed=async()=>{
      const f=(await lightGuard(page,b,ctx,{field:m})).targetField;
      const menu=await state();
      requireGate(f?.present&&f.controls===1&&!f.disabled&&!menu.blocked&&menu.count===0,
        'ATTRIBUTE_POPUP_SCOPE_CHANGED',[key,'after-close']);
      requireGate(f.values.every(v=>wanted.includes(v))&&new Set(f.values).size===f.values.length,
        'MANUAL_FIELD_CONFLICT',[key,f.values,wanted]);
      return f.values;
    };
    let actual=await readClosed();
    if(!same(actual,wanted)){
      try{await page.waitForFunction(attributeValueSelected,{selector:fieldSelector(m),kind:'multi',expected:wanted},{timeout:left(650)});}
      catch(e){if(!isObservationTimeout(e))throw e;}
      actual=await readClosed();
    }
    if(actual.length===wanted.length-1&&!same(actual,wanted)){
      // A previously observed chip can disappear when this specific menu
      // closes. Reopen only this field and only once; the inner guard
      // needs a fresh, proven unchecked option and intact selected siblings.
      const missing=wanted.find(value=>!actual.includes(value));
      const at=now();left(1300);
      ctx.onAttributeRecovery?.({key,phase:'verified-single-gap',kept:[...actual],missing});
      await attributeValues(page,b,key,m,wanted,profile,{...ctx,deadlineAt:deadline},issues,{repairOnly:missing});
      actual=await readClosed();
      ctx.onAttributeRecovery?.({key,phase:'closed-rechecked',missing,observed:actual,ms:now()-at});
    }
    requireGate(same(actual,wanted),'FIELD_READBACK_MISMATCH',[key,actual,wanted,'closed']);
  }
  return writes>0;
}
function mappings(profile={}){
  const fields={...COMMON_FIELDS,...(String(profile.leafId)==='50008881'?OBSERVED_BRA_FIELDS:{}),...(profile.ui?.fields||{})};
  for(const f of profile.fields||[])if(f.ui)fields[f.key]={...fields[f.key],...f.ui};
  for(const [key,m] of Object.entries(fields))requireGate(m&&['input','select','multi'].includes(m.kind)&&!!(m.fieldId||m.selector),'FIELD_UI_PROFILE_INVALID',[key]);
  return fields;
}
export function multiAttributeFieldKeys(profile={}){
  return Object.entries(mappings(profile)).filter(([,map])=>map.kind==='multi').map(([key])=>key);
}
function skuUi(profile={}){return {...OBSERVED_SKU_UI,...(profile.ui?.sku||{}),columns:{...OBSERVED_SKU_UI.columns,...(profile.ui?.sku?.columns||{})}};}
function uiValues(value,m){return arr(value).map(v=>text(m.optionsMap?.[String(v)]??v));}
function sameField(got,want,m){return m.numeric?got.length===1&&Number(got[0])===Number(want[0]):same(got,want);}
function semanticValue(values,m,f){
  if(f&&!blank(f.value)&&sameField(values,uiValues(f.value,m),m))return f.value;
  if(m.kind==='multi')return values;
  if(!values.length)return null;
  return m.numeric&&Number.isFinite(Number(values[0]))?Number(values[0]):values[0];
}

async function captureFields(page,profile){
  return page.evaluate(function captureFormDom({maps,sku}){
    const trim=v=>String(v??'').trim(),visible=e=>!!e&&!!e.getClientRects().length;
    const inputs=e=>[...e.querySelectorAll('input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio])')];
    const read=(e,m)=>{
      if(!e)return {present:false,values:[],controls:0,disabled:false};
      const all=inputs(e),tags=[...e.querySelectorAll('.next-tag-body')].map(x=>trim(x.innerText)).filter(Boolean);
      const selected=trim(e.querySelector('.next-select-values')?.innerText);
      const values=m.kind==='input'?all.map(x=>trim(x.value)).filter(Boolean):m.kind==='multi'?tags:tags.length?tags:selected&&!['请选择','请输入','请选择或输入'].includes(selected)?[selected]:all.map(x=>trim(x.value)).filter(Boolean);
      return {present:true,visible:visible(e),values,controls:m.kind==='input'?e.querySelectorAll(m.inputSelector||'input:not([type=checkbox]):not([type=radio]):not([type=hidden])').length:all.length,
        disabled:all.length>0&&all.every(x=>x.disabled||x.getAttribute('aria-disabled')==='true'),
        required:!!e.querySelector('.sell-component-info-wrapper-required,[aria-required=true],input[required]'),
        errors:[...e.querySelectorAll('[role=alert],.sell-o-message.error,.msg-content.error,.next-form-item-help')].map(x=>trim(x.innerText)).filter(Boolean)};
    };
    const fields=Object.fromEntries(Object.entries(maps).map(([key,m])=>[key,read(document.querySelector(m.selector||'#sell-field-'+m.fieldId),m)]));
    const all=[...document.querySelectorAll('[id^="sell-field-"]')].map(e=>({id:e.id,label:trim(e.querySelector('.sell-component-info-wrapper-label')?.innerText),
      required:!!e.querySelector('.sell-component-info-wrapper-required,[aria-required=true],input[required]'),
      errors:[...e.querySelectorAll('[role=alert],.sell-o-message,.next-form-item-help')].map(x=>trim(x.innerText)).filter(Boolean)}));
    const attributes=[...document.querySelectorAll('[id^="sell-field-p-"]')]
      .filter(e=>/^sell-field-p-\d+$/.test(e.id)&&visible(e)&&e.querySelector('.sell-component-info-wrapper-label'))
      .map(e=>{const l=e.querySelector('.sell-component-info-wrapper-label'),kind=e.querySelector('.next-select-multiple')?'multi':'select';
        return {id:e.id,label:trim(l.innerText).split(/\r?\n/)[0],required:!!e.querySelector('.sell-component-info-wrapper-required,[aria-required=true],input[required]')||l.textContent.includes('*'),values:read(e,{kind}).values};});
    const checked=document.querySelector('#sell-field-shelfTime input:checked');
    return {url:location.href,bodyText:document.body.innerText,style:trim(document.querySelector('#sell-field-p-13021751 input')?.value),attributes,
      mode:trim(checked?.closest('.radio-item')?.querySelector('.item-label')?.innerText),fields,all,
      colors:[...document.querySelectorAll(sku.colorInputs)].map(e=>trim(e.value)),sizes:[...document.querySelectorAll(sku.sizeInputs)].map(e=>trim(e.value))};
  },{maps:mappings(profile),sku:skuUi(profile)});
}

function assertIdentity(s,b){
  let u;try{u=new URL(s.url);}catch{}
  requireGate(u?.protocol==='https:'&&u.hostname==='sell.publish.tmall.com'&&u.pathname==='/tmall/publish.htm'&&!['id','itemId','auctionId'].some(k=>u.searchParams.has(k)),'NEW_FORM_IDENTITY_CHANGED');
  requireGate(u.searchParams.get('catId')===String(b.category?.leafId),'FORM_CATEGORY_CHANGED');
  requireGate(s.style===b.style,'FORM_STYLE_CHANGED',[s.style,b.style]);
  requireGate(b.store?.name&&(s.storeNamePresent===true||s.bodyText?.split(/\r?\n/).map(text).includes(b.store.name)),'FORM_STORE_CHANGED');
  requireGate(b.mode===POLICY.mode&&s.mode===POLICY.mode,'WAREHOUSE_ONLY',[s.mode]);
  requireGate(b.warehouse===POLICY.warehouse,'WAREHOUSE_MISMATCH');
}
async function guard(page,b,profile,ctx={}){
  if(ctx.assertControl)await ctx.assertControl();
  const s=await captureFields(page,profile);assertIdentity(s,b);
  if(ctx.assertIdentity)await ctx.assertIdentity(s,b);
  return s;
}

// Execution batches still guard origin/store/style/category/warehouse-only
// mode and ownership. They do not repeatedly enumerate every product field.
async function lightGuard(page,b,ctx={},targets={}){
  if(ctx.rehearsal)requireGate(!ctx.signal?.aborted&&(!ctx.deadlineAt||(ctx.now||Date.now)()<ctx.deadlineAt),'TOTAL_BUDGET_EXHAUSTED');
  if(ctx.assertControl)await ctx.assertControl();
  const s=await page.evaluate(function captureIdentityDom({storeName,field,sku,controls,skuRow}){
    const checked=document.querySelector('#sell-field-shelfTime input:checked');
    const result={url:location.href,style:document.querySelector('#sell-field-p-13021751 input')?.value?.trim()||'',
      mode:checked?.closest('.radio-item')?.querySelector('.item-label')?.innerText?.trim()||'',
      storeNamePresent:document.body.innerText.split(/\r?\n/).some(t=>t.trim()===storeName)};
    if(field){
      const m=field,e=document.querySelector(m.selector||'#sell-field-'+m.fieldId);
      if(!e)result.targetField={present:false,values:[],controls:0,disabled:false};
      else{
        const all=[...e.querySelectorAll('input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio])')];
        const tags=[...e.querySelectorAll('.next-tag-body')].map(x=>x.innerText.trim()).filter(Boolean),selected=e.querySelector('.next-select-values')?.innerText.trim();
        const values=m.kind==='input'?all.map(x=>x.value.trim()).filter(Boolean):m.kind==='multi'?tags:tags.length?tags:selected&&!['请选择','请输入','请选择或输入'].includes(selected)?[selected]:all.map(x=>x.value.trim()).filter(Boolean);
        result.targetField={present:true,values,controls:m.kind==='input'?e.querySelectorAll(m.inputSelector||'input:not([type=checkbox]):not([type=radio]):not([type=hidden])').length:all.length,
          disabled:all.length>0&&all.every(x=>x.disabled||x.getAttribute('aria-disabled')==='true')};
      }
    }
    if(sku){result.colors=[...document.querySelectorAll(sku.colorInputs)].map(e=>e.value.trim());result.sizes=[...document.querySelectorAll(sku.sizeInputs)].map(e=>e.value.trim());}
    if(controls){
      const fields=Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,[...document.querySelectorAll(v)]]));
      result.controls=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.map(e=>e.value)]));
      if(skuRow){
        const rows=document.querySelector(skuRow.wrapper)?.querySelectorAll(skuRow.rowSelector),row=rows?.[skuRow.target];
        result.rowKeyVerified=!!row&&Object.values(fields).every(es=>es.length===1&&row.contains(es[0]))&&
          skuRow.evidence.every(({owner,index,label,span})=>{
            const cell=rows[owner]?.cells[index];
            return !!cell&&!cell.classList.contains('hide')&&getComputedStyle(cell).display!=='none'&&
              cell.innerText.trim()===label&&cell.rowSpan===span&&owner<=skuRow.target&&owner+span>skuRow.target;
          });
      }
    }
    return result;
  },{storeName:b.store?.name,...targets});
  assertIdentity(s,b);if(ctx.assertIdentity)await ctx.assertIdentity(s,b);return s;
}
async function saleProps(page,ui){
  return page.evaluate(function captureSalePropsDom(ui){return {
    colors:[...document.querySelectorAll(ui.colorInputs)].map(e=>e.value.trim()),
    sizes:[...document.querySelectorAll(ui.sizeInputs)].map(e=>e.value.trim())};
  },ui);
}

function inventoryForStage(b,stock,ctx,now){
  const current=now(),snapshotExecution=ctx.stage==='execute'&&ctx.inventorySnapshotVerified===true;
  const trial=b?.comboTrialWithoutComponents===true||stock?.rehearsalOnly===true||stock?.captureMode===COMBO_TRIAL_CAPTURE_MODE;
  requireGate(!trial||b?.comboTrialWithoutComponents===true&&ctx.rehearsal===true&&ctx.allowCommit===false,'COMBO_TRIAL_ONLY');
  const validate=trial?validateComboTrialInventory:validateInventory;
  // This flag is issued by the engine after preparation validation. It only
  // freezes the freshness clock during execution, never warehouse/scope/rows.
  // Prewarehouse (and every other stage) always uses the actual current time.
  if(snapshotExecution){
    requireGate(Number.isFinite(stock?.checkedAtMs)&&current>=stock.checkedAtMs,'INVENTORY_STALE');
    return validate(b,stock,stock.checkedAtMs);
  }
  return validate(b,stock,current);
}

export async function inspectFields(page,b,profile={},ctx={}){
  const s=await guard(page,b,profile,ctx),maps=mappings(profile),fields={},issues=[];
  for(const [key,f] of Object.entries(b.fields||{})){
    if(!maps[key]){issues.push(issue('FIELD_UI_UNMAPPED',key));continue;}
    const observed=s.fields[key]||{present:false,values:[],errors:[]};fields[key]=semanticValue(observed.values,maps[key],f);
    if(!observed.present)issues.push(issue('FIELD_NOT_ON_FORM',key));
    else if(observed.required&&blank(fields[key]))issues.push(issue('REQUIRED_MISSING',key));
    for(const e of observed.errors)issues.push(issue('FIELD_UI_ERROR',key,e));
  }
  const mapped=new Set(Object.values(maps).map(m=>m.fieldId&&'sell-field-'+m.fieldId));
  const chart=s.all.find(x=>x.id==='sell-field-sizeMapping');
  const sizeChart=chart?{present:true,required:chart.required,errors:chart.errors,action:chart.required?'report-required':'skip-optional'}:{present:false,required:null,action:'not-observed'};
  return {style:s.style,mode:s.mode,fields,fieldDetails:s.fields,requiredObserved:s.all.filter(x=>x.required),
    unmappedRequired:s.all.filter(x=>x.required&&!mapped.has(x.id)),colors:s.colors,sizes:s.sizes,sizeChart,issues,submitted:false};
}

export function readCommittedTextInput({target,field,key,expected,mode,style,storeName,leafId,numeric,waitForExpected=false}){
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility==='visible';
  const unmatched={key,value:null,settled:false};
  const url=new URL(location.href);
  const selected=document.querySelector('#sell-field-shelfTime input:checked');
  if(url.protocol!=='https:'||url.hostname!=='sell.publish.tmall.com'||url.pathname!=='/tmall/publish.htm'||
    ['id','itemId','auctionId'].some(k=>url.searchParams.has(k))||url.searchParams.get('catId')!==String(leafId)||
    document.querySelector('#sell-field-p-13021751 input')?.value.trim()!==style||
    selected?.closest('.radio-item')?.querySelector('.item-label')?.innerText.trim()!==mode||
    !document.body.innerText.split(/\r?\n/).some(line=>line.trim()===storeName))return waitForExpected?false:unmatched;
  const root=document.querySelector(field),inputs=[...document.querySelectorAll(target)].filter(visible);
  if(!root||inputs.length!==1||!root.contains(inputs[0]))return waitForExpected?false:unmatched;
  const input=inputs[0],value=input.value.trim()||null;
  const invalid=input.getAttribute('aria-invalid')==='true'||input.validity?.valid===false||
      [...root.querySelectorAll('[role="alert"],.sell-o-message.error,.msg-content.error,.next-form-item-help.next-error')]
        .some(e=>visible(e)&&e.innerText.trim().length>0);
  const busy=!!input.closest('[aria-busy="true"]')||root.getAttribute('aria-busy')==='true';
  const blocked=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],iframe')].some(e=>visible(e)&&
    (e.tagName!=='IFRAME'||/captcha|verify|punish|baxia|nocaptcha/i.test([e.id,e.title,e.getAttribute('src')].join(' '))));
  const settled=!root.contains(document.activeElement)&&!invalid&&!busy&&!blocked&&!input.disabled&&input.getAttribute('aria-disabled')!=='true';
  if(waitForExpected)return settled&&value!==null&&(numeric?Number(value)===Number(expected):value===expected);
  return {key,value,settled};
}
function fieldCommitArgs(b,key,m,expected){
  return {target:inputSelector(m),field:fieldSelector(m),key,expected,numeric:!!m.numeric,
    mode:b.mode,style:b.style,storeName:b.store?.name,leafId:b.category?.leafId};
}
export async function inspectFieldWrite(page,b,key,profile={},ctx={}){
  const m=mappings(profile)[key];
  requireGate(['price','merchantCode'].includes(key)&&m?.kind==='input','FIELD_WRITE_AUDIT_UNSUPPORTED',[key]);
  await lightGuard(page,b,ctx,{field:m});
  return page.evaluate(readCommittedTextInput,fieldCommitArgs(b,key,m));
}

async function writeAndReadTextInput(page,b,m,key,wanted,previous,ctx){
  // A known input requires enough runway for the write, blur and bounded
  // state read. Do not launch a write and then run out of time before Tab.
  const reserve={dispatch:2200,fill:2100,tab:1000,readback:500};
  const track=['price','merchantCode'].includes(key)&&typeof ctx.onFieldWrite==='function';
  let dispatched=false,phase='fill';
  needBudget(ctx,key,'dispatch',reserve.dispatch);
  if(track)ctx.onFieldWrite({state:'dispatch',key,expected:wanted,before:previous??null});
  try{
    await timed(ctx,'field-input-fill',key,async()=>{
      needBudget(ctx,key,'fill',reserve.fill);dispatched=true;
      await page.fill(css(inputSelector(m)),wanted);
    });
    phase='tab';
    await timed(ctx,'field-input-blur',key,async()=>{
      needBudget(ctx,key,'tab',reserve.tab);
      await page.press(css(inputSelector(m)),'Tab');
    });
    phase='readback';
    await timed(ctx,'field-input-readback',key,async()=>{
      const remaining=needBudget(ctx,key,'readback',reserve.readback);
      await page.waitForFunction(readCommittedTextInput,{...fieldCommitArgs(b,key,m,wanted),waitForExpected:true},{timeout:Math.min(remaining-100,1200)});
    });
    if(track)ctx.onFieldWrite({state:'confirmed',key});
  }catch(e){
    if(!dispatched){
      if(track)ctx.onFieldWrite({state:'not-dispatched',key});
      throw e;
    }
    throw uncertainField('WRITE_OUTCOME_UNKNOWN',key,wanted,phase,e);
  }
}

async function fillFieldsImpl(page,b,keys=Object.keys(b.fields||{}),profile={},ctx={}){
  const maps=mappings(profile),changed=[],skipped=[],issues=[],batch=stageBoundary(ctx);
  const isAttributePass=ctx.productAttributePass===true;
  let state=await timed(ctx,'fields-precheck','identity-and-existing-values',()=>guard(page,b,profile,ctx));
  const initialAttributes=state.attributes; 
  if(isAttributePass)requireGate(initialAttributes?.length>0&&new Set(initialAttributes.map(a=>a.id)).size===initialAttributes.length,'ATTRIBUTE_FORM_NOT_READY');
  const targets=new Set();
  // Precheck every planned value before the first write, so an existing manual
  // value does not get discovered only after unrelated fields were modified.
  const plans=[];
  for(const key of keys){
    if(['sizeChart','sizeMapping'].includes(key)){
      const chart=state.all.find(x=>x.id==='sell-field-sizeMapping');
      if(chart&&!chart.required)skipped.push(key);else issues.push(issue(chart?'REQUIRED_SIZE_CHART_REPORTED':'SIZE_CHART_REQUIREMENT_UNKNOWN',key,chart?.errors));
      continue;
    }
    const f=b.fields?.[key],m=maps[key];
    if(isAttributePass){
      const id=m&&(m.selector||'#sell-field-'+m.fieldId);
      requireGate(/^#sell-field-p-\d+$/.test(id||'')&&!targets.has(id),'ATTRIBUTE_PASS_TARGET_UNVERIFIED',[key]);
      targets.add(id);
      if(state.fields[key]?.values?.length){skipped.push(key);continue;}
    }
    if(!f||blank(f.value)){issues.push(issue('SOURCE_MISSING',key));continue;}
    if(f.confirmed!==true||!f.source||!f.sourceVersion){issues.push(issue('SOURCE_UNCONFIRMED',key));continue;}
    requireGate(!f.conflict||!!f.resolution,'SOURCE_VALUE_CONFLICT',[key,f.conflict]);
    if(!m){issues.push(issue('FIELD_UI_UNMAPPED',key));continue;}
    if(m.requiresOptionMappingApproval&&f.optionMappingConfirmed!==true&&m.optionMappingApproved!==true){issues.push(issue('OPTION_MAPPING_UNCONFIRMED',key));continue;}
    if(m.maxUnits&&fieldTextUnits(f.value,m)>m.maxUnits){issues.push(issue('FIELD_LENGTH_EXCEEDED',key,{maxUnits:m.maxUnits,actualUnits:fieldTextUnits(f.value,m),lengthMode:m.lengthMode||'characters'}));continue;}
    if(m.numeric&&!(Number.isFinite(Number(f.value))&&Number(f.value)>0)){issues.push(issue('FIELD_NUMBER_INVALID',key));continue;}
    const got=state.fields[key];
    if(!got?.present){issues.push(issue('FIELD_NOT_ON_FORM',key));continue;}
    const wanted=uiValues(f.value,m);
    requireGate(m.kind==='multi'||wanted.length===1,'FIELD_CARDINALITY_CONFLICT',[key,wanted]);
    requireGate(got.values.every(v=>wanted.includes(v))||sameField(got.values,wanted,m),'MANUAL_FIELD_CONFLICT',[key,got.values,wanted]);
    if(sameField(got.values,wanted,m)){skipped.push(key);continue;}
    if(got.disabled){issues.push(issue('FIELD_DISABLED',key));continue;}
    if(got.controls!==1){issues.push(issue('FIELD_CONTROL_AMBIGUOUS',key,got.controls));continue;}
    plans.push({key,m,wanted});
  }
  const index=new Map((isAttributePass?initialAttributes:state.all).map((f,i)=>[f.id,i]));
  const rank=p=>index.get(p.m.selector?p.m.selector.match(/^#([\w-]+)$/)?.[1]:(p.m.fieldId&&'sell-field-'+p.m.fieldId));
  const unknown=plans.filter(p=>rank(p)===undefined);
  if(unknown.length)issues.push(issue('FIELD_DOM_ORDER_UNAVAILABLE','fieldOrder',unknown.map(p=>p.key)));
  const ordered=isAttributePass?plans.filter(p=>rank(p)!==undefined):plans;
  if(isAttributePass||!unknown.length)ordered.sort((a,b)=>rank(a)-rank(b));
  for(const {key,m,wanted} of ordered){
    state=batch?await lightGuard(page,b,ctx,{field:m}):await guard(page,b,profile,ctx);
    const got=batch?state.targetField:state.fields[key];
    if(isAttributePass&&got?.values?.length){skipped.push(key);continue;}
    requireGate(got?.present&&got.controls===1&&!got.disabled,'FIELD_CONTROL_CHANGED',[key]);
    requireGate(got.values.every(v=>wanted.includes(v))||sameField(got.values,wanted,m),'MANUAL_FIELD_CONFLICT',[key,got.values,wanted]);
    if(sameField(got.values,wanted,m)){skipped.push(key);continue;}
    let wrote=false;
    if(m.kind==='input'){
      await writeAndReadTextInput(page,b,m,key,wanted[0],got.values[0]??null,ctx);wrote=true;
    }else{
      wrote=await timed(ctx,'field-select',key,()=>attributeValues(page,b,key,m,wanted,profile,ctx,issues));
    }
    if(batch){if(wrote)changed.push(key);continue;}
    state=await guard(page,b,profile,ctx);
    if(!issues.some(x=>x.key===key&&x.code==='EXACT_OPTION_MISSING'))requireGate(sameField(state.fields[key].values,wanted,m),'FIELD_READBACK_MISMATCH',[key,state.fields[key].values,wanted]);
    if(!same(state.fields[key].values,got.values))changed.push(key);
  }
  const fieldOrder=ordered.map(p=>p.key);
  if(isAttributePass){
    const final=await timed(ctx,'attributes-final-readback','one-pass',()=>guard(page,b,profile,ctx));
    const rows=final.attributes;
    const touchedIds=new Set(ordered.filter(p=>changed.includes(p.key)).map(p=>fieldSelector(p.m).slice(1)));
    requireGate(rows.length===initialAttributes.length&&rows.every((v,i)=>v.id===initialAttributes[i].id&&
      (touchedIds.has(v.id)&&!initialAttributes[i].values.length||same(v.values,initialAttributes[i].values))),'ATTRIBUTE_PASS_UNEXPECTED_CHANGE');
    for(const {key,m,wanted} of ordered){
      if(changed.includes(key)&&!issues.some(x=>x.key===key&&x.code==='EXACT_OPTION_MISSING'))
        requireGate(sameField(final.fields[key].values,wanted,m),'FIELD_READBACK_MISMATCH',[key,final.fields[key].values,wanted,'final']);
    }
    return {changed,skipped,issues,fieldOrder,rows,blankRequired:rows.filter(x=>x.required&&!x.values.length).map(x=>x.label),submitted:false};
  }
  if(batch)return {changed,skipped,issues,fieldOrder,verificationPending:true,verificationPolicy:'stage-boundary',pendingChecks:['fields'],submitted:false};
  return {changed,skipped,issues,fieldOrder,form:await inspectFields(page,b,profile,ctx),submitted:false};
}

function checkedSkuPlan(b){
  requireGate(Array.isArray(b.skus)&&b.skus.length,'SKU_SET_MISSING');
  const codes=new Set(),specs=new Set();
  for(const s of b.skus){
    requireGate(s.color&&s.size&&s.code&&s.confirmed===true&&s.sourceVersion,'SKU_UNCONFIRMED',[s.code]);
    requireGate(!codes.has(s.code)&&!specs.has(skuKey(s)),'SKU_DUPLICATE',[s.code]);codes.add(s.code);specs.add(skuKey(s));
  }
  const colors=[...new Set(b.skus.map(s=>s.color))],sizes=[...new Set(b.skus.map(s=>s.size))];
  // Observed editor creates a Cartesian grid; never invent quantities or delete
  // rows for a sparse assortment without an observed row-disable contract.
  requireGate(colors.length*sizes.length===b.skus.length,'SKU_SPARSE_GRID_PROFILE_REQUIRED');
  return {colors,sizes};
}

async function ensureSkuGridImpl(page,b,profile={},ctx={}){
  const wanted=checkedSkuPlan(b),ui=skuUi(profile),changes=[],batch=stageBoundary(ctx);
  let state=batch?await lightGuard(page,b,ctx,{sku:ui}):await guard(page,b,profile,ctx);
  for(const kind of ['colors','sizes']){
    requireGate(state[kind].filter(Boolean).every(v=>wanted[kind].includes(v)),'MANUAL_SALE_PROP_CONFLICT',[kind,state[kind],wanted[kind]]);
    requireGate(new Set(state[kind].filter(Boolean)).size===state[kind].filter(Boolean).length,'SALE_PROP_DUPLICATE',[kind]);
  }
  if(['colors','sizes'].every(kind=>state[kind].length===wanted[kind].length&&state[kind].every(Boolean))){
    // Already-complete axes cannot prove this is the right SKU grid. Verify
    // exact live specs once, without clicks, per-option lookups or poll waits.
    const grid=await readSkus(page,null,profile,ctx);verifyGridSpecs(grid.rows,b);
    return {changed:[],rows:grid.rows.length,headers:grid.headers,alreadyComplete:true,submitted:false};
  }
  await timed(ctx,'grid-hover-close','before-colors',()=>dismissKnownColorHover(page,{selector:profile.ui?.sku?.hoverCloseSelector}));
  for(const [kind,input,add] of [['colors',ui.colorInputs,ui.colorAdd],['sizes',ui.sizeInputs,ui.sizeAdd]]){
    if(kind==='sizes')await timed(ctx,'grid-hover-close','before-sizes',()=>dismissKnownColorHover(page,{selector:profile.ui?.sku?.hoverCloseSelector}));
    await timed(ctx,'grid-build',kind,async()=>{
    for(const value of wanted[kind]){
      state=batch?await lightGuard(page,b,ctx,{sku:ui}):await guard(page,b,profile,ctx);
      if(state[kind].includes(value))continue;
      requireGate(state[kind].filter(Boolean).every(v=>wanted[kind].includes(v)),'MANUAL_SALE_PROP_CONFLICT',[kind]);
      let index=state[kind].findIndex(x=>!x);
      if(index<0){
        const count=state[kind].length;
        await page.click(css(add),{label:kind==='colors'?'增加商品颜色选项':'增加商品尺码选项',timeout:5000});
        await page.waitForFunction(function salePropAdded({input,count}){return document.querySelectorAll(input).length===count+1;},{input,count},{timeout:5000});
        state=batch?await saleProps(page,ui):await captureFields(page,profile);index=state[kind].findIndex(x=>!x);
      }
      requireGate(index>=0,'SALE_PROP_EMPTY_CONTROL_MISSING',[kind]);
      const target=css(input)+' >> nth='+index;
      await page.fill(target,value);await page.press(target,'Tab');
      await page.waitForFunction(function salePropReadback({input,index,value}){return document.querySelectorAll(input)[index]?.value===value;},{input,index,value},{timeout:5000});
      if(!batch){state=await guard(page,b,profile,ctx);requireGate(state[kind][index]===value,'SALE_PROP_READBACK_MISMATCH',[kind,value]);}
      changes.push({kind,value});
    }
    });
  }
  await timed(ctx,'grid-wait','row-count',()=>page.waitForFunction(function skuGridCount({wrapper,rows,count}){return document.querySelector(wrapper)?.querySelectorAll(rows).length===count;},{wrapper:ui.wrapper,rows:ui.rows,count:b.skus.length},{timeout:6000}));
  if(batch)return {changed:changes,rows:b.skus.length,verificationPending:true,verificationPolicy:'stage-boundary',pendingChecks:['skuGridSpecs'],submitted:false};
  const grid=await readSkus(page,b,profile,ctx);verifyGridSpecs(grid.rows,b);
  return {changed:changes,rows:grid.rows.length,headers:grid.headers,submitted:false};
}

// Expand physical cells by their live spans, preserving actual cell IDs and
// rejecting merged editable cells. Header indexes never imply td:nth-child.
export function normalizeSkuGrid(raw,ui=OBSERVED_SKU_UI){
  requireGate(raw?.headers?.length&&Array.isArray(raw.rows),'SKU_GRID_MISSING');
  const columns={};
  const skuCellIdHints={qty:/-skuStock$/u,price:/-skuPrice$/u,code:/-skuOuterId$/u};
  for(const [key,names] of Object.entries(ui.columns)){
    let found=raw.headers.map((h,i)=>names.includes(text(h))?i:-1).filter(i=>i>=0);
    if(found.length>1&&skuCellIdHints[key]&&Array.isArray(raw.rows[0])){
      const narrowed=found.filter(i=>skuCellIdHints[key].test(String(raw.rows[0][i]?.id||'')));
      if(narrowed.length===1)found=narrowed;
    }
    requireGate(found.length===1,'SKU_HEADER_CHANGED',[key,raw.headers]);columns[key]=found[0];
  }
  if(raw.page){
    const p=raw.page.match(/(\d+)\s*\/\s*(\d+)/);
    if(ui.pageKind==='row-progress')requireGate(p&&Number(p[2])===raw.rows.length&&Number(p[1])>=1&&Number(p[1])<=Number(p[2]),'SKU_ROW_PROGRESS_INCOMPLETE',[raw.page,raw.rows.length]);
    else requireGate(p&&p[1]==='1'&&p[2]==='1','SKU_GRID_PAGINATION_REQUIRED',[raw.page]);
  }
  if(raw.pagination){const p=raw.pagination.match(/(\d+)\s*\/\s*(\d+)/);requireGate(p&&p[1]==='1'&&p[2]==='1','SKU_GRID_PAGINATION_REQUIRED',[raw.pagination]);}
  const active=[],rows=[],seenControls=new Set(),cellPositions=new Map();
  for(let rowIndex=0;rowIndex<raw.rows.length;rowIndex++){
    const expanded=[];
    for(let col=0;col<active.length;col++)if(active[col]?.remaining>0){expanded[col]=active[col].cell;active[col].remaining--;}
    let col=0;
    for(const [physicalIndex,cell] of raw.rows[rowIndex].entries()){
      if(cell.hidden)continue;
      cellPositions.set(cell,{owner:rowIndex,index:physicalIndex,span:Number(cell.rowspan||1)});
      while(expanded[col])col++;
      const rs=Number(cell.rowspan||1),cs=Number(cell.colspan||1);
      requireGate(Number.isSafeInteger(rs)&&rs>0&&Number.isSafeInteger(cs)&&cs>0,'SKU_CELL_SPAN_INVALID');
      for(let k=0;k<cs;k++){
        requireGate(!expanded[col+k],'SKU_CELL_SPAN_OVERLAP');expanded[col+k]=cell;
        if(rs>1)active[col+k]={cell,remaining:rs-1};
      }
      col+=cs;
    }
    requireGate(expanded.length===raw.headers.length&&Array.from({length:raw.headers.length},(_,i)=>expanded[i]).every(Boolean),'SKU_ROW_WIDTH_CHANGED',[rowIndex,expanded.length,raw.headers.length]);
    const row={rowIndex,selectors:{},skuRow:{wrapper:ui.wrapper,rowSelector:ui.rows,target:rowIndex,evidence:[]}};
    for(const [key,index] of Object.entries(columns)){
      const cell=expanded[index];
      if(['color','size'].includes(key)){
        row[key]=text(cell.text);requireGate(row[key],'SKU_SPEC_EMPTY',[rowIndex,key]);
        row.skuRow.evidence.push({...cellPositions.get(cell),label:row[key]});continue;
      }
      requireGate(cell.inputCount===1&&cell.id&&Number(cell.rowspan||1)===1&&Number(cell.colspan||1)===1&&!seenControls.has(cell.id),'SKU_EDIT_CONTROL_AMBIGUOUS',[rowIndex,key,cell]);
      seenControls.add(cell.id);row[key]=text(cell.value);row.selectors[key]=ui.wrapper+' td[id='+JSON.stringify(cell.id)+'] input';
    }
    rows.push(row);
  }
  requireGate(active.every(x=>!x||x.remaining===0),'SKU_ROWSPAN_TRUNCATED');
  requireGate(new Set(rows.map(skuKey)).size===rows.length,'SKU_SPEC_DUPLICATE');
  return {headers:raw.headers,rows};
}

export async function readSkus(page,b,profile={},ctx={}){
  if(b){if(stageBoundary(ctx))await lightGuard(page,b,ctx);else await guard(page,b,profile,ctx);}
  const ui=skuUi(profile);
  const raw=await page.evaluate(function captureSkuDom(ui){
    const w=document.querySelector(ui.wrapper);if(!w)return {headers:[],rows:[]};
    return {headers:[...w.querySelectorAll(ui.headers)].map(e=>(e.getAttribute('title')||e.innerText).trim()),page:w.querySelector(ui.page)?.innerText.trim()||null,
      pagination:ui.paginationSelector?w.querySelector(ui.paginationSelector)?.innerText.trim()||null:null,
      rows:[...w.querySelectorAll(ui.rows)].map(row=>[...row.cells].map(cell=>({id:cell.id,rowspan:cell.rowSpan,colspan:cell.colSpan,hidden:cell.classList.contains('hide')||getComputedStyle(cell).display==='none',
        text:cell.innerText.trim(),inputCount:cell.querySelectorAll('input').length,value:cell.querySelector('input')?.value??null})))};
  },ui);
  return normalizeSkuGrid(raw,ui);
}
function verifyGridSpecs(rows,b){
  const expected=new Set(b.skus.map(skuKey));requireGate(rows.length===expected.size&&rows.every(r=>expected.has(skuKey(r))),'SKU_GRID_SPEC_MISMATCH',[rows.map(r=>[r.color,r.size]),b.skus.map(s=>[s.color,s.size])]);
}

export async function fillConfirmedSkuMetadata(page,b,profile={},ctx={}){
  // Rehearsal path only. The full fillSkus path still requires fresh inventory.
  requireGate(ctx.stage==='rehearsal-metadata','SKU_METADATA_TRIAL_ONLY');
  checkedSkuPlan(b);
  const bySpec=new Map(b.skus.map(s=>[skuKey(s),s]));
  const initial=await readSkus(page,b,profile,ctx);verifyGridSpecs(initial.rows,b);
  for(const row of initial.rows){
    const src=bySpec.get(skuKey(row));
    requireGate(Number.isFinite(src.price)&&src.price>0&&src.priceUnit===b.priceUnit,'SKU_PRICE_UNIT_UNKNOWN',[src.code]);
    requireGate(!row.code||row.code===src.code,'MANUAL_SKU_CODE_CONFLICT',[src.code,row.code]);
    requireGate(!row.price||Number(row.price)===src.price,'MANUAL_SKU_PRICE_CONFLICT',[src.code,row.price]);
  }
  const changed=[];
  for(const row of initial.rows){
    const src=bySpec.get(skuKey(row));
    // Read only the row's edit controls before typing. Never fill quantity.
    if(row.code===src.code&&row.price!==''&&Number(row.price)===src.price)continue;
    ctx.onStep?.({operation:'sku-metadata-row',slot:src.code});
    const observed=await lightGuard(page,b,ctx,{controls:{code:row.selectors.code,price:row.selectors.price},skuRow:row.skuRow});
    requireGate(observed.rowKeyVerified===true,'SKU_GRID_ROW_CHANGED',[src.code]);
    const before=observed.controls;
    requireGate(before.code?.length===1&&before.price?.length===1,'SKU_EDIT_CONTROL_AMBIGUOUS',[src.code]);
    requireGate(!before.code[0]||before.code[0]===src.code,'MANUAL_SKU_CODE_CONFLICT',[src.code,before.code[0]]);
    requireGate(!before.price[0]||Number(before.price[0])===src.price,'MANUAL_SKU_PRICE_CONFLICT',[src.code,before.price[0]]);
    for(const [key,value] of [['code',src.code],['price',String(src.price)]]){
      if(key==='price'?Number(before[key][0])===src.price:before[key][0]===value)continue;
      const loc=css(row.selectors[key]);await page.fill(loc,value);await page.press(loc,'Tab');
      changed.push({slot:src.code,field:key});
    }
  }
  const final=await readSkus(page,b,profile,ctx);verifyGridSpecs(final.rows,b);
  const original=new Map(initial.rows.map(row=>[skuKey(row),row.qty]));
  const good=final.rows.every(row=>{const s=bySpec.get(skuKey(row));return row.code===s.code&&row.price!==''&&Number(row.price)===s.price&&row.qty===original.get(skuKey(row));});
  requireGate(good,'SKU_METADATA_READBACK_MISMATCH');
  return {rowCount:final.rows.length,changed,quantityUntouched:true,submitted:false};
}

// Transport selectors are grounded in the saved SKU toolbar DOM. Price-only
// button behavior is unverified until a reviewed profile explicitly opts in.
function skuBatchToolbarState(wrapper){
  const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility==='visible';
  const root=document.querySelector(wrapper);
  const bars=[...(root?.querySelectorAll('.sku-multi')||[])].filter(visible);
  if(bars.length!==1)return {observed:false};
  const bar=bars[0],pick=selector=>[...bar.querySelectorAll(selector)].filter(visible);
  const [price,stock,scope,buttons]=['.batch-select input#skuPrice','.batch-select input#skuStock',
    '.batch-select .all-sale-props input[role="combobox"]','.button-set .front > button:not([aria-haspopup])'].map(pick);
  if([price,stock,scope,buttons].some(x=>x.length!==1))return {observed:false};
  const selected=scope[0].value.trim()||(scope[0].getAttribute('aria-valuetext')||'').trim()||
    (scope[0].closest('.next-select-values')?.innerText||'').trim();
  const buttonText=buttons[0].innerText.trim();
  return {observed:scope[0].readOnly&&scope[0].getAttribute('aria-expanded')==='false'&&selected==='全部'&&buttonText==='批量填写'&&
    !price[0].disabled&&!price[0].readOnly&&!stock[0].disabled,price:price[0].value.trim(),qty:stock[0].value.trim(),
    applyEnabled:!buttons[0].disabled&&buttons[0].getAttribute('aria-disabled')!=='true'};
}
function skuBatchPriceSettled({selectors,price}){
  return selectors.every(selector=>{
    const all=[...document.querySelectorAll(selector)];
    return all.length===1&&all[0].value.trim()!==''&&Number(all[0].value)===price;
  });
}
async function trySkuCommonPriceBatch(page,b,stock,profile,ctx,now,initial,bySpec){
  const ui=skuUi(profile),opt=ui.commonPriceBatch;
  if(opt?.observedPriceOnlyApply!==true||typeof opt.evidence!=='string'||!opt.evidence.trim())return null;
  const prices=new Set(b.skus.map(s=>s.price)),missing=initial.rows.filter(r=>!r.price);
  if(prices.size!==1||missing.length<3)return null;
  const price=[...prices][0],toolbar=()=>page.evaluate(skuBatchToolbarState,ui.wrapper);
  const ready=await toolbar();
  if(!ready.observed||ready.price||ready.qty)return null; // No verified toolbar and no writes: row fallback is safe.
  return timed(ctx,'sku-price-native-batch','all-exact-skus',async()=>{
    const before=await readSkus(page,b,profile,ctx);verifyGridSpecs(before.rows,b);
    const start=new Map(initial.rows.map(r=>[skuKey(r),r]));
    requireGate(before.rows.every(r=>{
      const prior=start.get(skuKey(r));
      return prior&&['price','code','qty'].every(k=>prior[k]===r[k]);
    }),'SKU_PRICE_BATCH_GRID_CHANGED');
    inventoryForStage(b,stock,ctx,now);
    const beforeInput=await toolbar();
    requireGate(beforeInput.observed&&!beforeInput.price&&!beforeInput.qty,'SKU_PRICE_BATCH_TOOLBAR_CHANGED');
    await page.fill(css(ui.wrapper+' .sku-multi .batch-select input#skuPrice'),String(price));
    await lightGuard(page,b,ctx);
    inventoryForStage(b,stock,ctx,now);
    const willApply=await toolbar();
    requireGate(willApply.observed&&willApply.applyEnabled&&willApply.price!==''&&Number(willApply.price)===price&&!willApply.qty,
      'SKU_PRICE_BATCH_TOOLBAR_CHANGED');
    try{
      await page.click(css(ui.wrapper+' .sku-multi .button-set .front > button:not([aria-haspopup])'),{label:'批量填写已确认统一售价',timeout:1500});
      await page.waitForFunction(skuBatchPriceSettled,{selectors:before.rows.map(r=>r.selectors.price),price},{timeout:2500});
      const grid=await readSkus(page,b,profile,ctx);verifyGridSpecs(grid.rows,b);
      requireGate(grid.rows.every(r=>{
        const prior=start.get(skuKey(r));
        return prior&&r.price!==''&&Number(r.price)===price&&r.code===prior.code&&r.qty===prior.qty;
      }),'SKU_PRICE_BATCH_READBACK_MISMATCH');
      return {grid,changed:missing.map(r=>({code:bySpec.get(skuKey(r)).code,key:'price'}))};
    }catch(e){
      // Once apply was issued, an automatic row fallback can race an unknown
      // late write. Hold for readback rather than click or write again.
      const error=e instanceof GateError?e:new GateError('SKU_PRICE_BATCH_WRITE_UNCERTAIN',[e.code||e.message]);
      error.mayHaveLateEffects=true;
      throw error;
    }
  });
}

async function fillSkusImpl(page,b,stock,profile={},ctx={}){
  const now=ctx.now||Date.now,batch=stageBoundary(ctx),quantityOnly=ctx.quantityOnly===true;
  requireGate(ctx.preserveMetadata!==true||quantityOnly,'METADATA_PRESERVATION_REQUIRES_QUANTITY_ONLY');
  inventoryForStage(b,stock,ctx,now);checkedSkuPlan(b);
  // Grid building precedes late inventory refresh in the engine; if missing,
  // stop rather than spending the freshness budget on form construction.
  let initial=await timed(ctx,'sku-precheck','grid-and-metadata',()=>readSkus(page,b,profile,ctx));verifyGridSpecs(initial.rows,b);
  const bySpec=new Map(b.skus.map(s=>[skuKey(s),s])),qty=new Map(stock.rows.map(r=>[r.code,r.available]));
  for(const r of initial.rows){
    const s=bySpec.get(skuKey(r));requireGate(Number.isFinite(s.price)&&s.price>0&&s.priceUnit===b.priceUnit,'SKU_PRICE_UNIT_UNKNOWN',[s.code]);
    requireGate((!quantityOnly&&!r.code)||r.code===s.code,'MANUAL_SKU_CODE_CONFLICT',[r,s.code]);
    requireGate((!quantityOnly&&!r.price)||(r.price!==''&&Number(r.price)===s.price),'MANUAL_SKU_PRICE_CONFLICT',[s.code,r.price,s.price]);
  }
  const changed=[];
  let priceBatch;
  if(!quantityOnly){
    priceBatch=await trySkuCommonPriceBatch(page,b,stock,profile,ctx,now,initial,bySpec);
    if(priceBatch){
      initial=priceBatch.grid;
      changed.push(...priceBatch.changed);
    }
  }
  for(const r of initial.rows){
    const s=bySpec.get(skuKey(r)),wanted={code:s.code,price:String(s.price),qty:String(qty.get(s.code))};
    const keys=quantityOnly?['qty']:['code','price','qty'];
    if(keys.every(k=>k==='price'?r.price!==''&&Number(r.price)===s.price:r[k]===wanted[k]))continue;
    await timed(ctx,'sku-row',r.code||String(r.rowIndex),async()=>{
    inventoryForStage(b,stock,ctx,now);
    let before;
    if(batch){
      const observed=await lightGuard(page,b,ctx,{controls:r.selectors,skuRow:r.skuRow});
      requireGate(observed.rowKeyVerified===true,'SKU_GRID_ROW_CHANGED',[s.code]);
      before=observed.controls;
    }
    else{await guard(page,b,profile,ctx);before=await page.evaluate(function skuControlsRead(selectors){return Object.fromEntries(Object.entries(selectors).map(([k,v])=>[k,[...document.querySelectorAll(v)].map(e=>e.value)]));},r.selectors);}
    requireGate(Object.values(before).every(x=>x.length===1),'SKU_EDIT_CONTROL_AMBIGUOUS',[s.code]);
    requireGate((!quantityOnly&&!before.code[0])||before.code[0]===s.code,'MANUAL_SKU_CODE_CONFLICT',[s.code,before.code]);
    requireGate((!quantityOnly&&!before.price[0])||(before.price[0]!==''&&Number(before.price[0])===s.price),'MANUAL_SKU_PRICE_CONFLICT',[s.code,before.price]);
    for(const key of keys){
      if((key==='price'?Number(before[key][0])===s.price:before[key][0]===wanted[key]))continue;
      await page.fill(css(r.selectors[key]),wanted[key]);await page.press(css(r.selectors[key]),'Tab');changed.push({code:s.code,key});
    }
    if(batch)return;
    const check=await page.evaluate(function skuControlsRead(selectors){return Object.fromEntries(Object.entries(selectors).map(([k,v])=>[k,[...document.querySelectorAll(v)].map(e=>e.value)]));},r.selectors);
    requireGate(Object.values(check).every(x=>x.length===1)&&check.code[0]===wanted.code&&Number(check.price[0])===s.price&&check.qty[0]===wanted.qty,'SKU_READBACK_MISMATCH',[s.code,check,wanted]);
    });
  }
  inventoryForStage(b,stock,ctx,now);
  if(batch)return {changed,rowCount:initial.rows.length,quantityOnly,inventoryCheckedAtMs:stock.checkedAtMs,
    ...(priceBatch?{commonPriceBatch:{applied:true,verifiedRows:initial.rows.length}}:{}),
    verificationPending:true,verificationPolicy:'stage-boundary',pendingChecks:['skus'],submitted:false};
  const final=await timed(ctx,'sku-readback','complete-grid',()=>readSkus(page,b,profile,ctx));verifyGridSpecs(final.rows,b);
  for(const r of final.rows){const s=bySpec.get(skuKey(r));requireGate(r.code===s.code&&r.price!==''&&r.qty!==''&&Number(r.price)===s.price&&Number(r.qty)===qty.get(s.code),'SKU_FINAL_READBACK_MISMATCH',[r]);}
  return {changed,rows:final.rows.map(r=>({...r,qty:Number(r.qty),price:Number(r.price)})),inventoryCheckedAtMs:stock.checkedAtMs,
    ...(priceBatch?{commonPriceBatch:{applied:true,verifiedRows:initial.rows.length}}:{}),submitted:false};
}

export async function fillFields(page,b,keys=Object.keys(b.fields||{}),profile={},ctx={}){return batchTiming(ctx,'fields',c=>fillFieldsImpl(page,b,keys,profile,c));}
// Same adapter/guards as listing, with a deliberately narrower test path.
export async function fillProductAttributesOnce(page,b,keys=Object.keys(b.fields||{}),profile={},ctx={}){
  requireGate(ctx.allowCommit===false&&Array.isArray(keys)&&keys.every(key=>!['sizeChart','sizeMapping'].includes(key)),'ATTRIBUTE_PASS_SCOPE_REQUIRED');
  return fillFields(page,b,keys,profile,{...ctx,productAttributePass:true,verificationPolicy:'stage-boundary'});
}
export async function ensureSkuGrid(page,b,profile={},ctx={}){return batchTiming(ctx,'sku-grid',c=>ensureSkuGridImpl(page,b,profile,c));}
export async function fillSkus(page,b,stock,profile={},ctx={}){return batchTiming(ctx,'sku-values',c=>fillSkusImpl(page,b,stock,profile,c));}

// Engine-compatible wrapper. Store/pack/media identity is intentionally not
// fabricated here; the outer adapter combines these with their own evidence.
export function createFormAdapter(page,{profile,context={}}={}){
  const ctx=c=>({...context,...c});
  return {
    inspectFields:(b,c)=>inspectFields(page,b,profile,ctx(c)),
    inspect:(b,c)=>inspectFields(page,b,profile,ctx(c)),
    fillFields:(b,keys,p,c)=>fillFields(page,b,keys,p||profile,ctx(c)),
    ensureSkuGrid:(b,c)=>ensureSkuGrid(page,b,profile,ctx(c)),
    fillSkus:(b,stock,c)=>fillSkus(page,b,stock,profile,ctx(c)),
    readSkus:(b,c)=>readSkus(page,b,profile,ctx(c))
  };
}
