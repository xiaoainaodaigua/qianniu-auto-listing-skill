import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {hash,resourceKey,requireGate} from './v3-core.mjs';
export const ROOT=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
export function assertBoundary(target){
  const runtimeRoot=path.join(ROOT,'runtime');
  const file=path.resolve(target),relative=path.relative(runtimeRoot,file);
  requireGate(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'STORAGE_OUTSIDE_RUNTIME');
  let p=file;
  while(p!==path.dirname(p)&&p!==ROOT){
    if(fs.existsSync(p))requireGate(!fs.lstatSync(p).isSymbolicLink(),'UNEXPECTED_REPARSE_POINT');
    p=path.dirname(p);
  }
  return file;
}
export function atomicJson(file,value){
  assertBoundary(file);fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+randomUUID()+'.tmp';assertBoundary(temp);
  const fd=fs.openSync(temp,'wx');try{fs.writeFileSync(fd,JSON.stringify(value,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temp,file);
}
export class StateStore {
  constructor(dir=path.join(ROOT,'runtime','v3')){this.dir=dir;assertBoundary(path.join(dir,'sentinel'));}
  file(taskId){return path.join(this.dir,'tasks',hash(taskId)+'.json');}
  read(taskId){const f=this.file(taskId);return fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):null;}
  write(state){atomicJson(this.file(state.taskId),state);}
  finishedTrial(taskId,identityKey){
    try{
      const s=this.read(taskId);
      if(s?.schemaVersion!==3||s.taskId!==taskId||s.runMode!=='rehearsal'||
        !['rehearsal_completed_with_issues','rehearsal_held'].includes(s.status)||
        s.rehearsal?.submitted!==false||!Array.isArray(s.attempts)||s.attempts.length||
        s.pendingWrite||s.pendingNativeDetail||s.inFlightSalesInput||s.inFlightAttributeInput||s.bundleHash!==hash(s.bundle)||resourceKey(s.bundle)!==identityKey)return false;
      if(s.rehearsal.issues?.some(x=>/VERIFICATION|CAPTCHA|LOGIN_REQUIRED|USER_CONTROL|EGO_CONTROL/.test(x.code||'')))return false;
      const pending=q=>q.status!=='failed'||q.failureConfirmed!==true;
      if(s.images?.queue?.some(pending))return false;
      const intents=s.images?.uploadIntent||[];
      const fp=s.bundle.mediaReceiptFile;
      if(!fp)return !intents.length;
      const file=assertBoundary(fp);
      if(!fs.existsSync(file))return !intents.length;
      const ledger=JSON.parse(fs.readFileSync(file,'utf8'));
      if(ledger.schemaVersion!==3||ledger.storeName!==s.bundle.store.name||ledger.style!==s.bundle.style||
        !Array.isArray(ledger.uploads)||!Array.isArray(ledger.queue)||ledger.queue.some(pending)||ledger.main11Intents?.length||
        ledger.detailBatches?.some(x=>x.status!=='bound'))return false;
      return Array.isArray(intents)&&intents.every(x=>ledger.uploads.filter(y=>y.slot===x.slot&&y.sha256===x.sha256&&
        y.verified===true&&y.id&&y.urlKey).length===1);
    }catch{return false;}
  }
  claim(b,{recoverDead=false,purpose='production'}={}){
    requireGate(['production','rehearsal'].includes(purpose),'RESERVATION_PURPOSE_INVALID');
    requireGate(this.read(b.taskId)?.status!=='rehearsal_abandoned','REHEARSAL_ABANDONED_REQUIRE_NEW_TASK');
    const identityKey=resourceKey(b),guard=path.join(this.dir,'reservations',identityKey+'.json'),completed=path.join(this.dir,'completed',identityKey+'.json');
    const keys=['store-'+hash(b.store.id),'store-name-'+hash(b.store.name),'resource-'+identityKey],held=[];
    let granted=false;
    const release=()=>{
      // Check every ownership token before touching the durable reservation.
      const owned=held.filter(h=>{
        assertBoundary(h.file);if(!fs.existsSync(h.file))return false;
        const owner=JSON.parse(fs.readFileSync(h.file,'utf8'));
        requireGate(owner.token===h.token,'LOCK_OWNER_CHANGED');return true;
      });
      if(granted&&purpose==='rehearsal'&&owned.length===keys.length&&fs.existsSync(guard)&&!fs.existsSync(completed)&&
        !this.storeHoldPaths(b).some(f=>fs.existsSync(f))){
        const reservation=JSON.parse(fs.readFileSync(guard,'utf8'));
        if(reservation.taskId===b.taskId&&reservation.identity===identityKey&&reservation.purpose==='rehearsal'&&this.finishedTrial(b.taskId,identityKey)){
          assertBoundary(guard);fs.unlinkSync(guard);
        }
      }
      for(const h of owned)fs.unlinkSync(h.file);
    };
    try{for(const key of keys){
      const file=path.join(this.dir,'locks',key+'.json');assertBoundary(file);fs.mkdirSync(path.dirname(file),{recursive:true});
      if((recoverDead||purpose==='rehearsal')&&fs.existsSync(file)){
        // Serialize reclamation, not just acquisition. Without this auxiliary
        // mutex two rescuers could both read an old PID, then the second unlink
        // the fresh lock created by the first. A crashed reclaimer is held for
        // review rather than recursively guessing away its mutex.
        const reclaim=file+'.recover';assertBoundary(reclaim);let fd;
        try{fd=fs.openSync(reclaim,'wx');}
        catch(e){if(e.code==='EEXIST')throw Object.assign(new Error('LOCK_RECOVERY_BUSY'),{code:'LOCK_RECOVERY_BUSY'});throw e;}
        try{
          fs.writeFileSync(fd,JSON.stringify({taskId:b.taskId,pid:process.pid,at:Date.now()}));fs.fsyncSync(fd);
          if(fs.existsSync(file)){
            const previous=JSON.parse(fs.readFileSync(file,'utf8'));
            const sameTask=previous.taskId===b.taskId&&recoverDead;
            const finishedOther=purpose==='rehearsal'&&previous.taskId!==b.taskId&&this.finishedTrial(previous.taskId,identityKey);
            if((sameTask||finishedOther)&&Number.isInteger(previous.pid)&&previous.pid>0){
              let dead=false;try{process.kill(previous.pid,0);}catch(e){dead=e.code==='ESRCH';}
              if(dead){assertBoundary(file);fs.unlinkSync(file);}
            }
          }
        }finally{fs.closeSync(fd);assertBoundary(reclaim);fs.unlinkSync(reclaim);}
      }
      try{const fd=fs.openSync(file,'wx'),token=randomUUID();held.push({file,token});
        try{fs.writeFileSync(fd,JSON.stringify({taskId:b.taskId,pid:process.pid,startedAt:Date.now(),token}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      }
      catch(e){if(e.code==='EEXIST')throw Object.assign(new Error('BUSY_OR_INTERRUPTED_LOCK'),{code:'BUSY_OR_INTERRUPTED_LOCK'});throw e;}
    }
    requireGate(this.read(b.taskId)?.status!=='rehearsal_abandoned','REHEARSAL_ABANDONED_REQUIRE_NEW_TASK');
    if(fs.existsSync(completed)){
      const previous=JSON.parse(fs.readFileSync(completed,'utf8'));
      requireGate(previous.taskId===b.taskId||b.newLinkIntent?.confirmed===true&&b.newLinkIntent?.previousTaskId===previous.taskId,'ALREADY_CREATED_DIFFERENT_TASK',previous);
    }
    for(const storeGuard of this.storeHoldPaths(b))if(fs.existsSync(storeGuard)){
      const held=JSON.parse(fs.readFileSync(storeGuard,'utf8'));
      const saved=this.read(b.taskId);
      requireGate(held.taskId===b.taskId&&(saved?.status==='critical_nonwarehouse'||held.status==='pending_write'&&saved?.pendingWrite?.id===held.pendingWriteId),'STORE_ON_HOLD');
    }
    const previous=fs.existsSync(guard)?JSON.parse(fs.readFileSync(guard,'utf8')):null;
    const replaceFinished=previous?.taskId!==b.taskId&&purpose==='rehearsal'&&previous?.identity===identityKey&&
      previous.purpose!=='production'&&!fs.existsSync(completed)&&this.finishedTrial(previous.taskId,identityKey);
    requireGate(!previous||previous.taskId===b.taskId||replaceFinished,'RESOURCE_RESERVED_BY_OTHER_TASK');
    const protectedPurpose=previous?.taskId===b.taskId&&previous.purpose==='production'?'production':purpose;
    atomicJson(guard,{taskId:b.taskId,identity:identityKey,purpose:protectedPurpose});
    granted=true;
    return {release,guard,replacedFinishedTrial:replaceFinished?previous.taskId:null};
    }catch(e){release();throw e;}
  }
  storeHoldPaths(b){return [path.join(this.dir,'store-holds',hash(b.store.id)+'.json'),path.join(this.dir,'store-holds','name-'+hash(b.store.name)+'.json')];}
  holdStore(b,result){for(const p of this.storeHoldPaths(b))atomicJson(p,{taskId:b.taskId,...result,at:Date.now()});}
  clearStoreHold(b,pendingWriteId){
    const found=this.storeHoldPaths(b).filter(p=>{assertBoundary(p);return fs.existsSync(p);}).map(p=>({p,held:JSON.parse(fs.readFileSync(p,'utf8'))}));
    if(!found.length)return;
    // Settling a timed-out call does not clear a separately observed serious
    // non-warehouse result. That store-wide hold needs an explicit resolution.
    if(found.some(({held})=>held.taskId===b.taskId&&held.status==='critical_nonwarehouse'))return {cleared:false,retained:'critical_nonwarehouse'};
    for(const {held} of found)requireGate(held.taskId===b.taskId&&held.status==='pending_write'&&held.pendingWriteId===pendingWriteId,'STORE_HOLD_OWNER_MISMATCH');
    for(const {p} of found){assertBoundary(p);fs.unlinkSync(p);}return {cleared:true};
  }
  markComplete(b,result){atomicJson(path.join(this.dir,'completed',resourceKey(b)+'.json'),{taskId:b.taskId,...result,at:Date.now()});}
  clearReservation(b){const p=path.join(this.dir,'reservations',resourceKey(b)+'.json');assertBoundary(p);if(fs.existsSync(p))fs.unlinkSync(p);}
}
