import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {CATEGORY_URL,MATERIAL_URL,ERP_URL,exactUnsubmittedListing} from './v3-ego-bootstrap.mjs';
import {dismissRoutineOverlays} from './v3-common-popup-guard.mjs';
import {waitUntilReady,safeClick,safeFill} from './v3-common-action-guard.mjs';
import {
  OBSERVED_BRA_FIELDS,
  EXTENDED_BRA_FIELDS,
  readSkus,
  visibleAttributePopupReady,
  markVisibleAttributePopup,
  exactAttributeOptionState,
  attributeValueSelected,
  cleanupKnownPopup,
} from './v3-ego-form.mjs';
import {FORM_IMAGE_TARGETS,canonicalMediaUrl,materialCheckboxRef,auditMediaSnapshot} from './v3-ego-media.mjs';
import {thumbnailLocator} from './v3-main11-media.mjs';
import {readSkuPictureDialog} from './v3-sku-media.mjs';
import {readNativeDetailDom} from './v3-native-details.mjs';
import {
  visibleVerification,
  selectCardWithFallback,
  fastViewportCheckboxRef,
  batchGalleryPresent,
  exactGroupOnly,
  bindTrialCertificate,
} from './v3-media-picker-helpers.mjs';
import {applyUniversalSizeChart} from './v3-size-chart-universal.mjs';

const basedir=fs.realpathSync(fileURLToPath(new URL('..',import.meta.url)));
const logEvent=(stage,fields={})=>console.log(JSON.stringify({stage,...fields}));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sha256File=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');

export function validateListingSpecForEngine(spec){
  if(!spec||spec.schemaVersion!==4)throw new Error('ENGINE_SPEC_SCHEMA_INVALID');
  if(!spec.meta?.qianniuStyle||!spec.meta?.storeName||!spec.meta?.leafId)throw new Error('ENGINE_SPEC_META_INVALID');
  if(!spec.basic?.title||!spec.basic?.outerId||!(Number(spec.basic?.price)>0))throw new Error('ENGINE_SPEC_BASIC_INVALID');
  if(!Array.isArray(spec.skus?.rows)||!spec.skus.rows.length)throw new Error('ENGINE_SPEC_SKUS_EMPTY');
  if(!Array.isArray(spec.media?.uploadAssets))throw new Error('ENGINE_SPEC_MEDIA_INVALID');
  return true;
}

export const ALL_BRA_FIELDS=Object.freeze({...OBSERVED_BRA_FIELDS,...EXTENDED_BRA_FIELDS});

export function writeCheckpoint(file,state){
  if(!file)return;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const tmp=`${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp,JSON.stringify(state,null,2),'utf8');
  fs.renameSync(tmp,file);
}

export function readCheckpoint(file){
  if(!file||!fs.existsSync(file))return null;
  return JSON.parse(fs.readFileSync(file,'utf8'));
}

/**
 * Pure DOM evaluator for per-field required-blank audit on Qianniu publish form.
 * Audits every visible `#sell-field-p-*` individually plus top-level required sections,
 * never letting one pre-filled child (e.g. Brand) mask blank required siblings.
 */
export function auditRequiredBlankInDom(){
  const vis=el=>{
    if(!el||!el.getClientRects().length)return false;
    const cs=getComputedStyle(el);
    return cs.display!=='none'&&cs.visibility!=='hidden';
  };
  const hasFieldValue=root=>{
    if(!root)return false;
    const tags=[...root.querySelectorAll('.next-tag-body')].map(x=>x.innerText.trim()).filter(Boolean);
    if(tags.length)return true;
    const sel=[...root.querySelectorAll('.next-select-values')].map(x=>x.innerText.trim()).filter(Boolean);
    if(sel.some(v=>!['请选择','请输入','请选择或输入'].includes(v)))return true;
    if(root.querySelector('input[type=radio]:checked,input[type=checkbox]:checked'))return true;
    if(root.id==='sell-field-sizeMapping'&&(root.innerText.includes('修改尺码表')||root.innerText.includes('已设置')||root.querySelectorAll('table tbody tr').length>0))return true;
    const inputs=[...root.querySelectorAll('input:not([type=file]):not([type=checkbox]):not([type=radio]):not([type=hidden]),textarea,select')];
    if(inputs.some(n=>{
      const v=String(n.value||'').trim();
      return v&&!['请选择','请输入','请选择或输入'].includes(v);
    }))return true;
    const imgs=[...root.querySelectorAll('img')].filter(img=>{
      const src=img.currentSrc||img.src||'';
      return src&&!src.includes('.svg')&&!src.startsWith('data:image/svg');
    });
    return imgs.length>0;
  };
  const blanks=[];
  const seenRoots=new Set();

  // 1. Audit every individual product attribute field `#sell-field-p-*`
  for(const root of document.querySelectorAll('[id^="sell-field-p-"]')){
    if(!vis(root))continue;
    seenRoots.add(root);
    const labelEl=root.querySelector('.sell-component-info-wrapper-label')||root.querySelector('label');
    const txt=(labelEl?.innerText||root.innerText||'').split('\n')[0].trim();
    const isReq=txt.includes('*')||!!root.querySelector('.sell-component-info-wrapper-required,[class*="required"]');
    if(isReq&&!hasFieldValue(root)){
      blanks.push(txt.replace(/\s*\*\s*$/,'').replace(/\s*重要\s*$/,'').trim()||root.id);
    }
  }

  // 2. Audit top-level required sections (excluding catProp container & already-audited attribute fields)
  for(const k of document.querySelectorAll('.sell-component-info-wrapper-label')){
    let root=k;
    while(root&&!root.id)root=root.parentElement;
    if(!root||seenRoots.has(root)||root.id==='sell-field-catProp'||!vis(root))continue;
    seenRoots.add(root);
    const raw=k.innerText.trim();
    const isReq=raw.includes('*')||!!k.parentElement?.querySelector('.sell-component-info-wrapper-required,[class*="required"]');
    if(isReq&&!hasFieldValue(root)){
      blanks.push(raw.replace(/\s*\*\s*$/,'').trim());
    }
  }
  return blanks;
}

export function scopedPaths(qianniuStyle,runId,{workDir=null,outputDir=null}={}){
  if(typeof runId!=='string'||!/^[a-f0-9]{12}$/u.test(runId))throw new Error('ENGINE_RUN_ID_INVALID');
  const tempRoot=workDir?path.resolve(workDir):path.join(basedir,'runtime','runs');
  const runDir=path.join(tempRoot,`${qianniuStyle}-${runId}`);
  const photoDir=outputDir?path.resolve(outputDir):path.join(basedir,'runtime','screenshots');
  fs.mkdirSync(runDir,{recursive:true});
  fs.mkdirSync(photoDir,{recursive:true});
  return {
    runDir,
    checkpointFile:path.join(runDir,'checkpoint.json'),
    specFile:path.join(runDir,'listing-spec.json'),
    uploadReceiptFile:path.join(runDir,'upload-receipt.json'),
    receiptFile:path.join(runDir,'final-receipt.json'),
    screenshotFile:path.join(photoDir,`${qianniuStyle}_final_${runId}.png`),
    attrScreenshotFile:path.join(photoDir,`${qianniuStyle}_attrs_${runId}.png`),
  };
}

async function checkChallenge(page,task){
  const s=String(await page.snapshot({scope:'full_page'}));
  if(visibleVerification(s)){
    await task.handOff();
    throw new Error('VERIFICATION_REQUIRED');
  }
  const u=new URL(await page.url());
  if((u.origin==='https://ww.erp321.com'&&u.pathname==='/login.aspx')||
     ['https://login.taobao.com','https://login.tmall.com','https://login.m.taobao.com'].includes(u.origin)){
    await task.handOff();
    throw new Error('VERIFICATION_REQUIRED');
  }
  return s;
}

async function createAndUploadFreshMedia({m,task,ctrl,folder,assets,uploadReceiptFile}){
  const total=assets.length;
  await ctrl();
  await dismissRoutineOverlays(m,{handOff:()=>task.handOff()});

  const noticeClose=await m.evaluate(()=>{
    const vis=x=>x.getClientRects().length&&getComputedStyle(x).visibility==='visible';
    const a=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(vis);
    if(a.length===1&&a[0].innerText.includes('AI 假图预警')){
      return !!a[0].querySelector('a[aria-label="关闭"]');
    }
    return false;
  });
  if(noticeClose){
    await m.click('loc=css:[role="alertdialog"].next-dialog-quick a[aria-label="关闭"]',{timeout:3000,label:'关闭素材中心提示'});
    await wait(250);
  }

  await m.click('loc=role:button[name="新建文件夹"]',{timeout:4500,label:'打开新建文件夹弹窗'});
  const nameInputSel='loc=css:[role="dialog"] input:not([aria-valuetext]):not([type="hidden"])';
  await m.waitForSelector(nameInputSel,{state:'visible',timeout:4500});
  await m.fill(nameInputSel,folder);
  await m.click('loc=css:[role="dialog"] button.next-btn-primary',{timeout:3500,label:'确认新建测试目录'});

  const treeSel=`loc=role:treeitem[name="${folder}"]`;
  await m.waitForSelector(treeSel,{state:'visible',timeout:7000});
  await m.click(treeSel,{timeout:3500,label:'进入新建测试目录'});
  await m.waitForFunction(()=>document.body.innerText.split(/\r?\n/u).some(l=>l.trim()==='暂无图片'),null,{timeout:6500});

  await m.click('loc=role:button[name="上传文件"]',{timeout:4000,label:'打开上传弹窗'});
  const uploadDialogSel='[role="dialog"]:has(input[type="file"][multiple])';
  await m.waitForSelector('loc=css:'+uploadDialogSel,{state:'visible',timeout:5000});
  const fileInputId=await m.evaluate(sel=>{
    const d=document.querySelector(sel);
    const inp=d?.querySelector('input[type="file"][multiple]');
    return inp?.id||null;
  },uploadDialogSel);
  if(!fileInputId)throw new Error('ENGINE_UPLOAD_INPUT_NOT_FOUND');

  await m.setInputFiles(`loc=css:${uploadDialogSel} input[type="file"][multiple][id=${JSON.stringify(fileInputId)}]`,assets.map(a=>a.uploadPath));

  const deadline=Date.now()+75000;
  let uploadedReady=false;
  while(Date.now()<deadline){
    await ctrl();
    uploadedReady=await m.evaluate(({sel,folder,total})=>{
      const d=document.querySelector(sel);
      if(!d)return false;
      const t=d.innerText||'';
      const okRe=new RegExp(`(?:^|\\D)${total}\\s*个文件上传成功`,'u');
      const busyRe=/(?:^|\D)[1-9]\d*\s*个文件(?:上传失败|等待上传|上传中)/u;
      return d.querySelector('input#dir')?.getAttribute('aria-valuetext')===folder&&okRe.test(t)&&!busyRe.test(t)&&
        [...d.querySelectorAll('[class*="UploadPanel_footerBtn"]')].some(x=>x.getClientRects().length);
    },{sel:uploadDialogSel,folder,total});
    if(uploadedReady)break;
    await wait(600);
  }
  if(!uploadedReady)throw new Error('ENGINE_UPLOAD_TIMEOUT');

  await m.click(`loc=css:${uploadDialogSel} [class*="UploadPanel_footerBtn"]`,{timeout:3500,label:'关闭上传结果框'});
  await m.waitForFunction(n=>[...document.querySelectorAll('div[class*="PicturesShow_main-document-show"][id]')].filter(x=>x.getClientRects().length).length===n,total,{timeout:10000});

  const cards=await m.evaluate(()=>{
    const vis=e=>e.getClientRects().length>0;
    const nodes=[...document.querySelectorAll('div[class*="PicturesShow_main-document-show"][id]')].filter(vis);
    return nodes.map(c=>{
      const im=c.querySelector('div[class*="PicturesShow_pic_imgBox"] img');
      return {id:c.id,name:c.querySelector('span[class*="PicturesShow_tooltipText"]')?.textContent.trim(),url:im?.currentSrc||im?.src};
    });
  });
  if(cards.length!==total)throw new Error(`ENGINE_UPLOAD_CARD_COUNT_MISMATCH:${cards.length}/${total}`);

  const mapped=assets.map(a=>{
    const card=cards.find(c=>c.name===a.uploadName);
    if(!card)throw new Error('ENGINE_UPLOAD_CARD_MISSING:'+a.uploadName);
    return {
      slot:a.slot,
      role:a.role,
      order:a.order,
      color:a.color,
      alias:a.uploadName,
      name:a.uploadName,
      width:a.width,
      height:a.height,
      hash:a.sha256,
      id:card.id,
      key:canonicalMediaUrl(card.url),
    };
  });

  const receipt={kind:'universal-upload-receipt-v1',folder,total,atMs:Date.now(),assets:mapped};
  fs.writeFileSync(uploadReceiptFile,JSON.stringify(receipt,null,2),'utf8');
  return receipt;
}

async function enterBlankEditor({p,task,ctrl,meta}){
  await waitUntilReady(p,async()=>{
    const s=await p.evaluate(({storeName,categoryLabel})=>{
      const vis=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
      const txt=document.body?.innerText||'';
      const tabs=[...document.querySelectorAll('[role="tab"]')].filter(e=>vis(e)&&(e.innerText||'').trim()===categoryLabel);
      const selected=tabs.length===1&&(tabs[0].getAttribute('aria-selected')==='true'||txt.includes('>'+categoryLabel));
      const ready=location.origin==='https://sell.publish.tmall.com'&&
        location.pathname==='/tmall/ai/category.htm'&&
        txt.includes(storeName)&&selected;
      return {ready,hasTab:tabs.length===1,hasStyleInput:!!document.querySelector('input[name="p-13021751"]')};
    },{storeName:meta.storeName,categoryLabel:meta.categoryLabel});
    if(s.ready&&s.hasStyleInput)return {status:'ready',value:true};
    if(s.hasTab){
      await p.click(`loc=role:tab[name="${meta.categoryLabel}"]`,{timeout:2500,label:`选择${meta.categoryLabel}类目`}).catch(()=>{});
    }
    return {status:'loading',detail:'waiting-category-portal'};
  },{guard:ctrl,stage:'category-portal',reason:'ENGINE_CATEGORY_NOT_READY',handOff:()=>task.handOff()});

  const brandInput='loc=css:input[placeholder="请选择"]';
  await p.click(brandInput,{timeout:3000,label:'打开品牌下拉'});
  const brandOpt=`loc=css:.sell-o-select-popup-overlay .options-item[title="${meta.brand}"] .info-content`;
  await p.waitForSelector(brandOpt,{state:'visible',timeout:3500});
  await p.click(brandOpt,{timeout:3000,label:`选择品牌:${meta.brand}`});

  const styleInput='loc=css:input[name="p-13021751"]';
  await p.fill(styleInput,meta.qianniuStyle);
  await p.press(styleInput,'Tab');
  await p.waitForFunction(()=>[...document.querySelectorAll('button')].filter(q=>q.getClientRects().length&&q.innerText.trim()==='确认，下一步'&&!q.disabled).length===1,null,{timeout:4000});

  await p.click('loc=role:button[name="确认，下一步"]',{timeout:4500,label:`进入${meta.qianniuStyle}空白发品表单`});
  await p.waitForFunction(({style,leafId})=>{
    const u=new URL(location.href);
    const kp=JSON.parse(u.searchParams.get('kp')||'{}');
    return u.origin==='https://sell.publish.tmall.com'&&
      u.pathname==='/tmall/publish.htm'&&
      u.searchParams.get('catId')===String(leafId)&&
      (kp['p-13021751']?.text??kp['p-13021751'])===style&&
      !!document.querySelector('#sell-field-title input:not([type])');
  },{style:meta.qianniuStyle,leafId:meta.leafId},{timeout:15000});

  await dismissRoutineOverlays(p,{includePreviewPanel:true,handOff:()=>task.handOff()});
  return p.evaluate(()=>performance.timeOrigin);
}

async function readAttributeDomValue(p,fieldSel,kind){
  return p.evaluate(({fSel,kind:k})=>{
    const e=document.querySelector(fSel);
    if(!e)return null;
    const tags=[...e.querySelectorAll('.next-tag-body')].map(x=>x.innerText.trim()).filter(Boolean);
    if(k==='multi')return tags;
    if(tags.length)return tags[0];
    const sel=e.querySelector('.next-select-values')?.innerText?.trim();
    if(sel&&!['请选择','请输入','请选择或输入'].includes(sel))return sel;
    const inp=e.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=hidden])')?.value?.trim();
    return inp||null;
  },{fSel:fieldSel,kind});
}

export async function fillBraAttributesResilient({p,attributes,previouslySkipped=[],requiredFallbacks={}}){
  const applied={};
  const skipped=[];
  const fallbacksApplied=[];
  const knownMissing=new Set(
    (previouslySkipped||[])
      .filter(x=>x&&x.reason==='option-not-found')
      .map(x=>`${x.key}::${String(x.value)}`)
  );
  const popupSelector='.sell-o-select-popup-overlay';
  const option='.options-item';

  const selectFromPopup=async({key,fieldSel,inpSel,meta,existingVal,targetValues,allExpected})=>{
    await p.evaluate(s=>{document.querySelector(s)?.scrollIntoView({block:'center',behavior:'instant'});},fieldSel);
    await wait(100);
    let opened=false;
    for(let openTry=0;openTry<2;openTry++){
      try{
        await p.click('loc=css:'+inpSel,{timeout:2500,label:`打开属性:${key}`});
        await p.waitForFunction(visibleAttributePopupReady,popupSelector,{timeout:2500});
        opened=true;
        break;
      }catch{
        if(openTry===0)await dismissRoutineOverlays(p,{includePreviewPanel:false}).catch(()=>{});
      }
    }
    if(!opened){
      skipped.push({key,value:targetValues,reason:'popup-not-opened'});
      await cleanupKnownPopup(p,{popupSelector,targetSelector:inpSel,allowNeutral:true,key}).catch(()=>{});
      return false;
    }
    for(const valStr of targetValues){
      let found=await p.evaluate(markVisibleAttributePopup,{popupSelector,option,value:valStr});
      if(found.panels!==1){
        skipped.push({key,value:valStr,reason:'popup-ambiguous'});
        continue;
      }
      if(found.found!==1&&found.search){
        await p.fill('loc=css:[data-qnv3-active-popup="1"] .options-search input',valStr).catch(()=>{});
        try{
          await p.waitForFunction(({popup,option:opt,value})=>
            [...document.querySelectorAll(`${popup} ${opt}`)].some(e=>e.getAttribute('title')===value&&e.getClientRects().length),
            {popup:'[data-qnv3-active-popup="1"]',option,value:valStr},{timeout:1000}
          );
        }catch{}
        found=await p.evaluate(markVisibleAttributePopup,{popupSelector,option,value:valStr});
      }
      if(found.found>=1){
        const chosen=`[data-qnv3-active-popup="1"] ${option}[title=${JSON.stringify(valStr)}]`;
        const optState=await p.evaluate(exactAttributeOptionState,{
          selector:chosen,target:inpSel,field:fieldSel,popupSelector,option,value:valStr,baseline:Array.isArray(existingVal)?existingVal:(existingVal?[existingVal]:[]),
        }).catch(()=>null);
        if(optState&&optState.selected){continue;}
        if(optState&&optState.disabled){skipped.push({key,value:valStr,reason:'option-disabled'});continue;}
        try{
          await p.click(`loc=css:${chosen} >> nth=0`,{timeout:2500,label:`选择属性:${key}=${valStr}`});
          await p.waitForFunction(attributeValueSelected,{selector:fieldSel,value:valStr,kind:meta.kind,expected:allExpected},{timeout:1200}).catch(()=>{});
        }catch{
          skipped.push({key,value:valStr,reason:'option-click-failed'});
        }
        await wait(100);
      }else{
        skipped.push({key,value:valStr,reason:'option-not-found'});
      }
    }
    await cleanupKnownPopup(p,{popupSelector,targetSelector:inpSel,allowNeutral:true,key}).catch(()=>{});
    await wait(120);
    return true;
  };

  for(const [key,rawVal] of Object.entries(attributes||{})){
    const meta=ALL_BRA_FIELDS[key];
    if(!meta||rawVal===undefined||rawVal===null)continue;
    const fieldSel=`#sell-field-${meta.fieldId}`;
    const exists=await p.evaluate(s=>!!document.querySelector(s),fieldSel);
    if(!exists){skipped.push({key,value:rawVal,reason:'field-not-in-dom'});continue;}

    // Idempotent check: skip if already filled with target value(s)
    const existingVal=await readAttributeDomValue(p,fieldSel,meta.kind);
    if(meta.kind==='multi'&&Array.isArray(rawVal)){
      if(Array.isArray(existingVal)&&rawVal.every(v=>existingVal.includes(String(v)))){
        applied[key]=existingVal;
        continue;
      }
    }else if(existingVal&&String(existingVal)===String(rawVal)){
      applied[key]=existingVal;
      continue;
    }

    const inpSel=`${fieldSel} ${meta.inputSelector||'input:not([type=checkbox]):not([type=radio]):not([type=hidden])'}`;
    if(meta.kind==='input'){
      await p.evaluate(s=>{document.querySelector(s)?.scrollIntoView({block:'center',behavior:'instant'});},fieldSel);
      await safeFill(p,'loc=css:'+inpSel,String(rawVal),{stage:`attr-${key}`,label:`填写属性:${key}`});
      await p.press('loc=css:'+inpSel,'Tab');
      const rb=await p.evaluate(s=>document.querySelector(s)?.value??'',inpSel);
      applied[key]=rb;
      continue;
    }

    const values=(Array.isArray(rawVal)?rawVal:[rawVal]).map(String);
    const existingArr=Array.isArray(existingVal)?existingVal.map(String):(existingVal?[String(existingVal)]:[]);
    const pendingValues=[];
    for(const valStr of values){
      if(meta.kind==='multi'&&existingArr.includes(valStr))continue;
      if(knownMissing.has(`${key}::${valStr}`)){
        skipped.push({key,value:valStr,reason:'option-not-found'});
        continue;
      }
      pendingValues.push(valStr);
    }
    if(pendingValues.length>0){
      await selectFromPopup({key,fieldSel,inpSel,meta,existingVal,targetValues:pendingValues,allExpected:values});
    }

    let readVal=await readAttributeDomValue(p,fieldSel,meta.kind);
    const hasReadVal=Boolean(readVal&&(Array.isArray(readVal)?readVal.length:true));
    if(!hasReadVal&&requiredFallbacks&&requiredFallbacks[key]!==undefined&&requiredFallbacks[key]!==null){
      const fbValues=(Array.isArray(requiredFallbacks[key])?requiredFallbacks[key]:[requiredFallbacks[key]])
        .map(String)
        .filter(v=>!values.includes(v)&&!knownMissing.has(`${key}::${v}`));
      if(fbValues.length>0){
        await selectFromPopup({key,fieldSel,inpSel,meta,existingVal,targetValues:fbValues,allExpected:fbValues});
        readVal=await readAttributeDomValue(p,fieldSel,meta.kind);
        if(readVal&&(Array.isArray(readVal)?readVal.length:true)){
          applied[key]=readVal;
          fallbacksApplied.push({key,value:readVal,reason:'required-fallback-applied'});
          continue;
        }
      }
    }

    if(readVal&&(Array.isArray(readVal)?readVal.length:true)){
      applied[key]=readVal;
    }else if(!skipped.some(x=>x.key===key)){
      skipped.push({key,value:rawVal,reason:'readback-mismatch'});
    }
  }
  return {applied,skipped,fallbacksApplied};
}

async function selectFolderInPicker(p,folder,assets){
  const sr='loc=css:input[placeholder="搜索图片名称"]';
  const q='loc=css:input[placeholder="请输入文件夹名称"]';
  await p.waitForSelector(sr,{state:'visible',timeout:5000});
  const snap=String(await p.snapshot({scope:'full_page'}));
  if(batchGalleryPresent(snap,folder,assets)&&auditMediaSnapshot(snap,folder).inFolder)return;
  const tree='loc=role:treeitem[name="'+folder+'"]';
  const choice='loc=role:option[name="'+folder+'"]';
  if(snap.includes(tree.substring(4))){
    await p.click(tree,{timeout:3500,label:'选择测试目录'});
  }else{
    await p.fill(q,folder);
    await p.waitForSelector(choice,{state:'visible',timeout:4500});
    await p.click(choice,{timeout:3500,label:'选择测试目录'});
  }
  await wait(350);
}

async function filterGroupGallery({p,task,folder,assets,prefix,ctrl}){
  const sr='loc=css:input[placeholder="搜索图片名称"]';
  const snap=await checkChallenge(p,task);
  if(exactGroupOnly(snap,folder,assets))return;
  await ctrl();
  await p.fill(sr,prefix);
  await p.press(sr,'Enter');
  const deadline=Date.now()+6500;
  while(Date.now()<deadline){
    const cur=await checkChallenge(p,task);
    if(exactGroupOnly(cur,folder,assets)||batchGalleryPresent(cur,folder,assets.slice(0,5)))return;
    await wait(180);
  }
  throw new Error('ENGINE_GROUP_FILTER_TIMEOUT:'+prefix);
}

async function pickCardRef(p,task,item,label){
  const exactThumb=thumbnailLocator(item.name)+'[contains(@src,'+JSON.stringify(item.key)+')]';
  const picked=await selectCardWithFallback({
    mode:'fast',
    stage:'engine-picker',
    itemLabel:label,
    report:()=>{},
    fastResolve:()=>fastViewportCheckboxRef({p,task,thumbLocator:exactThumb,name:item.name,label}),
    strictResolve:async()=>{
      await p.waitForSelector('text='+JSON.stringify(item.name),{state:'visible',timeout:4000});
      for(let i=0;i<3;i++){
        await p.hover(thumbnailLocator(item.name),{label,timeout:4500});
        const snap=String(await p.snapshot({scope:'full_page'}));
        try{return materialCheckboxRef(snap,item.name);}catch(e){if(i===2)throw e;}
      }
    },
  });
  return picked.ref;
}

/**
 * Style-agnostic listing engine executing any standardized ListingSpec JSON.
 * Never saves, warehouses, or publishes the product.
 */
export async function executeListingSpecOnOpenPages({
  task,
  p,
  m,
  ctrl,
  spec,
  runId,
  paths,
  spaceName=null,
  startedAt=Date.now(),
  autoFinish=false,
  checkpoint=null,
  checkpointFile=null,
  existingUploadReceipt=null,
  stopAfterStage=null,
  resumed=false,
}){
  validateListingSpecForEngine(spec);
  const {meta,basic,attributes,sizeChart,skus,media}=spec;
  const run6=runId.slice(0,6).toUpperCase();
  const shortStyle=meta.qianniuStyle.slice(0,12);
  let folder=checkpoint?.materialFolder||`测试-${meta.qianniuStyle}-${run6}`;
  const spaceId=task.spaceId;
  const resolvedSpaceName=spaceName||task.spaceName||`${meta.qianniuStyle} ${runId}`;
  fs.writeFileSync(paths.specFile,JSON.stringify(spec,null,2),'utf8');

  const cpFile=checkpointFile||paths.checkpointFile;
  const completedStages=new Set(checkpoint?.completedStages||[]);
  const cpState={
    schemaVersion:1,
    runId,
    qianniuStyle:meta.qianniuStyle,
    feishuStyle:meta.feishuStyle,
    packMode:meta.packMode,
    spaceId,
    spaceName:resolvedSpaceName,
    materialFolder:folder,
    erpStockFile:checkpoint?.erpStockFile||path.join(paths.runDir,'erp-stock.json'),
    specFile:paths.specFile,
    uploadReceiptFile:paths.uploadReceiptFile,
    completedStages:[...completedStages],
    status:'running',
    lastFailedStage:null,
    lastError:null,
    updatedAt:new Date().toISOString(),
  };
  let currentStage='init';
  const markStage=(stage,extra={})=>{
    completedStages.add(stage);
    Object.assign(cpState,extra,{
      completedStages:[...completedStages],
      lastFailedStage:null,
      lastError:null,
      updatedAt:new Date().toISOString(),
    });
    writeCheckpoint(cpFile,cpState);
    if(stopAfterStage===stage){
      cpState.status='paused_at_stage';
      cpState.pausedAfterStage=stage;
      writeCheckpoint(cpFile,cpState);
      return {
        paused:true,
        pausedAfterStage:stage,
        runId,
        spaceId,
        spaceName:resolvedSpaceName,
        checkpointFile:cpFile,
        completedStages:[...completedStages],
        savedProduct:false,
        warehouse:false,
        published:false,
      };
    }
    return null;
  };
  writeCheckpoint(cpFile,cpState);

  try{
    // 2. Upload all staged local media to fresh folder (or reuse existing upload receipt on resume)
    currentStage='media_uploaded';
    let uploadReceipt=existingUploadReceipt;
    if(!uploadReceipt&&completedStages.has('media_uploaded')&&fs.existsSync(paths.uploadReceiptFile)){
      uploadReceipt=JSON.parse(fs.readFileSync(paths.uploadReceiptFile,'utf8'));
    }
    if(uploadReceipt?.folder){
      folder=uploadReceipt.folder;
      cpState.materialFolder=folder;
      logEvent('mediaReused',{folder,count:uploadReceipt.total});
    }else{
      uploadReceipt=await createAndUploadFreshMedia({
        m,task,ctrl,folder,assets:media.uploadAssets,uploadReceiptFile:paths.uploadReceiptFile,
      });
      logEvent('mediaUploaded',{folder,count:uploadReceipt.total});
    }
    {const paused=markStage('media_uploaded',{materialFolder:folder});if(paused)return paused;}

    // 3. Enter blank editor (skip if already on target unsubmitted publish.htm)
    currentStage='editor_entered';
    const curUrl=await p.url().catch(()=>'');
    const alreadyOnEditor=exactUnsubmittedListing(curUrl,{category:{leafId:meta.leafId},style:meta.qianniuStyle})||
      (curUrl.startsWith('https://sell.publish.tmall.com/tmall/publish.htm')&&curUrl.includes(`catId=${meta.leafId}`)&&curUrl.includes(encodeURIComponent(meta.qianniuStyle)));
    let editorEpoch;
    if(alreadyOnEditor){
      await dismissRoutineOverlays(p,{includePreviewPanel:true,handOff:()=>task.handOff()}).catch(()=>{});
      editorEpoch=await p.evaluate(()=>performance.timeOrigin);
      logEvent('editorReconnected',{epoch:editorEpoch});
    }else{
      editorEpoch=await enterBlankEditor({p,task,ctrl,meta});
      logEvent('editorEntered',{epoch:editorEpoch});
    }
    const sameEditorSession=alreadyOnEditor&&checkpoint?.editorEpoch!=null&&Math.abs(editorEpoch-checkpoint.editorEpoch)<1;
    {const paused=markStage('editor_entered',{editorEpoch});if(paused)return paused;}

    // 4. Fill basic fields (idempotent)
    currentStage='basic_filled';
    for(const [field,val] of [
      ['title',basic.title],
      ['shopping_title',basic.shoppingTitle],
      ['outerId',basic.outerId],
      ['price',String(basic.price)],
    ]){
      const cssSel=`#sell-field-${field} input:not([type])`;
      const curVal=await p.evaluate(s=>document.querySelector(s)?.value??'',cssSel);
      if(curVal===val)continue;
      await safeFill(p,'loc=css:'+cssSel,val,{stage:`basic-${field}`,label:`填写基础信息:${field}`});
      await p.press('loc=css:'+cssSel,'Tab');
    }
    {const paused=markStage('basic_filled');if(paused)return paused;}

    // 5. Fill derived bra attributes (idempotent + Option A)
    currentStage='attributes_filled';
    let attrResult;
    if(sameEditorSession&&completedStages.has('attributes_filled')&&checkpoint?.attributesApplied){
      attrResult={applied:checkpoint.attributesApplied,skipped:checkpoint.attributesSkipped||[]};
      logEvent('attributesReused',{appliedCount:Object.keys(attrResult.applied).length,skippedCount:attrResult.skipped.length});
    }else{
      attrResult=await fillBraAttributesResilient({p,attributes,previouslySkipped:checkpoint?.attributesSkipped||[],requiredFallbacks:spec.requiredFallbacks||{}});
      logEvent('attributesFilled',attrResult);
    }
    {const paused=markStage('attributes_filled',{attributesApplied:attrResult.applied,attributesSkipped:attrResult.skipped});if(paused)return paused;}

    // 6. Fill SKU colors, sizes, remarks, batch price, qty & merchant codes (idempotent)
    currentStage='skus_filled';
    const normSize=s=>s.match(/^(XXXL|XXL|XL|XS|S|M|L)(?:\(|（|$)/u)?.[1]??s.trim();
    const existingSkus=await readSkus(p).catch(()=>({rows:[]}));
    const skusAlreadyDone=existingSkus.rows.length===skus.rows.length&&existingSkus.rows.every(r=>{
      const mRow=skus.rows.find(x=>x.color===r.color&&x.size===normSize(r.size));
      return mRow&&r.code===mRow.code&&r.qty===String(mRow.available)&&Number(r.price)===basic.price;
    });
    let verifiedSkus=existingSkus;
    if(!skusAlreadyDone){
      const skuRoot='#sell-field-saleProp ';
      const colorSel=skuRoot+'input[placeholder="主色(必选)"]';
      const colorAdd=skuRoot+'.sell-color-item-container button.add';
      for(let i=0;i<skus.colors.length;i++){
        const cur=await p.evaluate(q=>[...document.querySelectorAll(q)].map(x=>x.value),colorSel);
        if(cur.length===i){
          await safeClick(p,'loc=css:'+colorAdd,{label:'增加颜色',stage:'sku-color',handOff:()=>task.handOff(),verifyAfter:async()=>{
            const len=await p.evaluate(q=>document.querySelectorAll(q).length,colorSel);
            return len>i?{status:'ready',value:len}:{status:'absent'};
          }});
        }
        if(cur[i]!==skus.colors[i]){
          await safeFill(p,`loc=css:${colorSel} >> nth=${i}`,skus.colors[i],{stage:'sku-color',handOff:()=>task.handOff(),readBack:async()=>{
            const ok=await p.evaluate(({q,i,v})=>document.querySelectorAll(q)[i]?.value===v,{q:colorSel,i,v:skus.colors[i]});
            return ok?{status:'ready',value:skus.colors[i]}:{status:'absent'};
          }});
        }
      }

      const sizeSel=skuRoot+'input[placeholder="请选择尺码"]';
      const sizeAdd=skuRoot+'.size-option-add-btn';
      for(let i=0;i<skus.sizes.length;i++){
        const cur=await p.evaluate(q=>[...document.querySelectorAll(q)].map(x=>x.value),sizeSel);
        if(cur.length===i){
          await safeClick(p,'loc=css:'+sizeAdd,{label:'增加尺码',stage:'sku-size',handOff:()=>task.handOff(),verifyAfter:async()=>{
            const len=await p.evaluate(q=>document.querySelectorAll(q).length,sizeSel);
            return len>i?{status:'ready',value:len}:{status:'absent'};
          }});
        }
        if(cur[i]!==skus.sizes[i]){
          await safeFill(p,`loc=css:${sizeSel} >> nth=${i}`,skus.sizes[i],{stage:'sku-size',handOff:()=>task.handOff(),readBack:async()=>{
            const ok=await p.evaluate(({q,i,v})=>document.querySelectorAll(q)[i]?.value===v,{q:sizeSel,i,v:skus.sizes[i]});
            return ok?{status:'ready',value:skus.sizes[i]}:{status:'absent'};
          }});
        }
        const remark=skus.sizeRemarks?.[skus.sizes[i]];
        if(remark){
          const rSel=`loc=css:${skuRoot}input[placeholder="规格备注"] >> nth=${i}`;
          await p.fill(rSel,remark);
          await p.press(rSel,'Tab');
        }
      }

      const initialGrid=await readSkus(p);
      if(initialGrid.rows.length!==skus.rows.length){
        throw new Error(`ENGINE_SKU_GRID_COUNT_MISMATCH:${initialGrid.rows.length}/${skus.rows.length}`);
      }

      const multiRoot='#sell-field-sku .sku-multi ';
      await p.fill('loc=css:'+multiRoot+'.batch-select input#skuPrice',String(basic.price));
      await p.click('loc=css:'+multiRoot+'.button-set .front > button:not([aria-haspopup])',{label:'批量填写SKU价格'});
      await wait(300);

      for(const r of initialGrid.rows){
        const match=skus.rows.find(x=>x.color===r.color&&x.size===normSize(r.size));
        if(!match)throw new Error(`ENGINE_SKU_ROW_UNMAPPED:${r.color}|${r.size}`);
        await p.fill('loc=css:'+r.selectors.qty,String(match.available));
        await p.press('loc=css:'+r.selectors.qty,'Tab');
        await p.fill('loc=css:'+r.selectors.code,match.code);
        await p.press('loc=css:'+r.selectors.code,'Tab');
      }
      verifiedSkus=await readSkus(p);
    }

    const skuDiff=[];
    for(const r of verifiedSkus.rows){
      const mRow=skus.rows.find(x=>x.color===r.color&&x.size===normSize(r.size));
      if(!mRow||r.code!==mRow.code||r.qty!==String(mRow.available)||Number(r.price)!==basic.price){
        skuDiff.push({color:r.color,size:r.size,got:{code:r.code,qty:r.qty,price:r.price},expected:mRow});
      }
    }
    if(skuDiff.length)throw new Error('ENGINE_SKU_READBACK_MISMATCH:'+JSON.stringify(skuDiff));
    logEvent('skusFilled',{count:verifiedSkus.rows.length,reused:skusAlreadyDone});
    {const paused=markStage('skus_filled');if(paused)return paused;}

    // 7. Bind main11, main34, transparent (requires 确定（1）!), whiteBg
    currentStage='guide_media_bound';
    const skippedMedia=[];
    for(const role of ['main11','main34','transparent','whiteBg']){
      const list=uploadReceipt.assets.filter(a=>a.role===role).sort((a,b)=>a.order-b.order);
      if(!list.length)continue;
      const tSpec=FORM_IMAGE_TARGETS[role];
      await p.evaluate(r=>{document.querySelector(r)?.scrollIntoView({block:'center',behavior:'instant'});},tSpec.root);
      await wait(150);

      const boundCount=await p.evaluate(({root,items})=>
        [...document.querySelectorAll(`${root} ${items} img, ${root} img`)].map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')&&!u.startsWith('data:image/svg')).length,
        {root:tSpec.root,items:tSpec.items}
      );
      if(boundCount>=list.length){
        logEvent('mediaRoleAlreadyBound',{role,boundCount});
        continue;
      }

      if(['transparent','whiteBg'].includes(role)){
        const slotVisible=await p.evaluate(sel=>{
          const el=document.querySelector(sel);
          if(!el)return false;
          const st=getComputedStyle(el);
          const rect=el.getBoundingClientRect();
          return st.display!=='none'&&st.visibility!=='hidden'&&rect.width>0&&rect.height>0;
        },`${tSpec.root} .drag-item:nth-child(1) .empty-container`);
        if(!slotVisible){
          skippedMedia.push({role,reason:'slot-hidden-in-dom'});
          continue;
        }
      }

      const isCounted=role==='transparent';
      let pickerOpen=false;
      for(const item of list){
        const cell=`${tSpec.root} .drag-item:nth-child(${item.order})`;
        if(!pickerOpen){
          await p.click(`loc=css:${cell} .empty-container`,{timeout:4500,label:`打开${role}选择器`});
          await selectFolderInPicker(p,folder,list);
          await filterGroupGallery({p,task,folder,assets:list,prefix:`${shortStyle}-${run6}-${role}-`,ctrl});
          pickerOpen=true;
        }
        const ref=await pickCardRef(p,task,item,`${role}-${item.order}`);
        await p.click(ref,{timeout:3500,label:`绑定${role}-${item.order}`});
        if(isCounted){
          const confirmBtn=`loc=role:button[name="确定（1）"]`;
          await p.waitForSelector(confirmBtn,{state:'visible',timeout:4500});
          await p.click(confirmBtn,{timeout:3500,label:`确认${role}-${item.order}`});
          try{
            await p.waitForFunction(({root,key})=>{
              const imgs=[...document.querySelectorAll(`${root} img`)].map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')&&!u.startsWith('data:image/svg'));
              return imgs.some(u=>!key||u.includes(key))||imgs.length>=1;
            },{root:tSpec.root,key:item.key||''},{timeout:5000});
          }catch{
            throw new Error(`ENGINE_TRANSPARENT_BIND_FAILED:${item.name}`);
          }
          pickerOpen=false;
        }else{
          await wait(250);
        }
      }
      if(!isCounted){
        const labelRoot=role==='transparent'?'#sell-field-guideImageGroup':tSpec.root;
        await p.click(`loc=css:${labelRoot} .sell-component-info-wrapper-label`,{timeout:3000,label:`收起${role}选择器`}).catch(()=>{});
        if(p.keyboard?.press)await p.keyboard.press('Escape').catch(()=>{});
        await wait(200);
      }
    }
    {const paused=markStage('guide_media_bound',{skippedMedia});if(paused)return paused;}

    // 8. Bind SKU color images (idempotent)
    currentStage='sku_images_bound';
    const skuAssets=uploadReceipt.assets.filter(a=>a.role==='sku');
    if(skuAssets.length){
      const existingSkuImgs=await p.evaluate(root=>
        [...document.querySelectorAll(`${root} .sell-color-item-container > div .sell-color-option-image-entry img`)]
          .map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')).length,
        FORM_IMAGE_TARGETS.sku.root
      );
      if(existingSkuImgs<skuAssets.length){
        await p.evaluate(()=>{document.querySelector('#sell-field-saleProp')?.scrollIntoView({block:'center',behavior:'instant'});});
        await p.click('loc=css:#sell-field-saleProp .sell-color-item-container > div:nth-child(1) .sell-color-option-image-entry',{timeout:4000,label:'打开颜色图菜单'});
        const batchBtn='loc=css:.sell-color-option-image-dropdown[aria-hidden="false"] .dropdown-section:first-child .dropdown-image-item';
        await p.waitForSelector(batchBtn,{state:'visible',timeout:4000});
        await p.click(batchBtn,{timeout:3500,label:'批量填充规格主图'});
        await selectFolderInPicker(p,folder,skuAssets);
        await filterGroupGallery({p,task,folder,assets:skuAssets,prefix:`${shortStyle}-${run6}-sku-`,ctrl});
        for(const item of skuAssets){
          const rs=await p.evaluate(readSkuPictureDialog);
          const row=rs.find(x=>x.color===item.color);
          if(!row)throw new Error('ENGINE_SKU_DIALOG_COLOR_MISSING:'+item.color);
          if(!row.selected){
            await p.click(`loc=css:[role=dialog] .sku-list li.sku-item:nth-child(${row.index}) .sku-image-container`,{timeout:3000,label:`选择颜色行 ${item.color}`});
          }
          const ref=await pickCardRef(p,task,item,`sku-${item.color}`);
          await p.click(ref,{timeout:3500,label:`绑定颜色图 ${item.color}`});
          await wait(200);
        }
        await p.click('loc=css:[role=dialog] .next-btn-primary',{timeout:3500,label:'确认SKU颜色图'});
        await wait(300);
      }
    }
    {const paused=markStage('sku_images_bound');if(paused)return paused;}

    // 9. Bind detail images (idempotent: skip if already bound)
    currentStage='detail_bound';
    const detailAssets=uploadReceipt.assets.filter(a=>a.role==='detail').sort((a,b)=>a.order-b.order);
    if(detailAssets.length){
      const existingDetail=await p.evaluate(readNativeDetailDom,FORM_IMAGE_TARGETS.detail);
      if((existingDetail.blocks?.length??0)<detailAssets.length){
        await p.evaluate(()=>{document.querySelector('#sell-field-descRepublicOfSell')?.scrollIntoView({block:'center',behavior:'instant'});});
        await p.click('loc=css:#sell-field-descRepublicOfSell [data-type="pic"]',{timeout:4500,label:'打开详情图选择器'});
        await selectFolderInPicker(p,folder,detailAssets.slice(0,5));
        await filterGroupGallery({p,task,folder,assets:detailAssets,prefix:`${shortStyle}-${run6}-detail-`,ctrl});
        for(let j=0;j<detailAssets.length;j++){
          const item=detailAssets[j];
          const ref=await pickCardRef(p,task,item,`detail-${j+1}`);
          await p.click(ref,{timeout:3500,label:`勾选详情图 ${j+1}`});
          await p.waitForSelector(`loc=role:button[name="确定（${j+1}）"]`,{state:'visible',timeout:4500});
        }
        await p.click(`loc=role:button[name="确定（${detailAssets.length}）"]`,{timeout:4500,label:'插入详情图'});
        await wait(500);
      }
    }
    {const paused=markStage('detail_bound');if(paused)return paused;}

    // 10. Bind certificate / wash-label image (tag, idempotent)
    currentStage='certificate_bound';
    let certificateResult=checkpoint?.certificateResult||{bound:false,mode:media.certificateBinding?.mode||'none'};
    const existingTagCount=await p.evaluate(root=>
      [...document.querySelectorAll(`${root} img`)].map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')).length,
      FORM_IMAGE_TARGETS.tag.root
    );
    if(existingTagCount>=1){
      certificateResult={bound:true,mode:media.certificateBinding?.mode||'existing',name:media.certificateBinding?.name||null,outcome:'already-bound'};
    }else if(media.certificateBinding?.mode==='store-default'){
      const cleanStrayFrames=async()=>{
        const state=await p.evaluate(()=>{
          const vis=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).display!=='none';
          const certFrames=[...document.querySelectorAll('.tmall-o-images-media-popup iframe')].filter(vis);
          const strayFrames=[...document.querySelectorAll('iframe[src*="sucai.wangpu.taobao.com"]')].filter(e=>vis(e)&&!e.closest('.tmall-o-images-media-popup'));
          if(certFrames.length===1)certFrames[0].scrollIntoView({block:'center',behavior:'instant'});
          return {certCount:certFrames.length,strayCount:strayFrames.length};
        });
        if(state.strayCount>0){
          if(p.keyboard?.press)await p.keyboard.press('Escape').catch(()=>{});
          await p.click(`loc=css:${FORM_IMAGE_TARGETS.tag.root} .sell-component-info-wrapper-label`).catch(()=>{});
          await wait(300);
        }
        return state;
      };
      await p.evaluate(r=>{document.querySelector(r)?.scrollIntoView({block:'center',behavior:'instant'});},FORM_IMAGE_TARGETS.tag.root);
      await wait(250);
      await cleanStrayFrames();
      const certPage=new Proxy(p,{
        get(target,prop){
          if(prop==='label')return null;
          const v=target[prop];
          return typeof v==='function'?v.bind(target):v;
        },
      });
      const outcome=await bindTrialCertificate({
        p:certPage,
        task,
        guard:ctrl,
        certificate:media.certificateBinding,
        report:ev=>logEvent('certificate',ev),
      });
      certificateResult={bound:true,mode:'store-default',name:media.certificateBinding.name,outcome};
    }else if(media.certificateBinding?.mode==='uploaded'){
      const tagItem=uploadReceipt.assets.find(a=>a.role==='tag');
      if(tagItem){
        await p.evaluate(r=>{document.querySelector(r)?.scrollIntoView({block:'center',behavior:'instant'});},FORM_IMAGE_TARGETS.tag.root);
        await p.click(`loc=css:${FORM_IMAGE_TARGETS.tag.root} ${FORM_IMAGE_TARGETS.tag.open}`,{timeout:4500,label:'打开吊牌水洗唛选择器'});
        await selectFolderInPicker(p,folder,[tagItem]);
        await filterGroupGallery({p,task,folder,assets:[tagItem],prefix:`${shortStyle}-${run6}-tag-`,ctrl});
        const ref=await pickCardRef(p,task,tagItem,'tag-1');
        await p.click(ref,{timeout:3500,label:'绑定吊牌水洗唛图'});
        certificateResult={bound:true,mode:'uploaded',name:tagItem.name};
      }
    }
    {const paused=markStage('certificate_bound',{certificateResult});if(paused)return paused;}

    // 11. Fill & save size chart drawer (drawer-only save, never product save)
    currentStage='size_chart_saved';
    let sizeChartResult=checkpoint?.sizeChartResult||{saved:false,status:sizeChart?.status||'missing',source:sizeChart?.source||'none'};
    if(!completedStages.has('size_chart_saved')&&sizeChart?.status==='complete'){
      await p.evaluate(()=>{document.querySelector('#sell-field-sizeMapping')?.scrollIntoView({block:'center',behavior:'instant'});});
      await wait(150);
      const scRes=await applyUniversalSizeChart({
        p,
        task,
        assertScope:ctrl,
        sizeChart,
        approval:'save-size-drawer-only',
      });
      sizeChartResult=scRes;
    }
    {const paused=markStage('size_chart_saved',{sizeChartResult});if(paused)return paused;}

    // 12. Final readback & screenshots (attributes + overview)
    currentStage='finalized';
    const readback=await p.evaluate(T=>{
      const val=id=>document.querySelector(`#sell-field-${id} input:not([type])`)?.value??null;
      const mediaRead={};
      for(const role of ['main11','main34','transparent','whiteBg','tag']){
        const q=T[role];
        mediaRead[role]=[...document.querySelectorAll(`${q.root} ${q.items} img, ${q.root} img`)]
          .map(i=>i.currentSrc||i.src)
          .filter(u=>u&&!u.includes('.svg')&&!u.startsWith('data:image/svg'));
      }
      mediaRead.sku=[...document.querySelectorAll(`${T.sku.root} .sell-color-item-container > div`)].map(r=>({
        color:r.querySelector('input')?.value||null,
        urls:[...r.querySelectorAll('.sell-color-option-image-entry img')].map(i=>i.currentSrc||i.src).filter(Boolean),
      }));
      return {
        epoch:performance.timeOrigin,
        title:val('title'),
        shoppingTitle:val('shopping_title'),
        outerId:val('outerId'),
        price:val('price'),
        media:mediaRead,
      };
    },FORM_IMAGE_TARGETS);

    const requiredBlank=await p.evaluate(auditRequiredBlankInDom);
    const detailDom=await p.evaluate(readNativeDetailDom,FORM_IMAGE_TARGETS.detail);

    await p.evaluate(()=>{document.querySelector('#sell-field-catProp')?.scrollIntoView({block:'start',behavior:'instant'});});
    await wait(150);
    await p.screenshot({path:paths.attrScreenshotFile});

    await p.evaluate(()=>{document.querySelector('#sell-field-sku .sell-sku-thead')?.scrollIntoView({block:'center',behavior:'instant'});});
    await wait(150);
    await p.screenshot({path:paths.screenshotFile});

    const receipt={
      kind:'universal-listing-preview-v1',
      runId,
      resumed,
      completedStages:[...completedStages,'finalized'],
      spaceId,
      spaceName:resolvedSpaceName,
      pageLabel:'p1',
      epoch:readback.epoch,
      finalizedAtMs:Date.now(),
      elapsedMs:Date.now()-startedAt,
      savedProduct:false,
      warehouse:false,
      published:false,
      storeName:meta.storeName,
      warehouseName:meta.warehouseName,
      feishuStyle:meta.feishuStyle,
      qianniuStyle:meta.qianniuStyle,
      packMode:meta.packMode,
      title:readback.title,
      shoppingTitle:readback.shoppingTitle,
      outerId:readback.outerId,
      price:readback.price,
      attributes:attrResult.applied,
      skippedAttributes:attrResult.skipped,
      skippedMedia,
      skuCount:verifiedSkus.rows.length,
      diff:skuDiff,
      images:{
        folder,
        main11:readback.media.main11.length,
        main34:readback.media.main34.length,
        transparent:readback.media.transparent.length,
        whiteBg:readback.media.whiteBg.length,
        tag:readback.media.tag.length,
        skuColors:readback.media.sku.filter(x=>x.urls.length===1).length,
        detailBlocks:detailDom.blocks?.length??0,
      },
      certificateResult,
      sizeChart:sizeChartResult,
      requiredBlank,
      specFile:paths.specFile,
      uploadReceiptFile:paths.uploadReceiptFile,
      checkpointFile:cpFile,
      attrScreenshot:paths.attrScreenshotFile,
      screenshot:paths.screenshotFile,
      screenshotSha256:sha256File(paths.screenshotFile),
    };
    fs.writeFileSync(paths.receiptFile,JSON.stringify(receipt,null,2),'utf8');
    markStage('finalized',{status:'completed'});
    logEvent('UNIVERSAL_LISTING_DONE',receipt);

    if(autoFinish){
      await task.finish({keep:['p1']});
    }
    return receipt;
  }catch(err){
    cpState.status='failed';
    cpState.lastFailedStage=currentStage;
    cpState.lastError=err?.message||String(err);
    cpState.updatedAt=new Date().toISOString();
    writeCheckpoint(cpFile,cpState);
    throw err;
  }
}

/**
 * Style-agnostic listing engine executing any standardized ListingSpec JSON.
 * Never saves, warehouses, or publishes the product.
 */
export async function runUniversalListingEngine(api,{
  spec,
  runId=randomUUID().replaceAll('-','').slice(0,12),
  autoFinish=false,
}={}){
  validateListingSpecForEngine(spec);
  const startedAt=Date.now();
  const {meta}=spec;
  const paths=scopedPaths(meta.qianniuStyle,runId);
  const date=new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Shanghai'}).format(new Date());
  const spaceName=`${meta.qianniuStyle} ${meta.packMode==='single'?'单件':'组合'}试填 ${date} ${runId}`;
  if((await api.listTaskSpaces()).some(x=>x.name===spaceName))throw new Error('ENGINE_RUN_ALREADY_EXISTS');

  const task=await api.taskSpace(spaceName);
  const p=task.page('p1'),m=await task.newPage(),e=await task.newPage();
  const spaceId=task.spaceId;
  logEvent('workspace',{spaceId,spaceName,qianniuStyle:meta.qianniuStyle});

  const ctrl=async()=>{
    const rows=(await api.listTaskSpaces()).filter(x=>x.id===spaceId||x.name===spaceName);
    if(rows.length!==1||rows[0].id!==spaceId||rows[0].ownership!=='agent')throw new Error('WORKSPACE_CONTROL_CHANGED');
  };

  try{
    await Promise.all([
      p.goto(CATEGORY_URL,{waitUntil:'domcontentloaded',timeout:12000}),
      m.goto(MATERIAL_URL,{waitUntil:'domcontentloaded',timeout:12000}),
      e.goto(ERP_URL,{waitUntil:'domcontentloaded',timeout:12000}),
    ]);
    return await executeListingSpecOnOpenPages({task,p,m,ctrl,spec,runId,paths,spaceName,startedAt,autoFinish});
  }catch(err){
    logEvent('UNIVERSAL_LISTING_ERROR',{message:err?.message||String(err),code:err?.code||null,spaceId});
    throw err;
  }
}
