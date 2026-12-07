import crypto from 'node:crypto';

export const POLICY=Object.freeze({version:3,mode:'放入仓库',warehouse:process.env.QIANNIU_DEFAULT_WAREHOUSE||'',
  inventoryTtlMs:60000,inventoryRefreshes:2,dynamicRounds:2,readRetries:1,writeRetries:1,
  saveRetries:1,modelRounds:1,modelMs:90000,totalMs:600000,pageMs:15000,loginMs:10000,
  readMs:20000,writeMs:10000,uploadIdleMs:30000,uploadMs:180000,skuBatchMs:90000,saveMs:20000,probeMs:60000});
export class GateError extends Error {constructor(code,details=[]){super(code);this.code=code;this.details=details;}}
export const requireGate=(condition,code,details=[])=>{if(!condition)throw new GateError(code,details);};
export const blank=v=>v===null||v===undefined||v===''||(Array.isArray(v)&&v.length===0);
export function canonical(v){
  if(Array.isArray(v))return v.map(canonical);
  if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
  return v;
}
export const hash=v=>crypto.createHash('sha256').update(typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(canonical(v))).digest('hex');
export const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
export function freezeSnapshot(value){
  const copy=structuredClone(value);
  const freeze=v=>{if(v&&typeof v==='object'){for(const x of Object.values(v))freeze(x);Object.freeze(v);}return v;};
  return freeze(copy);
}
export function styleKey(v){const s=String(v??'').trim().toUpperCase();requireGate(/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(s),'INVALID_STYLE');return s;}
export function productSourceStyle(b){
  const listing=styleKey(b.style);
  if(b.sourceStyle===undefined||b.sourceStyle===null)return listing;
  const source=styleKey(b.sourceStyle);
  requireGate(source===listing||(b.pack?.kind==='combo'&&b.pack.confirmed===true),'SOURCE_STYLE_ALIAS_UNCONFIRMED',[listing,source]);
  return source;
}
export function identity(b){
  requireGate(b?.schemaVersion===3&&b.taskId&&b.store?.id&&b.store?.name,'IDENTITY_MISSING');
  const style=styleKey(b.style),p=b.pack;
  productSourceStyle(b);
  requireGate(p&&['single','combo'].includes(p.kind)&&Number.isInteger(p.count)&&p.count>0&&p.unit&&p.confirmed===true,'PACK_UNCONFIRMED');
  requireGate(p.kind!=='single'||p.count===1,'PACK_COUNT_CONFLICT');
  return {storeId:b.store.id,style,pack:{kind:p.kind,count:p.count,unit:p.unit}};
}
export const resourceKey=b=>hash(identity(b));
export const skuKey=s=>JSON.stringify([s.color,s.size]);
export function requiredFields(profile,values){
  const required=[],unknown=[];
  for(const r of profile.fields||[]){
    if(r.when){
      if(blank(values[r.when.field])){unknown.push({key:r.key,dependsOn:r.when.field});continue;}
      if(!equal(values[r.when.field],r.when.equals))continue;
    }
    if(r.required||r.shopRequired)required.push(r.key);
  }
  return {required,unknown};
}
export const NATIVE_DETAIL_MAX_HEIGHT_RATIO=2;

// Derive the only automatic, supported split from the immutable dimensions.
// Historical per-image cut annotations are intentionally ignored.
export function nativeDetailMidpointShape(asset,ratio=NATIVE_DETAIL_MAX_HEIGHT_RATIO){
 const {width,height}=asset||{};
 if(!Number.isSafeInteger(width)||width<=0||!Number.isSafeInteger(height)||height<=0||
   !Number.isFinite(ratio)||ratio<=0)return null;
 const maxPartHeight=Math.floor(width*Math.min(ratio,NATIVE_DETAIL_MAX_HEIGHT_RATIO));
 const midpoint=Math.floor(height/2),required=height>maxPartHeight;
 return {required,midpoint:required?midpoint:null,maxPartHeight,
   canHalve:required&&midpoint>0&&height-midpoint<=maxPartHeight};
}
const nativeDetailMode=(b,profile,a)=>a?.role==='detail'&&profile?.ui?.nativeOrderedDetails===true&&b.detailSet?.confirmed===true;
export function nativeDetailSplitApproved(b,profile,a,limit){
 return nativeDetailMode(b,profile,a)&&nativeDetailMidpointShape(a,limit?.maxHeightRatio)?.canHalve===true;
}
export function preflight(b,profile){
  identity(b);const blockers=[],warnings=[];
  const add=(code,key,detail)=>blockers.push({code,key,detail});
  if(String(b.store.id).startsWith('ui-name:'))add('STORE_BUSINESS_ID_UNVERIFIED','store.id');
  if(b.mode!==POLICY.mode)add('WAREHOUSE_ONLY','mode');
  if(b.comboTrialWithoutComponents===true)add('COMBO_TRIAL_ONLY','comboTrialWithoutComponents');
  if(b.trialEvidence?.commandOrigin)add('SOFTWARE_TRIAL_BUNDLE_NONPRODUCTION','trialEvidence.commandOrigin');
  if(b.warehouse!==POLICY.warehouse)add('WAREHOUSE_MISMATCH','warehouse');
  if(!profile||profile.verified!==true||profile.leafId!==b.category?.leafId||profile.family!==b.category?.family||!profile.version)
    add('CATEGORY_PROFILE_UNVERIFIED','category');
  const values=Object.fromEntries(Object.entries(b.fields||{}).map(([k,v])=>[k,v?.value]));
  const req=requiredFields(profile||{},values);
  req.unknown.forEach(x=>add('CONDITION_UNKNOWN',x.key,x.dependsOn));
  for(const key of new Set(['title','price',...req.required]))if(blank(values[key]))add('REQUIRED_MISSING',key);
  for(const [key,f] of Object.entries(b.fields||{})){
    if(!f||typeof f!=='object'||Array.isArray(f)){add('FIELD_FORMAT_INVALID',key);continue;}
    if(!blank(f.value)&&(!f.source||!f.sourceVersion||f.confirmed!==true))add('FIELD_UNCONFIRMED',key);
    if(f.conflict&&!f.resolution)add('FIELD_CONFLICT',key,f.conflict);
  }
  if(!(Number.isFinite(values.price)&&values.price>0))add('SALE_PRICE_UNKNOWN','price');
  if(b.priceUnit!==b.pack.unit)add('PRICE_UNIT_CONFLICT','priceUnit');
  if(!Array.isArray(b.skus)||!b.skus.length)add('SKU_SET_MISSING','skus');
  const codes=new Set(),specs=new Set();
  for(const s of b.skus||[]){
    if(!s.color||!s.size||!s.code||s.confirmed!==true||!s.sourceVersion)add('SKU_UNCONFIRMED',s.code);
    if(codes.has(s.code)||specs.has(skuKey(s)))add('SKU_DUPLICATE',s.code);
    codes.add(s.code);specs.add(skuKey(s));
    if(b.pack.kind==='combo'&&(s.kind!=='combo'||!Array.isArray(s.components)||!s.components.length||s.components.some(c=>!c.code||!Number.isInteger(c.count)||c.count<=0)||s.components.reduce((n,c)=>n+(Number.isInteger(c.count)?c.count:0),0)!==b.pack.count))add('COMBO_RELATION_MISSING',s.code);
    if(!Number.isFinite(s.price)||s.price<=0||s.priceUnit!==b.priceUnit)add('SKU_PRICE_UNIT_UNKNOWN',s.code);
  }
  const assets=b.assets||[],slots=new Set();
  for(const a of assets){
    if(a.style!==b.style||!a.slot||!a.path||!/^[a-f0-9]{64}$/.test(a.sha256||'')||a.confirmed!==true||!a.semanticEvidence||a.hold)
      add('IMAGE_MAPPING_UNCONFIRMED',a.slot);
    if(slots.has(a.slot))add('IMAGE_SLOT_DUPLICATE',a.slot);slots.add(a.slot);
    if(!(a.width>0&&a.height>0))add('IMAGE_DIMENSIONS_UNKNOWN',a.slot);
    const limit=profile?.images?.find(x=>x.role===a.role);
    if(limit?.ratio&&Math.abs(a.width/a.height-limit.ratio)>0.015)add('IMAGE_RATIO_INVALID',a.slot);
    const nativeShape=nativeDetailMode(b,profile,a)?nativeDetailMidpointShape(a,limit?.maxHeightRatio):null;
    if(nativeShape?.required){
      if(nativeShape.canHalve)warnings.push({code:'IMAGE_NATIVE_SPLIT_REQUIRED',key:a.slot});
      else add('IMAGE_NATIVE_MIDPOINT_TOO_TALL',a.slot,{width:a.width,height:a.height,
        maxPartHeight:nativeShape.maxPartHeight,midpoint:nativeShape.midpoint});
    }else if(limit?.maxHeightRatio&&a.height/a.width>limit.maxHeightRatio)add('IMAGE_TOO_TALL',a.slot);
    if(limit?.minWidth&&a.width<limit.minWidth)add('IMAGE_TOO_SMALL',a.slot);
  }
  for(const rule of profile?.images||[]){
    const list=assets.filter(x=>x.role===rule.role);
    if(list.length<(rule.min||0))add('IMAGE_COUNT_SHORT',rule.role,{expected:rule.min,actual:list.length});
    if(rule.max&&list.length>rule.max)add('IMAGE_COUNT_EXCESS',rule.role);
  }
  for(const s of b.skus||[])if(!assets.some(a=>a.slot===s.imageSlot&&a.role==='sku'&&a.color===s.color))add('SKU_IMAGE_MISSING',s.code);
  const groups=new Map();for(const a of assets){const l=groups.get(a.sha256)||[];l.push(a);groups.set(a.sha256,l);}
  for(const list of groups.values())if(list.length>1&&list.some(a=>!a.allowReuse))add('IMAGE_DUPLICATE_UNCONFIRMED',list.map(a=>a.slot));
  if(!Object.keys(b.sourceVersions||{}).length)add('SOURCE_VERSION_MISSING','sourceVersions');
  for(const x of b.unresolved||[])add('UNRESOLVED_FACT',x.key,x.reason);
  for(const r of profile?.fields||[])if(!r.required&&!r.shopRequired&&!r.when&&blank(values[r.key]))warnings.push({code:'OPTIONAL_MISSING',key:r.key});
  return {ok:!blockers.length,blockers,warnings};
}
export function versionDiff(expected,observed,dependencies={}){
  const changed=Object.keys(expected||{}).filter(k=>!observed?.[k]||observed[k]!==expected[k]);
  return {changed,invalidated:[...new Set(changed.flatMap(k=>dependencies[k]||['all']))]};
}
export function validateInventory(b,stock,now=Date.now()){
  requireGate(stock?.rehearsalOnly!==true&&stock?.captureMode!=='rehearsal-without-component-proof','COMBO_TRIAL_STOCK_NOT_PRODUCTION');
  requireGate(stock?.warehouse===POLICY.warehouse&&stock.warehouseEvidence?.selectionVerified===true&&stock.warehouseEvidence?.isMain===true,'WAREHOUSE_NOT_VERIFIED');
  requireGate(stock.style===b.style&&stock.kind===b.pack.kind&&stock.metric==='available','INVENTORY_SCOPE_INVALID');
  requireGate(stock.coverageComplete===true&&Number.isSafeInteger(stock.pageCount)&&stock.pageCount>0&&stock.pageCount===stock.pagesRead&&Number.isSafeInteger(stock.totalRows)&&Array.isArray(stock.rows)&&stock.totalRows===stock.rows.length,'INVENTORY_INCOMPLETE');
  requireGate(Number.isFinite(stock.checkedAtMs)&&now>=stock.checkedAtMs&&now-stock.checkedAtMs<=POLICY.inventoryTtlMs,'INVENTORY_STALE');
  const seen=new Set(), expected=new Map(b.skus.map(x=>[x.code,x]));let total=0;
  for(const r of stock.rows){
    requireGate(!seen.has(r.code),'INVENTORY_DUPLICATE');seen.add(r.code);
    requireGate(expected.has(r.code)&&skuKey(expected.get(r.code))===skuKey(r),'INVENTORY_SKU_MISMATCH');
    requireGate(Number.isSafeInteger(r.available)&&r.available>=0,'INVENTORY_UNKNOWN_OR_NEGATIVE');total+=r.available;
  }
  requireGate(seen.size===expected.size&&Number.isSafeInteger(total),'INVENTORY_INCOMPLETE');
  requireGate(!stock.rows.some(x=>x.available===0)||b.zeroPolicy?.allowZero===true,'ZERO_POLICY_UNKNOWN');
  requireGate(total>0||b.zeroPolicy?.allowAllZero===true,'ALL_ZERO_CONFIRMATION_REQUIRED');
  return {rows:stock.rows,total,checkedAtMs:stock.checkedAtMs};
}
export function expectedForm(b,stock){return {store:b.store,style:b.style,category:b.category,pack:b.pack,mode:POLICY.mode,
  fields:Object.fromEntries(Object.entries(b.fields).filter(([,f])=>!blank(f.value)).map(([k,f])=>[k,f.value])),
  assets:b.assets.map(a=>({slot:a.slot,sha256:a.sha256})).sort((a,c)=>a.slot.localeCompare(c.slot)),
  skus:b.skus.map(s=>({color:s.color,size:s.size,code:s.code,price:s.price,imageSlot:s.imageSlot,qty:stock.rows.find(r=>r.code===s.code).available})).sort((a,c)=>a.code.localeCompare(c.code))};}
export function compareForm(expected,actual){
  const diff=[];
  for(const k of ['store','style','category','pack','mode','fields','assets','skus'])if(!equal(expected[k],actual?.[k]))diff.push(k);
  if(actual?.requiredUnknown?.length||actual?.requiredMissing?.length)diff.push('dynamicRequired');
  return {ok:!diff.length,diff};
}
export function classifySave(expected,receipt,probe){
  if(!probe||probe.complete!==true||probe.scopeVerified!==true||!Array.isArray(probe.matches))return {status:'unresolved'};
  if(probe.matches.length>1)return {status:'unresolved',reason:'MULTIPLE_RECORDS'};
  const item=probe.matches[0];
  if(item){
    if(!item.id||item.identityVerified!==true)return {status:'unresolved'};
    if(!['warehouse','onsale','scheduled','draft','deleted'].includes(item.location))return {status:'unresolved',reason:'LOCATION_UNCONFIRMED',itemId:item.id};
    if(item.location!=='warehouse')return {status:'critical_nonwarehouse',itemId:item.id};
    const check=compareForm(expected,item.content);
    return check.ok?{status:'complete',itemId:item.id}:{status:'content_mismatch',itemId:item.id,diff:check.diff};
  }
  if(receipt?.explicitRejected===true&&receipt?.noCreation===true&&probe.absenceVerified===true)return {status:'rejected_not_created'};
  return {status:'unresolved'};
}
export function reconcileImages(manifest,observed){
  const upload=[],bind=[],pending=[],conflicts=[];
  for(const a of manifest){
    const m=observed.materials?.filter(x=>x.sha256===a.sha256&&x.verified===true)||[];
    const active=observed.queue?.find(x=>x.sha256===a.sha256&&['pending','uploading','unknown'].includes(x.status));
    const matchingSlots=observed.bindings?.filter(x=>x.slot===a.slot)||[];
    if(matchingSlots.length>1){conflicts.push(a.slot);continue;}
    const slot=matchingSlots[0];
    if(slot&&slot.sha256!==a.sha256){conflicts.push(a.slot);continue;}
    if(active){pending.push(a.sha256);continue;}
    if(!m.length)upload.push(a);
    else if(!slot)bind.push({slot:a.slot,materialId:m[0].id,sha256:a.sha256});
  }
  return {upload:[...new Map(upload.map(a=>[a.sha256,a])).values()],bind,pending,conflicts};
}
export function recoveryDiff(expected,observed){
  const skip=[],fill=[],conflict=[];
  for(const [key,want] of Object.entries(expected)){const got=observed?.[key];
    if(equal(want,got))skip.push(key);else if(blank(got))fill.push(key);else conflict.push(key);
  }return {skip,fill,conflict};
}
