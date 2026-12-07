import path from 'node:path';
import {POLICY,hash,identity,productSourceStyle,requireGate,skuKey,equal,validateInventory} from './v3-core.mjs';
import {parseErpSpec,PROVEN_MAIN_WAREHOUSE_ID} from './erp-v3.mjs';
import {ROOT,atomicJson} from './v3-state.mjs';

const text=v=>typeof v==='string'?v.trim():'';
const clean=v=>typeof v==='string'&&v===v.trim()&&v.length>0&&!/[\r\n\t\0]/u.test(v);
const digits=v=>typeof v==='number'?v:typeof v==='string'&&/^\d+$/.test(v.trim())?Number(v.trim()):NaN;
const orderedCodes=l=>l.slice().sort();
const specKey=v=>v.normalize('NFC').replace(/[；:：]/g,';').replace(/＋/g,'+').replace(/（/g,'(').replace(/）/g,')').replace(/\s*([;+/()])\s*/gu,'$1').trim();
const warehouseKey=v=>text(v).replace(/\s+/gu,'').replace(/\(/g,'（').replace(/\)/g,'）');
export const COMBO_TRIAL_CAPTURE_MODE='rehearsal-without-component-proof';

function componentsFor(input,packCount,code,{source,optional=false}={}){
 const missing=input===undefined||Array.isArray(input)&&input.length===0;
 if(optional&&missing)return null;
 const count=x=>source==='live'?digits(x):x;
 requireGate(Array.isArray(input)&&input.length>0&&input.every(c=>clean(c?.code)&&Number.isSafeInteger(count(c.count))&&count(c.count)>0),
   'ERP_COMBO_COMPONENTS_UNVERIFIED',[code,source]);
 const cleanList=input.map(c=>({code:c.code,count:count(c.count)})).sort((a,b)=>a.code.localeCompare(b.code));
 requireGate(new Set(cleanList.map(c=>c.code)).size===cleanList.length&&cleanList.reduce((n,c)=>n+c.count,0)===packCount,
   'ERP_COMBO_COMPONENTS_UNVERIFIED',[code,source]);
 return cleanList;
}

/** Explicit opt-in only. Neither a SKU prefix nor a query alias proves a combo. */
export function verifyComboBinding(b,{requireComponents=true}={}){
 identity(b);
 const proof=b.erpComboBinding;
 requireGate(b.pack.kind==='combo'&&b.pack.count>1&&b.warehouse===POLICY.warehouse&&
   proof?.confirmed===true&&proof.warehouse===POLICY.warehouse&&proof.queryStyle===productSourceStyle(b)&&
   clean(proof.resultStyle)&&clean(proof.evidence?.source)&&/^[a-f0-9]{64}$/u.test(proof.evidence?.digest||'')&&
   Array.isArray(proof.expectedCodes)&&proof.expectedCodes.length>0&&proof.expectedCodes.every(clean)&&
   new Set(proof.expectedCodes).size===proof.expectedCodes.length,'ERP_COMBO_BINDING_UNVERIFIED');
 requireGate(Array.isArray(b.skus)&&b.skus.length===proof.expectedCodes.length,'ERP_COMBO_REVIEWED_COVERAGE_MISMATCH');
 const reviewed=new Map(),specs=new Set(),missingComponents=[];
 for(const s of b.skus){
   requireGate(s?.confirmed===true&&s.kind==='combo'&&clean(s.code)&&clean(s.color)&&clean(s.size)&&clean(s.sourceVersion)&&clean(s.erpSpec)&&
     !reviewed.has(s.code)&&!specs.has(skuKey(s)),'ERP_COMBO_REVIEWED_SKU_UNVERIFIED',[s?.code]);
   const spec=specKey(s.erpSpec),parsed=parseErpSpec(spec);
   requireGate(parsed.color===specKey(s.color)&&parsed.size===specKey(s.size),'ERP_COMBO_REVIEWED_SPEC_INVALID',[s.code,s.erpSpec,s.color,s.size]);
   const components=componentsFor(s.components,b.pack.count,s.code,{source:'reviewed',optional:true});
   if(!components)missingComponents.push(s.code);
   reviewed.set(s.code,{code:s.code,color:s.color,size:s.size,spec,components,sourceVersion:s.sourceVersion});
   specs.add(skuKey(s));
 }
 requireGate(equal(orderedCodes([...reviewed.keys()]),orderedCodes(proof.expectedCodes)),'ERP_COMBO_REVIEWED_COVERAGE_MISMATCH');
 requireGate(!requireComponents||missingComponents.length===0,'ERP_COMBO_COMPONENTS_UNVERIFIED',missingComponents);
 const scope={queryStyle:proof.queryStyle,resultStyle:proof.resultStyle,expectedCodes:[...reviewed.keys()],
   warehouse:proof.warehouse,evidence:{source:proof.evidence.source,digest:proof.evidence.digest}};
 const fingerprint=hash({identity:identity(b),storeName:b.store.name,taskId:b.taskId,scope:{...scope,expectedCodes:orderedCodes(scope.expectedCodes)},
   reviewed:orderedCodes(scope.expectedCodes).map(code=>reviewed.get(code))});
 return {scope,reviewed,missingComponents,fingerprint};
}

function verifyLiveCombo(b,binding,result){
 const {scope,reviewed}=binding,warehouseEvidence=result?.warehouseEvidence;
 requireGate(warehouseEvidence?.selectionVerified===true&&warehouseEvidence?.isMain===true&&
   warehouseEvidence.canonicalName===POLICY.warehouse&&String(warehouseEvidence.warehouseId)===PROVEN_MAIN_WAREHOUSE_ID,
   'ERP_MAIN_WAREHOUSE_UNVERIFIED');
 requireGate(Array.isArray(result.rows)&&Number.isSafeInteger(result.pageCount)&&result.pageCount>0&&
   result.pagesRead===result.pageCount&&result.totalRows===result.rows.length&&result.rows.length===reviewed.size&&
   Number.isSafeInteger(result.checkedAtMs)&&result.checkedAtMs>0,'ERP_COMBO_QUERY_INCOMPLETE');
 const bySpec=new Map([...reviewed.values()].map(s=>[skuKey({color:specKey(s.color),size:specKey(s.size)}),s]));
 requireGate(bySpec.size===reviewed.size,'ERP_COMBO_REVIEWED_SPEC_INVALID');
 const seen=new Set(),seenSpecs=new Set(),rows=[];let total=0;
 for(const raw of result.rows){
   const code=text(raw?.code);
   requireGate(raw?.style===scope.resultStyle&&reviewed.has(code)&&!seen.has(code),'ERP_COMBO_LIVE_SKU_MISMATCH',[code,raw?.style]);
   seen.add(code);
 }
 requireGate(seen.size===reviewed.size,'ERP_COMBO_QUERY_INCOMPLETE');
 for(const raw of result.rows){
   const code=text(raw.code),want=reviewed.get(code);
   requireGate(raw.warehouseId===undefined||String(raw.warehouseId)===String(warehouseEvidence.warehouseId),'ERP_ROW_WAREHOUSE_ID_MISMATCH',[code]);
   requireGate(raw.warehouse===undefined||[scope.warehouse,warehouseEvidence.selectedName].filter(Boolean).some(v=>warehouseKey(v)===warehouseKey(raw.warehouse)),'ERP_ROW_WAREHOUSE_MISMATCH',[code,raw.warehouse]);
   requireGate(clean(text(raw.spec))&&specKey(text(raw.spec))===want.spec,'ERP_COMBO_LIVE_SPEC_MISMATCH',[code,raw.spec,want.spec]);
   const parsed=parseErpSpec(specKey(text(raw.spec))),key=skuKey(parsed);
   requireGate(bySpec.get(key)?.code===code&&!seenSpecs.has(key),'ERP_COMBO_LIVE_SPEC_MISMATCH',[code,raw.spec,want.spec]);
   seenSpecs.add(key);
   const available=digits(raw.available);
   requireGate(Number.isSafeInteger(available)&&available>=0,'ERP_COMBO_AVAILABLE_UNVERIFIED',[code]);
   total+=available;requireGate(Number.isSafeInteger(total),'ERP_COMBO_AVAILABLE_UNVERIFIED',[code]);
   requireGate(raw.packCount===undefined||digits(raw.packCount)===b.pack.count,'ERP_COMBO_PACK_COUNT_MISMATCH',[code,raw.packCount]);
   const liveComponents=raw.components===undefined?null:componentsFor(raw.components,b.pack.count,code,{source:'live'});
   requireGate(!liveComponents||!want.components||equal(liveComponents,want.components),'ERP_COMBO_RELATION_CHANGED',[code]);
   rows.push({code,color:want.color,size:want.size,available,spec:text(raw.spec),kind:'combo',
     ...(Number.isSafeInteger(raw.rawAvailable)&&raw.rawAvailable<0?{rawAvailable:raw.rawAvailable,clampedNegativeStock:true}:{}),
     ...(raw.packCount!==undefined?{observedPackCount:digits(raw.packCount)}:{}),...(raw.warehouseId!==undefined?{observedWarehouseId:String(raw.warehouseId)}:{}),
     ...(want.components?{components:want.components,componentEvidence:liveComponents?'live-and-reviewed':'reviewed-static'}:
       {componentEvidence:'reviewed-relation-missing',...(liveComponents?{observedComponents:liveComponents}:{})})});
 }
 if(result.availableTotal!==undefined&&result.availableTotal!==null)
   requireGate(digits(result.availableTotal)===total,'ERP_AVAILABLE_TOTAL_MISMATCH',[result.availableTotal,total]);
 return {rows,total,warehouseEvidence};
}

// Read only an already captured observation. This never creates an eligible inventory
// snapshot: the editing path still requires a separate fresh query before filling.
export function reviewObservedComboStock(b,observation){
 const binding=verifyComboBinding(b,{requireComponents:false});
 const {rows,total,warehouseEvidence}=verifyLiveCombo(b,binding,observation);
 return {rows,total,warehouseEvidence,checkedAtMs:observation.checkedAtMs,writeEligible:false};
}

// Own namespace, scoped to the round/task. It never writes to the legacy
// [store,style] single-item latest-stock file, even for the same platform style.
export function comboStockEvidenceFile(b,snapshot){
 const branch=hash(['combo-stock-v1',b.store.id,b.store.name,b.style,b.taskId,snapshot.queryStyle,snapshot.resultStyle]);
 const observation=hash([snapshot.captureMode,snapshot.checkedAtMs,snapshot.warehouseEvidence,snapshot.rows??snapshot.liveRows]);
 return path.join(ROOT,'runtime','v3','stock','combo',branch,observation+'.json');
}

async function capture(page,b,{subset=b,readRows,archiveStock=atomicJson,timeoutMs,assertControl,signal,onStep}={},captureMode){
 const readOnly=captureMode==='read-only',trial=captureMode===COMBO_TRIAL_CAPTURE_MODE,
   requireComponents=!readOnly&&!trial;
 requireGate(!trial||b.comboTrialWithoutComponents===true&&subset.comboTrialWithoutComponents===true,'COMBO_TRIAL_SCOPE_INVALID');
 requireGate(readOnly||trial||b.comboTrialWithoutComponents!==true,'COMBO_TRIAL_ONLY');
 const binding=verifyComboBinding(b,{requireComponents});
 requireGate(readOnly||b.mode===POLICY.mode,'WAREHOUSE_MODE_INVALID');
 if(subset!==b)requireGate(verifyComboBinding(subset,{requireComponents}).fingerprint===binding.fingerprint,'ERP_COMBO_SUBSET_CHANGED');
 requireGate(typeof readRows==='function'&&typeof archiveStock==='function','ERP_COMBO_ADAPTER_REQUIRED');
 const guard=async()=>{
   requireGate(!signal?.aborted,'ERP_COMBO_QUERY_ABORTED');
   await assertControl?.();
   requireGate(!signal?.aborted,'ERP_COMBO_QUERY_ABORTED');
 };
 await guard();
 const {scope}=binding;
 const result=await readRows(page,{queryStyle:scope.queryStyle,resultStyle:scope.resultStyle,expectedCodes:scope.expectedCodes.slice()},
   {timeoutMs,assertControl:guard,signal,onStep});
 const {rows,total,warehouseEvidence}=verifyLiveCombo(b,binding,result);
 const readBackAt=Date.now();
 requireGate(result.checkedAtMs<=readBackAt&&readBackAt-result.checkedAtMs<=POLICY.inventoryTtlMs,'ERP_COMBO_STOCK_STALE');
 const snapshot={schemaVersion:1,captureMode,style:b.style,kind:'combo',
   storeName:b.store.name,taskId:b.taskId,warehouse:scope.warehouse,warehouseEvidence,queryStyle:scope.queryStyle,
   resultStyle:scope.resultStyle,bindingEvidence:scope.evidence,bindingFingerprint:binding.fingerprint,
   metric:'available',pageCount:result.pageCount,pagesRead:result.pagesRead,totalRows:rows.length,total,checkedAtMs:result.checkedAtMs,
   ...(Array.isArray(result.timings)?{timings:result.timings}:{}),
   ...(result.latencyMs?{latencyMs:result.latencyMs}:{}),
   ...(trial?{sourceQueryComplete:true,writeEligible:false,submitted:false,rehearsalOnly:true,missingReviewedComponentCodes:binding.missingComponents,rows}:
     readOnly?{sourceQueryComplete:true,writeEligible:false,submitted:false,missingReviewedComponentCodes:binding.missingComponents,liveRows:rows}:
     {coverageComplete:true,rows})};
 if(trial)validateComboTrialInventory(b,snapshot,readBackAt);
 const archiveFile=comboStockEvidenceFile(b,snapshot);
 await guard();
 await archiveStock(archiveFile,{...snapshot,archiveFile});
 return {...snapshot,archiveFile};
}

export const readBoundComboStock=(page,b,options)=>capture(page,b,options,'inventory');
export const readComboTrialStock=(page,b,options)=>capture(page,b,options,COMBO_TRIAL_CAPTURE_MODE);
// Same full live query and same scope gates without ever producing an inventory
// snapshot that `validateInventory` would accept or issuing a form action.
export const readAuditedComboWarehouseEvidence=(page,b,options)=>capture(page,b,options,'read-only');

export function validateComboTrialInventory(b,stock,now=Date.now()){
 requireGate(b?.comboTrialWithoutComponents===true&&b.mode===POLICY.mode&&stock?.captureMode===COMBO_TRIAL_CAPTURE_MODE&&
   stock.schemaVersion===1&&stock.rehearsalOnly===true&&stock.writeEligible===false&&stock.submitted===false&&
   stock.coverageComplete!==true&&stock.sourceQueryComplete===true,'COMBO_TRIAL_SCOPE_INVALID');
 const binding=verifyComboBinding(b,{requireComponents:false}),{scope}=binding;
 requireGate(stock.taskId===b.taskId&&stock.storeName===b.store.name&&stock.queryStyle===scope.queryStyle&&
   stock.resultStyle===scope.resultStyle&&stock.bindingFingerprint===binding.fingerprint&&equal(stock.bindingEvidence,scope.evidence)&&
   equal(stock.missingReviewedComponentCodes,binding.missingComponents),'ERP_COMBO_SUBSET_CHANGED');
 requireGate(stock.warehouseEvidence?.canonicalName===scope.warehouse&&
   String(stock.warehouseEvidence.warehouseId)===PROVEN_MAIN_WAREHOUSE_ID,'ERP_MAIN_WAREHOUSE_UNVERIFIED');
 requireGate(Array.isArray(stock.rows)&&stock.rows.length===binding.reviewed.size&&Number.isFinite(now)&&
   Number.isSafeInteger(stock.checkedAtMs)&&stock.checkedAtMs>0,'ERP_COMBO_QUERY_INCOMPLETE');
 for(const row of stock.rows){
   const wanted=binding.reviewed.get(row?.code);
   requireGate(wanted&&clean(row.spec)&&specKey(row.spec)===wanted.spec&&row.kind==='combo','ERP_COMBO_LIVE_SPEC_MISMATCH',[row?.code]);
   requireGate(row.observedWarehouseId===undefined||String(row.observedWarehouseId)===PROVEN_MAIN_WAREHOUSE_ID,
     'ERP_ROW_WAREHOUSE_ID_MISMATCH',[row.code]);
   requireGate(row.observedPackCount===undefined||row.observedPackCount===b.pack.count,'ERP_COMBO_PACK_COUNT_MISMATCH',[row.code]);
   if(wanted.components)requireGate(equal(row.components,wanted.components),'ERP_COMBO_RELATION_CHANGED',[row.code]);
   else requireGate(row.components===undefined,'ERP_COMBO_RELATION_CHANGED',[row.code]);
 }
 // Borrow common scope/freshness/quantity/zero rules only with a private view.
 // Never hand the resulting view or any stock production-eligible flags to callers.
 const {warehouse,warehouseEvidence,style,kind,metric,pageCount,pagesRead,totalRows,rows,checkedAtMs}=stock;
 const validated=validateInventory({...b,comboTrialWithoutComponents:false},
   {warehouse,warehouseEvidence,style,kind,metric,pageCount,pagesRead,totalRows,rows,checkedAtMs,coverageComplete:true},now);
 requireGate(validated.total===stock.total,'ERP_AVAILABLE_TOTAL_MISMATCH',[stock.total,validated.total]);
 return validated;
}
