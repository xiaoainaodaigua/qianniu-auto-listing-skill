import {POLICY,GateError,requireGate,styleKey,hash} from './v3-core.mjs';

const text=v=>String(v??'').trim();
const canonWarehouse=v=>text(v).replace(/\s+/g,'').replace(/\(/g,'（').replace(/\)/g,'）');
const number=v=>{const s=text(v);requireGate(/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(s),'ERP_AVAILABLE_UNKNOWN',[v]);const n=Number(s.replaceAll(',',''));requireGate(Number.isSafeInteger(n),'ERP_AVAILABLE_OUT_OF_RANGE');return n;};
const requireValue=(value,code)=>{requireGate(value!==undefined&&value!==null&&text(value)!=='',code);return text(value);};
// Explicit user warehouse ID verified during ERP inspection. Never use another same-name warehouse ID.
export const PROVEN_MAIN_WAREHOUSE_ID=process.env.ERP_WAREHOUSE_ID||'';

/** UI classification only; account/password values are never accepted or logged. */
export function diagnoseErpLogin({url='',visibleText='',loginFormVisible=false,verificationControlVisible=false}={}){
  const s=text(visibleText).replace(/\s+/g,'');
  if(/密码错误|账号或密码(?:错误|不正确)|用户名或密码(?:错误|不正确)/.test(s))return {status:'held',code:'ERP_PASSWORD_REJECTED'};
  if(verificationControlVisible||/请完成(?:安全|身份|滑块)?验证|拖动滑块|请输入收到的短信验证码/.test(s))return {status:'manual',code:'ERP_VERIFICATION_REQUIRED'};
  if(/密码已经超过3个月未修改/.test(s)&&/\(?304\)?/.test(s))return {status:'known_notice',code:'PASSWORD_AGE_REMINDER',action:'confirm_notice_once',passwordChangeRequired:false};
  if(loginFormVisible||/\/login(?:\.aspx|\/|$)/i.test(url))return {status:'login_required',code:'ERP_LOGIN_FORM'};
  if(/商品库存|组合装商品及库存|商品及库存管理/.test(s))return {status:'ready_candidate',code:'ERP_WORKSPACE_VISIBLE'};
  return {status:'unknown',code:'ERP_SESSION_UNCONFIRMED'};
}

/** Exact UI-derived selectors from the pre-existing single-product adapter.
 * A fresh observed profile can replace these; combo profiles must come from the
 * actual combo page, never borrow single-product stock or infer its quantities. */
export const LEGACY_SINGLE_PROFILE=Object.freeze({
  kind:'single',frameNeedle:'WmsSkuStock.aspx',headerSelector:'#_jt_row_head_list',rowsSelector:'.rowList > ._jt_row',rowContainerSelector:'.rowList',refreshMode:'replace-rows',loadingSelector:'.wait',
  query:{selector:'input[name=i_id]',searchSelector:'span.btn_search'},
  warehouse:{checkboxSelector:'input[name=_cbb_wms_co_ids]',itemSelector:'._cbb_item',openSelector:'input[name=wms_co_ids]',expectedId:PROVEN_MAIN_WAREHOUSE_ID},
  pager:{selector:'#_jt_pagebar',sizeSelector:'select[name=_jt_page_size]',nextSelector:'#_jt_pagebar span[title="下一页"]'},
  columns:{warehouse:['仓储方'],warehouseId:['wms_co_id'],style:['款式编码'],code:['商品编码'],spec:['颜色及规格'],available:['可用数']},
  openSteps:[{selector:'text="商品库存（分仓）"'},{selector:'loc=role:link[name="库存视角"]'},{selector:'loc=role:menuitem[name="返回旧版库存(分仓)"]'}]
});

export function parseErpSpec(raw){
  const s=requireValue(raw,'ERP_SPEC_EMPTY'),i=s.search(/[;；]/);
  requireGate(i>0&&i<s.length-1,'ERP_SPEC_UNMAPPED',[s]);
  const color=s.slice(0,i).trim(),originalSize=s.slice(i+1).trim();
  const trailing=originalSize.match(/[（(]([^()（）]+)[）)]\s*$/);
  return {color,size:trailing?trailing[1].trim():originalSize,originalSize,spec:s};
}

export function verifyWarehouse(observation,expected=POLICY.warehouse){
  const target=canonWarehouse(expected),selected=(observation?.options||[]).filter(x=>x.checked);
  requireGate(selected.length===1,'ERP_WAREHOUSE_SELECTION_NOT_UNIQUE',selected.map(x=>x.name));
  const chosen=selected[0],raw=canonWarehouse(chosen.name),company=target.replace(/（本仓）$/,'');
  const b=observation.binding;
  const mapped=b?.kind==='owner-authorize-selected-row-consistency'&&b.canonicalName===expected&&b.companyName===chosen.name&&
    b.warehouseId===text(chosen.value)&&b.provenance?.digest&&b.provenance?.source&&
    [observation.ownerId,observation.authorizeId,observation.frameOwnerId,observation.frameAuthorizeId].every(id=>text(id)===b.warehouseId)&&
    canonWarehouse(observation.pageCompany)===company;
  const main=raw===target||chosen.isMain===true&&raw===company||mapped||
    raw===company&&canonWarehouse(observation.mainEvidenceText)===target&&observation.mainEvidenceScoped===true;
  requireGate(main,'ERP_MAIN_WAREHOUSE_UNVERIFIED',{selected:chosen.name,expected});
  return {selectionVerified:true,isMain:true,canonicalName:expected,selectedName:chosen.name,
    selectedId:chosen.id||null,warehouseId:chosen.value||null,mainEvidenceText:observation.mainEvidenceText||chosen.name,
    ...(mapped?{provenance:b.provenance,mainLabelObserved:false,mappingKind:b.kind,reviewNote:'界面不展示本仓字样；已核对当前主公司、授权公司、唯一所选仓储及行级仓储ID一致'}:{mainLabelObserved:raw===target})};
}

/** Bind the explicitly requested main-company warehouse using observed UI
 * consistency. This is provenance-bearing evidence, not stripping a name suffix. */
export function createMainWarehouseBinding(evidence,{source,expected=POLICY.warehouse}={}){
  requireGate(source&&evidence?.selected?.length===1,'ERP_MAIN_BINDING_EVIDENCE_MISSING');
  const selected=evidence.selected[0],id=text(selected.value||selected.id),company=text(evidence.company);
  const u=new URL(evidence.url);
  requireGate(u.hostname==='ww.erp321.com'&&u.protocol==='https:','ERP_MAIN_BINDING_ORIGIN');
  requireGate(/^\d+$/.test(id)&&[evidence.owner,evidence.authorize,u.searchParams.get('owner_co_id'),u.searchParams.get('authorize_co_id')].every(x=>text(x)===id),'ERP_MAIN_BINDING_SCOPE_MISMATCH');
  if(expected===POLICY.warehouse)requireGate(id===PROVEN_MAIN_WAREHOUSE_ID,'ERP_MAIN_BINDING_ID_CHANGED',[id]);
  requireGate(company===text(selected.name)&&canonWarehouse(company)===canonWarehouse(expected).replace(/（本仓）$/,''),'ERP_MAIN_BINDING_NAME_MISMATCH');
  const headers=evidence.headers?.map(x=>typeof x==='string'?x:text(x.text))||[],i=headers.indexOf('wms_co_id');
  requireGate(i>=0&&evidence.rows?.length&&evidence.rows.every(r=>text(Array.isArray(r)?r[i]:r.warehouseId)===id),'ERP_MAIN_BINDING_ROW_IDS_MISMATCH');
  return {kind:'owner-authorize-selected-row-consistency',warehouseId:id,companyName:company,canonicalName:expected,
    provenance:{source,digest:hash(evidence),observedAt:evidence.observedAt||null,fields:['selectedWarehouse','owner_co_id','authorize_co_id','frame-owner-authorize','companyLabel','row-wms_co_id']}};
}

export function singleProfileWithBinding(binding){
  return {...LEGACY_SINGLE_PROFILE,warehouse:{...LEGACY_SINGLE_PROFILE.warehouse,binding,
    ownerSelector:'#owner_co_id',authorizeSelector:'#authorize_co_id',companySelector:'#plb_bar'}};
}

export function normalizeErpRows(rawRows,bundle,{warehouseEvidence,queryComplete=true,checkedAtMs=Date.now(),pageCount=1,pagesRead=1,queryTotalRows=rawRows.length,availableTotal=null}={}){
  requireGate(queryComplete&&queryTotalRows===rawRows.length,'ERP_QUERY_INCOMPLETE');
  requireGate(warehouseEvidence?.selectionVerified&&warehouseEvidence?.isMain,'ERP_MAIN_WAREHOUSE_UNVERIFIED');
  requireGate(['single','combo'].includes(bundle.pack?.kind),'ERP_PACK_KIND_UNSUPPORTED');
  const style=styleKey(bundle.style),expected=new Map((bundle.skus||[]).map(x=>[x.code,x]));
  requireGate(expected.size===(bundle.skus||[]).length,'ERP_EXPECTED_CODE_DUPLICATE');
  const queryCodes=new Set(),rows=[],excluded=[];let allTotal=0;
  for(const raw of rawRows){
    const code=requireValue(raw.code,'ERP_CODE_EMPTY');let qty;
    requireGate(!queryCodes.has(code),'ERP_DUPLICATE_ACROSS_PAGES',[code]);queryCodes.add(code);
    if(availableTotal!==null){qty=number(raw.available);allTotal+=qty;requireGate(Number.isSafeInteger(allTotal),'ERP_TOTAL_OUT_OF_RANGE');}
    if(raw.warehouse){const name=canonWarehouse(raw.warehouse);requireGate(name===canonWarehouse(warehouseEvidence.selectedName)||name===canonWarehouse(warehouseEvidence.canonicalName),'ERP_ROW_WAREHOUSE_MISMATCH',[code,raw.warehouse]);}
    if(raw.warehouseId&&warehouseEvidence.warehouseId)requireGate(text(raw.warehouseId)===text(warehouseEvidence.warehouseId),'ERP_ROW_WAREHOUSE_ID_MISMATCH',[code]);
    if(raw.provenOtherStyle===true){excluded.push({code,reason:'other-style-by-confirmed-code-boundary'});continue;}
    const rowStyle=raw.style?text(raw.style).toUpperCase():null;
    // Single catalog has an explicit style column. Combo rows can instead be
    // identified by the already-confirmed complete set of exact combo codes.
    if(rowStyle&&rowStyle!==style){excluded.push({code,reason:'other-style'});continue;}
    requireGate(rowStyle||expected.has(code),'ERP_ROW_IDENTITY_UNCLASSIFIED',[code]);
    const want=expected.get(code);
    requireGate(!expected.size||want,'ERP_UNEXPECTED_EXACT_STYLE_SKU',[code]);
    if(qty===undefined)qty=number(raw.available);
    const spec=parseErpSpec(raw.spec);
    if(want){
      requireGate(text(want.color)===spec.color,'ERP_COLOR_MISMATCH',[code,spec.color,want.color]);
      const aliases=[want.size,...(want.erpSizeAliases||[])].map(text);
      requireGate(aliases.includes(spec.size)||aliases.includes(spec.originalSize),'ERP_SIZE_MISMATCH',[code,spec.originalSize,want.size]);
    }
    if(bundle.pack.kind==='combo'){
      requireGate(raw.kind==='combo','ERP_COMBO_PAGE_UNVERIFIED');
      if(Number.isInteger(bundle.pack.count)&&raw.packCount!==undefined&&raw.packCount!==null&&text(raw.packCount)!=='')requireGate(number(raw.packCount)===bundle.pack.count,'ERP_COMBO_PACK_COUNT_MISMATCH',[code]);
      if(raw.components){
        requireGate(Array.isArray(raw.components)&&raw.components.length,'ERP_COMBO_COMPONENTS_EMPTY');
        const map=a=>a.map(x=>({code:text(x.code),count:number(x.count)})).sort((x,y)=>x.code.localeCompare(y.code));
        if(want?.components)requireGate(hash(map(raw.components))===hash(map(want.components)),'ERP_COMBO_RELATION_CHANGED',[code]);
      }
    }
    rows.push({code,color:want?.color||spec.color,size:want?.size||spec.size,available:qty,
      spec:spec.spec,kind:bundle.pack.kind,...(raw.components?{components:raw.components}:{}),...(raw.packCount?{packCount:number(raw.packCount)}:{})});
  }
  requireGate(rows.length>0,'ERP_NO_EXACT_SKUS');
  if(expected.size)requireGate(rows.length===expected.size&&[...expected.keys()].every(c=>rows.some(r=>r.code===c)),'ERP_EXPECTED_SKUS_MISSING',[...expected.keys()].filter(c=>!rows.some(r=>r.code===c)));
  if(availableTotal!==null)requireGate(number(availableTotal)===allTotal,'ERP_AVAILABLE_TOTAL_MISMATCH');
  const mappingVersion=hash(rows.map(r=>({code:r.code,color:r.color,size:r.size,spec:r.spec,kind:r.kind})).sort((a,b)=>a.code.localeCompare(b.code)));
  const relationshipVersion=bundle.pack.kind==='combo'&&rows.every(r=>r.components?.length)?hash(rows.map(r=>({code:r.code,components:r.components.map(c=>({code:text(c.code),count:number(c.count)})).sort((a,b)=>a.code.localeCompare(b.code))})).sort((a,b)=>a.code.localeCompare(b.code))):null;
  return {style,kind:bundle.pack.kind,warehouse:warehouseEvidence.canonicalName,warehouseEvidence,metric:'available',
    coverageComplete:true,pageCount,pagesRead,totalRows:rows.length,queryTotalRows,excludedCount:excluded.length,excluded,
    checkedAtMs,rows,total:rows.reduce((n,r)=>n+r.available,0),
    mappingVersion,relationshipVersion,catalogVersion:hash({mappingVersion,relationshipVersion})};
}

/** Collect every page. A next-page receipt is not evidence; a fresh page read
 * must advance exactly one page and keep totals/query/warehouse unchanged. */
export async function collectInventoryPages({readPage,nextPage,deadline=Date.now()+20000,now=Date.now,maxPages=100}){
  const pages=[],all=[],codes=new Set();let first,firstReadAt;
  for(let count=0;count<maxPages;count++){
    requireGate(now()<deadline,'ERP_QUERY_BUDGET_EXHAUSTED');
    const p=await readPage();
    requireGate(p&&p.complete===true&&Array.isArray(p.rows),'ERP_PAGE_NOT_READY');
    requireGate(Number.isSafeInteger(p.totalRows)&&p.totalRows>=0&&Number.isSafeInteger(p.pageIndex)&&p.pageIndex>=1,'ERP_PAGER_UNVERIFIED');
    requireGate(Number.isSafeInteger(p.pageSize)&&p.pageSize>0,'ERP_PAGE_SIZE_UNKNOWN');
    if(!first){first=p;firstReadAt=now();requireGate(p.pageIndex===1,'ERP_QUERY_NOT_FIRST_PAGE');}
    requireGate(p.totalRows===first.totalRows&&p.pageSize===first.pageSize&&p.queryFingerprint===first.queryFingerprint,'ERP_QUERY_CHANGED_DURING_PAGING');
    requireGate(p.pageIndex===pages.length+1,'ERP_PAGE_DID_NOT_ADVANCE');
    const remaining=first.totalRows-all.length,needed=Math.min(p.pageSize,remaining);
    requireGate(p.rows.length===needed,'ERP_PAGE_ROWS_INCOMPLETE',{page:p.pageIndex,expected:needed,actual:p.rows.length});
    for(const row of p.rows){requireGate(!codes.has(row.code),'ERP_DUPLICATE_ACROSS_PAGES',[row.code]);codes.add(row.code);all.push(row);}
    pages.push(p);
    if(all.length===first.totalRows){
      requireGate(p.hasNext!==true,'ERP_PAGER_TOTAL_CONFLICT');
      return {rows:all,pageCount:pages.length,pagesRead:pages.length,queryTotalRows:first.totalRows,coverageComplete:true,
        availableTotal:p.availableTotal??null,warehouseObservation:p.warehouseObservation,checkedAtMs:firstReadAt};
    }
    requireGate(p.hasNext===true&&p.nextSelector,'ERP_NEXT_PAGE_UNAVAILABLE');
    requireGate(now()<deadline,'ERP_QUERY_BUDGET_EXHAUSTED');await nextPage(p.nextSelector,p);
  }
  throw new GateError('ERP_PAGE_LIMIT');
}

async function capture(page,profile){
  return page.evaluate(p=>{
    const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
    let d=document;
    if(p.frameNeedle){const frames=[...document.querySelectorAll('iframe')].filter(f=>f.src.includes(p.frameNeedle)&&visible(f)&&f.contentDocument);if(frames.length!==1)return {ready:false,reason:'ERP_ACTIVE_FRAME_NOT_UNIQUE',frames:frames.length};d=frames[0].contentDocument;}
    const one=(sel,doc=d)=>{const a=sel?[...doc.querySelectorAll(sel)]:[];return a.length===1?a[0]:null;};
    const trim=e=>e?.innerText?.trim()||e?.textContent?.trim()||'';
    const head=one(p.headerSelector),query=one(p.query.selector),pager=one(p.pager.selector);
    if(!head||!query||!pager)return {ready:false,reason:'ERP_DOM_PROFILE_CHANGED'};
    const heads=[...head.children].map(e=>({text:trim(e),title:e.getAttribute('title')||e.querySelector('[title]')?.getAttribute('title')||''}));
    const idx={};for(const [field,labels] of Object.entries(p.columns)){const matches=heads.flatMap((h,i)=>(labels.includes(h.text)||labels.includes(h.title))?[i]:[]);if(matches.length!==1)return {ready:false,reason:'ERP_COLUMN_NOT_UNIQUE',field,heads};idx[field]=matches[0];}
    const rows=[...d.querySelectorAll(p.rowsSelector)].map((r,index)=>{const cells=[...r.children].map(trim);return {...Object.fromEntries(Object.entries(idx).map(([k,i])=>[k,cells[i]])),rowIndex:index,
      ...(p.components?.triggerCellField&&idx[p.components.triggerCellField]!==undefined?{componentTrigger:p.rowsSelector+':nth-of-type('+(index+1)+') > '+r.children[idx[p.components.triggerCellField]].tagName.toLowerCase()+':nth-of-type('+(idx[p.components.triggerCellField]+1)+')'+(p.components.triggerWithin?' '+p.components.triggerWithin:'')}:{})};});
    const wd=p.warehouse.scope==='top'?document:d;
    const options=[...wd.querySelectorAll(p.warehouse.checkboxSelector)].map(e=>{const item=e.closest(p.warehouse.itemSelector)||e.closest('label');return {id:e.id,value:e.value,name:trim(item),checked:e.checked,
      isMain:p.warehouse.mainMarkSelector?!!item?.querySelector(p.warehouse.mainMarkSelector):false};});
    const mainDoc=p.warehouse.mainEvidenceScope==='top'?document:d;
    const main=one(p.warehouse.mainEvidenceSelector,mainDoc);
    const frameUrl=new URL(d.location.href);
    const warehouseObservation={options,mainEvidenceText:trim(main),mainEvidenceScoped:!!main&&p.warehouse.mainEvidenceIsSelection===true,
      binding:p.warehouse.binding||null,ownerId:one(p.warehouse.ownerSelector)?.value||null,authorizeId:one(p.warehouse.authorizeSelector)?.value||null,
      pageCompany:trim(one(p.warehouse.companySelector)),frameOwnerId:frameUrl.searchParams.get('owner_co_id'),frameAuthorizeId:frameUrl.searchParams.get('authorize_co_id')};
    const footer=trim(pager),totalMatch=footer.match(/(?:共|总共)\s*(\d+)\s*条/)||footer.match(/总共\s*\d+\s*页\s*(\d+)\s*条/);
    const size=one(p.pager.sizeSelector),sizeValue=Number(size?.value||0);
    const current=one(p.pager.currentSelector),indexText=current?(current.value||trim(current)):'';
    const indexMatch=footer.match(/第\s*(\d+)\s*页/)||footer.match(/(\d+)\s*\/\s*\d+\s*页/);
    const total=totalMatch?Number(totalMatch[1]):null;
    let pageIndex=/^\d+$/.test(indexText)?Number(indexText):indexMatch?Number(indexMatch[1]):null;
    if(pageIndex===null&&total!==null&&rows.length===total)pageIndex=1;
    function selectorFor(e){
      if(e.id)return '#'+CSS.escape(e.id);
      const parts=[];let n=e;
      while(n&&n!==pager){const same=[...n.parentElement.children].filter(x=>x.tagName===n.tagName);parts.unshift(n.tagName.toLowerCase()+':nth-of-type('+(same.indexOf(n)+1)+')');n=n.parentElement;}
      return n===pager?p.pager.selector+' > '+parts.join(' > '):null;
    }
    const controls=[...pager.querySelectorAll('button,a,input,[role=button]')].map(e=>({text:trim(e),title:e.title||'',aria:e.getAttribute('aria-label')||'',
      disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true'||/(^|\s)(?:disabled|is-disabled)(?:\s|$)/.test(e.className||''),selector:selectorFor(e)}));
    let next=controls.filter(c=>/下一页|next(?:\s+page)?/i.test([c.text,c.title,c.aria].join(' ')));
    if(!next.length)next=controls.filter(c=>['>','›','»'].includes(c.text));
    if(p.pager.nextSelector){const e=one(p.pager.nextSelector);next=e?[{selector:p.pager.nextSelector,disabled:!!e.disabled||e.getAttribute('aria-disabled')==='true'||e.classList.contains('_jt_pagebtn_disabled')||/(^|\s)disabled(?:\s|$)/.test(e.className||'')}]:[];}
    const hasNext=total!==null&&pageIndex!==null&&sizeValue>0?pageIndex*sizeValue<total:null;
    const chosen=next.length===1?next[0]:null;
    const loading=p.loadingSelector?[...d.querySelectorAll(p.loadingSelector)].some(visible):false;
    return {ready:true,complete:!loading,headers:heads,queryValue:query.value,rows,warehouseObservation,
      totalRows:total,pageIndex,pageSize:sizeValue||((total!==null&&rows.length===total)?Math.max(1,total):0),
      hasNext:hasNext===true?chosen?!chosen.disabled:true:hasNext,nextSelector:chosen?.selector||null,pagerControls:controls,
      footer,availableTotal:p.availableTotalSelector?trim(one(p.availableTotalSelector)):null,
      frameSignature:p.frameNeedle||'top',queryExact:p.query.exactSelector?!!one(p.query.exactSelector)?.checked:null};
  },profile);
}

// Passed directly to Ego's documented waitForFunction(fn,arg,{timeout}). Keep
// the same observed iframe document throughout a refresh, rather than resolving
// a potentially different frame during each polling iteration.
export function erpRefreshReady(p){
  const marker=window.__erpV3Refresh,d=marker?.document;
  if(!d||marker.frame&&(!marker.frame.isConnected||marker.frame.contentDocument!==d))return false;
  const loading=p.loadingSelector?[...d.querySelectorAll(p.loadingSelector)].some(e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden'):false;
  return !loading&&d.querySelector(p.rowsSelector)!==marker.first;
}

async function readErpImpl(page,bundle,{profile=LEGACY_SINGLE_PROFILE,now=Date.now,timeoutMs=POLICY.readMs,maxPages=100,catalog=false,_checkpoint=async()=>{}}={}){
  const started=now(),deadline=started+timeoutMs;
  const remaining=()=>{const n=deadline-now();requireGate(n>0,'ERP_QUERY_BUDGET_EXHAUSTED');return Math.max(1,n);};
  requireGate(profile.kind===bundle.pack?.kind,'ERP_KIND_PROFILE_MISMATCH');
  const url=new URL(await page.url());requireGate(url.protocol==='https:'&&url.hostname==='ww.erp321.com','ERP_ORIGIN_MISMATCH');
  requireGate(!/login/i.test(url.pathname),'ERP_LOGIN_REQUIRED');
  let state=await capture(page,profile);
  // Reuse the already-open verified warehouse grid. Unknown/new views are
  // delegated to root openKnownErp, not traversed with three blind old clicks.
  if(!state.ready&&state.reason==='ERP_ACTIVE_FRAME_NOT_UNIQUE'&&state.frames===0)
    throw new GateError('ERP_VIEW_PREPARATION_REQUIRED',[{observation:state,expectedFrame:profile.frameNeedle,knownNavigation:profile.openSteps||[],handler:'openKnownErp'}]);
  requireGate(state.ready,'ERP_DOM_PROFILE_CHANGED',state);
  await _checkpoint('view-inspect');
  requireGate(!profile.warehouse.expectedId||profile.warehouse.expectedId===PROVEN_MAIN_WAREHOUSE_ID,'ERP_WAREHOUSE_PROFILE_ID_CHANGED');
  const verifyRuntimeWarehouse=o=>{const w=verifyWarehouse(o);requireGate(text(w.warehouseId)===PROVEN_MAIN_WAREHOUSE_ID,'ERP_MAIN_WAREHOUSE_ID_MISMATCH',[w.warehouseId]);return w;};
  const target=canonWarehouse(POLICY.warehouse),company=target.replace(/（本仓）$/,'');
  const possible=state.warehouseObservation.options.filter(o=>canonWarehouse(o.name)===target||canonWarehouse(o.name)===company);
  requireGate(possible.length===1,'ERP_WAREHOUSE_OPTION_NOT_UNIQUE',state.warehouseObservation.options.map(x=>x.name));
  const desired=possible[0];
  requireGate(text(desired.value)===PROVEN_MAIN_WAREHOUSE_ID,'ERP_MAIN_WAREHOUSE_ID_MISMATCH',[desired.value]);
  if(!desired.checked||state.warehouseObservation.options.some(o=>o.checked&&o.id!==desired.id)){
    requireGate(profile.warehouse.openSelector,'ERP_WAREHOUSE_PICKER_UNAVAILABLE');
    await page.click(profile.warehouse.openSelector,{label:'Open exact warehouse filter',timeout:Math.min(5000,remaining())});
    for(const o of state.warehouseObservation.options.filter(o=>o.checked&&o.id!==desired.id)){
      requireGate(/^[\w:.-]+$/.test(o.id),'ERP_WAREHOUSE_CONTROL_CHANGED');await page.click('loc=css:label[for='+JSON.stringify(o.id)+']',{label:'Clear other warehouse filter',timeout:Math.min(5000,remaining())});
    }
    if(!desired.checked){requireGate(/^[\w:.-]+$/.test(desired.id),'ERP_WAREHOUSE_CONTROL_CHANGED');await page.click('loc=css:label[for='+JSON.stringify(desired.id)+']',{label:'Select specified main warehouse',timeout:Math.min(5000,remaining())});}
    state=await capture(page,profile);
  }
  const warehouseEvidence=verifyRuntimeWarehouse(state.warehouseObservation);
  await _checkpoint('warehouse-select-and-verify');
  const style=styleKey(bundle.style);
  await page.fill(profile.query.selector,style);await page.press(profile.query.selector,'Tab');
  const before=await capture(page,profile);
  requireGate(before.queryValue===style,'ERP_QUERY_FILTER_MISMATCH');verifyRuntimeWarehouse(before.warehouseObservation);
  if(profile.query.requireExact)requireGate(before.queryExact===true,'ERP_EXACT_MODE_UNCONFIRMED');
  await _checkpoint('query-filter-and-blur');
  // Observe DOM refresh, not a business endpoint or private application store.
  await page.evaluate(p=>{
    const frames=p.frameNeedle?[...document.querySelectorAll('iframe')].filter(f=>f.src.includes(p.frameNeedle)&&f.getClientRects().length&&getComputedStyle(f).visibility!=='hidden'&&f.contentDocument):[];
    if(p.frameNeedle&&frames.length!==1)throw Error('ERP_ACTIVE_FRAME_NOT_UNIQUE');
    const frame=frames[0]||null,d=frame?frame.contentDocument:document;
    const container=d?.querySelector(p.rowContainerSelector);if(!container)throw Error('ERP_ROW_CONTAINER_MISSING');
    window.__erpV3Refresh?.observer?.disconnect();
    const v={document:d,frame,changed:false,first:d.querySelector(p.rowsSelector)};v.observer=new MutationObserver(()=>{v.changed=true;});v.observer.observe(container,{childList:true,subtree:true,characterData:true});window.__erpV3Refresh=v;
  },profile);
  await page.click(profile.query.searchSelector,{label:'Query fresh exact product stock',timeout:Math.min(6500,remaining())});
  try{await page.waitForFunction(erpRefreshReady,profile,{timeout:Math.min(10000,remaining())});}
  catch(error){
    if(!/timeout|timed out/i.test(error.message))throw error;
    const diagnostic=await page.evaluate(function erpRefreshDiagnostic(p){
      const m=window.__erpV3Refresh,d=m?.document;
      return {marker:!!m,document:!!d,frameConnected:m?.frame?.isConnected??null,frameDocumentSame:!!d&&(!m.frame||m.frame.contentDocument===d),
        rowReplaced:!!d&&d.querySelector(p.rowsSelector)!==m.first,oldRowConnected:m?.first?.isConnected??null,mutationObserved:m?.changed??null,
        loading:d&&p.loadingSelector?[...d.querySelectorAll(p.loadingSelector)].map(e=>({display:getComputedStyle(e).display,visibility:getComputedStyle(e).visibility,rects:e.getClientRects().length})):[],
        frames:[...document.querySelectorAll('iframe')].filter(f=>f.src.includes(p.frameNeedle)).map(f=>({visible:!!f.getClientRects().length,document:!!f.contentDocument}))};
    },profile);
    throw new GateError('ERP_QUERY_REFRESH_TIMEOUT',[diagnostic]);
  }
  await page.evaluate(()=>window.__erpV3Refresh?.observer?.disconnect());
  await _checkpoint('query-refresh');
  const read=async()=>{
    const s=await capture(page,profile);requireGate(s.ready&&s.queryValue===style,'ERP_QUERY_FILTER_CHANGED');const wh=verifyRuntimeWarehouse(s.warehouseObservation);
    s.queryFingerprint=hash({query:s.queryValue,warehouse:wh.selectedId||wh.selectedName,frame:s.frameSignature,headers:s.headers});
    s.rows=s.rows.map(r=>{
      if(!r.style&&catalog){
        const mapping=profile.catalogStyle;
        requireGate(mapping?.kind==='code-prefix'&&mapping.separator&&mapping.evidence,'ERP_CATALOG_STYLE_MAPPING_REQUIRED');
        const exact=r.code===style||r.code.startsWith(style+mapping.separator);
        return {...r,kind:profile.kind,...(exact?{style}:{provenOtherStyle:true})};
      }
      return {...r,kind:profile.kind};
    });
    if(catalog&&profile.kind==='combo'){
      requireGate(profile.components,'ERP_COMPONENT_PROFILE_REQUIRED');
      for(const row of s.rows.filter(r=>!r.provenOtherStyle&&(!r.style||styleKey(r.style)===style)))row.components=await readComponents(page,profile,row,bundle.pack.count,remaining);
    }
    return s;
  };
  const collected=await collectInventoryPages({readPage:read,now,deadline,maxPages,nextPage:async(selector,prior)=>{
    await page.evaluate(p=>{
      const m=window.__erpV3Refresh,d=m?.document;if(!d||m.frame&&m.frame.contentDocument!==d)throw Error('ERP_FRAME_DOCUMENT_CHANGED');
      window.__erpV3NextFirst=d.querySelector(p.rowsSelector);
    },profile);
    await page.click('loc=css:'+selector,{label:'Read next inventory page',timeout:Math.min(5000,remaining())});
    await page.waitForFunction(({profile:p,index})=>{
      const m=window.__erpV3Refresh,d=m?.document;if(!d||m.frame&&(!m.frame.isConnected||m.frame.contentDocument!==d))return false;
      const pager=d?.querySelector(p.pager.selector),current=p.pager.currentSelector?d?.querySelector(p.pager.currentSelector):null;
      const str=current?(current.value||current.innerText):pager?.innerText||'';
      const match=/^\d+$/.test(str.trim())?[null,str.trim()]:str.match(/第\s*(\d+)\s*页/)||str.match(/(\d+)\s*\/\s*\d+\s*页/);
      const loading=p.loadingSelector?[...d.querySelectorAll(p.loadingSelector)].some(e=>e.getClientRects().length&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden'):false;
      return !loading&&match&&Number(match[1])===index+1&&d.querySelector(p.rowsSelector)!==window.__erpV3NextFirst;
    },{profile,index:prior.pageIndex},{timeout:Math.min(8000,remaining())});
  }});
  await _checkpoint('pagination-read');
  const result=normalizeErpRows(collected.rows,bundle,{warehouseEvidence,checkedAtMs:collected.checkedAtMs,pageCount:collected.pageCount,pagesRead:collected.pagesRead,queryTotalRows:collected.queryTotalRows,availableTotal:collected.availableTotal});
  await _checkpoint('normalize-and-coverage');
  return {...result,elapsedMs:now()-started,profileKind:profile.kind,submitted:false};
}

async function readErp(page,bundle,options={}){
  const timings=[],clock=options.timingNow||(()=>performance.now());let last=clock();
  const checkpoint=async(stage,outcome='ok')=>{const current=clock(),entry={stage,durationMs:Math.max(0,Math.round((current-last)*100)/100),outcome};last=current;timings.push(entry);
    if(options.onTiming)try{await options.onTiming(entry);}catch(e){entry.telemetryError=e.code||e.message;}
  };
  try{const result=await readErpImpl(page,bundle,{...options,_checkpoint:checkpoint});return {...result,timings};}
  catch(error){await checkpoint('failed',error.code||error.message);error.timings=timings;throw error;}
}

async function readComponents(page,profile,row,packCount,remaining){
  const c=profile.components;
  requireGate(row.componentTrigger&&c.panelSelector&&c.rowsSelector&&c.codeSelector&&c.countSelector&&c.closeSelector&&c.parentCodeSelector,'ERP_COMPONENT_PROFILE_INCOMPLETE');
  await page.click('loc=css:'+row.componentTrigger,{label:'Inspect combo component records',timeout:Math.min(5000,remaining())});
  await page.waitForSelector('loc=css:'+c.panelSelector,{state:'visible',timeout:Math.min(5000,remaining())});
  const observed=await page.evaluate(({profile:p,code})=>{
    const docs=[document,...[...document.querySelectorAll('iframe')].filter(f=>f.getClientRects().length&&f.contentDocument).map(f=>f.contentDocument)];
    const panels=docs.flatMap(d=>[...d.querySelectorAll(p.components.panelSelector)]).filter(e=>e.getClientRects().length);
    if(panels.length!==1)return {complete:false,reason:'component-panel-not-unique'};
    const panel=panels[0],trim=e=>(e?.value||e?.innerText||e?.textContent||'').trim(),parent=trim(panel.querySelector(p.components.parentCodeSelector));
    return {complete:parent===code,parent,rows:[...panel.querySelectorAll(p.components.rowsSelector)].map(r=>({code:trim(r.querySelector(p.components.codeSelector)),count:trim(r.querySelector(p.components.countSelector))}))};
  },{profile,code:row.code});
  requireGate(observed.complete&&observed.rows.length,'ERP_COMPONENT_PARENT_MISMATCH',[row.code,observed]);
  const rows=observed.rows.map(x=>({code:requireValue(x.code,'ERP_COMPONENT_CODE_EMPTY'),count:number(x.count)}));
  requireGate(rows.every(x=>x.count>0)&&new Set(rows.map(x=>x.code)).size===rows.length,'ERP_COMPONENT_ROWS_INVALID');
  if(Number.isInteger(packCount))requireGate(rows.reduce((n,r)=>n+r.count,0)===packCount,'ERP_COMBO_PACK_COUNT_MISMATCH');
  await page.click('loc=css:'+c.closeSelector,{label:'Close component inspection only',timeout:Math.min(5000,remaining())});
  return rows;
}

export async function readErpInventory(page,bundle,options={}){
  requireGate(bundle.skus?.length,'ERP_CONFIRMED_SKU_SET_REQUIRED');
  return readErp(page,bundle,options);
}

/** Stable preparation data, separate from the late inventory refresh. */
export async function discoverErpSkus(page,{style,kind='single',warehouse=POLICY.warehouse,packCount=kind==='single'?1:undefined},options={}){
  requireGate(warehouse===POLICY.warehouse,'ERP_WAREHOUSE_SCOPE_MISMATCH');
  const result=await readErp(page,{style:styleKey(style),pack:{kind,count:packCount},skus:[]},{...options,catalog:true,timeoutMs:options.timeoutMs||120000});
  const skus=result.rows.map(({available,...r})=>({...r,confirmed:true,source:'erp-ui',sourceVersion:result.catalogVersion,
    ...(kind==='combo'?{packCount:r.components.reduce((n,c)=>n+c.count,0)}:{})}));
  return {style:result.style,kind,warehouse:result.warehouse,warehouseEvidence:result.warehouseEvidence,coverageComplete:true,
    queryTotalRows:result.queryTotalRows,skuCount:skus.length,skus,sourceVersion:result.catalogVersion,mappingVersion:result.mappingVersion,relationshipVersion:result.relationshipVersion,
    checkedAtMs:result.checkedAtMs,pageCount:result.pageCount,pagesRead:result.pagesRead,
    diagnosticInventory:{availableTotal:result.total,notForListing:true},elapsedMs:result.elapsedMs,timings:result.timings,submitted:false};
}
