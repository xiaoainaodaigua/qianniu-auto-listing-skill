import fs from 'node:fs';
import {readWindowsCredential,attemptPasswordLogin,observePasswordSurface,loginChallengeObserved} from './password-login.mjs';

// Session checks and handoff orchestration. Password entry is isolated in password-login.mjs.
export const DEFAULTS = Object.freeze({
  taskName: 'Listing login',
  probeUrl: 'https://myseller.taobao.com/home.htm/SellManage/in_stock?current=1&pageSize=20',
  loginUrl: 'https://loginmyseller.taobao.com/',
});
const authHosts = new Set(['loginmyseller.taobao.com', 'login.taobao.com', 'havanalogin.taobao.com']);
const workHosts = new Set(['myseller.taobao.com', 'qn.taobao.com']);
const norm = s => String(s ?? '').trim();
function urlOf(s) { try { return new URL(s); } catch { return null; } }
function publicUrl(s) { const u=urlOf(s); return u ? u.origin+u.pathname : ''; }
function isWorkbench(u) { return u?.protocol==='https:' && workHosts.has(u.hostname) && u.pathname.startsWith('/home.htm'); }
function isProbeTab(s) {
  const u=urlOf(s);
  return u?.protocol==='https:' && (authHosts.has(u.hostname) ||
    workHosts.has(u.hostname) && ['/home.htm', '/home.htm/SellManage/in_stock','/home.htm/QnworkbenchHome/'].includes(u.pathname));
}
function textNodes(snapshot) {
  const all=[], header=[]; let tableIndent=null;
  for(const line of String(snapshot).split(/\r?\n/)) {
    const indent=line.search(/\S/); if(indent<0)continue;
    if(tableIndent!==null && indent<=tableIndent)tableIndent=null;
    if(tableIndent===null && /^\s*(?:table|grid|treegrid)(?:\s|$)/.test(line))tableIndent=indent;
    // Textbox contents are deliberately excluded, including saved credentials.
    const m=line.match(/^\s*(?:text|heading|button|anchor|link|tab|dialog)\s+("(?:[^"\\]|\\.)*")/);
    if(!m)continue;
    let value;try{value=norm(JSON.parse(m[1]));}catch{continue;}
    if(!value)continue;
    all.push(value);
    if(tableIndent===null && header.length<120)header.push(value);
  }
  return {all,header};
}

export function classifyLogin({url,snapshot,expectedStore}) {
  const expected=norm(expectedStore);
  if(!expected)throw Error('必须配置预期店铺名称');
  const u=urlOf(url), {all,header}=textNodes(snapshot), text=all.join('\n');
  const base={url:publicUrl(url),expectedStore:expected};
  if(!u || u.protocol!=='https:' || ![...authHosts,...workHosts].includes(u.hostname))
    return {...base,status:'needs_review',code:'UNEXPECTED_PAGE'};
  if(loginChallengeObserved(text,snapshot))
    return {...base,status:'awaiting_user',code:'VERIFICATION_REQUIRED'};
  if(/密码错误|账号或密码(?:错误|不正确)|用户名或密码(?:错误|不正确)|账户名与密码不匹配|登录失败|账号存在异常|账户被冻结/.test(text))
    return {...base,status:'awaiting_user',code:'LOGIN_REJECTED'};
  if(authHosts.has(u.hostname) || /欢迎登录|密码登录|短信登录|扫码登录/.test(text) || observePasswordSurface(url,snapshot).loginFrame)
    return {...base,status:'awaiting_user',code:'LOGIN_REQUIRED'};
  if(!isWorkbench(u))return {...base,status:'needs_review',code:'WORKBENCH_NOT_CONFIRMED'};
  const navigation=all.some(s=>/^(商品管理|我的商品|商家工作台|卖家工作台|店铺管理|素材中心|出售中的宝贝|仓库中的宝贝)$/.test(s))||['首页','商品','交易'].every(s=>all.includes(s));
  if(!navigation)return {...base,status:'needs_review',code:'WORKBENCH_NOT_CONFIRMED'};
  const shops=[...new Set(header.flatMap(s=>{
    const m=s.match(/^店铺(?:名称)?[：:]\s*(.+)$/);
    if(m)return [norm(m[1])];
    return s===expected || /^[^\s<>]{2,60}(?:旗舰店|专卖店|专营店)$/.test(s) ? [s] : [];
  }))];
  if(shops.length>1)return {...base,status:'needs_review',code:'STORE_IDENTITY_AMBIGUOUS'};
  if(shops.length===1 && shops[0]!==expected)
    return {...base,status:'awaiting_user',code:'STORE_MISMATCH',observedStore:shops[0]};
  if(shops.length!==1)return {...base,status:'needs_review',code:'STORE_IDENTITY_UNCONFIRMED'};
  return {...base,status:'ready',code:'SESSION_VERIFIED',observedStore:expected};
}

export function validateOptions(options={}) {
  const action=norm(options.action||'Start');
  if(!['Start','Resume','Check'].includes(action))throw Error('登录动作仅支持 Start、Resume、Check');
  const spaceId=Number(options.spaceId||0);
  if(!Number.isSafeInteger(spaceId)||spaceId<0)throw Error('任务窗口编号无效');
  if(action!=='Start' && !spaceId)throw Error('Check/Resume 需要已有窗口或检查点');
  const expectedStore=norm(options.expectedStore);
  if(!expectedStore || expectedStore.length>100 || /[\r\n]/.test(expectedStore))throw Error('预期店铺名称无效');
  return {action,spaceId,expectedStore,expectedTaskName:norm(options.expectedTaskName),explicitSpace:options.explicitSpace===true,
    autoCredentials:options.autoCredentials===true,priorPasswordAttempt:options.priorPasswordAttempt===true,
    allowWorkbenchWithoutShop:options.allowWorkbenchWithoutShop===true};
}

export async function runLogin(api,options={}) {
  const opts=validateOptions(options), now=()=>new Date().toISOString();
  const began=Date.now(),timingMs={};let stage=began;
  let task, page, entry, created=false,recoveredMissingSpace=false;
  const make=(details)=>({schemaVersion:1,service:'qianniu',checkedAt:now(),
    spaceId:task?.spaceId||entry?.id||opts.spaceId||null,taskName:task?.name||entry?.name||DEFAULTS.taskName,
    expectedStore:opts.expectedStore,productModified:false,credentialsStoredInFiles:false,loginAttempted:false,
    recoveredMissingSpace,timingMs:{...timingMs},browserElapsedMs:Date.now()-began,...details});
  try {
    const spaces=await api.listTaskSpaces();
    if(opts.spaceId) {
      entry=spaces.find(s=>s.id===opts.spaceId);
      if(!entry){
        if(opts.action==='Check'||opts.explicitSpace||(opts.expectedTaskName&&opts.expectedTaskName!==DEFAULTS.taskName))
          return make({status:'needs_review',code:'SPACE_MISSING',handoff:false});
        const sameGoal=spaces.filter(s=>s.name===DEFAULTS.taskName);
        if(sameGoal.length>1)return make({status:'needs_review',code:'SPACE_AMBIGUOUS',handoff:false});
        entry=sameGoal[0];recoveredMissingSpace=true;
      }
      if(entry && !opts.explicitSpace && opts.expectedTaskName && entry.name!==opts.expectedTaskName)
        return make({status:'needs_review',code:'CHECKPOINT_SPACE_CHANGED',handoff:false});
    } else {
      const matches=spaces.filter(s=>s.name===DEFAULTS.taskName);
      if(matches.length>1)return make({status:'needs_review',code:'SPACE_AMBIGUOUS',handoff:false});
      entry=matches[0];
    }
    if(entry?.ownership==='agentDelegatedToUser' && opts.action!=='Resume')
      return make({status:'awaiting_user',code:'USER_CONTROL_PENDING',handoff:true});
    if(entry && !['user','agent','agentDelegatedToUser'].includes(entry.ownership))
      return make({status:'needs_review',code:'SPACE_CONTROL_UNAVAILABLE',handoff:false});
    if(!entry) { task=await api.taskSpace(DEFAULTS.taskName); created=true; }
    else if(entry.ownership==='agentDelegatedToUser') task=await api.takeOverTaskSpace(entry.id);
    else if(entry.ownership==='user')task=await api.claimTaskSpace(entry.id);
    else task=await api.taskSpace(entry.id);

    if(created)page=task.page('p1');
    else {
      const tabs=await task.tabs();
      const candidates=tabs.filter(x=>isProbeTab(x.url));
      if(candidates.length>1) {
        const active=candidates.filter(x=>x.active);
        if(active.length===1)candidates.splice(0,candidates.length,active[0]);
        else return make({status:'needs_review',code:'LOGIN_TAB_AMBIGUOUS',handoff:false});
      }
      if(candidates.length) {
        const x=candidates[0];page=x.label?task.page(x.label):await task.adopt(x.page);
      } else if(opts.action==='Check')return make({status:'needs_review',code:'LOGIN_TAB_MISSING',handoff:false});
      else page=await task.newPage();
    }
    timingMs.spaceAndPageMs=Date.now()-stage;stage=Date.now();
    let current;
    if(!created&&opts.action!=='Check'){
      const currentUrl=await page.url(),currentSnapshot=await page.snapshot({scope:'full_page'});
      current=classifyLogin({url:currentUrl,snapshot:currentSnapshot,expectedStore:opts.expectedStore});
      timingMs.snapshotMs=Date.now()-stage;
      if(current.status==='ready')return make({...current,page:page.label,handoff:false,checkedFresh:false,reusedSession:true});
      if(current.code==='STORE_IDENTITY_UNCONFIRMED'&&opts.allowWorkbenchWithoutShop)
        return make({...current,status:'session_open',code:'FORM_STORE_CHECK_REQUIRED',storeVerified:false,page:page.label,handoff:false,checkedFresh:false,reusedSession:true});
      if(['VERIFICATION_REQUIRED','LOGIN_REJECTED','STORE_MISMATCH'].includes(current.code)){
        await task.handOff();return make({...current,page:page.label,handoff:true,checkedFresh:false});
      }
    }
    if(opts.action!=='Check'&&current?.code!=='LOGIN_REQUIRED')await page.goto(DEFAULTS.probeUrl,{waitUntil:'domcontentloaded',timeout:15000});
    timingMs.navigationMs=Date.now()-stage;stage=Date.now();
    await page.waitForFunction((knownAuth)=>{
      const b=document.body?.innerText||'';
      const authFrame=[...document.querySelectorAll('iframe')].some(f=>f.getClientRects().length && /(?:login|passport)/i.test(f.src));
      return document.readyState!=='loading' && ((location.protocol==='https:'&&knownAuth.includes(location.hostname)) ||
        authFrame || /商品管理|我的商品|店铺管理|素材中心|欢迎登录|密码登录|短信登录|扫码登录|安全验证|身份验证/.test(b));
    },[...authHosts],{timeout:10000});
    timingMs.visibleReadyMs=Date.now()-stage;stage=Date.now();
    const url=await page.url();
    const snapshot=await page.snapshot({scope:'full_page'});
    timingMs.snapshotMs=Date.now()-stage;stage=Date.now();
    let result=classifyLogin({url,snapshot,expectedStore:opts.expectedStore});
    const alreadyAttempted=opts.priorPasswordAttempt&&entry?.id===opts.spaceId;
    if(result.code==='LOGIN_REQUIRED' && opts.autoCredentials && !alreadyAttempted && opts.action!=='Check'){
      const reader=options.credentialReader||((store)=>readWindowsCredential(store,{host:options.credentialHost}));
      result=await attemptPasswordLogin(page,{url,snapshot,expectedStore:opts.expectedStore,classify:classifyLogin,reader});
      timingMs.passwordLoginMs=Date.now()-stage;
    }
    if(result.status==='error')return make({...result,page:page.label,handoff:false});
    if(result.status==='ready')return make({...result,page:page.label,handoff:false,checkedFresh:opts.action!=='Check'});
    if(result.code==='STORE_IDENTITY_UNCONFIRMED'&&opts.allowWorkbenchWithoutShop&&opts.action!=='Check')
      return make({...result,status:'session_open',code:'FORM_STORE_CHECK_REQUIRED',storeVerified:false,page:page.label,handoff:false,checkedFresh:true});
    await task.handOff();
    return make({...result,page:page.label,handoff:true,checkedFresh:opts.action!=='Check'});
  } catch {
    return make({status:'error',code:'BROWSER_ACTION_FAILED',handoff:false,
      diagnostic:'Browser operation stopped; preserve the current session'});
  }
}

export async function finishLogin(api,{spaceId,expectedStore,taskName}) {
  const entries=await api.listTaskSpaces(), entry=entries.find(e=>e.id===spaceId);
  if(!entry || entry.name!==taskName || entry.ownership!=='agent')throw Error('窗口状态已变，保留当前控制状态');
  const task=await api.taskSpace(spaceId), keep=[];
  for(const x of await task.tabs()) {const p=x.label?task.page(x.label):await task.adopt(x.page);keep.push(p.label);}
  await task.finish({keep});
  return {finished:true,spaceId,expectedStore};
}

export async function cli(api,options={}) {
  let store=options.expectedStore;
  if(!store){
    const profileUrl=options.profileFile?new URL(options.profileFile):new URL('../config/store-profile.json',import.meta.url);
    const profile=JSON.parse(fs.readFileSync(profileUrl,'utf8'));
    store=profile.store;
  }
  return runLogin(api,{...options,expectedStore:store,autoCredentials:options.autoCredentials!==false});
}
