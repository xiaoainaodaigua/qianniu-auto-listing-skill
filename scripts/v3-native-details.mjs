import path from 'node:path';
import {assetUploadName} from './v3-assets.mjs';
import {VERIFICATION,exactUnsubmittedListing} from './v3-ego-bootstrap.mjs';
import {materialCardNames,thumbnailLocator} from './v3-main11-media.mjs';
import {GateError,hash,nativeDetailMidpointShape,requireGate,styleKey} from './v3-core.mjs';

const NATIVE_MIDPOINT_POLICY='native-midpoint-v1';
// A rendered CSS pixel is a different number of source pixels for every
// preview. Only use real readable geometry (>=200 CSS pixels); even then
// the tolerated offset is about 0.5% or less, plus integer rounding.
const MIN_MIDPOINT_PREVIEW_HEIGHT=200;
const midpointVariance=(file,image)=>Number.isFinite(image?.height)&&image.height>=MIN_MIDPOINT_PREVIEW_HEIGHT?
  Math.ceil(file.height/image.height):0;

// Native details use one picker and acknowledge each action before the next.
// Only legacy mode stages a separate upload; unified mode consumes receipts
// from the shared upload. Neither mode deletes materials or submits the form.
export function nativeDetailPlan(b,assets,profile){
  requireGate(profile?.ui?.nativeOrderedDetails===true&&b.detailSet?.confirmed===true,'NATIVE_DETAILS_NOT_ENABLED');
  const unified=profile.ui.unifiedMaterialBatch===true,maxHeightRatio=profile.images?.find(x=>x.role==='detail')?.maxHeightRatio;
  const style=styleKey(b.style),all=b.assets.filter(a=>a.role==='detail').sort((a,c)=>a.order-c.order);
  requireGate(assets.length>0&&assets.length<=50&&assets.length===all.length,'NATIVE_DETAILS_FULL_SET_REQUIRED');
  const files=assets.map((a,i)=>{
    requireGate(a.style===style&&a.role==='detail'&&a.order===i+1&&a.slot===all[i].slot&&a.sha256===all[i].sha256&&
      a.confirmed===true&&a.semanticEvidence&&!a.hold&&/^[a-f0-9]{64}$/.test(a.sha256),'NATIVE_DETAILS_MANIFEST_UNCONFIRMED',[a.slot]);
    requireGate(Number.isInteger(a.width)&&Number.isInteger(a.height)&&a.width>0&&a.height>0,'NATIVE_DETAILS_DIMENSIONS_REQUIRED',[a.slot]);
    const ext=path.extname(a.path).toLowerCase();requireGate(['.jpg','.jpeg','.png','.webp'].includes(ext),'NATIVE_DETAILS_EXTENSION_UNSUPPORTED');
    const shape=nativeDetailMidpointShape(a,maxHeightRatio);
    requireGate(shape,'NATIVE_DETAILS_DIMENSIONS_REQUIRED',[a.slot]);
    requireGate(!shape.required||shape.canHalve,'NATIVE_DETAILS_MIDPOINT_TOO_TALL',
      [a.slot,{width:a.width,height:a.height,maxPartHeight:shape.maxPartHeight,midpoint:shape.midpoint}]);
    const cutRanges=shape.required?[{min:shape.midpoint,max:shape.midpoint}]:[];
    const name=unified?assetUploadName(a):String(i+1).padStart(3,'0')+'-'+style+ext;
    const {nativeSplit:_legacyCut,nativeSplitCandidate:_candidate,...source}=a;
    return {...source,name,cutRanges,maxPartHeight:shape.maxPartHeight};
  });
  requireGate(new Set(files.map(f=>f.slot)).size===files.length,'NATIVE_DETAILS_SLOT_DUPLICATE');
  const id=hash({store:b.store.name,style,task:b.taskId||null,splitPolicy:NATIVE_MIDPOINT_POLICY,files:files.map(f=>({
    slot:f.slot,name:f.name,sha256:f.sha256,width:f.width,height:f.height,cutRanges:f.cutRanges,maxPartHeight:f.maxPartHeight}))});
  return {id,style,folder:'测试款-'+style,files,unified};
}

const pickerSearch='loc=css:input[placeholder="搜索图片名称"]';
const countedConfirm=n=>'loc=role:button[name="确定（'+n+'）"]';
const busyQueue=q=>['pending','uploading','unknown','dispatched'].includes(q.status);
const checked=/\bchecked(?:\s*=\s*true|(?=\s*\[|\]|,))/;

// The 3:4 real-time picker has no close button (needClose=false). This
// recognition is specific to the observed picture-selector iframe and title
// label. Arbitrary popups, other pickers, and verification stay untouched.
export function readPreviousMain34Picker({storeName,testClosed=false}={}){
  const visible=e=>!!e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
  const frames=[...document.querySelectorAll('iframe#threeToFourImages')].filter(visible);
  if(testClosed)return frames.length===0;
  const challenges=[...document.querySelectorAll('iframe[src*="captcha" i],iframe[src*="geetest" i],.nc_scale,.geetest_slider,.yidun_slider')].some(visible);
  const blocked=[...document.querySelectorAll('[role=dialog],[aria-modal="true"]')].some(visible);
  const popups=[...document.querySelectorAll('#images-v2-media-popup-content')].filter(visible);
  const fields=[...document.querySelectorAll('#sell-field-threeToFourImages')].filter(visible);
  const labels=[...document.querySelectorAll('#sell-field-threeToFourImages .sell-component-info-wrapper-label')].filter(visible);
  const store=!!storeName&&String(document.body?.innerText||'').split(/\r?\n/).slice(0,35).some(v=>v.trim()===storeName);
  const images=fields.length===1?[...fields[0].querySelectorAll('.image-list .drag-item')].map(item=>
    [...item.querySelectorAll('img')].filter(visible).map(x=>x.currentSrc||x.src).filter(Boolean)):null;
  const frame=frames.length===1?frames[0]:null,label=labels.length===1?labels[0]:null;
  let known=false;
  if(frame&&frame.parentElement?.classList.contains('media-img-plug')&&
      frame.closest('.media-wrap')&&popups.length===1&&frame.closest('.media-wrap').parentElement===popups[0]){
    try{
      const u=new URL(frame.src);
      known=u.origin==='https://market.m.taobao.com'&&u.pathname==='/app/crs-qn/sucai-selector-ng/index'&&
        u.searchParams.get('needClose')==='false'&&u.searchParams.get('aspectRatio')==='3:4'&&
        u.searchParams.get('realtime')==='true'&&u.searchParams.get('realTimeSelect')==='true'&&
        u.searchParams.get('max')==='1'&&u.searchParams.get('type')==='pic';
    }catch{}
  }
  const interactive='a,button,input,select,textarea,[role=button],[role=link],[contenteditable=true]';
  let neutral=false;
  if(label&&label.innerText.trim()==='3:4主图'&&!label.closest(interactive)&&!label.querySelector(interactive)){
    const r=label.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);
    neutral=!!hit&&label.contains(hit);
  }
  return {frames:frames.length,known,neutral,store,images,challenges,blocked};
}

export function nativeSelection(snapshot,plan){
  const s=String(snapshot);
  requireGate(!VERIFICATION.test(s),'VERIFICATION_REQUIRED');
  const counts=[...s.matchAll(/loc=role:button\[name="确定[（(](\d+)[）)]"\]/g)].map(m=>Number(m[1]));
  const cards=plan.unified?materialCardNames(s):null;
  const ready=s.includes('选择图片')&&s.includes(plan.folder)&&s.includes('搜索图片名称')&&counts.length===1&&counts[0]===plan.files.length&&
    plan.files.every(f=>plan.unified?cards.filter(name=>name===f.name).length===1:s.includes('text '+JSON.stringify(f.name)));
  return {ready,count:counts.length===1?counts[0]:null,countAmbiguous:counts.length>1,confirmSelector:ready?countedConfirm(counts[0]):null};
}

// Observes one native transition after confirmation. Loaded blocks (including
// every planned slice) and a native split dialog are distinct valid outcomes.
export function nativeDetailOutcomeReady({root,items,count,afterSplit=false}){
  const visible=e=>e.getClientRects().length>0;
  if([...document.querySelectorAll('[role=dialog]')].filter(visible).some(d=>{
    const value=d.innerText;
    return /拖动[^\r\n]{0,14}滑块|滑块验证|扫码验证|请完成安全验证|身份验证后继续|请完成身份验证|验证后继续/.test(value)||
      (!afterSplit&&value.includes('长图分割')&&[...d.querySelectorAll('img')].some(img=>img.naturalWidth>0));
  }))return true;
  const nodes=[...(document.querySelector(root)?.querySelectorAll(items)||[])];
  return nodes.length>=count&&nodes.every(e=>[...e.querySelectorAll('img')].some(img=>img.currentSrc||img.src));
}

export function readNativeDetailDom({root,items}){
  const field=document.querySelector(root),panel=field?.querySelector('[class^="panel_edit_content-"]');
  const nodes=field?[...field.querySelectorAll(items)]:[];
  return {visible:!!field?.getClientRects().length,blocks:nodes.map((e,i)=>({index:Number(e.querySelector('[class^="wrapper_module_index_label"]')?.innerText||i+1),
    urls:[...e.querySelectorAll('img')].map(x=>x.currentSrc||x.src).filter(Boolean)})),hasPanel:!!panel};
}
export function readNativeUploadResult({folder,names}){
  const visible=x=>x.getClientRects().length>0;
  const ds=[...document.querySelectorAll('[role=dialog]')].filter(visible).filter(d=>{
    const title=d.querySelector('[role=heading],.next-dialog-header')?.innerText.trim();
    return ['上传素材','上传结果'].includes(title)&&
      (d.querySelector('input#dir')?.getAttribute('aria-valuetext')===folder||d.innerText.split(/\r?\n/).some(x=>x.trim()===folder));
  });
  if(ds.length!==1)return {ready:false};
  const d=ds[0],n=Number(d.innerText.match(/(\d+)\s*个文件上传成功/)?.[1]);
  const done=[...document.querySelectorAll('button,[role=button]')].filter(visible).filter(x=>x.innerText.trim()==='完成');
  return {ready:n===names.length&&names.every(n=>d.innerText.includes(n))&&done.length===1&&d.contains(done[0]),count:n};
}
export function normalizeNativeParts(height,raw){
  const groups=[];let group=[],sum=0;
  for(const n of raw||[]){if(!Number.isInteger(n)||n<=0)return null;group.push(n);sum+=n;if(sum>height)return null;if(sum===height){groups.push(group);group=[];sum=0;}}
  if(sum||!groups.length||groups.some(x=>JSON.stringify(x)!==JSON.stringify(groups[0])))return null;
  return groups[0];
}
export function readNativeSplitDom(waitFor=null){
  // This function runs both as a read and as a browser readiness predicate.
  // Keep the latter independent of module closures: Ego serializes it.
  const probe=waitFor?.y0008UiState===true;
  const visible=e=>e.getClientRects().length&&(!probe||getComputedStyle(e).visibility==='visible'&&e.getAttribute('aria-hidden')!=='true');
  const ds=[...document.querySelectorAll(probe?'[role=dialog],[role=alertdialog]':'[role=dialog]')].filter(visible);
  if(probe){
    const prompt=ds.some(d=>/拖动[^\r\n]{0,22}滑块|滑块验证|扫码验证|短信验证码|请完成安全验证|请完成身份验证/u.test(d.innerText))||
      [...document.querySelectorAll('.nc_scale,.geetest_slider,.yidun_slider,iframe[src*="captcha" i]')].some(visible);
    if(prompt)return {kind:'verification'};
    if(ds.length>1){
      const splitting=ds.filter(d=>d.innerText.includes('长图分割'));
      const picker=ds.filter(d=>!d.innerText.includes('长图分割')&&d.innerText.includes('选择图片'));
      return {kind:ds.length===2&&splitting.length===1&&picker.length===1?'picker-leaving':'unexpected'};
    }
    if(ds.length===1&&!ds[0].innerText.includes('长图分割')){
      if(ds[0].classList?.contains('img-crop-dialog'))return {kind:'split-mounting'};
      // The picker may still be fading out immediately after the single
      // selection confirmation. Do not click or focus it again.
      return {kind:ds[0].innerText.includes('选择图片')?'picker-leaving':'unexpected'};
    }
  }
  if(waitFor&&ds.some(d=>/拖动[^\r\n]{0,14}滑块|滑块验证|扫码验证|请完成安全验证|身份验证后继续|请完成身份验证|验证后继续/.test(d.innerText)))return true;
  const dialogs=ds.filter(e=>e.innerText.includes('长图分割'));
  if(probe&&!dialogs.length)return {kind:'absent'};
  if(dialogs.length!==1)return waitFor?false:dialogs.length?{ambiguous:true}:null;
  const d=dialogs[0],imgs=[...d.querySelectorAll('img')].filter(x=>x.naturalWidth>0&&x.naturalHeight>0&&x.getBoundingClientRect().width>=200);
  const background=probe&&(document.hidden||!document.hasFocus());
  const im=imgs[0];if(!im)return probe?{kind:'split',background}:waitFor?false:{ambiguous:true};
  const image=im.getBoundingClientRect(),lines=[...d.querySelectorAll('.img-crop-crop-lines')].filter(x=>x.getClientRects().length),line=lines.length===1?lines[0].getBoundingClientRect():null;
  const hit=line?document.elementFromPoint(image.left+image.width/2,line.top+line.height/2):null;
  const seen={url:im.currentSrc||im.src,width:im.naturalWidth,height:im.naturalHeight,image:image.toJSON(),line:line?.toJSON(),lineHit:!!(hit&&lines[0]?.contains(hit)),
    parts:[...d.innerText.matchAll(/分割\s*\d+\s*[:：]\s*(\d+)\s*px/g)].map(m=>Number(m[1])),ambiguous:imgs.some(x=>(x.currentSrc||x.src)!==(im.currentSrc||im.src))};
  if(probe){
    const within=(r,x,y)=>x>r.left&&x<r.right&&y>r.top&&y<r.bottom;
    let linePoint=null;
    if(line){
      // The first frame of the dialog can show an overlay or a thin, not
      // yet hit-testable line. Move only from an actually hit child of it.
      const xs=[0.5,0.4,0.6].map(n=>image.left+image.width*n);
      const ys=[0.5,0.25,0.75].map(n=>line.top+line.height*n);
      const legacyPoint={x:image.left+image.width/2,y:line.top+line.height/2};
      linePoint=ys.flatMap(y=>xs.map(x=>({x,y}))).find(({x,y})=>within(image,x,y)&&within(line,x,y)&&
        lines[0].contains(document.elementFromPoint(x,y)))??(seen.lineHit&&within(image,legacyPoint.x,legacyPoint.y)?legacyPoint:null);
    }
    const buttons=[...d.querySelectorAll('button')].filter(b=>visible(b)&&b.innerText.trim()==='确认全部分割');
    const button=buttons[0],br=button?.getBoundingClientRect();
    const confirmReady=buttons.length===1&&!button.disabled&&button.getAttribute('aria-disabled')!=='true'&&
      button.contains(document.elementFromPoint(br.left+br.width/2,br.top+br.height/2));
    const zoomers=[...d.querySelectorAll('.img-crop-zoom-controls')].filter(visible);
    const toolbar=zoomers[0],tools=[...(toolbar?.querySelectorAll('button')??[])].filter(visible);
    const icon=b=>{const n=b.querySelector('use');return n?.getAttribute('href')??n?.getAttribute('xlink:href');};
    const zoomValue=Number(toolbar?.innerText.match(/\b(\d+)%/u)?.[1]??0);
    const plus=tools[1], zr=plus?.getBoundingClientRect();
    const zoom=zoomers.length===1&&tools.length===2&&tools.map(icon).join(',')==='#qn_minus,#qn_plus'&&
      zoomValue>=25&&zoomValue<=800?{pct:zoomValue,plus:!plus.disabled&&plus.getAttribute('aria-disabled')!=='true'&&
        plus.contains(document.elementFromPoint(zr.left+zr.width/2,zr.top+zr.height/2))}:null;
    const panes=[...d.querySelectorAll('.img-crop-img-container-wrapper')].filter(visible);
    let scroll=null;
    if(line&&panes.length===1&&panes[0].contains(lines[0])){
      const pane=panes[0],bounds=pane.getBoundingClientRect(),top=Math.max(0,bounds.top),bottom=Math.min(innerHeight,bounds.bottom);
      const x=Math.min(innerWidth-20,Math.max(20,bounds.left+bounds.width/2)),y=(top+bottom)/2;
      const dy=line.top+line.height/2-y;
      const delta=Math.round(Math.max(-pane.scrollTop,Math.min(pane.scrollHeight-pane.clientHeight-pane.scrollTop,dy)));
      if(bottom-top>=150&&Math.abs(delta)>1&&pane.contains(document.elementFromPoint(x,y)))scroll={x,y,delta,position:pane.scrollTop};
    }
    return {...seen,kind:buttons.length>1?'unexpected':'split',background,lineHit:!!linePoint,linePoint,confirmReady,zoom,scroll};
  }
  if(!waitFor)return seen;
  let key;
  try{
    const u=new URL(seen.url,'https://img.alicdn.com');if(!['http:','https:'].includes(u.protocol))return false;
    key=u.hostname.toLowerCase()+u.pathname.replace(/\.(jpg|jpeg|png|webp)_(?:\d+x\d+|\d+x\d+q\d+)[^/]*$/i,'.$1');
  }catch{return false;}
  const matches=waitFor.files.filter(f=>f.urlKey===key&&f.width===seen.width&&f.height===seen.height);
  if(seen.ambiguous||matches.length!==1)return false;
  const f=matches[0],parts=[];let current=[],y=0;
  for(const n of seen.parts){
    if(!Number.isInteger(n)||n<=0)return false;current.push(n);y+=n;
    if(y>seen.height)return false;
    if(y===seen.height){parts.push(current);current=[];y=0;}
  }
  if(y||!parts.length||parts.some(x=>JSON.stringify(x)!==JSON.stringify(parts[0])))return false;
  const px=parts[0];
  if(waitFor.previous&&JSON.stringify(waitFor.previous)===JSON.stringify(px))return false;
  if(waitFor.observeOnly)return true;
  const displayTolerance=Number.isFinite(image.height)&&Number.isSafeInteger(waitFor.minPreviewHeight)&&
    waitFor.minPreviewHeight>0&&image.height>=waitFor.minPreviewHeight?Math.ceil(f.height/image.height):0;
  let boundary=0;
  const cap=f.maxPartHeight??2*f.width;
  const centered=px.length===f.cutRanges.length+1&&px.every(n=>n<=cap)&&f.cutRanges.every((r,i)=>{
    boundary+=px[i];return boundary>=r.min-displayTolerance&&boundary<=r.max+displayTolerance;
  });
  return centered||(f.cutRanges.length===1&&px.length===2&&seen.lineHit&&image.height>0);
}
export function safeNativeParts(file,parts,sourcePixelTolerance=0){
  const cap=file.maxPartHeight??file.width*2,tolerance=Math.max(0,Math.min(Math.ceil(file.height/MIN_MIDPOINT_PREVIEW_HEIGHT),Number(sourcePixelTolerance)||0));
  if(!Array.isArray(parts)||parts.length!==file.cutRanges.length+1||parts.some(h=>!Number.isInteger(h)||h<=0||h>cap)||parts.reduce((x,y)=>x+y,0)!==file.height)return false;
  let y=0;return file.cutRanges.every((r,i)=>{y+=parts[i];return y>=r.min-tolerance&&y<=r.max+tolerance;});
}

export function nativeSplitRelativeMove(file,seen){
  if(!seen?.lineHit||!seen.line||!seen.image||file.cutRanges.length!==1||seen.parts?.length!==2||
    !seen.parts.every(n=>Number.isInteger(n)&&n>0)||seen.parts[0]+seen.parts[1]!==file.height)return null;
  const {min,max}=file.cutRanges[0],target=Math.floor((min+max)/2),current=seen.parts[0];
  const {left,top,width,height}=seen.image;
  if(![left,top,width,height,seen.line.top,seen.line.height].every(Number.isFinite)||width<=0||height<=0)return null;
  const x=seen.linePoint?.x??(left+width/2),from=seen.linePoint?.y??(seen.line.top+seen.line.height/2),to=from+(target-current)*height/file.height;
  if(!Number.isFinite(x)||!Number.isFinite(from)||x<=left||x>=left+width||from<=top||from>=top+height||
     to<=top||to>=top+height||Math.abs(to-from)<Number.EPSILON)return null;
  return {x,from,to,target};
}

// URL crop rectangles prove that ordered native segments cover the entire
// original width/height without a gap, overlap, reorder or discarded pixel.
export function auditNativeDetailBlocks(plan,materials,blocks,canonical,confirmedMidpoint=null){
  requireGate(Array.isArray(blocks)&&blocks.every((x,i)=>x.index===i+1&&x.urls?.length===1),'NATIVE_DETAILS_BLOCK_SCHEMA');
  let cursor=0;const bindings=[];
  for(const f of plan.files){
    const m=materials.find(x=>x.name===f.name&&x.sha256===f.sha256);
    requireGate(m?.id&&m.urlKey,'NATIVE_DETAILS_MATERIAL_PROOF_MISSING',[f.slot]);
    const start=cursor,urls=[],parts=[];let y=0;
    if(!f.cutRanges.length){
      requireGate(canonical(blocks[cursor]?.urls?.[0])===m.urlKey,'NATIVE_DETAILS_ORDER_MISMATCH',[f.slot,cursor+1]);urls.push(blocks[cursor++].urls[0]);
    }else{
      for(let i=0;i<f.cutRanges.length+1;i++){
        const url=blocks[cursor]?.urls?.[0],key=canonical(url),match=key?.match(/~crop,(\d+),(\d+),(\d+),(\d+)~/);
        requireGate(match&&key.replace(match[0],'')===m.urlKey&&Number(match[1])===0&&Number(match[2])===y&&Number(match[3])===f.width,'NATIVE_DETAILS_SPLIT_COVERAGE_MISMATCH',[f.slot,cursor+1]);
        parts.push(Number(match[4]));y+=Number(match[4]);urls.push(url);cursor++;
      }
      // Only this operation's native confirmation may attest its observed
      // display-quantized line. New tasks always calculate the true midpoint.
      const proof=confirmedMidpoint?.slot===f.slot?confirmedMidpoint:null;
      requireGate(safeNativeParts(f,parts,proof?.exact===true?0:midpointVariance(f,{height:proof?.previewHeight}))&&
        (!proof||(proof.urlKey===m.urlKey&&JSON.stringify(proof.parts)===JSON.stringify(parts))),
        'NATIVE_DETAILS_UNSAFE_OR_LOSSY_SPLIT',[f.slot,parts]);
    }
    bindings.push({slot:f.slot,sha256:f.sha256,materialId:m.id,urlKey:m.urlKey,observedUrls:urls,blockIndices:urls.map((_,i)=>start+i+1),role:'detail',order:f.order,verified:true,receiptType:'form-image-binding',verificationScope:'native-detail-order-and-full-coverage'});
  }
  requireGate(cursor===blocks.length,'NATIVE_DETAILS_EXTRA_BLOCKS');return bindings;
}

export function createNativeDetailsAdapter(d){
  const {page,state,persist,identity,guard,read,write,stage,catalog,openFolder,canonical,targets,now,profile}=d;
  state.detailBatches??=[];
  const planFor=(b,assets,ctx)=>{
    guard(ctx);identity(b);
    const plan=nativeDetailPlan(b,assets,profile);
    if(ctx.expectedNativePlanId)requireGate(plan.id===ctx.expectedNativePlanId&&state.detailBatches.some(op=>op.id===plan.id),
      'RESUME_NATIVE_DETAIL_CHECKPOINT_CHANGED',[ctx.expectedNativePlanId]);
    return plan;
  };
  const snapshot=ctx=>read(()=>page.snapshot({scope:'full_page'}),ctx).then(String);
  const dom=ctx=>read(()=>d.readDetails?d.readDetails(page,ctx):page.evaluate(readNativeDetailDom,targets.detail),ctx);
  const folderScope=s=>{requireGate(!VERIFICATION.test(s),'VERIFICATION_REQUIRED');};
  async function pickerFolder(folder,ctx,{strict=false}={}){
    let s=await snapshot(ctx);folderScope(s);requireGate(s.includes('搜索图片名称'),'NATIVE_DETAILS_PICKER_UNREADY');
    const tree='loc=role:treeitem[name='+JSON.stringify(folder)+']',hasTree=v=>v.split(/\r?\n/).some(l=>l.includes('treeitem')&&l.includes('name='+JSON.stringify(folder)));
    if(!hasTree(s)){
      await write(()=>page.fill('input[placeholder="请输入文件夹名称"]',folder),ctx);
      const option='loc=role:option[name='+JSON.stringify(folder)+']';
      const wait=()=>page.waitForSelector(option,{state:'visible',timeout:guard(ctx)});
      if(strict)await waitObserved({operation:'locate-numbered-detail-folder',ctx,wait});
      else await read(wait,ctx);
      await write(()=>page.click(option,{label:'选择本款详情素材目录',timeout:guard(ctx)}),ctx);s=await snapshot(ctx);
      if(strict)folderScope(s);
    }
    if(hasTree(s))await write(()=>page.click(tree,{label:'进入本款详情素材目录',timeout:guard(ctx)}),ctx);
    else if(strict)requireGate(s.includes('Breadcrumb')&&s.includes('text '+JSON.stringify(folder)),'NATIVE_DETAILS_PICKER_FOLDER_UNVERIFIED',[folder]);
  }
  function sharedMaterials(b,plan,ctx){
    const s=ctx.imageState,wantedTask=b.taskId||null;
    requireGate(state.storeName===b.store.name&&state.style===plan.style&&state.folder===plan.folder,'NATIVE_DETAILS_SHARED_RECEIPT_SCOPE');
    if(s){
      requireGate(s.snapshotVersion===1&&s.storeName===b.store.name&&s.style===plan.style&&s.folder===plan.folder&&
        (s.taskId||null)===wantedTask&&Array.isArray(s.materials)&&Array.isArray(s.queue),'NATIVE_DETAILS_SHARED_SNAPSHOT_SCOPE');
      requireGate(!s.queue.some(busyQueue),'MEDIA_UPLOAD_INTENT_UNRESOLVED');
    }
    const materials=plan.files.map(f=>{
      const sameScope=m=>m.verified===true&&m.slot===f.slot&&m.sha256===f.sha256&&m.name===f.name&&m.id&&
        !String(m.id).startsWith('url:')&&(!m.serverName||m.serverName===m.name)&&m.urlKey&&m.url&&canonical(m.url)===m.urlKey;
      // Older native batches used 001-STYLE.jpg. An old receipt for the same
      // source bytes must not replace or shadow this batch's canonical name.
      const rows=state.uploads.filter(m=>m.name===f.name);
      requireGate(rows.length===1&&sameScope(rows[0]),'NATIVE_DETAILS_SHARED_MATERIAL_UNVERIFIED',[f.slot]);
      if(s){
        const seen=s.materials.filter(m=>m.name===f.name);
        requireGate(seen.length===1&&sameScope(seen[0])&&seen[0].id===rows[0].id&&seen[0].urlKey===rows[0].urlKey,
          'NATIVE_DETAILS_SHARED_SNAPSHOT_MISMATCH',[f.slot]);
        return {...seen[0]};
      }
      return {...rows[0]};
    });
    requireGate(new Set(materials.map(m=>m.id)).size===plan.files.length&&new Set(materials.map(m=>m.urlKey)).size===plan.files.length,
      'NATIVE_DETAILS_SHARED_MATERIAL_IDENTITY_DUPLICATE');
    return materials;
  }
  async function waitObserved({operation,slot,ctx,wait}){
    try{return await read(wait,ctx);}
    catch(error){
      if(error.code==='VERIFICATION_REQUIRED'||error.code==='MEDIA_ABORTED'||error.code==='MEDIA_DEADLINE')throw error;
      // One bounded observation after a failed wait can surface a challenge.
      // No click, refresh or guessed retry in this branch.
      folderScope(await snapshot(ctx));
      throw new GateError('NATIVE_DETAILS_OBSERVATION_TIMEOUT',[{operation,slot:slot??null,cause:error.code||error.message}]);
    }
  }
  async function waitDetailOutcome(plan,ctx,afterSplit=false){
    const operation=afterSplit?'observe-split-detail-blocks':'observe-native-detail-placement';
    const args={...targets.detail,afterSplit,count:plan.files.reduce((n,f)=>n+f.cutRanges.length+1,0)};
    ctx.onStep?.({operation});
    await waitObserved({operation,ctx,wait:()=>page.waitForFunction(nativeDetailOutcomeReady,args,{timeout:guard(ctx)})});
    folderScope(await snapshot(ctx));
  }
  async function clearPreviousMain34Picker(b,ctx,view){
    const previousPicker=view.includes('选择图片')&&view.includes('搜索图片名称');
    const incompatibleDialog=s=>/dialog "(上传素材|上传结果|长图分割)"/.test(s);
    requireGate(!incompatibleDialog(view),'NATIVE_DETAILS_PREVIOUS_DIALOG_OPEN');
    if(!previousPicker)return;
    // A positive confirmation count may represent a pending manual choice.
    requireGate(!/确定[（(][1-9]\d*[）)]/.test(view)&&b.category?.leafId&&typeof page.url==='function',
      'NATIVE_DETAILS_PREVIOUS_DIALOG_OPEN');
    const correctForm=async()=>exactUnsubmittedListing(await read(()=>page.url(),ctx),b);
    requireGate(await correctForm(),'NATIVE_DETAILS_PREVIOUS_DIALOG_OPEN');
    const args={storeName:b.store.name};
    const seen=await read(()=>page.evaluate(readPreviousMain34Picker,args),ctx);
    requireGate(!seen?.challenges,'VERIFICATION_REQUIRED');
    requireGate(seen?.frames===1&&seen.known&&seen.neutral&&seen.store&&!seen.blocked,
      'NATIVE_DETAILS_PREVIOUS_DIALOG_OPEN');
    const expect=b.assets.filter(a=>a.role==='main34').sort((a,c)=>a.order-c.order);
    const marks=expect.map(a=>state.bindings.filter(x=>x.verified===true&&x.slot===a.slot&&x.sha256===a.sha256&&x.role==='main34'&&x.urlKey));
    const protectedImages=images=>Array.isArray(images)&&expect.length>0&&
      expect.every((a,i)=>a.order===i+1&&marks[i].length===1&&images[i]?.length===1&&canonical(images[i][0])===marks[i][0].urlKey);
    requireGate(protectedImages(seen.images),'NATIVE_DETAILS_PREVIOUS_MAIN34_NOT_VERIFIED');
    ctx.onStep?.({operation:'close-known-34-picker-before-detail'});
    await write(()=>page.click('loc=css:#sell-field-threeToFourImages .sell-component-info-wrapper-label',
      {label:'点击已核实的3:4主图标签收起旧选图框',timeout:Math.min(2000,guard(ctx))}),ctx);
    await waitObserved({operation:'observe-previous-34-picker-close',ctx,
      wait:()=>page.waitForFunction(readPreviousMain34Picker,{testClosed:true},{timeout:Math.min(2000,guard(ctx))})});
    const next=await snapshot(ctx);folderScope(next);
    const after=await read(()=>page.evaluate(readPreviousMain34Picker,args),ctx);
    requireGate(!after?.challenges,'VERIFICATION_REQUIRED');
    requireGate(await correctForm()&&after?.frames===0&&after.store&&!after.blocked&&
      !incompatibleDialog(next)&&!(next.includes('选择图片')&&next.includes('搜索图片名称')),
      'NATIVE_DETAILS_PREVIOUS_DIALOG_OPEN');
    requireGate(protectedImages(after.images)&&JSON.stringify(after.images)===JSON.stringify(seen.images),
      'NATIVE_DETAILS_PREVIOUS_MAIN34_NOT_VERIFIED');
  }
  async function dispatchSharedDetails(b,plan,materials,ctx){
    requireGate(typeof d.checkboxRef==='function','NATIVE_DETAILS_CHECKBOX_RESOLVER_REQUIRED');
    const prefixOf=f=>{
      const prefix=f.name.match(/^(.+-detail-)(\d{3})-/);
      return prefix&&Number(prefix[2])===f.order?prefix[1]:null;
    };
    const prefix=prefixOf(plan.files[0]);
    requireGate(prefix&&plan.files.every(f=>prefixOf(f)===prefix),'NATIVE_DETAILS_NUMBERED_GROUP_REQUIRED');
    const view=await snapshot(ctx);folderScope(view);
    await clearPreviousMain34Picker(b,ctx,view);
    const op={id:plan.id,style:plan.style,folder:plan.folder,taskId:b.taskId||null,
      files:plan.files.map(f=>({slot:f.slot,name:f.name,sha256:f.sha256})),status:'selecting',at:now(),dispatched:true,
      reusedPreupload:true,materials,selectedCount:0,selectionInFlight:null};
    state.detailBatches.push(op);persist();
    ctx.onStep?.({operation:'open-numbered-detail-picker'});
    await write(()=>page.click('loc=css:'+targets.detail.root+' '+targets.detail.open,
      {label:'打开完整详情批量图片选择',timeout:guard(ctx)}),ctx);
    await waitObserved({operation:'open-numbered-detail-picker',ctx,wait:()=>page.waitForSelector(pickerSearch,{state:'visible',timeout:guard(ctx)})});
    await pickerFolder(plan.folder,ctx,{strict:true});
    ctx.onStep?.({operation:'filter-numbered-detail-group'});
    await write(()=>page.fill(pickerSearch,prefix),ctx);
    await write(()=>page.press(pickerSearch,'Enter'),ctx);
    let filtered=await snapshot(ctx),cards=materialCardNames(filtered);
    const missing=plan.files.filter(f=>!cards.includes(f.name));
    for(const f of missing){
      await waitObserved({operation:'find-numbered-detail',slot:f.slot,ctx,
        wait:()=>page.waitForSelector(thumbnailLocator(f.name),{state:'visible',timeout:guard(ctx)})});
    }
    if(missing.length){filtered=await snapshot(ctx);cards=materialCardNames(filtered);}
    const selection=nativeSelection(filtered,plan);
    requireGate(filtered.includes('选择图片')&&filtered.includes('搜索图片名称')&&filtered.includes(plan.folder)&&
      !selection.countAmbiguous&&(selection.count??0)===0,'NATIVE_DETAILS_PICKER_START_UNVERIFIED');
    requireGate(plan.files.every(f=>cards.filter(name=>name===f.name).length===1),'NATIVE_DETAILS_FILTERED_GROUP_NOT_EXACT');
    for(const f of plan.files){
      ctx.onStep?.({operation:'select-numbered-detail',slot:f.slot});
      await waitObserved({operation:'hover-numbered-detail',slot:f.slot,ctx,
        wait:()=>page.hover(thumbnailLocator(f.name),{label:'显示第 '+f.order+' 张详情的选择框',timeout:guard(ctx)})});
      const view=await snapshot(ctx),current=nativeSelection(view,plan);
      requireGate(!current.countAmbiguous&&(current.count??0)===op.selectedCount,'NATIVE_DETAILS_SELECTION_CHANGED',[f.slot]);
      const ref=d.checkboxRef(view,f.name),refId=String(ref).match(/^@(\d+)$/)?.[1];
      const box=refId?view.split(/\r?\n/).find(l=>l.includes('ref='+refId+']')||l.includes('ref='+refId+',')):null;
      requireGate(box&&!checked.test(box),'NATIVE_DETAILS_CHECKBOX_ALREADY_SELECTED',[f.slot]);
      op.selectionInFlight=f.slot;persist();
      await write(()=>page.click(ref,{label:'按顺序勾选第 '+f.order+' 张详情',timeout:guard(ctx)}),ctx);
      ctx.onStep?.({operation:'observe-numbered-detail-selection',slot:f.slot});
      await waitObserved({operation:'observe-numbered-detail-selection',slot:f.slot,ctx,
        wait:()=>page.waitForSelector(countedConfirm(f.order),{state:'visible',timeout:guard(ctx)})});
      op.selectedCount=f.order;op.selectionInFlight=null;persist();
    }
    op.status='selected';persist();
    return {status:'ready_to_confirm',planId:plan.id,count:op.selectedCount,verified:false,submitted:false};
  }
  async function verifyMaterials(b,plan,op,ctx){
    await openFolder(b,false,ctx);const c=await catalog(b,ctx),materials=[];
    requireGate(c.inFolder===true,'NATIVE_DETAILS_FOLDER_UNVERIFIED');
    for(const f of plan.files){
      const found=c.rows.filter(r=>r.name===f.name);requireGate(found.length<=1,'NATIVE_DETAILS_NAME_AMBIGUOUS',[f.name]);
      if(!found.length)continue;
      const r=found[0],key=canonical(r.url);requireGate(r.id&&key,'NATIVE_DETAILS_CATALOG_ID_REQUIRED',[f.name]);
      const old=(op.materials||[]).find(m=>m.name===f.name);
      requireGate(!old||(old.id===r.id&&old.urlKey===key),'NATIVE_DETAILS_REMOTE_CHANGED',[f.name]);
      materials.push({...r,urlKey:key,slot:f.slot,sha256:f.sha256,verified:true,receiptType:'material-upload',nativePlanId:plan.id});
    }
    if(materials.length===plan.files.length){op.materials=materials;op.uploadVerifiedAt=now();
      state.uploads=[...state.uploads.filter(x=>!materials.some(m=>m.name===x.name)),...materials];persist();}
    return materials;
  }
  async function finish(b,plan,op,ctx){
    const actual=await dom(ctx);
    requireGate(actual.visible&&actual.hasPanel,'NATIVE_DETAILS_TARGET_NOT_VISIBLE');
    if(!actual.blocks.length)return {status:'pending',phase:op.status,verified:false,planId:plan.id,submitted:false};
    const bindings=auditNativeDetailBlocks(plan,op.materials||[],actual.blocks,canonical,op.confirmedMidpoint);
    op.status='bound';op.bindings=bindings;op.boundAt=now();
    state.bindings=[...state.bindings.filter(x=>!bindings.some(y=>y.slot===x.slot)),...bindings];persist();
    return {status:'bound',verified:true,bindings,materials:op.materials,planId:plan.id,sourceCount:plan.files.length,blockCount:actual.blocks.length,
      stageReadbackRequired:true,submitted:false,runtimeVerified:false};
  }
  async function splitOrFinish(b,plan,op,ctx){
    const readSplit=async()=>{
      const s=await read(()=>d.readSplit?d.readSplit(page,ctx):page.evaluate(readNativeSplitDom),ctx);
      return s?{...s,parts:normalizeNativeParts(s.height,s.parts)}:null;
    };
    const allowed=plan.files.filter(f=>f.cutRanges.length).map(f=>({...f,urlKey:op.materials?.find(m=>m.name===f.name)?.urlKey}));
    const fileFor=s=>{
      if(!s||s.ambiguous)return null;
      const matching=allowed.filter(f=>f.width===s.width&&f.height===s.height&&f.urlKey&&f.urlKey===canonical(s.url));
      return matching.length===1?matching[0]:null;
    };
    const centered=(f,s)=>safeNativeParts(f,s?.parts,midpointVariance(f,s?.image));
    const hold=(f,s)=>({status:'held',reason:f&&s?.parts?'NATIVE_DETAILS_MIDPOINT_NOT_CONFIRMED':'NATIVE_DETAILS_MIDPOINT_PREVIEW_UNVERIFIED',
      scope:'current-unsubmitted-detail-module',slot:f?.slot??null,observedParts:s?.parts??null,verified:false,planId:plan.id,submitted:false});
    async function waitSplit(previous=null){
      if(d.readSplit||typeof page.waitForFunction!=='function')return null;
      const operation=previous?'observe-native-split-adjustment':'wait-native-split-ready';
      ctx.onStep?.({operation});
      const files=allowed.map(({urlKey,width,height,cutRanges,maxPartHeight})=>({urlKey,width,height,cutRanges,maxPartHeight}));
      try{
        await waitObserved({operation,ctx,wait:()=>page.waitForFunction(readNativeSplitDom,
          {files,previous,minPreviewHeight:MIN_MIDPOINT_PREVIEW_HEIGHT,observeOnly:!!previous},{timeout:Math.min(previous?1800:5000,guard(ctx))})});
      }catch(e){if(e.code==='NATIVE_DETAILS_OBSERVATION_TIMEOUT')return null;throw e;}
      folderScope(await snapshot(ctx));
      return readSplit();
    }
    let split=await readSplit();
    if(split){
      if(op.splitDispatched)return {status:'pending',phase:'splitting',verified:false,planId:plan.id,submitted:false};
      let f=fileFor(split);
      // The preview image can render before the split rules or draggable line.
      // Never turn this transient state into a terminal business-data failure.
      if((!f&&!split.url)||(f&&!centered(f,split)&&(!split.parts||f.cutRanges.length===1&&!split.lineHit))){
        split=await waitSplit()||split;f=fileFor(split);
      }
      if(!f)return hold(f,split);
      const moves=op.splitAdjustments;
      const ledger=Array.isArray(moves)?moves:op.splitAdjustmentDispatched?null:[];
      const distance=(n,r)=>Math.max(r.min-n,0,n-r.max);
      while(!centered(f,split)&&ledger&&ledger.length<2&&page.mouse){
        const prev=ledger.at(-1),move=nativeSplitRelativeMove(f,split);
        if(!move)break;
        // A second drag is corrective only after reliable, strictly closer
        // readback of the first. A dispatched-but-unknown move is never replayed.
        if(prev&&!(prev.slot===f.slot&&prev.urlKey===f.urlKey&&JSON.stringify(prev.after)===JSON.stringify(split.parts)&&
          distance(prev.after[0],f.cutRanges[0])<distance(prev.before[0],f.cutRanges[0])))break;
        const {x,from,to,target}=move;
        ctx.onStep?.({operation:'adjust-native-split',slot:f.slot});
        const attempt={slot:f.slot,urlKey:f.urlKey,before:[...split.parts],target,at:now()};
        ledger.push(attempt);op.splitAdjustments=ledger;op.splitAdjustmentDispatched=true;persist();
        await write(()=>page.mouse.move(x,from,{label:'定位原生详情分割线'}),ctx);
        await write(()=>page.mouse.down(),ctx);
        try{await write(()=>page.mouse.move(x,to,{label:'移至原图高度中点'}),ctx);}finally{await page.mouse.up();}
        let next=await readSplit();
        if(!next?.parts||JSON.stringify(next.parts)===JSON.stringify(attempt.before))next=await waitSplit(attempt.before)||next;
        if(fileFor(next)?.slot!==f.slot||!next?.parts||JSON.stringify(next.parts)===JSON.stringify(attempt.before))return hold(f,next);
        attempt.after=[...next.parts];attempt.observedAt=now();persist();split=next;
      }
      if(!centered(f,split))return hold(f,split);
      ctx.onStep?.({operation:'confirm-native-split',slot:f.slot});
      op.confirmedMidpoint={slot:f.slot,urlKey:f.urlKey,parts:[...split.parts],previewHeight:split.image?.height??null};
      op.splitDispatched=true;op.status='splitting';persist();
      await write(()=>page.click('loc=role:button[name="确认全部分割"]',{label:'确认原图中点分割',timeout:guard(ctx)}),ctx);
      if(plan.unified)await waitDetailOutcome(plan,ctx,true);
    }
    return finish(b,plan,op,ctx);
  }
  return {
    async dispatchNativeDetails(b,assets,ctx={}){
      const plan=planFor(b,assets,ctx),prior=state.detailBatches.find(x=>x.id===plan.id);
      if(prior)return {status:prior.status==='bound'?'already-bound':'pending',planId:plan.id,verified:false,submitted:false};
      requireGate(!state.detailBatches.some(x=>x.status!=='bound'&&(!plan.unified||x.reusedPreupload&&(x.taskId||null)===(b.taskId||null))),
        'NATIVE_DETAILS_OTHER_INTENT_UNRESOLVED');
      requireGate(!state.queue.some(busyQueue),'MEDIA_UPLOAD_INTENT_UNRESOLVED');
      const shared=plan.unified?sharedMaterials(b,plan,ctx):null;
      const before=await dom(ctx);requireGate(before.visible&&before.hasPanel&&before.blocks.length===0,'NATIVE_DETAILS_TARGET_NOT_EMPTY');
      if(shared)return dispatchSharedDetails(b,plan,shared,ctx);
      await openFolder(b,true,ctx);const c=await catalog(b,ctx);
      requireGate(c.inFolder&&c.complete===true,'NATIVE_DETAILS_CATALOG_INCOMPLETE');
      requireGate(!c.rows.some(r=>plan.files.some(f=>f.name===r.name)),'NATIVE_DETAILS_EXISTING_UNATTESTED');
      const staged=await stage(plan,ctx);guard(ctx);
      requireGate(staged.length===plan.files.length&&staged.every((x,i)=>x.name===plan.files[i].name&&x.sha256===plan.files[i].sha256&&x.stagedPath),'NATIVE_DETAILS_STAGE_INVALID');
      if(d.openNativePicker)await write(()=>d.openNativePicker(page,{plan,ctx}),ctx);
      else{
        await write(()=>page.click('loc=css:'+targets.detail.root+' '+targets.detail.open,{label:'打开完整详情批量图片选择',timeout:guard(ctx)}),ctx);
        await read(()=>page.waitForSelector('input[placeholder="搜索图片名称"]',{state:'visible',timeout:guard(ctx)}),ctx);
        await pickerFolder(plan.folder,ctx);
        await write(()=>page.click('loc=role:button[name="本地上传"]',{label:'打开详情原生批量上传',timeout:guard(ctx)}),ctx);
      }
      const s=await snapshot(ctx);folderScope(s);
      requireGate(s.includes('dialog "上传素材"')&&s.includes('点击/拖拽，批量导入文件')&&s.includes(plan.folder),'NATIVE_DETAILS_UPLOAD_DESTINATION_UNVERIFIED');
      const op={id:plan.id,style:plan.style,folder:plan.folder,taskId:b.taskId||null,files:plan.files.map(f=>({slot:f.slot,name:f.name,sha256:f.sha256})),status:'dispatching',at:now(),dispatched:true,materials:[]};
      state.detailBatches.push(op);persist();
      try{
        await write(()=>page.setInputFiles('loc=css:[role=dialog] input[type=file][multiple]',staged.map(x=>x.stagedPath.replaceAll('\\','/'))),ctx);
        op.status='dispatched';op.dispatchedAt=now();persist();
        return {status:'pending',phase:'dispatched',planId:plan.id,count:staged.length,verified:false,submitted:false};
      }catch(e){op.status='unknown';persist();throw e;}
    },
    async settleNativeDetails(b,assets,ctx={}){
      const plan=planFor(b,assets,ctx),op=state.detailBatches.find(x=>x.id===plan.id);
      requireGate(op?.dispatched,'NATIVE_DETAILS_DISPATCH_REQUIRED');
      if(plan.unified){
        const current=sharedMaterials(b,plan,ctx);
        requireGate(op.reusedPreupload===true&&op.materials?.length===plan.files.length&&current.every((m,i)=>
          ['name','slot','sha256','id','urlKey'].every(key=>m[key]===op.materials[i]?.[key])),'NATIVE_DETAILS_SHARED_INTENT_MISMATCH');
        if(op.status==='bound')return finish(b,plan,op,ctx);
        if(['confirming','splitting'].includes(op.status)){
          const view=await snapshot(ctx);folderScope(view);
          // A previously dispatched confirmation is read back only; it is
          // never replayed, and no split is inferred from a progress status.
          if(op.status==='confirming'&&nativeSelection(view,plan).ready)
            return {status:'pending',phase:op.status,planId:plan.id,verified:false,submitted:false};
          return splitOrFinish(b,plan,op,ctx);
        }
        requireGate(op.status==='selected'&&op.selectedCount===plan.files.length&&!op.selectionInFlight&&!op.confirmDispatched,
          'NATIVE_DETAILS_SELECTION_INTENT_UNRESOLVED',[op.selectionInFlight||plan.files[op.selectedCount]?.slot]);
        const selected=nativeSelection(await snapshot(ctx),plan);
        requireGate(selected.ready,'NATIVE_DETAILS_SELECTION_CHANGED');
        op.status='confirming';op.confirmDispatched=true;persist();
        ctx.onStep?.({operation:'confirm-numbered-details'});
        await write(()=>page.click(selected.confirmSelector,{label:'一次确认完整编号详情组',timeout:guard(ctx)}),ctx);
        await waitDetailOutcome(plan,ctx);
        return splitOrFinish(b,plan,op,ctx);
      }
      if(op.status==='bound')return finish(b,plan,op,ctx);
      if(['confirming','splitting'].includes(op.status))return splitOrFinish(b,plan,op,ctx);
      const result=await read(()=>d.readUploadResult?d.readUploadResult(page,plan,ctx):page.evaluate(readNativeUploadResult,{folder:plan.folder,names:plan.files.map(f=>f.name)}),ctx);
      if(result.ready){
        requireGate(!op.resultCompletionDispatched,'NATIVE_DETAILS_RESULT_CLOSE_UNRESOLVED');
        op.resultCompletionDispatched=true;persist();
        await write(()=>page.click('loc=role:button[name="完成"]',{label:'关闭本批已全数成功的上传结果',timeout:guard(ctx)}),ctx);
      }
      const selected=nativeSelection(await snapshot(ctx),plan);
      if(!selected.ready)return {status:'pending',phase:op.status,planId:plan.id,verified:false,submitted:false};
      const materials=await verifyMaterials(b,plan,op,ctx);
      if(materials.length!==plan.files.length)return {status:'pending',phase:'catalog-readback',planId:plan.id,verified:false,submitted:false};
      // Catalog I/O may take time: recheck the same selection immediately
      // before the only confirmation. This is not a full form rescan.
      requireGate(nativeSelection(await snapshot(ctx),plan).ready,'NATIVE_DETAILS_SELECTION_CHANGED');
      op.status='confirming';op.confirmDispatched=true;persist();
      await write(()=>page.click(selected.confirmSelector,{label:'一次确认完整编号详情组',timeout:guard(ctx)}),ctx);
      return splitOrFinish(b,plan,op,ctx);
    },
    async bindOrderedDetails(b,assets,ctx={}){
      await this.dispatchNativeDetails(b,assets,ctx);
      return this.settleNativeDetails(b,assets,ctx);
    },
    meta:{nativeOrderedDetails:true,runtimeVerified:false,settlement:'dependency-point-single-observation',rollbackScope:'current-unsubmitted-detail-module',deletesMaterials:false}
  };
}
