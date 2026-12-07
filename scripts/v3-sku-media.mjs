import {requireGate} from './v3-core.mjs';
import {materialCheckboxRef,readFormImageDom,FORM_IMAGE_TARGETS,canonicalMediaUrl,mediaGuard} from './v3-ego-media.mjs';
const q=s=>JSON.stringify(String(s)), search='input[placeholder="搜索图片名称"]';
const dialogRows='[role=dialog] .sku-list li.sku-item';
const main='.sell-color-option-image-dropdown[aria-hidden="false"] .dropdown-section:first-child';
const hazard=/拖动滑块|请完成安全验证|扫码验证/;
export function validateSkuImageTargets(b,requests,receipt){
 requireGate(requests.length>0&&receipt?.storeName===b.store.name&&receipt.style===b.style&&receipt.folder==='测试款-'+b.style&&
   !receipt.queue.some(x=>['pending','uploading','unknown'].includes(x.status)),'SKU_IMAGE_BATCH_SCOPE_INVALID');
 const jobs=requests.map(r=>{
  const a=b.assets.find(x=>x.role==='sku'&&x.slot===r.slot&&x.sha256===r.sha256&&x.style===b.style&&x.confirmed===true&&x.semanticEvidence&&!x.hold);
  const found=receipt.uploads.filter(m=>m.verified===true&&m.sha256===r.sha256&&m.id===r.materialId&&m.urlKey);
  requireGate(a?.color&&found.length===1,'SKU_IMAGE_MAPPING_UNCONFIRMED',[r.slot]);return {asset:a,material:found[0]};
 });
 requireGate(new Set(jobs.map(x=>x.asset.color)).size===jobs.length&&new Set(jobs.map(x=>x.asset.slot)).size===jobs.length,'SKU_IMAGE_TARGET_DUPLICATED');
 return jobs;
}
export function readSkuPictureDialog(){
 const ds=[...document.querySelectorAll('[role=dialog]')].filter(e=>e.getClientRects().length&&e.querySelector('.sku-list li.sku-item'));
 return ds.length===1?[...ds[0].querySelectorAll('.sku-list li.sku-item')].map((e,i)=>({index:i+1,
  color:e.querySelector('.sku-text')?.innerText.trim(),selected:!!e.querySelector('.sku-image-container.selected'),
  images:[...e.querySelectorAll('.sku-image-container img')].map(x=>x.currentSrc||x.src)})):[];
}
export async function bindSkuImages(page,b,requests,receipt,ctx={},options={}){
 const jobs=validateSkuImageTargets(b,requests,receipt),started=Date.now(),parts=[];
 const read=options.readTargets||((assets)=>page.evaluate(readFormImageDom,{targets:FORM_IMAGE_TARGETS,assets}));
 const readRows=options.readRows||(()=>page.evaluate(readSkuPictureDialog));
 const click=async(target,label)=>{const wait=mediaGuard(ctx);try{return await page.click(target,{label,timeout:wait});}
  catch(e){throw Object.assign(e,{executionStopped:false,mayHaveLateEffects:true});}};
 const snapshot=async()=>{mediaGuard(ctx);const s=String(await page.snapshot({scope:'full_page'}));
  requireGate(!hazard.test(s),'VERIFICATION_REQUIRED');return s;};
 const same=(urls,key)=>urls?.length===1&&canonicalMediaUrl(urls[0])===key;
 const current=await read(jobs.map(x=>x.asset));
 const pending=jobs.filter(({asset,material})=>{
  const x=current.find(y=>y.slot===asset.slot);
  requireGate(x&&!x.unavailable&&!x.unsupported&&x.openSelector,'SKU_IMAGE_TARGET_NOT_VISIBLE',[asset.slot]);
  if(x.urls?.length){requireGate(same(x.urls,material.urlKey),'SKU_IMAGE_EXISTING_CONFLICT',[asset.slot]);return false;}return true;
 });
 if(pending.length){
  const first=pending[0].asset,entry=current.find(x=>x.slot===first.slot).openSelector;
  await click('loc=css:#sell-field-saleProp .sell-component-info-wrapper-label','定位规格图片同一区');
  await click(entry,'打开颜色图片入口');
  // The observed first menu item is the SKU main image, not on-body image.
  const visible=await page.waitForFunction(sel=>[...document.querySelectorAll(sel)].filter(e=>e.getClientRects().length&&
   e.querySelector('.dropdown-section-title')?.innerText.trim()==='主图 0/1'&&e.querySelectorAll('.dropdown-image-item').length===1).length===1,
   main,{timeout:mediaGuard(ctx)});
  requireGate(visible!==false,'SKU_MAIN_IMAGE_MENU_UNVERIFIED');
  await click('loc=css:'+main+' .dropdown-image-item','选主图进入素材选择');
  await page.waitForSelector(search,{state:'visible',timeout:mediaGuard(ctx)});
  let snap=await snapshot();
  requireGate(snap.includes('批量填充规格主图')&&snap.includes('选择图片填充'),'SKU_MAIN_IMAGE_DIALOG_UNVERIFIED');
  const folder=q(receipt.folder),tree='loc=role:treeitem[name='+folder+']';
  const hasTree=s=>s.split(/\r?\n/).some(l=>l.includes('treeitem')&&l.includes('name='+folder));
  if(!hasTree(snap)){
   await page.fill('input[placeholder="请输入文件夹名称"]',receipt.folder);
   const opt='loc=role:option[name='+folder+']';
   await page.waitForSelector(opt,{state:'visible',timeout:mediaGuard(ctx)});await click(opt,'选择本款素材目录');snap=await snapshot();
  }
  if(hasTree(snap))await click(tree,'进入规格图素材目录');
  const original=await readRows();
  requireGate(original.length>0&&new Set(original.map(x=>x.color)).size===original.length&&pending.every(x=>original.some(r=>r.color===x.asset.color&&r.images.length===0)),'SKU_DIALOG_TARGET_SET_MISMATCH');
  for(const {asset,material} of pending){
   const at=Date.now(),row=(await readRows()).find(x=>x.color===asset.color);
   requireGate(row&&row.images.length===0,'SKU_DIALOG_TARGET_CHANGED',[asset.slot]);
   if(!row.selected)await click('loc=css:'+dialogRows+':nth-child('+row.index+') .sku-image-container','定位当前颜色主图格');
   const picked=(await readRows()).filter(x=>x.selected);
   requireGate(picked.length===1&&picked[0].color===asset.color,'SKU_DIALOG_SELECTION_AMBIGUOUS',[asset.slot]);
   const name=material.serverName||material.name,selector='text='+q(name);
   await page.fill(search,name);await page.press(search,'Enter');
   await page.waitForSelector(selector,{state:'visible',timeout:mediaGuard(ctx)});
   await page.hover(selector,{label:'显示目标规格图勾选框',timeout:mediaGuard(ctx)});
   const card=await snapshot();
   await click(materialCheckboxRef(card,name),'填入该颜色核准主图');
   await page.waitForFunction(({sel,color,key})=>{
    const rows=[...document.querySelectorAll(sel)].filter(e=>e.getClientRects().length&&e.querySelector('.sku-text')?.innerText.trim()===color);
    if(rows.length!==1)return false;
    const images=[...rows[0].querySelectorAll('.sku-image-container img')];if(images.length!==1)return false;
    const url=new URL(images[0].currentSrc||images[0].src,location.href);
    return url.hostname+url.pathname.replace(/\.(jpg|jpeg|png|webp)_(?:\d+x\d+|\d+x\d+q\d+)[^/]*$/i,'.$1')===key;
   },{sel:dialogRows,color:asset.color,key:material.urlKey},{timeout:mediaGuard(ctx)});
   parts.push({slot:asset.slot,elapsedMs:Math.max(0,Date.now()-at)});
  }
  const final=await readRows(),pendingColors=new Set(pending.map(x=>x.asset.color));
  requireGate(final.length===original.length&&original.every(r=>{
   const next=final.find(x=>x.color===r.color);
   return next&&(pendingColors.has(r.color)?same(next.images,pending.find(x=>x.asset.color===r.color).material.urlKey):
      next.images.length===r.images.length&&next.images.every((u,i)=>canonicalMediaUrl(u)===canonicalMediaUrl(r.images[i])));
  }),'SKU_DIALOG_GRID_CAPTURE_MISMATCH');
  await options.assertControl?.();await click('loc=role:button[name="确定"]','一次确认各色规格主图');
  try{await page.waitForFunction(sel=>![...document.querySelectorAll(sel)].some(e=>e.getClientRects().length),dialogRows,{timeout:mediaGuard(ctx)});}
  catch(e){throw Object.assign(e,{executionStopped:false,mayHaveLateEffects:true});}
 }
 const actual=pending.length?await read(jobs.map(x=>x.asset)):current;
 let bindings;
 try{bindings=jobs.map(({asset,material})=>{
  requireGate(same(actual.find(x=>x.slot===asset.slot)?.urls,material.urlKey),'SKU_IMAGE_FINAL_READBACK_MISMATCH',[asset.slot]);
  return {slot:asset.slot,sha256:asset.sha256,materialId:material.id,urlKey:material.urlKey,verified:true,role:'sku',order:asset.order,
   receiptType:'form-image-binding',verificationScope:'multi-color-picker-confirm',at:Date.now()};
 });}catch(e){if(pending.length)Object.assign(e,{mayHaveLateEffects:true,executionStopped:false});throw e;}
 return {status:'bound',bindings,submitted:false,elapsedMs:Date.now()-started,parts,selectionBatch:pending.length};
}