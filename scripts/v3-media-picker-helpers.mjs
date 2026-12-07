import {materialCardNames} from './v3-main11-media.mjs';
import {FORM_IMAGE_TARGETS,canonicalMediaUrl,materialCheckboxRef} from './v3-ego-media.mjs';

const error=(code,cause)=>Object.assign(new Error(code,cause?{cause}:undefined),{code});
const readBackoff=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const pickerTransient=e=>e?.executionStopped!==false&&!e?.mayHaveLateEffects&&
  /timeout|timed out|stale|ref.{0,25}(?:invalid|not found)|EGO_PAGE_UNRESPONSIVE/iu.test(String(e?.code||'')+' '+String(e?.message||''));

export const ERP_SUBSCRIPTION_NOTICE='订购到期或即将到期店铺/异常提醒';
const erpMenu='loc=role:link[name=" 商品"]';

export function inspectErpSubscriptionNotice({title,mode='state'}){
  const text=e=>e?.innerText?.trim().replace(/\s+/gu,'')??'';
  const vis=e=>{if(!e)return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&b.bottom>0&&b.top<innerHeight&&getComputedStyle(e).visibility!=='hidden';};
  const hit=e=>{
    const b=e.getBoundingClientRect(),x=b.left+b.width/2,y=b.top+b.height/2;
    const h=document.elementFromPoint(x,y);return {inViewport:x>=0&&x<innerWidth&&y>=0&&y<innerHeight,owns:!!h&&e.contains(h),element:h};
  };
  const dialog=[...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')].filter(vis);
  if(dialog.some(x=>/扫码验证|短信验证码|请完成身份验证|滑块验证|扫码登录/u.test(x.innerText)))return mode==='state'?{state:'verification'}:false;
  const menu=[...document.querySelectorAll('a')].filter(e=>vis(e)&&/^[\uE000-\uF8FF]?商品$/u.test(text(e)));
  if(menu.length===1&&hit(menu[0]).owns)return mode==='state'?{state:'unblocked'}:mode==='unblocked';
  if(mode!=='state')return false;
  if(dialog.length===0)return {state:'no-modal'};
  if(dialog.length!==1||menu.length!==1)return {state:'unknown'};
  const d=dialog[0],m=hit(menu[0]),head=[...d.querySelectorAll('h1,h2,h3,[role=heading],.ant-modal-title,.next-dialog-header')].filter(e=>vis(e)&&text(e)===title);
  const blockedBy=d.contains(m.element)||(!!m.element&&!!d.parentElement?.contains(m.element)&&
    m.element.matches('.ant-modal-wrap,.ant-modal-mask,.next-overlay-backdrop'));
  if(head.length<1||!m.inViewport||!blockedBy)return {state:'unknown'};
  const close=[...d.querySelectorAll('button.ant-modal-close,button.next-dialog-close,button[aria-label="关闭"],button[aria-label="Close"]')]
    .filter(e=>vis(e)&&hit(e).owns&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&!/订购|授权|不再提醒|立即使用/u.test(text(e)));
  if(close.length!==1)return {state:'notice-no-close'};
  const selector=close[0].matches('button.ant-modal-close')?'button.ant-modal-close':close[0].matches('button.next-dialog-close')?'button.next-dialog-close':
    close[0].getAttribute('aria-label')==='关闭'?'button[aria-label="关闭"]':'button[aria-label="Close"]';
  if(document.querySelectorAll(selector).length!==1)return {state:'notice-no-close'};
  return {state:'known-blocking',selector};
}

export async function recoverErpHomeNotice({p,task,report=()=>{},clock=Date.now}){
  const page=await p.url(),u=new URL(page);
  if(u.origin!=='https://ww.erp321.com'||!/^\/epaas(?:\/|$)/u.test(u.pathname))throw error('ERP_NOTICE_SCOPE_CHANGED');
  const epoch=await p.evaluate(()=>performance.timeOrigin);
  const options={title:ERP_SUBSCRIPTION_NOTICE};
  const o=await p.evaluate(inspectErpSubscriptionNotice,options);
  if(o.state==='verification'){await task.handOff();throw error('VERIFICATION_REQUIRED');}
  if(o.state==='unblocked'||o.state==='no-modal')return 'not-blocking';
  const at=clock();
  report({phase:'stalled',reason:o.state,at});
  if(o.state!=='known-blocking')throw error('ERP_NOTICE_NORMAL_CLOSE_UNVERIFIED');
  if(await p.url()!==page||await p.evaluate(()=>performance.timeOrigin)!==epoch)throw error('ERP_NOTICE_SCOPE_CHANGED');
  const again=await p.evaluate(inspectErpSubscriptionNotice,options);
  if(again.state!=='known-blocking'||again.selector!==o.selector)throw error('ERP_NOTICE_SCOPE_CHANGED');
  const firstRecoveryMs=clock()-at;
  report({phase:'first-recovery',at:clock(),firstRecoveryMs});
  await p.click('loc=css:'+o.selector,{label:'关闭挡住菜单的到期提醒',timeout:1900});
  await p.waitForFunction(inspectErpSubscriptionNotice,{...options,mode:'unblocked'},{timeout:2500});
  await p.waitForSelector(erpMenu,{state:'visible',timeout:2000});
  report({phase:'recovered',at:clock(),firstRecoveryMs,recoveredMs:clock()-at});
  return 'closed-ordinary-notice';
}

export function visibleVerification(text){
  return /拖动[^\r\n]{0,22}滑块|滑块验证|请完成安全验证|请完成身份验证|扫码验证|短信验证码|拖动到最右边/u.test(String(text??''));
}

export function batchGalleryPresent(snapshot,folder,assets){
  const names=assets?.map(x=>x.name);
  if(typeof folder!=='string'||!folder||!names?.length||names.some(x=>typeof x!=='string'||!x)||new Set(names).size!==names.length)return false;
  if(!String(snapshot).includes(folder)||!String(snapshot).includes('搜索图片名称'))return false;
  const cards=materialCardNames(snapshot);
  return names.every(x=>cards.filter(n=>n===x).length===1);
}

export function exactGroupOnly(snapshot,folder,assets){
  const text=String(snapshot);
  if(visibleVerification(text)||!batchGalleryPresent(text,folder,assets))return false;
  return materialCardNames(text).length===assets.length;
}

export async function waitForPicker({read,guard=async()=>{},reason,report=()=>{},budgetMs=6100,exhaustBudget=false,
  clock=Date.now,pause=readBackoff}){
  const at=clock();let attempts=0;
  const delays=[0,140,300,580,850,1100,1350,1500];
  if(exhaustBudget)for(let remaining=budgetMs-delays.reduce((sum,delay)=>sum+delay,0);remaining>0;remaining-=1500)delays.push(Math.min(remaining,1500));
  for(const delay of delays){
    if(attempts&&clock()-at>=budgetMs)break;
    if(delay)await pause(Math.max(0,Math.min(delay,budgetMs-(clock()-at))));
    await guard();
    ++attempts;
    try{
      const result=await read();
      if(result){report({phase:'picker-ready',reason,ms:clock()-at,attempts});return result;}
    }catch(e){if(!pickerTransient(e))throw e;}
  }
  report({phase:'picker-readiness-held',reason,ms:clock()-at,attempts});
  throw error(reason);
}

export function inspectPhotoFrames(){
  const frames=[...document.querySelectorAll('iframe')].filter(e=>{
    const r=e.getBoundingClientRect();const css=getComputedStyle(e);
    return r.width>0&&r.height>0&&css.visibility==='visible'&&css.display!=='none';
  });
  const legacy=[],modern=[];
  for(const e of frames)try{
    const u=new URL(e.src);
    if(u.origin==='https://sucai.wangpu.taobao.com'&&u.pathname==='/select.htm'&&e.closest('.tmall-o-images-media-popup'))legacy.push(e);
    if(u.origin==='https://market.m.taobao.com'&&u.pathname==='/app/crs-qn/sucai-selector-ng/index')modern.push(e);
  }catch{}
  const warning=[...document.querySelectorAll('[role=dialog],[role=alertdialog],[aria-modal="true"],.nc_scale,.geetest_slider,.yidun_slider')].some(e=>{
    const r=e.getBoundingClientRect(),cs=getComputedStyle(e);
    return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight&&cs.visibility==='visible'&&cs.display!=='none'&&
      (e.matches('.nc_scale,.geetest_slider,.yidun_slider')||/拖动[^\r\n]{0,22}滑块|滑块验证|扫码验证|短信验证码|请完成安全验证|请完成身份验证/u.test(e.innerText));
  })||frames.some(e=>/captcha|geetest|nocaptcha|baxia|yidun/iu.test([e.id,e.title,e.src].join(' ')));
  return {legacy:legacy.length,modern:modern.length,challenge:warning,
    legacyFocused:legacy.length===1&&document.activeElement===legacy[0],
    modernFocused:modern.length===1&&document.activeElement===modern[0]};
}

function legacyCertificateSearch(snapshot,certName){
  const snap=String(snapshot);
  if(!snap.includes('图片选择器')||!snap.includes('隐藏不可用'))return null;
  const base=certName.replace(/\.[^.]+$/,'');
  const lines=snap.split('\n');
  const boxes=lines.flatMap((line,i)=>{
    const m=line.trim().match(/^textbox \[ref=(\d+)\]$/u);
    if(!m)return [];
    const next=lines[i+1]||'';
    const child=next.match(/^\s*/u)[0].length>line.match(/^\s*/u)[0].length;
    if(child&&next.trim().startsWith('text ')&&!next.includes(base))return [];
    return ['@'+m[1]];
  });
  return boxes.length===1?boxes[0]:null;
}

export function certificateGalleryState(snapshot,{legacy=false,query='',certName=''}={}){
  const text=String(snapshot??''),lines=text.split(/\r?\n/u);
  const words=lines.flatMap(line=>{
    const m=line.trim().match(/^text ("(?:[^"\\]|\\.)*")$/u);
    if(!m)return [];
    try{return [JSON.parse(m[1])];}catch{return [];}
  });
  const files=words.filter(x=>/\.(?:png|jpe?g|bmp|gif|webp|heic)$/iu.test(x));
  const search=legacy?legacyCertificateSearch(text,certName):'loc=css:input[placeholder="搜索图片名称"]';
  let value='';
  if(legacy&&search){
    const i=lines.findIndex(l=>l.trim().startsWith('textbox [ref='+search.slice(1)+']'));
    const level=lines[i]?.match(/^\s*/u)[0].length??0;
    const child=lines[i+1]||'';
    const v=child.trim().match(/^text ("(?:[^"\\]|\\.)*")$/u);
    if(i>=0&&v&&child.match(/^\s*/u)[0].length>level)try{value=JSON.parse(v[1]);}catch{}
  }else if(!legacy&&query){
    value=words.includes(query)?query:'';
  }
  const chrome=legacy?!!search:text.includes('选择图片')&&text.includes('搜索图片名称');
  const busy=words.some(w=>/^(?:加载中|正在加载|正在搜索|搜索中)[\s…。.]*$/u.test(w));
  const empty=words.some(w=>/^(?:暂无(?:图片|素材|搜索结果|相关图片)|没有找到(?:相关)?(?:图片|素材)|没有搜索结果|未找到(?:相关)?(?:图片|素材))[。！!]*$/u.test(w));
  return {chrome,search,value,files,busy,empty,signature:JSON.stringify([...files].sort())};
}

const certificateDeniedBeforeSend=e=>e?.dispatched===false&&e?.executionStopped===true&&e?.mayHaveLateEffects===false;
const certificateReadFailed=e=>/PAGE_UNRESPONSIVE|TIMEOUT|TIMED.OUT|DISCONNECT|DETACH|CONNECTION|TARGET.CLOSED|TRANSPORT|SOCKET/iu.test(String(e?.code||'')+' '+String(e?.message||''));
const certificateStop=e=>/CONTROL|VERIFICATION|SCOPE_CHANGED|DOCUMENT_CHANGED|STORE_REQUIRED|FORM_REQUIRED|CERTIFICATE_DIRECT_SEARCH_RESULT_UNVERIFIED/u.test(String(e?.code||'')+' '+String(e?.message||''));

async function recoverCertificateClick({dispatch,observe,readExpected,canRepeat,reconnect,report=()=>{},pause=readBackoff}){
  for(let attempt=1;attempt<=2;attempt++){
    let dispatchError;
    try{await dispatch();}catch(e){if(certificateStop(e))throw e;dispatchError=e;}
    if(!dispatchError){
      try{await observe();if(await readExpected())return 'verified';}
      catch(e){if(certificateStop(e))throw e;}
    }
    report({phase:'certificate-reconnect',step:'select',attempt});
    await reconnect();
    for(const delay of [0,95,230]){
      if(delay)await pause(delay);
      try{if(await readExpected())return 'verified-by-readback';}
      catch(e){if(certificateStop(e)||!certificateReadFailed(e))throw e;}
    }
    if(attempt!==1||!certificateDeniedBeforeSend(dispatchError)||!await canRepeat())
      throw error('MATERIAL_RESULT_UNCERTAIN_NO_REPEAT',dispatchError);
    report({phase:'certificate-retry-confirmed-no-send',step:'select',attempt:2});
  }
  throw error('MATERIAL_RESULT_UNCERTAIN_NO_REPEAT');
}

function legacyCertificateViewportTree(viewport){
  const rows=String(viewport??'').split(/\r?\n/u);
  const i=rows.findIndex(line=>line.trimStart().startsWith('iframe ')&&line.includes('https://sucai.wangpu.taobao.com/select.htm'));
  if(i<0)return null;
  const depth=rows[i].match(/^\s*/u)[0].length;
  let j=i+1;
  while(j<rows.length&&(!rows[j].trim()||rows[j].match(/^\s*/u)[0].length>depth))j++;
  return rows.slice(i,j).join('\n');
}

async function dispatchAndReadBack({dispatch,readExpected,observe,report=()=>{},clock=Date.now}){
  const at=clock();
  await dispatch();
  if(await readExpected())return 'verified';
  await observe();
  if(!await readExpected())throw error('MATERIAL_RESULT_UNCERTAIN_NO_REPEAT');
  report({phase:'certificate-selection-readback-complete',ms:clock()-at});
  return 'verified';
}

export async function bindTrialCertificate({p,task,guard,certificate,report=()=>{},clock=Date.now,pause=readBackoff}){
  if(!certificate?.name||!certificate?.key)throw error('CERTIFICATE_CONFIG_REQUIRED');
  await guard();
  const target=FORM_IMAGE_TARGETS.tag,prior=certificate;
  const query=prior.name.replace(/\.[^.]+$/,'');
  const read=async()=>p.evaluate(q=>{const root=document.querySelector(q);
    return root&&[...root.querySelectorAll('img')].map(i=>i.currentSrc||i.src).filter(Boolean);},target.root);
  const correct=async()=>{const x=await read();return x?.length===1&&canonicalMediaUrl(x[0])===prior.key;};
  const earlier=await read();
  if(earlier?.length===1&&canonicalMediaUrl(earlier[0])===prior.key)return 'already-bound';
  if(!earlier||earlier.length)throw error('TRIAL_CERTIFICATE_FIELD_NOT_EMPTY');

  const pickStarted=clock();
  const stopForVerification=async()=>{await task.handOff();throw error('VERIFICATION_REQUIRED');};
  const frames=async()=>{
    const v=await p.evaluate(inspectPhotoFrames);
    if(v?.challenge)await stopForVerification();
    if(!v||!Number.isInteger(v.legacy)||!Number.isInteger(v.modern)||v.legacy+v.modern>1)
      throw error('CERTIFICATE_PICKER_SCOPE_CHANGED');
    return v;
  };
  const readPicker=async options=>{
    const text=String(await p.snapshot(options));
    if(visibleVerification(text))await stopForVerification();
    return text;
  };
  const legacyFrameRef=text=>{
    const rows=text.split('\n').filter(l=>l.trimStart().startsWith('iframe ')&&l.includes('https://sucai.wangpu.taobao.com/select.htm'));
    if(rows.length>1)throw error('LEGACY_CERTIFICATE_FRAME_CHANGED');
    return rows[0]?.match(/\[ref=(\d+)[,\]]/u)?.[1]??null;
  };

  let usedFullPageFallback=false,knownLegacyRef=null,kind=null;
  const readLegacyGallery=async()=>{
    const s=await readPicker({scope:'subtree',root:'@'+knownLegacyRef});
    return certificateGalleryState(s,{legacy:true,query,certName:prior.name});
  };
  const readCurrentPicker=async()=>{
    const f=await frames(),actual=f.legacy===1?'legacy':f.modern===1?'modern':null;
    if(kind&&actual!==kind)throw error('CERTIFICATE_PICKER_SCOPE_CHANGED');
    if(!actual)return null;
    kind=actual;
    if(kind==='modern')return certificateGalleryState(await readPicker({scope:'only_within_viewport'}),{query,certName:prior.name});
    if(knownLegacyRef){
      try{return await readLegacyGallery();}
      catch(e){if(!pickerTransient(e))throw e;knownLegacyRef=null;}
    }
    const viewport=await readPicker({scope:'only_within_viewport'});
    knownLegacyRef=legacyFrameRef(viewport);
    const inline=legacyCertificateViewportTree(viewport);
    if(inline){
      const state=certificateGalleryState(inline,{legacy:true,query,certName:prior.name});
      if(state.chrome&&(state.files.length||state.empty||state.busy))return state;
    }
    if(!knownLegacyRef&&!usedFullPageFallback){
      usedFullPageFallback=true;
      knownLegacyRef=legacyFrameRef(await readPicker({scope:'full_page'}));
    }
    return knownLegacyRef?readLegacyGallery():null;
  };

  const initial=await frames();
  if(initial.legacy+initial.modern===0){
    report({phase:'certificate-picker-opening',at:clock()});
    await p.click('loc=css:'+target.root+' '+target.open,{label:'打开产品参数图素材选择',timeout:3200});
  }

  const picker=await waitForPicker({reason:'CERTIFICATE_PICKER_NOT_READY',report,guard,clock,pause,read:async()=>{
    const s=await readCurrentPicker();
    if(!s?.chrome||s.busy||s.files.length===0)return null;
    if(s.value)throw error('CERTIFICATE_SEARCH_INPUT_NOT_EMPTY');
    return s;
  }});
  report({phase:'certificate-picker-open-to-ready',ms:clock()-pickStarted,kind,initialFiles:picker.files.length,via:'picker-snapshot'});

  const leaf='//img[contains(@src,'+JSON.stringify(prior.key)+')]';
  const imageSelector='xpath='+leaf;
  let knownOriginalInitiallyAbsent=false;
  if(kind==='legacy'&&!picker.files.includes(prior.name)){
    try{knownOriginalInitiallyAbsent=await p.waitForSelector(imageSelector,{state:'hidden',timeout:220})===true;}
    catch(e){if(certificateStop(e))throw e;}
  }

  const searchAt=clock();
  await guard();
  const hasFocus=f=>kind==='legacy'?f.legacyFocused:f.modernFocused;
  await p.focus(picker.search,{timeout:2300});
  if(!hasFocus(await frames())){
    await guard();
    await p.click(picker.search,{label:'将光标放进合格证搜索框',timeout:2300});
    if(!hasFocus(await frames()))throw error('CERTIFICATE_SEARCH_BOX_NOT_FOCUSED');
  }
  await p.keyboard.insertText(query);
  const typedFocus=await frames();
  if(!hasFocus(typedFocus))throw error('CERTIFICATE_SEARCH_BOX_NOT_FOCUSED');
  await p.keyboard.press('Enter');
  report({phase:'certificate-search-dispatched',ms:clock()-searchAt,searches:1});

  let fastRefreshed=false;
  if(knownOriginalInitiallyAbsent){
    try{
      if(await p.waitForSelector(imageSelector,{state:'visible',timeout:1750})===true){
        const f=await frames();
        fastRefreshed=f.legacy===1&&f.modern===0&&f.legacyFocused===true;
      }
    }catch(e){if(certificateStop(e))throw e;}
  }
  if(!fastRefreshed){
    await waitForPicker({reason:'CERTIFICATE_SEARCH_LIST_NOT_REFRESHED',report,guard,clock,pause,budgetMs:7500,read:async()=>{
      const s=await readCurrentPicker();
      if(!s?.chrome||s.busy||s.value!==query)return null;
      if(s.empty)throw error('CERTIFICATE_SEARCH_RETURNED_NO_IMAGES');
      if(s.files.length===0||s.signature===picker.signature)return null;
      if(!s.files.includes(prior.name)||s.files.some(name=>!name.includes(query)))return null;
      return s;
    }});
  }
  if(!fastRefreshed){
    await p.waitForSelector(imageSelector,{state:'visible',timeout:3000});
  }

  if(kind==='legacy'){
    return recoverCertificateClick({report,pause,reconnect:async()=>{},readExpected:correct,
      dispatch:async()=>{
        await guard();
        const f=await frames();
        if(f.legacy!==1||f.modern!==0)throw error('CERTIFICATE_PICKER_SCOPE_CHANGED');
        await p.click(imageSelector,{label:'点已核合格证原图',timeout:3500});
      },
      observe:()=>p.waitForFunction(q=>[...document.querySelectorAll(q+' img')].some(x=>x.src),target.root,{timeout:2600}),
      canRepeat:async()=>false,
    });
  }

  const card=leaf+'/ancestor::*[descendant::*[normalize-space(text())='+JSON.stringify(prior.name)+'] and count(descendant::img[contains(@src,"alicdn.com/imgextra/")])=1][1]';
  const choice='xpath='+card+'//*[self::input[@type="checkbox"] or @role="checkbox"]';
  await p.hover(imageSelector,{label:'定位已确认的合格证图片',timeout:2500});
  await p.waitForSelector(choice,{state:'visible',timeout:2500});
  const snap=async()=>{
    const s=await readPicker({scope:'only_within_viewport'});
    if(!s.includes(prior.name)||!s.includes('选择图片')||!s.includes('搜索图片名称'))throw error('CERTIFICATE_PICKER_SCOPE_CHANGED');
    return s;
  };
  if(/确定[（(]\s*[1-9]\d*[）)]/u.test(await snap()))throw error('CERTIFICATE_PICKER_NOT_EMPTY');
  await guard();
  return dispatchAndReadBack({report,readExpected:correct,dispatch:()=>p.click(choice,{label:'选择已定合格证素材',timeout:2500}),
    observe:async()=>{
      if(await correct())return;
      const conf='loc=role:button[name="确定（1）"]';
      await p.waitForSelector(conf,{state:'visible',timeout:2600});
      if(!/确定（1）/u.test(await snap()))throw error('CERTIFICATE_PICKER_CONFIRM_UNVERIFIED');
      await guard();
      await p.click(conf,{label:'确认选中一张合格证素材',timeout:2500});
      await p.waitForFunction(q=>[...document.querySelectorAll(q+' img')].some(i=>!!i.src),target.root,{timeout:4200});
    },
  });
}

const TERMINAL_PICKER_ERROR=/VERIFICATION_REQUIRED|CONTROL|SCOPE|DOCUMENT_CHANGED|FRAME_CHANGED|HANDOFF|TARGET_CHANGED|CONFLICT|STORE_REQUIRED|FORM_REQUIRED|SLOT_CHANGED/iu;

export function isTerminalPickerError(err){
  if(!err)return false;
  if(err.mayHaveLateEffects||err.executionStopped===false)return true;
  return TERMINAL_PICKER_ERROR.test(String(err.code??'')+' '+String(err.message??''));
}

export async function selectCardWithFallback({mode='fast',stage,itemLabel,fastResolve,strictResolve,report}){
  if(mode!=='fast')return {ref:await strictResolve(),modeUsed:'strict'};
  try{
    const ref=await fastResolve();
    if(!ref)throw error('FAST_PICKER_EMPTY_REF');
    return {ref,modeUsed:'fast'};
  }catch(err){
    if(isTerminalPickerError(err))throw err;
    const reason=String(err?.code||err?.message||'FAST_PICKER_FAILED').slice(0,140);
    report?.({phase:'picker-fast-fallback',stage,item:itemLabel,reason});
    console.log(JSON.stringify({stage:'pickerFallback',area:stage,item:itemLabel,reason}));
    return {ref:await strictResolve(),modeUsed:'strict-fallback',fallbackReason:reason};
  }
}

export async function fastViewportCheckboxRef({p,task,thumbLocator,name,label,hoverTimeout=1500}){
  await p.hover(thumbLocator,{label,timeout:hoverTimeout});
  const s=String(await p.snapshot({scope:'full_page'}));
  if(visibleVerification(s)){await task.handOff();throw error('VERIFICATION_REQUIRED');}
  const ref=materialCheckboxRef(s,name);
  const entry=s.split(/\r?\n/u).find(line=>line.includes('ref='+String(ref).slice(1)+']')||line.includes('ref='+String(ref).slice(1)+','));
  if(!entry||/\bchecked(?:\s*[=\],])/u.test(entry.replace(/\bchecked=false\b/giu,'')))
    throw error('FAST_PICKER_CHECKBOX_ALREADY_CHECKED');
  return ref;
}
