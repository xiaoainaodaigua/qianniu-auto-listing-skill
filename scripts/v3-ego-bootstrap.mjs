import {randomUUID} from 'node:crypto';
import {DEFAULTS,classifyLogin,runLogin} from './login.mjs';
import {attemptPasswordLogin,readWindowsCredential} from './password-login.mjs';
import {attemptErpPasswordLogin,readErpCredential} from './erp321-login.mjs';
import {GateError,requireGate,styleKey} from './v3-core.mjs';
export const CATEGORY_URL='https://sell.publish.tmall.com/tmall/ai/category.htm';
export const ERP_URL='https://ww.erp321.com/epaas';
export const MATERIAL_URL='https://qn.taobao.com/home.htm/material-center/mine-material/sucai-tu?from=sucaitu';
export const VERIFICATION=/拖动[^\r\n]{0,14}滑块(?:[^\r\n]{0,14}验证)?|滑块验证|扫码验证|请完成安全验证|身份验证后继续|请完成身份验证|验证后继续/;
function urlOf(value){try{return new URL(value);}catch{return null;}}
export function exactUnsubmittedListing(url,b){
 const u=urlOf(url);
 if(!u||u.protocol!=='https:'||u.hostname!=='sell.publish.tmall.com'||u.pathname!=='/tmall/publish.htm'||
    ['id','itemId','auctionId'].some(k=>u.searchParams.has(k))||u.searchParams.get('catId')!==String(b.category.leafId))return false;
 try{return JSON.parse(u.searchParams.get('kp')||'{}')['p-13021751']===b.style;}catch{return false;}
}
export function erpTab(t){const u=urlOf(t.url);return u?.protocol==='https:'&&u.hostname==='ww.erp321.com';}
export function materialTab(t){const u=urlOf(t.url);return u?.protocol==='https:'&&u.hostname==='qn.taobao.com'&&u.pathname==='/home.htm/material-center/mine-material/sucai-tu';}
export function requireKnownEntry(b,profile,cfg){
 const configured=profile?.ui?.listingEntry||cfg.listingEntries?.find(x=>String(x.leafId)===String(b.category.leafId));
 requireGate(b.store.name===cfg.store&&configured?.observed===true&&String(configured.leafId)===String(b.category.leafId)&&
   typeof configured.categoryLabel==='string'&&typeof configured.brand==='string'&&configured.categoryLabel.trim()&&configured.brand.trim(),
   'CATEGORY_NEW_FORM_ENTRY_UNVERIFIED',[b.category.leafId]);
 requireGate(styleKey(b.style)===b.style,'STYLE_ENTRY_INVALID');
 return configured;
}
export async function checkPortalBlock(page,task,{scope='only_within_viewport'}={}){
 const snap=String(await page.snapshot({scope}));
 if(VERIFICATION.test(snap)){await task.handOff();throw new GateError('VERIFICATION_REQUIRED',[page.label]);}
 return snap;
}
export async function openOrReuseTask(api,{spaceId,bundle,autoOpen=false,forbidNewForm=false}){
 const spaces=await api.listTaskSpaces(),id=Number(spaceId)||0,byName=spaces.filter(x=>x.name===DEFAULTS.taskName);
 if(!id)requireGate(byName.length<=1,'EGO_TASK_SPACE_AMBIGUOUS');
 const entry=id>0?spaces.find(x=>x.id===id):byName[0];
 if(entry&&autoOpen)requireGate(entry.name===DEFAULTS.taskName,'EGO_TASK_SPACE_IDENTITY_CHANGED',[entry.id]);
 if(entry?.ownership==='agentDelegatedToUser')throw new GateError('USER_CONTROL_PENDING',[entry.id]);
 if(entry&&['agent','user'].includes(entry.ownership)){
  return {task:entry.ownership==='user'?await api.claimTaskSpace(entry.id):await api.taskSpace(entry.id),entry};
 }
 requireGate(!entry&&autoOpen&&!forbidNewForm,'EGO_TASK_SPACE_REQUIRED');
 const receipt=await runLogin(api,{action:'Start',spaceId:id,expectedTaskName:DEFAULTS.taskName,
   expectedStore:bundle.store.name,autoCredentials:true,allowWorkbenchWithoutShop:true});
 requireGate(['ready','session_open'].includes(receipt.status),receipt.code||'LOGIN_OR_WORKBENCH_UNVERIFIED',[receipt.spaceId]);
 const task=await api.taskSpace(receipt.spaceId);
 return {task,entry:{id:receipt.spaceId,ownership:'agent',name:receipt.taskName},login:receipt};
}
export async function openDirectTrialPages(api,{style,deadlineAt=Date.now()+15000,now=Date.now,progress}={}){
 const timeout=()=>{const ms=Math.min(11000,deadlineAt-now());requireGate(ms>0,'TOTAL_BUDGET_EXHAUSTED',['direct-open']);return ms;};
 timeout();
 const name='试填 '+styleKey(style)+' '+randomUUID().slice(0,8);
 progress?.({operation:'create-new-ego-task-space'});
 const task=await api.taskSpace(name);
 const entry={id:task.spaceId,ownership:'agent',name};
 progress?.({operation:'ego-task-space-created',spaceId:entry.id});
 // A new trial always starts in an isolated space. Do not enumerate, reclaim or
 // close old task spaces or site tabs. Authentication remains checked on-page.
 const qianniuPage=task.page('p1');
 const erpPage=await task.newPage();
 progress?.({operation:'open-qianniu-and-erp',spaceId:entry.id,qianniuLabel:qianniuPage.label,erpLabel:erpPage.label});
 for(const [page,url,code,operation] of [[qianniuPage,CATEGORY_URL,'QIANNIU_DIRECT_OPEN_FAILED','open-qianniu'],[erpPage,ERP_URL,'ERP_DIRECT_OPEN_FAILED','open-erp']]){
   progress?.({operation});
   try{await page.goto(url,{waitUntil:'domcontentloaded',timeout:timeout()});}
   catch(e){if(/CONTROL|ABORT|VERIFICATION|TOTAL_BUDGET/.test(e.code||''))throw e;throw new GateError(code);}
 }
 progress?.({operation:'direct-sites-opened'});
 return {task,entry,qianniuPage,erpPage,login:null};
}
export async function openKnownListingForm(task,b,route,{deadlineAt=Date.now()+28000,now=Date.now,entryPage=null,autoLogin=false}={}){
 const timeout=limit=>{const ms=Math.min(limit,deadlineAt-now());requireGate(ms>0,'LISTING_ENTRY_TIMEOUT');return ms;};
 // An exact form was checked by the caller; this branch never edits an
 // existing listing. Do not invent a publish endpoint or reuse mismatched IDs.
 const page=entryPage||await task.newPage();
 try{
  if(entryPage){
   const observed=await checkPortalBlock(page,task);
   let u=urlOf(await page.url());
   if(u?.hostname?.includes('login.')||/扫码登录|密码登录|请输入账号/.test(observed)){
    if(autoLogin){
     const fullSnap=await page.snapshot({scope:'full_page'});
     const res=await attemptPasswordLogin(page,{url:await page.url(),snapshot:fullSnap,expectedStore:b.store.name,
       classify:classifyLogin,reader:s=>readWindowsCredential(s)});
     u=urlOf(await page.url());
     if(res.status!=='ready'&&res.code!=='FORM_STORE_CHECK_REQUIRED'&&u?.hostname?.includes('login.')){
      await task.handOff();throw new GateError(res.code||'LOGIN_REQUIRED',[page.label]);
     }
    }else{
     await task.handOff();throw new GateError('LOGIN_REQUIRED',[page.label]);
    }
   }
   requireGate(u?.hostname==='sell.publish.tmall.com'&&u.pathname==='/tmall/ai/category.htm','QIANNIU_ENTRY_REDIRECTED');
   requireGate(await readFormStore(page,b.store.name,{timeoutMs:timeout(1500)})===b.store.name,'STORE_FORM_MISMATCH');
  }else await page.goto(CATEGORY_URL,{waitUntil:'domcontentloaded',timeout:timeout(10000)});
  await page.waitForSelector('loc=role:button[name="选择类目"]',{state:'visible',timeout:timeout(6200)});
  await page.click('loc=role:button[name="选择类目"]',{label:'打开新商品类目选择',timeout:timeout(5000)});
  await page.click('loc=role:tab[name='+JSON.stringify(route.categoryLabel)+']',{label:'选择已核对商品类目',timeout:timeout(5000)});
  const style='loc=css:input[name="p-13021751"]';
  await page.waitForSelector(style,{state:'visible',timeout:timeout(5000)});
  await page.click('loc=css:input[placeholder="请选择"]',{label:'选择已核对店铺品牌',timeout:timeout(5000)});
  await page.click('text='+JSON.stringify(route.brand),{label:'填写核准的品牌选项',timeout:timeout(5000)});
  await page.fill(style,b.style);await page.press(style,'Tab');
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(x=>x.innerText.trim()==='确认，下一步'&&!x.disabled),undefined,{timeout:timeout(5000)});
  await page.click('loc=role:button[name="确认，下一步"]',{label:'进入未提交的新商品表单',timeout:timeout(5000)});
  await page.waitForSelector('#sell-field-title',{state:'visible',timeout:timeout(10000)});
  requireGate(exactUnsubmittedListing(await page.url(),b),'NEW_FORM_IDENTITY_CHANGED');
  // The login fallback cannot authorize writes. Wait once for the actual
  // new form header, not for a product-title or artificial post-login marker.
  await page.waitForFunction(name=>document.body.innerText.split(/\r?\n/).slice(0,35).some(s=>s.trim()===name),b.store.name,{timeout:timeout(5200)});
  return page;
 }catch(e){
  if(['VERIFICATION_REQUIRED','LOGIN_REQUIRED','STORE_FORM_MISMATCH'].includes(e.code)||e.code?.startsWith('EGO_CONTROL')||/hard stop|control of this task space is with the user/i.test(e.message||''))throw e;
  await checkPortalBlock(page,task);
  throw new GateError(e.code||'NEW_FORM_BOOTSTRAP_FAILED',[page.label,String(e.message||'').split('; last URL')[0].slice(0,250)]);
 }
}
export async function openKnownErp(task,{timeoutMs=12000,autoLogin=false,erpScope=''}={}){
 const p=await task.newPage();
 await p.goto(ERP_URL,{waitUntil:'domcontentloaded',timeout:timeoutMs});
 await p.waitForFunction(()=>document.readyState!=='loading'&&
    (/库存|工作台|登录|验证/.test(document.body.innerText)||!!document.querySelector('input[type=password]')),undefined,{timeout:Math.min(8500,timeoutMs)});
 let state=await p.evaluate(()=>({host:location.hostname,login:!![...document.querySelectorAll('input[type=password]')].find(e=>e.getClientRects().length),ready:/库存|工作台/.test(document.body.innerText)}));
 requireGate(state.host==='ww.erp321.com','ERP_PAGE_ORIGIN_UNVERIFIED');
 if(state.login&&autoLogin&&erpScope){
   const res=await attemptErpPasswordLogin(p,{scope:erpScope,reader:s=>readErpCredential(s)});
   if(res.status==='ready')return p;
   state=await p.evaluate(()=>({host:location.hostname,login:!![...document.querySelectorAll('input[type=password]')].find(e=>e.getClientRects().length),ready:/库存|工作台/.test(document.body.innerText)}));
 }
 if(state.login||!state.ready){
   await checkPortalBlock(p,task);
   if(state.login){await task.handOff();throw new GateError('ERP_LOGIN_REQUIRED',[p.label]);}
   throw new GateError('ERP_WORKBENCH_NOT_READY',[p.label]);
 }
 return p;
}
export async function readFormStore(page,expected,{timeoutMs=1500}={}){
 const exact=async()=>page.evaluate(name=>{
  // Exclude the product description and lower sections: the exact visible
  // label must belong to the top of the dedicated publish form.
  const text=document.body?.innerText.split(/\r?\n/).slice(0,35).map(s=>s.trim())||[];
  return text.includes(name)?name:null;
 },expected);
 let observed=await exact();
 if(observed)return observed;
 try{await page.waitForFunction(name=>document.body.innerText.split(/\r?\n/).slice(0,35).some(s=>s.trim()===name),expected,{timeout:Math.max(1,Math.min(timeoutMs,1500))});}
 catch(e){if(/timeout|timed out/i.test(e.message||''))return null;throw e;}
 return exact();
}
export async function prepareErpWarehouseView(p,task,{remainingMs=12000,now=Date.now}={}){
 const begin=now();
 const budget=limit=>{const left=Math.floor(Math.min(limit,remainingMs-(now()-begin)));requireGate(left>0,'ERP_VIEW_PREPARATION_TIMEOUT');return left;};
 const old='text="返回旧版库存(分仓)"',view='loc=role:link[name="库存视角"]';
 const filter='input[name="wms_co_ids"]',control='loc=role:link[name=" 库存"]';
 const stage=await checkPortalBlock(p,task,{scope:'full_page'});
 if(stage.includes('loc=css:input[name="wms_co_ids"]'))return {elapsedMs:Math.max(0,now()-begin),reused:true};
 if(!stage.includes('text "库存视角"')){
  requireGate(stage.includes(control.slice(4)),'ERP_WAREHOUSE_NAVIGATION_UNRECOGNIZED');
  await p.click(control,{label:'打开聚水潭库存导航',timeout:budget(4000)});
  const section='xpath=//h2[normalize-space()="库存查看"]/following-sibling::div//div[@class="title___1Uqyk" and normalize-space()="商品库存（分仓）"]';
  await p.waitForSelector(section,{state:'visible',timeout:budget(4000)});
  await p.click(section,{label:'进入商品库存分仓',timeout:budget(4000)});
 }
 // The observed new UI's hover exposes the menu even when the tutorial
 // intercepts the link click. No coordinates, raw CDP or repeated clicking.
 try{
  await p.waitForSelector(view,{state:'visible',timeout:budget(4400)});
  await p.hover(view,{label:'展开已知库存视角菜单',timeout:budget(3500)});
  await p.waitForSelector(old,{state:'visible',timeout:budget(3600)});
  await p.click(old,{label:'进入已核验旧版分仓入口',timeout:budget(4200)});
  await p.waitForSelector(filter,{state:'visible',timeout:budget(6500)});
 }catch(e){
  if(/hard stop|control of this task space is with the user/i.test(e.message||''))throw e;
  await checkPortalBlock(p,task);
  throw new GateError(e.code||'ERP_WAREHOUSE_NAVIGATION_UNRECOGNIZED',[p.label]);
 }
 return {elapsedMs:Math.max(0,now()-begin),reused:false};
}
// Match only the two reviewed, non-security material-center notices. Keep the
// warning for review; dismissing its chrome is not resolving the underlying flag.
function inspectMaterialGuideDialogs({action='scan',signature,marker}={}){
 const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
 const closeSel='a.next-dialog-close[aria-label="关闭"],button.next-dialog-close,button[aria-label="关闭"],[role=button][aria-label="关闭"]';
 const verification=/拖动[^\r\n]{0,14}滑块|滑块验证|扫码验证|请完成安全验证|身份验证后继续|请完成身份验证|验证后继续/;
 const live=[...document.querySelectorAll('[role=dialog],[aria-modal=true]')].filter(visible);
 const topSecurity=[...document.querySelectorAll('iframe[src*="captcha" i],iframe[src*="geetest" i],.nc_scale,.geetest_slider,.yidun_slider')].some(visible);
 const rows=live.map(e=>{
  const text=e.innerText.trim(),blocked=topSecurity||verification.test(text)||!!e.querySelector('input[type=password],iframe[src*="captcha" i]');
  const quality=!blocked&&[...e.querySelectorAll('.next-message-title')].some(n=>n.innerText.trim()==='AI 假图预警');
  const intro=!blocked&&!quality&&!!e.querySelector('[class*="ImageTestGuide_title"]')&&text.includes('支持所有商品测图');
  const kind=quality?'quality':intro?'intro':null;
  const closes=[...e.querySelectorAll(closeSel)].filter(n=>visible(n)&&!n.disabled&&n.getAttribute('aria-disabled')!=='true');
  return {kind,text:text.slice(0,360),signature:kind?kind+'\0'+text:null,closes};
 });
 if(action==='closed')return !rows.some(x=>x.signature===signature);
 if(action==='mark'){
  if(rows.length!==1||!signature||rows[0].signature!==signature||rows[0].closes.length!==1)return false;
  rows[0].closes[0].setAttribute('data-qnv3-known-guide-close',marker);
  return true;
 }
 return rows.map(({closes,...row})=>({...row,closeCount:closes.length}));
}
export async function acknowledgeKnownMaterialGuides(page,ctx={}){
 const scan=()=>page.evaluate(inspectMaterialGuideDialogs,{action:'scan'});
 const stop=Math.min(ctx.deadlineAt??Infinity,Date.now()+2400);
 const budget=max=>{const left=stop-Date.now();requireGate(!ctx.signal?.aborted&&left>0,'MEDIA_GUIDE_DEADLINE');return Math.min(max,left);};
 const notices=[];
 const observed=new Set();
 const closed=async(signature,ms)=>{
  try{
   await page.waitForFunction(inspectMaterialGuideDialogs,{action:'closed',signature},{timeout:budget(ms)});
  }catch(error){
   if(!/timeout|timed out|deadline exceeded/i.test(String(error?.code||'')+' '+String(error?.message||'')))throw error;
  }
  return scan();
 };
 let dialogs=await scan();
 for(let i=0;i<2;i++){
  const known=dialogs.find(d=>d.kind);
  if(!known)break; // Inline notices and unknown dialogs receive no keys or clicks.
  if(known.kind==='quality'&&!observed.has(known.signature)){
   notices.push({code:'MEDIA_STORE_QUALITY_NOTICE_NOT_RESOLVED',text:known.text});
   observed.add(known.signature);
  }
  // A keyboard action would go to an unknown focused overlay if multiple
  // dialogs are visible. Never try removal in that state.
  if(dialogs.length!==1)throw new GateError('MEDIA_GUIDE_DIALOG_AMBIGUOUS',[page.label,notices]);
  budget(400);
  await page.press('loc=css:body','Escape');
  dialogs=await closed(known.signature,450);
  if(!dialogs.some(d=>d.signature===known.signature))continue;
  const marker=randomUUID();
  requireGate(await page.evaluate(inspectMaterialGuideDialogs,{action:'mark',signature:known.signature,marker}),
   'MEDIA_GUIDE_CLOSE_TARGET_UNVERIFIED',[known.kind,notices]);
  await page.click('loc=css:[data-qnv3-known-guide-close='+JSON.stringify(marker)+']',
   {label:'关闭已识别的素材中心提示',timeout:budget(700)});
  dialogs=await closed(known.signature,650);
  requireGate(!dialogs.some(d=>d.signature===known.signature),'MEDIA_GUIDE_STILL_OPEN',[known.kind,notices]);
 }
 requireGate(!dialogs.some(d=>d.kind),'MEDIA_GUIDE_STILL_OPEN',[page.label,notices]);
 return notices;
}
