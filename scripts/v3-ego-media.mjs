import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {assetUploadName} from './v3-assets.mjs';
import {inspectAsset} from './v3-sources.mjs';
import {ROOT,assertBoundary,atomicJson} from './v3-state.mjs';
import {bindMain11InOnePicker} from './v3-main11-media.mjs';
import {hash,requireGate,GateError,styleKey} from './v3-core.mjs';
import {createNativeDetailsAdapter,nativeDetailPlan,readNativeDetailDom,auditNativeDetailBlocks} from './v3-native-details.mjs';

const dq=v=>JSON.stringify(String(v));
export const FORM_IMAGE_TARGETS=Object.freeze({
  main11:{root:'#sell-field-mainImagesGroup',items:'.image-list .drag-item',open:'.empty-container'},
  main34:{root:'#sell-field-threeToFourImages',items:'.image-list .drag-item',open:'.empty-container'},
  transparent:{root:'#sell-field-guideImageGroup #struct-whiteBgImage',items:'.image-list .drag-item',open:'.empty-container'},
  whiteBg:{root:'#sell-field-yinHeWhiteBgImage',items:'.image-list .drag-item',open:'.empty-container'},
  sku:{root:'#sell-field-saleProp',items:'.sell-component-common-sale-props-option-item',open:'.sell-color-option-image-entry',byColor:true},
  long:{root:'#sell-field-guideImageGroup #struct-verticalImage',items:'.image-list .drag-item',open:'.empty-container'},
  detail:{root:'#sell-field-descRepublicOfSell',items:'[class^="panel_edit_content-"] > *',open:'[data-type="pic"]',append:true},
  tag:{root:'#sell-field-diaopai',items:'.tmall-o-image',open:'button.invoke-media-btn',openOutside:true}
});
export function canonicalMediaUrl(value){
  if(!value)return null;
  try{const u=new URL(value,'https://img.alicdn.com');
    if(!['http:','https:'].includes(u.protocol))return null;
    // CDN thumbnail suffixes identify the same uploaded image. Never strip a
    // product basename or the original extension; external host remains scoped.
    const pathname=u.pathname.replace(/\.(jpg|jpeg|png|webp)_(?:\d+x\d+|\d+x\d+q\d+)[^/]*$/i,'.$1');
    return u.hostname.toLowerCase()+pathname;
  }catch{return null;}
}
export function mediaGuard(ctx,now=Date.now){
  if(ctx?.signal?.aborted)throw Object.assign(new GateError('MEDIA_ABORTED'),{executionStopped:true,notApplied:true});
  if(ctx?.deadlineAt&&now()>=ctx.deadlineAt)throw Object.assign(new GateError('MEDIA_DEADLINE'),{executionStopped:true,notApplied:true});
  return Math.max(1,Math.min(6500,ctx?.deadlineAt?ctx.deadlineAt-now():6500));
}
export function auditMediaSnapshot(snapshot,folder,names=[]){
  const lines=String(snapshot).split(/\r?\n/),i=lines.findIndex(l=>l.includes('Breadcrumb'));
  const inFolder=i>=0&&lines.slice(i,i+14).some(l=>l.trim()==='text '+dq(folder));
  const observed=new Set(lines.flatMap(l=>{const s=l.trim();if(!s.startsWith('text '))return [];try{return [JSON.parse(s.slice(5))];}catch{return [];}}));
  return {inFolder,known:names.filter(n=>observed.has(n)),unknown:names.filter(n=>!observed.has(n)),empty:observed.has('暂无图片')};
}
export function matchMaterialRows(assets,rows,{aliases=[]}={}){
  return assets.map(a=>{
    const name=assetUploadName(a),found=rows.filter(r=>r.name===name||aliases.some(alias=>
      alias.expectedName===name&&alias.sha256===a.sha256&&alias.serverName===r.name&&
      alias.materialId===r.id&&alias.evidence&&canonicalMediaUrl(alias.url)===canonicalMediaUrl(r.url)));
    requireGate(found.length<=1,'MEDIA_NAME_AMBIGUOUS',[name]);
    const r=found[0];return r?{...r,serverName:r.name,name,slot:a.slot,sha256:a.sha256,urlKey:canonicalMediaUrl(r.url),id:r.id||'url:'+canonicalMediaUrl(r.url)}:null;
  }).filter(Boolean);
}
export function newMaterialFolderReady(){
  const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
  const dialogs=[...document.querySelectorAll('[role=dialog]')].filter(e=>visible(e)&&[...e.querySelectorAll('[role=heading],.next-dialog-header')].some(h=>h.innerText.trim()==='新建文件夹'));
  if(dialogs.length!==1)return false;
  return [...dialogs[0].querySelectorAll('input[aria-label="Large"]')]
    .filter(e=>visible(e)&&!e.disabled&&!e.readOnly).length===1;
}
export function uploadResultReady({count,folder,names=[]}){
  const dialogs=[...document.querySelectorAll('[role=dialog]')].filter(e=>e.getClientRects().length);
  const matching=dialogs.filter(d=>{
    const title=d.querySelector('[role=heading],.next-dialog-header')?.innerText.trim();
    if(!['上传素材','上传结果'].includes(title))return false;
    const folderValue=d.querySelector('input#dir')?.getAttribute('aria-valuetext');
    if(folderValue!==folder&&!String(d.innerText).split(/\r?\n/).some(line=>line.trim()===folder))return false;
    const text=String(d.innerText);
    const found=[...text.matchAll(/(\d+)\s*个文件上传成功/g)];
    const presented=new Set(text.split(/\r?\n/).map(x=>x.trim()));
    for(const e of d.querySelectorAll?.('[title],[aria-label]')||[]){
      for(const key of ['title','aria-label'])presented.add(e.getAttribute(key)?.trim());
    }
    return found.length===1&&Number(found[0][1])===count&&new Set(names).size===names.length&&names.every(n=>presented.has(n));
  });
  return matching.length===1;
}
export function materialCheckboxRef(snapshot,name){
  const lines=String(snapshot).split(/\r?\n/);
  const indentOf=line=>line.match(/^\s*/)[0].length;
  const matches=lines.flatMap((line,i)=>{
    if(line.trim()!=='text '+dq(name))return [];
    let next=i+1;while(next<lines.length&&!lines[next].trim())next++;
    // Searchbox values and hover tooltips repeat the exact filename. Only the
    // actual card has its dimensions as the next same-level visible text.
    if(next>=lines.length||indentOf(lines[next])!==indentOf(line)||!/^text "\d+x\d+"$/.test(lines[next].trim()))return [];
    return [i];
  });
  requireGate(matches.length===1,'MEDIA_PICKER_FILENAME_AMBIGUOUS',[name]);
  const end=matches[0],indent=indentOf(lines[end]);let parent=-1;
  for(let i=end-1;i>=0;i--)if(lines[i].trim()&&indentOf(lines[i])<indent){parent=i;break;}
  requireGate(parent>=0&&/^container(?:\s|$)/.test(lines[parent].trim()),'MEDIA_PICKER_CARD_CONTAINER_MISSING',[name]);
  const parentIndent=indentOf(lines[parent]),start=Math.max(parent+1,end-20);
  const candidates=lines.slice(start,end).flatMap(line=>{
    const flags=line.replace(/(?:disabled|hidden)=false/g,'');
    if(indentOf(line)<=parentIndent||!/^checkbox\b/.test(line.trim())||/\b(?:disabled|hidden)\b/.test(flags))return [];
    // Count recognized controls even when this snapshot did not supply a usable ref.
    const ref=line.match(/\[ref=(\d+)\]/)?.[1];return [ref?'@'+ref:null];
  });
  if(candidates.length!==1||!candidates[0])throw Object.assign(new GateError('MEDIA_PICKER_CHECKBOX_AMBIGUOUS',[name]),
    {checkboxCount:candidates.length});
  return candidates[0];
}
export function readFormImageDom({targets,assets}){
  const visible=e=>e&&e.getClientRects().length>0;
  return assets.map(a=>{
    const t=targets[a.role];if(!t)return {slot:a.slot,unsupported:true};
    const root=document.querySelector(t.root);if(!visible(root))return {slot:a.slot,unavailable:true};
    const items=[...root.querySelectorAll(t.items)],index=t.byColor?items.findIndex(e=>e.querySelector('.color-dropdown-input input')?.value===a.color):a.order-1;
    const item=items[index];
    if(t.byColor&&!item)return {slot:a.slot,unavailable:true,reason:'COLOR_ROW_NOT_FOUND'};
    const images=item?[...item.querySelectorAll('img')].filter(visible):[];
    const urls=images.map(x=>x.currentSrc||x.src).filter(x=>x&&!x.includes('.svg'));
    const openSelector=t.byColor?'loc=css:#sell-field-saleProp .sell-color-item-container > div:nth-child('+(index+1)+') .sell-color-option-image-entry':null;
    return {slot:a.slot,role:a.role,order:a.order,count:items.length,urls,empty:!urls.length,openSelector};
  });
}
function fileIO(receiptFile,roots){
  assertBoundary(receiptFile);
  return {
    load:()=>fs.existsSync(receiptFile)?JSON.parse(fs.readFileSync(receiptFile,'utf8')):null,
    save:s=>atomicJson(receiptFile,s),
    stageNative:plan=>plan.files.map(a=>{
      const fresh=inspectAsset(a.path,roots);requireGate(fresh.sha256===a.sha256&&fresh.width===a.width&&fresh.height===a.height,'ASSET_CHANGED',[a.slot]);
      const file=path.join(ROOT,'runtime','v3','media-stage',hash(receiptFile).slice(0,16),'native-details',plan.id.slice(0,20),a.name);
      assertBoundary(file);fs.mkdirSync(path.dirname(file),{recursive:true});
      if(!fs.existsSync(file)){assertBoundary(file);fs.copyFileSync(a.path,file,fs.constants.COPYFILE_EXCL);}
      requireGate(hash(fs.readFileSync(file))===a.sha256,'MEDIA_STAGE_HASH_MISMATCH',[a.slot]);
      return {...a,stagedPath:file};
    }),
    stage:assets=>assets.map(a=>{
      const fresh=inspectAsset(a.path,roots);requireGate(fresh.sha256===a.sha256,'ASSET_CHANGED',[a.slot]);
      const file=path.join(ROOT,'runtime','v3','media-stage',hash(receiptFile).slice(0,16),assetUploadName(a));
      assertBoundary(file);fs.mkdirSync(path.dirname(file),{recursive:true});
      if(!fs.existsSync(file)){assertBoundary(file);fs.copyFileSync(a.path,file,fs.constants.COPYFILE_EXCL);}
      requireGate(hash(fs.readFileSync(file))===a.sha256,'MEDIA_STAGE_HASH_MISMATCH',[a.slot]);
      return {...a,stagedPath:file,name:assetUploadName(a)};
    })
  };
}
// DOM reader for the observed standalone picture-space view. Selector dialogs
// inside a cross-origin frame may supply readCatalog/selectMaterial hooks using
// the same normalized rows contract; no private page state or direct APIs.
export async function readVisibleMediaCatalog(page,{folder,names,ctx,now=Date.now}){
  mediaGuard(ctx,now);const snapshot=String(await page.snapshot({scope:'full_page'}));mediaGuard(ctx,now);
  const audit=auditMediaSnapshot(snapshot,folder,names);
  const data=await page.evaluate(()=>{
    const visible=e=>e.getClientRects().length>0;
    // Grounded in media-folder-dom.json (2026-12-02), including the real
    // material ID. The first generic img would otherwise pick an action icon.
    const cards=[...document.querySelectorAll('div[class*="PicturesShow_main-document-show"][id]')].filter(visible);
    const rows=cards.map(card=>{const node=card.querySelector('span[class*="PicturesShow_tooltipText"]');
      const img=card.querySelector('div[class*="PicturesShow_pic_imgBox"] img');
      return {name:node?.textContent.trim(),url:img?.currentSrc||img?.src,id:card.id};
    }).filter(r=>r.name&&r.url);
    const text=document.body.innerText;
    const total=text.match(/共\s*(\d+)\s*(?:张|条|个)/);
    const next=[...document.querySelectorAll('button,[role=button]')].filter(visible).find(e=>/下一页|next page/i.test((e.getAttribute('aria-label')||'')+' '+e.innerText));
    const grid=document.querySelector('[class*="PicturesShow_main-document__"]');
    const busy=[...document.querySelectorAll('[aria-busy=true],.next-loading-tip')].some(visible);
    const pagination=document.querySelector('[class*="pagination"],[class*="Pagination"]');
    const more=[...document.querySelectorAll('button,[role=button]')].filter(visible).some(e=>/加载更多|load more/i.test(e.innerText));
    const virtual=grid?.querySelector('[aria-rowcount],[class*=virtual],[class*=Virtual]');
    return {rows,busy,total:total?Number(total[1]):null,hasNext:next?!(next.disabled||next.getAttribute('aria-disabled')==='true'):null,
      renderedUnpaginated:!!grid&&!next&&!pagination&&!more&&!virtual&&cards.length===rows.length&&rows.length>0};
  });mediaGuard(ctx,now);
  // A disabled next arrow can be the last page, not a complete directory.
  // A just-created grid with zero cards is not evidence of absence.
  const empty=data.rows.length===0&&(audit.empty||data.total===0);
  return {...data,inFolder:audit.inFolder,empty,complete:!data.busy&&(empty||
    (data.total!==null?data.hasNext!==true&&data.rows.length===data.total:data.renderedUnpaginated)),coverage:'rendered-grid',snapshot};
}
export function mediaCatalogReady(){
  const visible=e=>e.getClientRects().length>0;
  if([...document.querySelectorAll('[aria-busy=true],.next-loading-tip')].some(visible))return false;
  return [...document.querySelectorAll('div[class*="PicturesShow_main-document-show"][id]')].some(e=>visible(e)&&
    e.querySelector('span[class*="PicturesShow_tooltipText"]')?.textContent.trim()&&
    e.querySelector('div[class*="PicturesShow_pic_imgBox"] img')?.src)||
    String(document.body.innerText).split(/\r?\n/).some(x=>x.trim()==='暂无图片'||/^共\s*0\s*(张|条|个)$/.test(x.trim()));
}
export function mediaCatalogHasBatch(names){
  const visible=e=>e.getClientRects().length>0;
  if([...document.querySelectorAll('[aria-busy=true],.next-loading-tip')].some(visible))return false;
  const observed=new Map();
  for(const card of document.querySelectorAll('div[class*="PicturesShow_main-document-show"][id]')){
    if(!visible(card))continue;
    const name=card.querySelector('span[class*="PicturesShow_tooltipText"]')?.textContent.trim();
    if(name&&card.querySelector('div[class*="PicturesShow_pic_imgBox"] img')?.src)
      observed.set(name,(observed.get(name)||0)+1);
  }
  return names.every(name=>observed.get(name)===1);
}
export function createMediaAdapter(options){
  const {formPage,mediaPage,storeName,roots}=options;
  requireGate(formPage&&mediaPage&&storeName&&Array.isArray(roots),'MEDIA_ADAPTER_CONFIG');
  const now=options.now||Date.now;
  const io=options.io||fileIO(options.receiptFile,roots);
  const targets={...FORM_IMAGE_TARGETS,...(options.targets||{})};
  const readCatalog=options.readCatalog||readVisibleMediaCatalog;
  let state=io.load()||{schemaVersion:3,storeName,style:null,folder:null,uploads:[],bindings:[],queue:[]};
  requireGate(state.schemaVersion===3&&state.storeName===storeName,'MEDIA_RECEIPT_STORE_MISMATCH');
  const aliases=[...(state.serverNameAliases||[]),...(options.serverNameAliases||[])];
  for(const alias of aliases)requireGate(alias.expectedName&&alias.serverName&&/^[a-f0-9]{64}$/.test(alias.sha256||'')&&
    alias.materialId&&alias.evidence&&canonicalMediaUrl(alias.url),'MEDIA_ALIAS_EVIDENCE_MISSING');
  state.serverNameAliases=[...new Map(aliases.map(a=>[a.expectedName,a])).values()];
  const optionalRoles=new Set(options.optionalRoles||['whiteBg','long']);
  const optionalAsset=a=>a?.required!==true&&!(options.requiredRoles||[]).includes(a?.role)&&(a?.optional===true||optionalRoles.has(a?.role));
  const persist=()=>io.save(structuredClone(state));
  function scopedImageState(b,values){
    return {snapshotVersion:1,storeName,style:b.style,taskId:b.taskId||null,folder:state.folder,observedAt:now(),
      materials:[],bindings:[],queue:[],unsupportedSlots:[],optionalUnsupportedSlots:[],unverifiedRemote:[],...values};
  }
  function reusableImageState(b,ctx,{forUpload=false}={}){
    if(ctx?.verificationPolicy!=='stage-boundary')return null;
    const s=ctx.imageState;
    if(!s||s.snapshotVersion!==1||s.storeName!==storeName||s.style!==b.style||s.folder!==state.folder||
      (s.taskId||null)!==(b.taskId||null)||!Number.isFinite(s.observedAt)||s.observedAt>now()||
      now()-s.observedAt>(options.snapshotMaxAgeMs||300000)||!Array.isArray(s.materials)||
      !Array.isArray(s.bindings)||!Array.isArray(s.queue)||(forUpload&&s.catalogComplete!==true))return null;
    if([...s.queue,...state.queue].some(q=>['pending','uploading','unknown'].includes(q.status)))return null;
    for(const m of s.materials){
      if(m.verified!==true||!m.id||!m.urlKey||!b.assets.some(a=>a.sha256===m.sha256)||
        !state.uploads.some(u=>u.verified===true&&u.sha256===m.sha256&&u.name===m.name&&u.id===m.id&&u.urlKey===m.urlKey))return null;
    }
    return structuredClone(s);
  }
  function identity(b){
    const style=styleKey(b.style);requireGate(b.store?.name===storeName,'MEDIA_STORE_MISMATCH');
    if(state.style)requireGate(state.style===style,'MEDIA_RECEIPT_STYLE_MISMATCH');
    state.style=style;state.folder='测试款-'+style;
    for(const a of b.assets)requireGate(a.style===style&&a.confirmed===true&&a.semanticEvidence&&!a.hold,'MEDIA_ASSET_UNCONFIRMED',[a.slot]);
    return state.folder;
  }
  async function read(fn,ctx){mediaGuard(ctx,now);const v=await fn();mediaGuard(ctx,now);return v;}
  async function write(fn,ctx){mediaGuard(ctx,now);try{const v=await fn();mediaGuard(ctx,now);return v;}catch(e){
    // Browser methods have no cancellation contract. Never replay an uncertain
    // file selection or picker click merely because the engine deadline fired.
    throw Object.assign(e,{notApplied:false,mayHaveLateEffects:true,executionStopped:false});
  }}
  async function openFolder(b,create,ctx){
    const folder=identity(b),p=mediaPage;
    if(options.openFolder)return read(()=>options.openFolder(p,{folder,storeName,create,ctx}),ctx);
    const snap=await read(()=>p.snapshot({scope:'full_page'}),ctx);
    requireGate(String(snap).includes(storeName),'MEDIA_STORE_UNVERIFIED');
    if(!String(snap).includes('name='+dq(folder))&&!auditMediaSnapshot(snap,folder).inFolder){
      if(!create)return false;
      // Late, known welcome/quality dialogs can arrive after the first folder read.
      if(options.beforeCreateFolder)await read(()=>options.beforeCreateFolder(ctx),ctx);
      if(!String(snap).includes('dialog '+dq('新建文件夹')))
        await write(()=>p.click('loc=role:button[name="新建文件夹"]',{label:'新建本款专用素材文件夹',timeout:mediaGuard(ctx,now)}),ctx);
      ctx.onStep?.({operation:'await-new-material-folder-name-input'});
      try{await read(()=>p.waitForFunction(newMaterialFolderReady,undefined,{timeout:mediaGuard(ctx,now)}),ctx);}
      catch(e){throw Object.assign(e,{code:e.code||'MEDIA_FOLDER_NAME_INPUT_NOT_READY'});}
      await write(()=>p.fill('loc=css:div[role=dialog] input[aria-label="Large"]',folder),ctx);
      const after=String(await read(()=>p.snapshot({scope:'full_page'}),ctx)).split(/\r?\n/);
      const j=after.findIndex(l=>l.includes('dialog '+dq('新建文件夹')));
      const refs=after.slice(j,j+44).flatMap((l,k,ls)=>ls[k+1]?.trim()==='text '+dq('确定')&&l.includes('button')?[l.match(/\[ref=(\d+)/)?.[1]]:[]).filter(Boolean);
      requireGate(refs.length===1,'MEDIA_FOLDER_CONFIRM_AMBIGUOUS');
      await write(()=>p.click('@'+refs[0],{label:'确认创建素材文件夹',timeout:mediaGuard(ctx,now)}),ctx);
    }
    const selector='loc=role:treeitem[name='+dq(folder)+']';
    await read(()=>p.waitForSelector(selector,{state:'visible',timeout:mediaGuard(ctx,now)}),ctx);
    await write(()=>p.click(selector,{label:'进入本款专用素材文件夹',timeout:mediaGuard(ctx,now)}),ctx);
    return true;
  }
  async function catalog(b,ctx,expected=[]){
    const names=[...new Set(b.assets.map(assetUploadName))];
    const scan=()=>read(()=>readCatalog(mediaPage,{folder:state.folder,names,ctx,now}),ctx);
    let c=await scan();
    const needsBatch=expected.length>0&&c.hasNext!==true&&(!c.inFolder||c.busy||
      !expected.every(name=>c.rows.filter(r=>r.name===name).length===1));
    if(!options.readCatalog&&(needsBatch||!c.inFolder||(!c.complete&&(c.busy||c.rows.length===0)))){
      ctx.onStep?.({operation:needsBatch?'await-material-batch-catalog':'await-material-catalog-ready'});
      try{await read(()=>mediaPage.waitForFunction(needsBatch?mediaCatalogHasBatch:mediaCatalogReady,
        needsBatch?expected:undefined,{timeout:mediaGuard(ctx,now)}),ctx);}
      catch(e){throw Object.assign(e,{code:e.code||(needsBatch?'MEDIA_UPLOAD_READBACK_INCOMPLETE':'MEDIA_CATALOG_NOT_READY')});}
      c=await scan();
    }
    requireGate(c.inFolder===true,'MEDIA_FOLDER_UNVERIFIED');return c;
  }
  function attest(b,c){
    const matched=matchMaterialRows(b.assets,c.rows||[],{aliases:state.serverNameAliases}),materials=[];
    const scope={storeName,style:b.style,folder:state.folder,taskId:b.taskId||null};
    // Evaluate the whole batch against the current directory before accepting a
    // single new receipt. Incomplete pages, aliases, and duplicate names/IDs
    // cannot prove a new batch. Retain unresolved intent rather than resending.
    const provedBatches=new Set();
    for(const batch of state.uploadBatches||[]){
      if(!state.queue.some(q=>q.batchId===batch.id)||c.inFolder!==true||c.complete!==true||
        !Object.keys(scope).every(k=>batch.scope?.[k]===scope[k]))continue;
      const names=batch.files.map(f=>f.name),result=batch.result;
      if(!result||result.count!==names.length||new Set(names).size!==names.length||
        result.at<batch.dispatchedAt||result.names?.length!==names.length||
        !names.every((name,i)=>name===result.names[i])||
        !batch.files.every(f=>state.queue.some(q=>q.batchId===batch.id&&q.name===f.name&&q.sha256===f.sha256&&q.slot===f.slot&&q.dispatched)))continue;
      const current=batch.files.map(f=>(c.rows||[]).filter(r=>r.name===f.name));
      if(current.every(xs=>xs.length===1&&xs[0].id&&!String(xs[0].id).startsWith('url:')&&canonicalMediaUrl(xs[0].url))&&
        current.every(xs=>c.rows.filter(r=>r.id===xs[0].id).length===1))provedBatches.add(batch.id);
    }
    for(const batch of state.detailBatches||[])for(const m of batch.materials||[]){
      if(!batch.dispatched||(batch.taskId||null)!==scope.taskId||
        !b.assets.some(a=>a.slot===m.slot&&a.sha256===m.sha256)||matched.some(x=>x.name===m.name))continue;
      const rows=(c.rows||[]).filter(r=>r.name===m.name);requireGate(rows.length<=1,'NATIVE_DETAILS_NAME_AMBIGUOUS',[m.name]);
      if(rows.length){requireGate(rows[0].id===m.id&&canonicalMediaUrl(rows[0].url)===m.urlKey,'NATIVE_DETAILS_REMOTE_CHANGED',[m.name]);
        matched.push({...m,url:rows[0].url});}
    }
    const uploads=[...state.uploads],historical=[...(state.supersededUploads||[])],settled=new Set();
    for(const r of matched){
      requireGate(r.urlKey,'MEDIA_URL_MISSING',[r.name]);
      const receiptIndex=uploads.findIndex(u=>u.name===r.name&&u.sha256===r.sha256&&u.verified===true);
      let receipt=uploads[receiptIndex];
      const intent=state.queue.find(q=>q.name===r.name&&q.sha256===r.sha256&&q.dispatched===true);
      const proved=intent?.batchId&&provedBatches.has(intent.batchId)&&r.serverName===r.name;
      if(receipt&&(receipt.urlKey!==r.urlKey||receipt.id!==r.id)){
        const batch=proved&&(state.uploadBatches||[]).find(x=>x.id===intent.batchId);
        requireGate(batch?.absence?.complete===true&&batch.absence.at<=batch.dispatchedAt&&
          batch.absence.names?.every((name,i)=>name===batch.files[i]?.name)&&batch.absence.names.length===batch.files.length,
        'MEDIA_REMOTE_ID_CHANGED',[r.name]);
        historical.push({...receipt,supersededAt:now(),replacementBatchId:batch.id});
        receipt={...r,verified:true,at:now(),uploadBatchId:batch.id};uploads[receiptIndex]=receipt;
      }else if(!receipt&&intent&&(!intent.batchId||proved)){
        receipt={...r,verified:true,at:now(),...(proved?{uploadBatchId:intent.batchId}:{recoveredFromIntent:true})};uploads.push(receipt);
      }
      if(receipt){materials.push({...r,verified:true});
        if(!intent?.batchId||proved)settled.add(r.name+'\0'+r.sha256);
      }
    }
    state.uploads=uploads;
    if(historical.length)state.supersededUploads=historical;
    state.queue=state.queue.filter(q=>!settled.has(q.name+'\0'+q.sha256));
    persist();return {matched,materials};
  }
  async function observeBindings(b,materials,ctx){
    const nativeBatch=(state.detailBatches||[]).find(x=>x.status==='bound'&&(x.taskId||null)===(b.taskId||null)&&x.files.every(f=>b.assets.some(a=>a.slot===f.slot&&a.sha256===f.sha256)));
    const normalAssets=nativeBatch?b.assets.filter(a=>a.role!=='detail'):b.assets;
    const dom=await read(()=>options.readBindings?options.readBindings(formPage,{targets,assets:normalAssets,ctx}):formPage.evaluate(readFormImageDom,{targets,assets:normalAssets}),ctx);
    const bindings=[];
    for(const item of dom){
      if(item.unsupported||item.unavailable||!item.urls?.length)continue;
      const a=b.assets.find(a=>a.slot===item.slot),keys=item.urls.map(canonicalMediaUrl).filter(Boolean);
      const matches=materials.filter(m=>keys.includes(m.urlKey));
      if(keys.length!==1||matches.length!==1){bindings.push({slot:item.slot,sha256:'unrecognized:'+hash(keys),observedUrls:item.urls});continue;}
      const m=matches[0];bindings.push({slot:item.slot,sha256:m.sha256,materialId:m.id,urlKey:m.urlKey,verified:true,role:a.role,order:a.order});
    }
    if(nativeBatch){
      const ordered=b.assets.filter(a=>a.role==='detail').sort((a,c)=>a.order-c.order),plan=nativeDetailPlan(b,ordered,options.profile);
      requireGate(plan.id===nativeBatch.id,'NATIVE_DETAILS_PLAN_CHANGED');
      const actual=await read(()=>options.readNativeDetails?options.readNativeDetails(formPage,ctx):formPage.evaluate(readNativeDetailDom,targets.detail),ctx);
      requireGate(actual.visible&&actual.hasPanel,'NATIVE_DETAILS_TARGET_NOT_VISIBLE');
      const result=auditNativeDetailBlocks(plan,materials,actual.blocks,canonicalMediaUrl,nativeBatch.confirmedMidpoint);bindings.push(...result);
      dom.push(...result.map(x=>({slot:x.slot,role:'detail',urls:x.observedUrls,empty:false})));
    }
    return {bindings,dom};
  }
  async function samePickerMainPhoto(b,requested,current,ctx,role='main11'){
    const assets=b.assets.filter(x=>x.role===role),target=targets[role];
    const initial=state.main11Intents||[];
    state.main11Intents=initial;
    const holdKey=x=>x.slot; // Receipt already scopes shop and style; do not re-dispatch from a new run ID.
    const toReceipt=({asset,material})=>({slot:asset.slot,role:asset.role,order:asset.order,sha256:asset.sha256,materialId:material.id,
      urlKey:material.urlKey,receiptType:'form-image-binding',verificationScope:'live-target-url',verified:true,at:now()});
    const result=await bindMain11InOnePicker({role,page:formPage,assets,materials:current.materials,folder:state.folder,target,requested,
      canonical:canonicalMediaUrl,checkboxRef:materialCheckboxRef,guard:()=>mediaGuard(ctx,now),assertControl:options.assertControl,progress:ctx.onStep,
      readForm:()=>read(()=>options.readBindings?options.readBindings(formPage,{targets,assets,ctx}):formPage.evaluate(readFormImageDom,{targets,assets}),ctx),
      intent:({asset,material},{checkOnly})=>{
        requireGate(!state.main11Intents.some(x=>holdKey(x)===asset.slot),'MAIN11_CLICK_RESULT_UNCERTAIN',[asset.slot]);
        if(!checkOnly){state.main11Intents.push({taskId:b.taskId||null,slot:asset.slot,sha256:asset.sha256,materialId:material.id,at:now()});persist();}
      },
      settle:x=>{
        const receipt=toReceipt(x),pending=state.main11Intents.filter(z=>holdKey(z)===x.asset.slot);
        requireGate(pending.every(z=>z.sha256===receipt.sha256&&z.materialId===receipt.materialId),'MAIN11_PENDING_IDENTITY_CONFLICT',[x.asset.slot]);
        const old=state.bindings.find(z=>z.slot===x.asset.slot&&z.sha256===receipt.sha256&&z.urlKey===receipt.urlKey&&!z.stageVerificationPending);
        if(!old||pending.length){
          state.bindings=[...state.bindings.filter(z=>z.slot!==x.asset.slot),receipt];
          state.main11Intents=state.main11Intents.filter(z=>holdKey(z)!==x.asset.slot);persist();
        }
      }
    });
    const bindings=result.bindings.map(toReceipt);
    current.bindings=[...current.bindings.filter(x=>!bindings.some(y=>x.slot===y.slot)),...bindings];
    return {status:'bound',receiptType:'form-image-binding',bindings,skipped:[],imageState:current,pickerOpens:result.pickerOpens,
      written:result.written,reusedImageState:true,stageReadbackRequired:false,submitted:false};
  }
  const native=createNativeDetailsAdapter({page:formPage,state,persist,identity,guard:ctx=>mediaGuard(ctx,now),read,write,
    stage:(plan,ctx)=>{mediaGuard(ctx,now);requireGate(io.stageNative,'NATIVE_DETAILS_STAGING_UNAVAILABLE');return io.stageNative(plan);},
    catalog,openFolder,canonical:canonicalMediaUrl,checkboxRef:materialCheckboxRef,targets,now,profile:options.profile,
    readDetails:options.readNativeDetails,readSplit:options.readNativeSplit,readUploadResult:options.readNativeUploadResult,openNativePicker:options.openNativePicker});
  return {
    dispatchNativeDetails:native.dispatchNativeDetails,
    settleNativeDetails:native.settleNativeDetails,
    bindOrderedDetails:native.bindOrderedDetails,
    nativeDetailsMeta:native.meta,
    bindKnownMain11(b,ctx={}){return this.bindKnownImageGroup(b,'main11',ctx);},
    async bindKnownImageGroup(b,role,ctx={}){
      requireGate(['main11','main34','transparent'].includes(role),'EXISTING_MEDIA_ROLE_UNSUPPORTED',[role]);
      requireGate(!!state.style&&state.style===b.style&&state.folder==='测试款-'+b.style,'EXISTING_MEDIA_FOLDER_UNVERIFIED');
      identity(b);mediaGuard(ctx,now);
      requireGate(state.queue.length===0,'MEDIA_UPLOAD_INTENT_UNRESOLVED');
      const assets=b.assets.filter(a=>a.role===role),subset={...b,assets};
      const materials=state.uploads.filter(m=>assets.some(a=>a.slot===m.slot&&a.sha256===m.sha256)&&m.verified===true);
      requireGate(assets.length>0&&materials.length===assets.length,'EXISTING_MEDIA_GROUP_NOT_ATTESTED',[role]);
      const requested=materials.map(m=>({slot:m.slot,sha256:m.sha256,materialId:m.id}));
      const current=scopedImageState(b,{materials});
      if(role==='transparent'){
        requireGate(assets.length===1,'TRANSPARENT_SLOT_AMBIGUOUS');
        const result=await this.bindImages(subset,requested,{...ctx,verificationPolicy:'stage-boundary',imageState:current});
        const final=await observeBindings(subset,materials,ctx);
        requireGate(final.bindings.length===1&&final.bindings[0].sha256===assets[0].sha256,'TRANSPARENT_READBACK_FAILED');
        return {...result,stageReadbackRequired:false};
      }
      return samePickerMainPhoto(subset,requested,current,ctx,role);
    },
    async inspectImages(b,ctx={}){
      identity(b);const opened=await openFolder(b,false,ctx);
      const c=opened?await catalog(b,ctx):{rows:[],inFolder:false,complete:true};
      const {matched,materials}=attest(b,c);
      const observed=await observeBindings(b,materials,ctx);
      const unavailable=observed.dom.filter(x=>x.unsupported||x.unavailable);
      return scopedImageState(b,{materials,bindings:observed.bindings,queue:structuredClone(state.queue),catalogComplete:c.complete===true,catalogFolderObserved:c.inFolder===true,
        unverifiedRemote:matched.filter(r=>!materials.some(m=>m.name===r.name)),
        unsupportedSlots:unavailable.filter(x=>!optionalAsset(b.assets.find(a=>a.slot===x.slot))).map(x=>x.slot),
        optionalUnsupportedSlots:unavailable.filter(x=>optionalAsset(b.assets.find(a=>a.slot===x.slot))).map(x=>x.slot)});
    },
    async upload(b,assets,ctx={}){
      identity(b);mediaGuard(ctx,now);
      const reused=reusableImageState(b,ctx,{forUpload:true});let c,seen;
      const wanted=[...new Map(assets.map(a=>[a.sha256,a])).values()];
      const staleRisk=reused&&wanted.some(a=>!reused.materials.some(m=>m.sha256===a.sha256)&&
        state.uploads.some(u=>u.name===assetUploadName(a)&&u.sha256===a.sha256&&u.verified===true));
      const needsLivePreflight=staleRisk||reused?.catalogFolderObserved===false;
      if(reused&&!needsLivePreflight)seen={materials:reused.materials,matched:[...reused.materials,...(reused.unverifiedRemote||[])]};
      else{await openFolder(b,true,ctx);c=await catalog(b,ctx);requireGate(c.complete===true,'MEDIA_CATALOG_INCOMPLETE');seen=attest(b,c);}
      for(const a of wanted){requireGate(b.assets.some(x=>x.slot===a.slot&&x.sha256===a.sha256),'MEDIA_UPLOAD_OUTSIDE_MANIFEST');
        const row=seen.matched.find(r=>r.sha256===a.sha256);requireGate(!row||seen.materials.some(m=>m.sha256===a.sha256),'MEDIA_EXISTING_UNATTESTED',[a.slot]);}
      requireGate(!state.queue.some(q=>wanted.some(a=>a.sha256===q.sha256)&&['pending','uploading','unknown'].includes(q.status)),'MEDIA_UPLOAD_INTENT_UNRESOLVED');
      const missing=wanted.filter(a=>!seen.materials.some(m=>m.sha256===a.sha256));
      if(!missing.length)return {status:'already-uploaded',uploaded:0,folder:state.folder,receiptType:'material-upload',
        materials:seen.materials,imageState:c?scopedImageState(b,{materials:seen.materials,catalogComplete:c.complete===true}):reused,
        reusedImageState:!!reused,submitted:false};
      // Snapshot reuse saves the redundant catalog scan, not verification of
      // the actual destination before a new upload write.
      if(reused&&!needsLivePreflight)await openFolder(b,true,ctx);
      requireGate(missing.length<=50,'MEDIA_BATCH_LIMIT');
      mediaGuard(ctx,now);const staged=await io.stage(missing);mediaGuard(ctx,now);
      requireGate(staged.length===missing.length&&new Set(staged.map(a=>a.name)).size===missing.length&&staged.every((a,i)=>
        a.name===assetUploadName(missing[i])&&a.sha256===missing[i].sha256&&a.slot===missing[i].slot),'MEDIA_STAGE_MANIFEST_MISMATCH');
      const files=staged.map(({name,sha256,slot})=>({name,sha256,slot})),names=files.map(x=>x.name);
      const safeAbsent=!!c&&c.inFolder===true&&c.complete===true&&files.every(f=>!(c.rows||[]).some(r=>r.name===f.name||
        state.serverNameAliases.some(a=>a.expectedName===f.name&&a.sha256===f.sha256&&a.serverName===r.name)));
      requireGate(!c||safeAbsent,'MEDIA_UPLOAD_NAMES_NOT_PROVEN_ABSENT');
      const op={id:randomUUID(),scope:{storeName,style:b.style,folder:state.folder,taskId:b.taskId||null},files,
        ...(safeAbsent?{absence:{complete:true,names,at:now()}}:{})};
      state.uploadBatches=[...(state.uploadBatches||[]),op];
      state.queue.push(...staged.map(a=>({batchId:op.id,name:a.name,sha256:a.sha256,slot:a.slot,status:'pending',dispatched:false,stagedPath:a.stagedPath,at:now()})));persist();
      await write(()=>mediaPage.click('loc=role:button[name="上传文件"]',{label:'打开本款素材上传窗口',timeout:mediaGuard(ctx,now)}),ctx);
      const snap=String(await read(()=>mediaPage.snapshot({scope:'full_page'}),ctx)).split(/\r?\n/);
      const i=snap.findIndex(l=>l.includes('dialog '+dq('上传素材')));
      requireGate(i>=0&&snap.slice(i,i+30).some(l=>l.includes(state.folder)),'MEDIA_UPLOAD_DESTINATION_UNVERIFIED');
      op.dispatchedAt=now();
      for(const q of state.queue.filter(q=>q.batchId===op.id)){q.status='uploading';q.dispatched=true;}persist();
      let completed=false;
      try{
        ctx.onStep?.({operation:'dispatch-material-batch'});
        await write(()=>mediaPage.setInputFiles('loc=css:input[type=file][multiple]',staged.map(a=>a.stagedPath.replaceAll('\\','/'))),ctx);
        ctx.onStep?.({operation:'await-platform-upload-receipt'});
        const success=await read(()=>mediaPage.waitForFunction(uploadResultReady,{count:staged.length,folder:state.folder,names},
          {timeout:Math.min(ctx.deadlineAt?Math.max(1,ctx.deadlineAt-now()):35000,35000)}),ctx);
        requireGate(success===true,'MEDIA_PLATFORM_UPLOAD_RECEIPT_UNVERIFIED');
        op.result={names,count:staged.length,at:now()};persist();
        ctx.onStep?.({operation:'close-platform-upload-receipt'});
        await write(()=>mediaPage.click('loc=role:button[name="完成"]',{label:'关闭素材上传完成回执',timeout:mediaGuard(ctx,now)}),ctx);
        ctx.onStep?.({operation:'verify-material-catalog-after-upload'});
        c=await catalog(b,ctx,names);const a=attest(b,c);
        requireGate(staged.every(s=>a.materials.some(m=>m.name===s.name&&m.sha256===s.sha256)),'MEDIA_UPLOAD_READBACK_INCOMPLETE');
        completed=true;return {status:'uploaded',folder:state.folder,uploaded:staged.length,receiptType:'material-upload',materials:a.materials,
          imageState:scopedImageState(b,{materials:a.materials,queue:structuredClone(state.queue),catalogComplete:c.complete===true}),reusedImageState:!!reused,submitted:false};
      }catch(e){
        for(const q of state.queue.filter(q=>q.batchId===op.id))q.status='unknown';persist();
        throw Object.assign(e,{mayHaveLateEffects:!completed,executionStopped:false,notApplied:false});
      }
    },
    async bindImages(b,requested,ctx={}){
      identity(b);mediaGuard(ctx,now);
      const reused=reusableImageState(b,ctx),current=reused||await this.inspectImages(b,ctx),receipts=[],skipped=[];
      requireGate(!current.queue.some(q=>['pending','uploading','unknown'].includes(q.status)),'MEDIA_UPLOAD_INTENT_UNRESOLVED');
      const groupRole=b.assets.find(a=>a.slot===requested[0]?.slot)?.role,ui=options.profile?.ui||{};
      const main11=groupRole==='main11'&&ui.nativeMain11!==false;
      // 3:4 same-window append is observed on the bra form. Other classes
      // require independent profile evidence before being explicitly enabled.
      const main34=groupRole==='main34'&&(ui.nativeMain34===true||(String(options.profile?.leafId)==='50008881'&&ui.nativeMain34!==false));
      if(requested.length&&!options.openPicker&&!options.selectMaterial&&(main11||main34)&&
        requested.every(q=>b.assets.some(a=>a.role===groupRole&&a.slot===q.slot))){
        return samePickerMainPhoto(b,requested,current,ctx,groupRole);
      }
      for(const request of requested){
        mediaGuard(ctx,now);const a=b.assets.find(x=>x.slot===request.slot&&x.sha256===request.sha256);
        requireGate(a,'MEDIA_BIND_OUTSIDE_MANIFEST',[request.slot]);
        if(optionalAsset(a)&&current.optionalUnsupportedSlots.includes(a.slot)){skipped.push({slot:a.slot,role:a.role,reason:'OPTIONAL_TARGET_UNAVAILABLE',bound:false});continue;}
        const material=current.materials.find(m=>m.sha256===a.sha256&&m.id===request.materialId);
        requireGate(material,'MEDIA_BIND_UPLOAD_UNVERIFIED',[a.slot]);
        const target=targets[a.role];requireGate(target,'MEDIA_ROLE_OBSERVATION_REQUIRED',[a.role]);
        const targetBundle=reused?{...b,assets:[a]}:b;
        const before=await observeBindings(targetBundle,current.materials,ctx),existing=before.bindings.find(x=>x.slot===a.slot);
        if(existing){requireGate(existing.sha256===a.sha256,'MEDIA_SLOT_CONFLICT',[a.slot]);receipts.push(existing);
          current.bindings=current.bindings.filter(x=>x.slot!==a.slot);current.bindings.push(existing);continue;}
        const observed=before.dom.find(x=>x.slot===a.slot);
        if(optionalAsset(a)&&(observed?.unavailable||observed?.unsupported)){skipped.push({slot:a.slot,role:a.role,reason:'OPTIONAL_TARGET_UNAVAILABLE',bound:false});continue;}
        requireGate(!observed?.unavailable,'MEDIA_TARGET_NOT_VISIBLE',[a.slot]);
        if(options.openPicker)await write(()=>options.openPicker(formPage,{asset:a,target,ctx}),ctx);
        else{
          // Real-time selection can leave the previous iframe open. Clicking
          // the observed top-level field label dismisses it before opening the
          // next exact slot, without altering a product value.
          const labelRoot=['transparent','long'].includes(a.role)?'#sell-field-guideImageGroup':target.root;
          await write(()=>formPage.click('loc=css:'+labelRoot+' .sell-component-info-wrapper-label',
            {label:'关闭上一图位素材选择面板',timeout:mediaGuard(ctx,now)}),ctx);
          const selector=observed?.openSelector||(target.append||target.openOutside?'loc=css:'+target.root+' '+target.open:
            'loc=css:'+target.root+' '+target.items+':nth-child('+a.order+') '+target.open);
          await write(()=>formPage.click(selector,{label:'打开目标商品图位素材选择',timeout:mediaGuard(ctx,now)}),ctx);
        }
        if(!options.selectMaterial)await read(()=>formPage.waitForSelector('input[placeholder="搜索图片名称"]',{state:'visible',timeout:mediaGuard(ctx,now)}),ctx);
        const snapshot=String(await read(()=>formPage.snapshot({scope:'full_page'}),ctx));
        if(options.selectMaterial)await write(()=>options.selectMaterial(formPage,{asset:a,material,folder:state.folder,snapshot,ctx}),ctx);
        else{
          requireGate(snapshot.includes('搜索图片名称'),'MEDIA_PICKER_SCHEMA_CHANGED');
          const folderSelector='loc=role:treeitem[name='+dq(state.folder)+']';
          const hasFolderTree=s=>String(s).split(/\r?\n/).some(line=>line.includes('treeitem')&&line.includes('name='+dq(state.folder)));
          let treeVisible=hasFolderTree(snapshot);
          if(!treeVisible){
            requireGate(snapshot.includes('请输入文件夹名称'),'MEDIA_PICKER_FOLDER_SEARCH_MISSING');
            await write(()=>formPage.fill('input[placeholder="请输入文件夹名称"]',state.folder),ctx);
            // The observed search is an autocomplete: filling does not mutate
            // the tree until its exact option is selected. Never wait solely
            // for a tree item after entering the query.
            const optionSelector='loc=role:option[name='+dq(state.folder)+']';
            await read(()=>formPage.waitForSelector(optionSelector,{state:'visible',timeout:mediaGuard(ctx,now)}),ctx);
            await write(()=>formPage.click(optionSelector,{label:'选中文件夹搜索匹配结果',timeout:mediaGuard(ctx,now)}),ctx);
            const selected=String(await read(()=>formPage.snapshot({scope:'full_page'}),ctx));
            treeVisible=hasFolderTree(selected);
          }
          if(treeVisible){
            await read(()=>formPage.waitForSelector(folderSelector,{state:'visible',timeout:mediaGuard(ctx,now)}),ctx);
            await write(()=>formPage.click(folderSelector,{label:'选择本款素材目录',timeout:mediaGuard(ctx,now)}),ctx);
          }
          // Some autocomplete versions directly enter the directory without
          // rendering a tree item. Exact material name + final URL readback
          // remains mandatory; absence of a tree is not an upload retry cue.
          const serverName=material.serverName||material.name;
          await write(()=>formPage.fill('input[placeholder="搜索图片名称"]',serverName),ctx);
          await write(()=>formPage.press('input[placeholder="搜索图片名称"]','Enter'),ctx);
          const filenameSelector='text='+dq(serverName);
          await read(()=>formPage.waitForSelector(filenameSelector,{state:'visible',timeout:mediaGuard(ctx,now)}),ctx);
          // The observed filename opens only a tooltip. Hover reveals this
          // card's checkbox; select its fresh snapshot ref instead.
          await write(()=>formPage.hover(filenameSelector,{label:'显示目标素材卡片选择框',timeout:mediaGuard(ctx,now)}),ctx);
          const cardSnapshot=String(await read(()=>formPage.snapshot({scope:'full_page'}),ctx));
          const checkbox=materialCheckboxRef(cardSnapshot,serverName);
          await write(()=>formPage.click(checkbox,{label:'勾选已验证的指定素材',timeout:mediaGuard(ctx,now)}),ctx);
          // Transparent/detail selectors are not real-time main-image slots.
          // Their observed native confirmation is required before URL readback.
          const policy=options.profile?.ui?.imageConfirm?.[a.role]||(['transparent','detail'].includes(a.role)?'counted':'realtime');
          if(policy==='counted'){
            const selected=String(await read(()=>formPage.snapshot({scope:'full_page'}),ctx));
            requireGate((selected.match(/loc=role:button\[name="确定（1）"\]/g)||[]).length===1,'MEDIA_PICKER_CONFIRM_UNVERIFIED',[a.role]);
            await write(()=>formPage.click('loc=role:button[name="确定（1）"]',{label:'确认本图位已选择图片',timeout:mediaGuard(ctx,now)}),ctx);
          }else requireGate(policy==='realtime','MEDIA_PICKER_CONFIRM_POLICY_UNKNOWN',[a.role]);
        }
        let bound;
        try{
          await read(()=>formPage.waitForFunction(({target,asset,key})=>{
            const root=document.querySelector(target.root);if(!root)return false;
            const items=[...root.querySelectorAll(target.items)];
            const item=target.byColor?items.find(e=>e.querySelector('.color-dropdown-input input')?.value===asset.color):items[asset.order-1];
            const urls=item?[...item.querySelectorAll('img')].filter(img=>img.getClientRects().length).map(img=>img.currentSrc||img.src).filter(url=>url&&!url.includes('.svg')):[];
            if(urls.length!==1)return false;
            try{const u=new URL(urls[0],location.href);return u.hostname.toLowerCase()+u.pathname.replace(/\.(jpg|jpeg|png|webp)_(?:\d+x\d+|\d+x\d+q\d+)[^/]*$/i,'.$1')===key;}catch{return false;}
          },{target,asset:{order:a.order,color:a.color},key:material.urlKey},{timeout:mediaGuard(ctx,now)}),ctx);
          if(reused)bound={slot:a.slot,sha256:a.sha256,materialId:material.id,urlKey:material.urlKey,verified:true,role:a.role,order:a.order,verificationScope:'target-url-only',stageVerificationPending:true};
          else{const after=await observeBindings(b,current.materials,ctx);bound=after.bindings.find(x=>x.slot===a.slot&&x.sha256===a.sha256);requireGate(bound,'MEDIA_BIND_READBACK_MISMATCH',[a.slot]);}
        }catch(e){throw Object.assign(e,{mayHaveLateEffects:true,executionStopped:false,notApplied:false});}
        const receipt={...bound,at:now(),receiptType:'form-image-binding',verified:true};
        state.bindings=state.bindings.filter(x=>x.slot!==a.slot);state.bindings.push(receipt);persist();receipts.push(receipt);
        current.bindings=current.bindings.filter(x=>x.slot!==a.slot);current.bindings.push(receipt);
      }
      return {status:skipped.length?'bound-with-skips':'bound',receiptType:'form-image-binding',bindings:receipts,skipped,
        imageState:current,reusedImageState:!!reused,stageReadbackRequired:!!reused,submitted:false};
    },
    evidence:()=>structuredClone(state)
  };
}
