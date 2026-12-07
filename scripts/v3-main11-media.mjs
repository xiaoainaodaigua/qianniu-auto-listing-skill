import {GateError,requireGate} from './v3-core.mjs';
import {VERIFICATION} from './v3-ego-bootstrap.mjs';

const json=v=>JSON.stringify(String(v));
const search='loc=css:input[placeholder="搜索图片名称"]';
const folderSearch='loc=css:input[placeholder="请输入文件夹名称"]';
export const MAIN11_PICKER_IFRAME='sucai-selector-ng';

export function main11PickerVisible({fragment,hidden=false}){
  const visible=[...document.querySelectorAll('iframe')].some(e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&e.getAttribute('src')?.includes(fragment));
  return hidden?!visible:visible;
}

// Read-only hit test: the known photo menu can cover the following group.
// Only structural form space is eligible; never touch a menu item or control.
export function photoOperatorMenuState({root,closed=false}){
  const visible=e=>{
    const r=e.getBoundingClientRect(),cs=getComputedStyle(e);
    return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.top<innerHeight&&r.left<innerWidth&&cs.visibility==='visible'&&cs.display!=='none';
  };
  const selector='ul[role="menu"].sell-component-material-item-media-operator';
  const menus=[...document.querySelectorAll(selector)].filter(visible);
  if(closed)return menus.length===0;
  if(!menus.length)return {status:'clear'};
  if(menus.length!==1)return {status:'blocked'};
  const labels=[...menus[0].querySelectorAll('[role="menuitem"]')].map(e=>e.textContent.replace(/\s+/g,''));
  if(!['裁剪','替换','删除'].every(label=>labels.includes(label)))return {status:'blocked'};
  if([...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"]')]
    .some(e=>e!==menus[0]&&visible(e)))return {status:'blocked'};
  const field=document.querySelector(root);
  if(!field)return {status:'blocked'};
  const interactive='a,button,input,select,textarea,label,[tabindex],[contenteditable],[role="button"],[role="menu"],[role="menuitem"],[role="dialog"],.drag-item,.empty-container';
  for(const el of [field.querySelector('.sell-component-info-wrapper-label'),field]){
    if(!el||!visible(el)||el.closest(interactive))continue;
    const r=el.getBoundingClientRect();
    const l=Math.max(0,r.left),t=Math.max(0,r.top),a=Math.min(innerWidth,r.right),b=Math.min(innerHeight,r.bottom);
    if(a-l<8||b-t<8)continue;
    for(const [x,y] of [[a-4,t+4],[l+4,t+4],[a-4,b-4],[l+4,b-4],[(l+a)/2,(t+b)/2]]){
      const hit=document.elementFromPoint(x,y);
      if(hit===el)return {status:'open',x,y};
    }
  }
  return {status:'blocked'};
}

export async function movePhotoMenuClear({p,root,guard}){
  await guard();
  const s=await p.evaluate(photoOperatorMenuState,{root});
  if(s?.status==='clear')return false;
  requireGate(s?.status==='open'&&Number.isFinite(s.x)&&Number.isFinite(s.y),'MAIN_PHOTO_MENU_NO_SAFE_DISMISS_TARGET');
  await p.mouse.move(s.x,s.y,{label:'移到商品表单空白处收起主图浮层'});
  await p.waitForFunction(photoOperatorMenuState,{root,closed:true},{timeout:1800});
  return true;
}

export function main11SlotReady({target,order,key}){
  const node=document.querySelector(target.root)?.querySelectorAll(target.items)[order-1];
  const urls=[...(node?.querySelectorAll('img')||[])].filter(x=>x.getClientRects().length).filter(x=>x.complete===true&&x.naturalWidth>0).map(x=>x.currentSrc||x.src).filter(x=>x&&!x.includes('.svg'));
  if(urls.length!==1)return false;
  try{
    const u=new URL(urls[0],location.href);
    return u.hostname.toLowerCase()+u.pathname.replace(/\.(jpg|jpeg|png|webp)_(?:\d+x\d+|\d+x\d+q\d+)[^/]*$/i,'.$1')===key;
  }catch{return false;}
}

export function materialCardNames(snapshot){
  const lines=String(snapshot).split(/\r?\n/);
  return lines.flatMap((l,i)=>{
    const name=l.match(/^(\s*)text ("[^"]+\.(?:jpg|jpeg|png|webp|bmp|gif|heic)")$/i);
    const size=lines[i+1]?.match(/^(\s*)text "\d+x\d+"$/);
    if(!name||!size||name[1]!==size[1])return [];
    try{return [JSON.parse(name[2])];}catch{return [];}
  });
}

export function thumbnailLocator(name){
  // Scoped to the nearest container that owns the exact filename and one CDN
  // image. It resolves pixels of the thumbnail, not its caption or a neighbor.
  requireGate(typeof name==='string'&&/^[\p{L}\p{N}_.()（）、 +\-]+\.(?:jpg|jpeg|png|webp|bmp|gif|heic)$/iu.test(name),'MAIN11_UNSUPPORTED_MATERIAL_NAME');
  const img='descendant::img[contains(@src,"alicdn.com") or contains(@src,"tbcdn.cn")]';
  return 'xpath=//*[text()[normalize-space(.)='+JSON.stringify(name)+']]/ancestor::*[count('+img+')=1][1]/'+img;
}

export function cardCheckboxLocator(name,key){
  requireGate(typeof name==='string'&&/^[\p{L}\p{N}_.()（）、 +\-]+\.(?:jpg|jpeg|png|webp|bmp|gif|heic)$/iu.test(name),'MAIN11_UNSUPPORTED_MATERIAL_NAME');
  const img=typeof key==='string'&&key
    ? 'descendant::img[contains(@src,'+JSON.stringify(key)+')]'
    : 'descendant::img[contains(@src,"alicdn.com") or contains(@src,"tbcdn.cn")]';
  const card='//*[text()[normalize-space(.)='+JSON.stringify(name)+']]/ancestor::*[count('+img+')=1][1]';
  const cb='descendant::*[(@type="checkbox" or @role="checkbox") and not(@disabled) and not(@aria-disabled="true") and not(@aria-checked="true")]';
  return 'xpath='+card+'/'+cb;
}

function uniquePlan(assets,materials,role){
  const ordered=[...assets].sort((a,b)=>a.order-b.order);
  requireGate(ordered.length>0&&ordered.length<=5&&ordered.every((a,i)=>a.role===role&&a.order===i+1)&&new Set(ordered.map(a=>a.slot)).size===ordered.length,'MAIN11_SEQUENCE_INVALID');
  const plan=ordered.map(asset=>{
    const candidates=materials.filter(m=>m.verified===true&&m.slot===asset.slot&&m.sha256===asset.sha256&&m.id&&m.urlKey);
    requireGate(candidates.length===1,'MAIN11_EXISTING_MATERIAL_UNVERIFIED',[asset.slot]);
    const material=candidates[0],name=material.serverName||material.name;
    requireGate(!!name,'MAIN11_EXISTING_MATERIAL_UNVERIFIED',[asset.slot]);
    return {asset,material,name};
  });
  for(const key of ['name','id','urlKey']){
    const values=plan.map(x=>key==='name'?x.name:x.material[key]);
    requireGate(new Set(values).size===values.length,'MAIN11_MATERIAL_AMBIGUOUS',[key]);
  }
  return plan;
}

function observations(plan,dom,canonical){
  return plan.map(entry=>{
    const {asset,material}=entry,rows=dom.filter(x=>x.slot===asset.slot);
    const row=rows[0];
    requireGate(rows.length===1&&row&&!row.unavailable&&!row.unsupported&&row.count>=asset.order,'MAIN11_SLOT_NOT_AVAILABLE',[asset.slot]);
    const urls=row.urls||[];
    const matched=urls.length===1&&canonical(urls[0])===material.urlKey;
    requireGate(!urls.length||matched,'MAIN11_EXISTING_SLOT_CONFLICT',[asset.slot]);
    return {...entry,matched};
  });
}

export async function bindMain11InOnePicker({page,assets,materials,folder,target,requested,canonical,checkboxRef,
    readForm,guard,assertControl=async()=>{},intent,settle,progress,role='main11'}){
  requireGate(['main11','main34'].includes(role),'MAIN_PHOTO_ROLE_UNSUPPORTED');
  const roleName=role==='main11'?'1:1':'3:4';
  const plan=uniquePlan(assets,materials,role),args={fragment:MAIN11_PICKER_IFRAME};
  const bySlot=new Map(plan.map(x=>[x.asset.slot,x]));
  const wanted=new Map(requested.map(r=>[r.slot,r]));
  requireGate(wanted.size===requested.length&&requested.every(r=>bySlot.get(r.slot)?.asset.sha256===r.sha256&&bySlot.get(r.slot)?.material.id===r.materialId),'MAIN11_REQUEST_MISMATCH');
  let step='read-current-positions',slot=null,writes=0,opening=0;
  const timeout=(limit=4500)=>Math.min(limit,guard());
  const set=(s,x)=>{step=s;slot=x?.asset.slot??slot;progress?.({operation:s,slot,role});};
  const report=()=>({step,slot,role});
  const snap=async()=>{
    guard();
    const s=String(await page.snapshot({scope:'full_page'}));
    requireGate(!VERIFICATION.test(s),'VERIFICATION_REQUIRED',[report()]);
    guard();return s;
  };
  const click=async(sel,label)=>{await assertControl();await page.click(sel,{timeout:timeout(),label});};
  const wait=async sel=>page.waitForSelector(sel,{state:'visible',timeout:timeout()});
  try{
    // A previously open verification layer takes priority over any action.
    let view=await snap(),initial=observations(plan,await readForm(),canonical);
    const seen=initial.filter(x=>x.matched);
    for(const x of seen)await settle(x,{recovered:true});
    const missing=initial.filter(x=>!x.matched);
    const fill=missing.filter(x=>wanted.has(x.asset.slot));
    if(!fill.length)return {bindings:seen.filter(x=>wanted.has(x.asset.slot)),written:0,pickerOpens:0};
    set('resume-position',fill[0]);
    const first=missing[0].asset.order;
    requireGate(!seen.some(x=>x.asset.order>first)&&fill.every((x,i)=>x.asset.order===first+i),'MAIN11_NONCONTIGUOUS_RESUME',[report()]);
    // Validate all pending writes before opening. A missing position with an
    // uncertain prior click may not be resent until the operator reconciles it.
    for(const x of fill)await intent(x,{checkOnly:true});
    if(await page.evaluate(main11PickerVisible,args)){
      set('close-old-picker',fill[0]);
      await click('loc=css:'+target.root+' .sell-component-info-wrapper-label','关闭上一素材窗口');
      await page.waitForFunction(main11PickerVisible,{...args,hidden:true},{timeout:timeout(2200)});
    }
    let operator=await page.evaluate(photoOperatorMenuState,{root:target.root});
    if(operator.status!=='clear'){
      set('dismiss-known-photo-menu',fill[0]);
      await snap(); // Do not click through a challenge that appeared during the transition.
      await assertControl();
      operator=await page.evaluate(photoOperatorMenuState,{root:target.root});
      if(operator.status!=='clear'){
        requireGate(operator.status==='open'&&Number.isFinite(operator.x)&&Number.isFinite(operator.y),'MAIN_PHOTO_MENU_NO_SAFE_DISMISS_TARGET',[report()]);
        guard();
        await page.mouse.click(operator.x,operator.y,{label:'点击空白处关闭主图菜单'});
        await page.waitForFunction(photoOperatorMenuState,{root:target.root,closed:true},{timeout:timeout(2000)});
      }
    }
    set('open-main-photo-picker',fill[0]);
    const opener='loc=css:'+target.root+' '+target.items+':nth-child('+first+') '+target.open;
    await click(opener,'从第 '+first+' 张打开 '+roleName+' 主图素材窗');opening++;
    await wait(search);
    view=await snap();
    set('select-material-folder',fill[0]);
    const tree='loc=role:treeitem[name='+json(folder)+']',option='loc=role:option[name='+json(folder)+']';
    const scopeLine=s=>String(s).split(/\r?\n/).find(l=>l.includes('treeitem')&&l.includes('name='+json(folder)));
    if(!scopeLine(view)){
      requireGate(view.includes('请输入文件夹名称'),'MAIN11_FOLDER_SEARCH_MISSING',[report()]);
      await assertControl();await page.fill(folderSearch,folder);
      await wait(option);await click(option,'选中本款专用素材目录');
      view=await snap();
    }
    const treeLine=scopeLine(view);
    if(treeLine)await click(tree,'切换到本款素材目录');
    else requireGate(view.includes('Breadcrumb')&&view.includes('text '+json(folder)),'MAIN11_FOLDER_NOT_CONFIRMED',[report()]);
    // Filter exactly once even when every filename was already visible in the
    // mixed grid: other proportions can scroll the intended thumbnail away.
    set('filter-numbered-main-group',fill[0]);
    view=await snap();
    const marker='-'+role+'-';
    const prefixOf=entry=>{
      const i=entry.name.indexOf(marker);
      if(i<1)return null;
      const prefix=entry.name.slice(0,i+marker.length);
      return entry.name.slice(prefix.length).startsWith(String(entry.asset.order).padStart(3,'0')+'-')?prefix:null;
    };
    const prefix=prefixOf(plan[0]);
    requireGate(prefix&&plan.every(x=>prefixOf(x)===prefix),'MAIN11_NUMBERED_GROUP_NOT_VISIBLE',[report()]);
    const names=new Set(plan.map(x=>x.name)),mixed=materialCardNames(view).find(n=>!names.has(n));
    await assertControl();await page.fill(search,prefix);await page.press(search,'Enter');
    if(mixed)await page.waitForSelector('text='+json(mixed),{state:'hidden',timeout:timeout()});
    for(const x of plan){set('wait-numbered-material',x);await wait('text='+json(x.name));}
    const filtered=materialCardNames(await snap());
    const missingOrDuplicate=[...names].filter(n=>filtered.filter(s=>s===n).length!==1);
    requireGate(!missingOrDuplicate.length,'MAIN11_FILTERED_GROUP_NOT_EXACT',[report(),{expected:names.size,observed:filtered.length,missingOrDuplicate}]);
    for(const x of fill){
      set('same-picker-ready',x);
      requireGate(await page.evaluate(main11PickerVisible,args),'MAIN11_PICKER_CLOSED',[report()]);
      set('hover-exact-thumbnail',x);
      await page.hover(thumbnailLocator(x.name),{timeout:timeout(3200),label:'悬停第 '+x.asset.order+' 张主图缩略图'});
      const materialView=await snap(),ref=checkboxRef(materialView,x.name);
      const refToken=String(ref).replace(/^@/,'');
      const box=materialView.split(/\r?\n/).find(l=>l.includes('ref='+refToken+']')||l.includes('ref='+refToken+','));
      requireGate(box&&!/\bchecked(?:\s*=\s*true|(?=\s*\[|\]|,))/.test(box),'MAIN11_CHECKBOX_ALREADY_SELECTED',[report()]);
      set('select-once',x);
      await assertControl();await intent(x,{checkOnly:false});
      await page.click(ref,{timeout:timeout(),label:'勾选第 '+x.asset.order+' 张 '+roleName+' 主图'});writes++;
      set('wait-image-placement',x);
      await page.waitForFunction(main11SlotReady,{target,order:x.asset.order,key:x.material.urlKey},{timeout:timeout()});
      await settle(x,{recovered:false});
    }
    set('verify-image-group',fill.at(-1));
    const final=observations(plan,await readForm(),canonical);
    requireGate(final.every(x=>x.matched===(wanted.has(x.asset.slot)||initial.find(a=>a.asset.slot===x.asset.slot).matched)),'MAIN11_GROUP_READBACK_MISMATCH',[report()]);
    return {bindings:final.filter(x=>wanted.has(x.asset.slot)),written:writes,pickerOpens:opening};
  }catch(e){
    if(e.code==='VERIFICATION_REQUIRED')throw e;
    // Diagnose a newly appeared platform verification once, without any UI
    // writes or retries. Never try to dismiss an unknown blocking layer.
    if(!['MEDIA_DEADLINE','MEDIA_ABORTED','EGO_CONTROL_CHANGED'].includes(e.code)){
      try{await snap();}catch(check){if(check.code==='VERIFICATION_REQUIRED')throw check;}
    }
    if(e instanceof GateError){e.details=[report(),...(e.details||[])];throw e;}
    const blocked=/intercept|not receive input|遮挡/i.test(String(e.message));
    throw new GateError(blocked?'MAIN11_CONTROL_BLOCKED':'MAIN11_UI_WAIT_FAILED',[{...report(),diagnostic:String(e.message).split('\n')[0].slice(0,230)}]);
  }
}
