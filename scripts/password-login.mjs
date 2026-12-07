import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

export function credentialTarget(store) {
  if(typeof store!=='string'||!store.trim())throw Error('Expected store missing');
  return 'QianniuSkill.Qianniu:'+createHash('sha256').update(store.trim(),'utf8').digest('hex').slice(0,32);
}
export async function readWindowsCredential(store,{host,execute=execFile}={}) {
  const executable=host||path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  if(!path.win32.isAbsolute(executable)||!/(?:powershell|pwsh)\.exe$/i.test(executable))return {available:false,code:'CREDENTIAL_HOST_INVALID'};
  const args=['-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('./credentials.ps1',import.meta.url)),
    '-Action','ReadPipe','-Target',credentialTarget(store)];
  return new Promise(resolve=>execute(executable,args,{windowsHide:true,timeout:15000,maxBuffer:16384,encoding:'buffer'},(error,stdout,stderr)=>{
    let result;
    try {
      if(error)result={available:false,code:'CREDENTIAL_READ_FAILED'};
      else {
        const data=JSON.parse(stdout.toString('utf8').replace(/^\uFEFF/,''));
        result=data.available===true && typeof data.username==='string'&&typeof data.password==='string'&&data.username&&data.password
          ? {available:true,username:data.username,password:data.password}
          : {available:false,code:'CREDENTIAL_NOT_ENROLLED'};
      }
    }catch {result={available:false,code:'CREDENTIAL_READ_FAILED'};}
    finally {if(Buffer.isBuffer(stdout))stdout.fill(0);if(Buffer.isBuffer(stderr))stderr.fill(0);}
    resolve(result);
  }));
}

const loginOrigins=new Set(['https://loginmyseller.taobao.com','https://login.taobao.com','https://havanalogin.taobao.com']);
const sellerOrigins=new Set(['https://myseller.taobao.com','https://qn.taobao.com']);
function officialUrl(value,origins){
  try{const u=new URL(value);return !u.username&&!u.password&&origins.has(u.origin)?u:null;}catch{return null;}
}
// Ego's AX snapshot includes visible cross-origin descendants. Attribute each
// control to its own frame; global locators prefer top-document matches.
export function observePasswordSurface(url,snapshot){
  const top=officialUrl(url,loginOrigins)||officialUrl(url,sellerOrigins);
  if(!top)return {trustedTop:false};
  const root={trusted:loginOrigins.has(top.origin),key:top.href,controls:[[],[],[],[]]};
  const groups=[root],frames=[],refs=new Map();
  for(const line of String(snapshot).split(/\r?\n/)){
    const indent=line.search(/\S/);
    if(indent<0)continue;
    while(frames.length&&frames.at(-1).indent>=indent)frames.pop();
    const owner=frames.at(-1)??root;
    const node=line.trimStart();
    const ax=node.match(/^([\w-]+)(?: ("(?:[^"\\]|\\.)*"))?\s+(\[.*)$/);
    const [,role,name,attrs='']=ax??[];
    const ref=attrs.match(/^\[ref=(\d+)(?=[,\]])/)?.[1];
    if(ref)refs.set(ref,(refs.get(ref)??0)+1);
    if(/^iframe(?:\s|$)/.test(node)){
      const source=officialUrl(attrs.match(/(?:\[|,\s*)url=([^\s\]]+)/)?.[1],loginOrigins);
      const frame={indent,trusted:!!source&&(owner===root||owner.trusted),
        key:owner.key+'\n'+source?.href,controls:[[],[],[],[]]};
      frames.push(frame);groups.push(frame);
      continue;
    }
    if(!owner.trusted||!ref||/(?:\[|,\s*)(?:disabled|hidden|inert)(?=[,=\]])/.test(attrs))continue;
    const index=role==='textbox'&&/, loc=css:input\[name="fm-login-id"\](?=[,\]])/.test(attrs)?0:
      role==='textbox'&&/, loc=css:input\[name="fm-login-password"\](?=[,\]])/.test(attrs)?1:
      role==='button'&&/, loc=role:button\[name="登录"\](?=[,\]])/.test(attrs)?2:
      ['button','anchor','link','tab'].includes(role)&&name==='"密码登录"'?3:-1;
    if(index>=0)owner.controls[index].push(ref);
  }
  const usable=(owner,length)=>owner.controls.slice(0,length).every(a=>a.length===1&&refs.get(a[0])===1);
  const forms=groups.filter(g=>usable(g,3));
  const switches=groups.filter(g=>g.controls[3].length===1&&refs.get(g.controls[3][0])===1);
  const result={trustedTop:true,loginFrame:groups.slice(1).some(g=>g.trusted)};
  if(forms.length===1){
    const [username,password,submit]=forms[0].controls.map(([ref])=>'@'+ref);
    result.form={key:forms[0].key,username,password,submit};
  }else if(forms.length===0&&switches.length===1){
    result.modeSwitch={key:switches[0].key,selector:'@'+switches[0].controls[3][0]};
  }
  return result;
}

export function passwordFormObserved(url,snapshot) {
  return !!observePasswordSurface(url,snapshot).form;
}

const credentialCodes=new Set(['CREDENTIAL_HOST_INVALID','CREDENTIAL_READ_FAILED','CREDENTIAL_NOT_ENROLLED']);
const manualCodes=new Set(['VERIFICATION_REQUIRED','LOGIN_REJECTED','STORE_MISMATCH']);
// A visible method label (e.g. "短信登录") is not itself a challenge.
// Instructions to complete a factor, or a dedicated verification field, are.
export function loginChallengeObserved(text,snapshot){
  return /安全验证|身份验证|滑块|滑动验证|请完成验证|访问受限|风险验证|二次验证|人机验证|扫码(?:验证|确认)|扫描二维码(?:验证|确认)|短信验证|手机验证|图形验证码|(?:请输入|填写|获取|发送|接收)(?:手机|短信)?验证码/.test(text)||
    /^\s*textbox "(?:短信验证码|手机验证码|验证码)"(?:\s|$)/m.test(String(snapshot));
}
function qrViewObserved(snapshot,form){
  const s=String(snapshot);
  return /^\s*(?:text|heading|img|image) "[^"\n]*(?:请[^"\n]*扫码|扫描二维码登录)"(?:\s|$)/m.test(s)||
    (!form&&/^\s*(?:text|heading|img|image) "(?:二维码登录|[^"\n]*扫码\s*(?:安全)?登录)"(?:\s|$)/m.test(s));
}

export async function attemptPasswordLogin(page,{url,snapshot,expectedStore,classify,reader,pause=ms=>new Promise(r=>setTimeout(r,ms)),maxObservations=12,now=Date.now,maxResultMs=10000,maxFormMs=3600,maxFormObservations=13}) {
  const base={loginAttempted:false,credentialSource:'windows-credential-manager',secretPersistedInFiles:false};
  const observe=(u,ss)=>{
    const surface=observePasswordSurface(u,ss);
    return {state:classify({url:u,snapshot:ss,expectedStore}),surface,qrView:qrViewObserved(ss,surface.form)};
  };
  const live=async()=>observe(await page.url(),await page.snapshot({scope:'full_page'}));
  const changed={...base,status:'needs_review',code:'LOGIN_FORM_CHANGED'};
  const stateResult=state=>({...state,...base});
  const stop=state=>manualCodes.has(state.code)||state.status==='ready';
  let credential;
  try {
    let {state,surface,qrView}=observe(url,snapshot);
    if(stop(state))return stateResult(state);
    if(state.code!=='LOGIN_REQUIRED'||!surface.trustedTop)return {...base,status:'needs_review',code:'LOGIN_FORM_NOT_READY'};
    let form,switched=false;
    const deadline=now()+maxFormMs;
    for(let i=0;i<maxFormObservations;i++){
      if(i>0){
        const remaining=deadline-now();
        if(remaining<=0)break;
        await pause(Math.min(250,remaining));
        ({state,surface,qrView}=await live());
      }
      if(stop(state))return stateResult(state);
      if(state.code!=='LOGIN_REQUIRED'||!surface.trustedTop)return changed;
      if(!switched&&qrView&&!surface.modeSwitch)
        return {...base,status:'awaiting_user',code:'VERIFICATION_REQUIRED'};
      if(surface.form&&!qrView){form=surface.form;break;}
      if(!switched&&qrView&&surface.modeSwitch&&i+1<maxFormObservations&&now()<deadline){
        switched=true;
        try{
          await page.click(surface.modeSwitch.selector,{label:'Open password sign in',timeout:Math.min(1000,Math.max(1,deadline-now()))});
        }catch{return {...base,status:'awaiting_user',code:'PASSWORD_FORM_UNCONFIRMED'};}
      }
    }
    if(!form)return {...base,status:'awaiting_user',code:'PASSWORD_FORM_UNCONFIRMED'};
    credential=await reader(expectedStore);
    if(!credential?.available)return {...base,status:'awaiting_user',code:credentialCodes.has(credential?.code)?credential.code:'CREDENTIAL_NOT_ENROLLED'};
    if(typeof credential.username!=='string'||!credential.username||typeof credential.password!=='string'||!credential.password)
      return {...base,status:'awaiting_user',code:'CREDENTIAL_INCOMPLETE'};
    // Recheck the same frame and live refs before each effect; snapshots and
    // errors containing entered values stay in memory and are never emitted.
    for(const field of ['username','password','submit']){
      ({state,surface,qrView}=await live());
      if(stop(state))return stateResult(state);
      if(qrView)return {...base,status:'awaiting_user',code:'VERIFICATION_REQUIRED'};
      if(state.code!=='LOGIN_REQUIRED'||surface.form?.key!==form.key)return changed;
      if(field==='submit')break;
      await page.fill(surface.form[field],credential[field]);
    }
    base.loginAttempted=true;
    const resultDeadline=now()+maxResultMs;
    await page.click(surface.form.submit,{label:'Sign in to expected store',timeout:8000});
    credential.password='';credential.username='';credential=null;
    // Poll semantic snapshots because the cross-origin login iframe is not readable by top-document JS.
    // One credential attempt only; no CAPTCHA actions, resend or repeated submit.
    for(let i=0;i<maxObservations&&now()<resultDeadline;i++) {
      const currentUrl=await page.url();
      const currentSnapshot=await page.snapshot({scope:'full_page'});
      const {state,qrView}=observe(currentUrl,currentSnapshot);
      if(!['LOGIN_REQUIRED','WORKBENCH_NOT_CONFIRMED','STORE_IDENTITY_UNCONFIRMED'].includes(state.code))return {...state,...base};
      if(qrView)return {...base,status:'awaiting_user',code:'VERIFICATION_REQUIRED'};
      if(i<maxObservations-1)await pause(500);
    }
    return {...base,status:'awaiting_user',code:'LOGIN_RESULT_UNCONFIRMED'};
  }catch {
    // Browser errors may contain entered values. Never echo their messages or action arguments.
    return {...base,status:'error',code:'LOGIN_ACTION_FAILED'};
  }finally {if(credential){credential.password='';credential.username='';}}
}
