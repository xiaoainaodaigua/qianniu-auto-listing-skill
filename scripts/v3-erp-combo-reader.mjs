import {recoverErpHomeNotice} from './v3-media-picker-helpers.mjs';

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const COMBO_MENU_ITEM='xpath=//h2[normalize-space()="商品资料"]/following-sibling::div//div[@class="title___1Uqyk" and normalize-space()="组合装商品及库存"]';

function inspectTopNavForCombo(){
  const visible=e=>e&&e.getClientRects().length>0&&e.getBoundingClientRect().width>0&&
    e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).opacity!=='0';
  const all=s=>[...document.querySelectorAll(s)].filter(visible);
  const txt=e=>(e.innerText||'').trim();
  const challenge=all('input[autocomplete="one-time-code"],input[id*="captcha" i],iframe[src*="captcha" i]').length>0||
    /拖动.{0,14}滑块|扫码验证|请完成安全验证|请输入短信验证码|请完成身份验证/u.test(document.body?.innerText||'');
  const menus=all('a,[role=link]').filter(e=>[' 商品','商品','商品'].includes(txt(e)));
  const section=all('h2').filter(e=>txt(e)==='商品资料');
  const subs=all('div.title___1Uqyk').filter(e=>txt(e)==='组合装商品及库存'&&section.length===1&&
    [...section[0].parentElement.children].some(p=>p.tagName==='DIV'&&p.contains(e)&&(section[0].compareDocumentPosition(p)&4)));
  return {
    origin:location.origin,
    path:location.pathname,
    challenge,
    hasMenu:menus.length>=1,
    hasSub:subs.length===1,
    loginForm:all('input[type="password"]').length>0,
  };
}

function inspectComboFrame({company,isMainWarehouse,queryStyle}){
  const t=x=>String(x??'').trim();
  const label=x=>t(x).replace(/\s+/g,'');
  const rendered=e=>{
    if(!e||!e.isConnected||!e.getClientRects().length)return false;
    const r=e.getBoundingClientRect();
    if(r.width<=0||r.height<=0)return false;
    const s=getComputedStyle(e);
    return s.display!=='none'&&s.visibility!=='hidden'&&s.visibility!=='collapse'&&s.opacity!=='0';
  };
  const one=(selector,scope=document)=>{
    const matches=[...scope.querySelectorAll(selector)];
    return matches.length===1?matches[0]:null;
  };
  const all=(selector,scope=document)=>[...scope.querySelectorAll(selector)];
  const challenge=all('iframe[src*="captcha" i],iframe[src*="geetest" i],input[autocomplete="one-time-code"],.nc_scale,.geetest_slider,.yidun_slider').some(rendered)||
    all('[role="dialog"],[aria-modal="true"]').some(e=>rendered(e)&&/完成(?:安全|身份|滑块)?验证|拖动滑块|请输入收到的短信验证码|扫码验证/u.test(t(e.textContent)));
  const loginForm=all('input[type="password"]').some(rendered);

  const barText=t(one('#plb_bar')?.innerText);
  const owner=t(one('#owner_co_id')?.value);
  const auth=t(one('#authorize_co_id')?.value);
  const selected=[...document.querySelectorAll('#plb_list .plb_item.checked')].map(e=>({
    id:e.id,
    name:t(one('.plb_item_pLeft',e)?.innerText),
    authorizeName:t(one('.plb_item_ap',e)?.innerText),
  }));
  const isOwnerMainSelected=Boolean(
    isMainWarehouse&&owner&&auth&&owner===auth&&
    selected.length===1&&selected[0].id===`plb${owner}_${owner}`
  );
  const warehouseVerified=Boolean(
    isOwnerMainSelected||(
      company&&(
        (selected.length===1&&selected[0].name===company&&selected[0].authorizeName===company)||
        barText===company||
        label(barText)===label(`${company}（本仓）`)
      )
    )
  );

  const q=one('input[name="i_id"]');
  const searchBtns=all('a,[role="link"],button').filter(e=>rendered(e)&&t(e.innerText??e.textContent)==='搜索');
  const loading=all('.wait,[aria-busy="true"]').some(rendered);
  const queryReady=warehouseVerified&&!loading&&rendered(q)&&!q.disabled&&!q.readOnly&&
    searchBtns.length>=1&&searchBtns[0].getAttribute('aria-disabled')!=='true';

  const valueInput='input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset])';
  const cell=e=>t(e?.querySelector(valueInput)?.value??e?.textContent);
  const copyControl=node=>{
    const a=k=>t(node.getAttribute?.(k));
    const glyph=t(node.textContent),tag=String(node.tagName||'').toUpperCase();
    if(!['','复','复制'].includes(glyph))return false;
    const copied=/^(?:点击(?:即可|以)?|一键)?复制(?:商品编码|款式编码|编码|货号|到剪[贴切]板)?$/u;
    return [a('aria-label'),a('title'),a('data-original-title')].some(v=>copied.test(v.replace(/\s+/gu,'')))||
      !!(a('data-clipboard-text')||a('data-clipboard-target'))||
      (glyph!==''&&(tag==='BUTTON'||a('role')==='button'))||
      /(?:^|[.;(\s])(?:copy|copyText|copyToClipboard)\s*\(/iu.test(a('onclick'));
  };
  const codeCell=e=>{
    if(!e)return '';
    const input=e.querySelector(valueInput);
    if(input)return t(input.value);
    if(!e.childNodes)return t(e.textContent);
    const walkText=node=>{
      if(node.nodeType===3||node.nodeType===4)return node.nodeValue||'';
      if(node.nodeType!==1||(node!==e&&copyControl(node)))return '';
      return [...node.childNodes].map(walkText).join('');
    };
    return t(walkText(e));
  };

  const head=one('#_jt_row_head_list');
  const columns={style:'款式编码',code:'商品编码',name:'商品名称',spec:'颜色及规格',actual:'本仓可组装数'};
  const index={};
  if(head){
    const names=[...head.children].map(x=>label(x.innerText));
    for(const [key,colName] of Object.entries(columns)){
      const matches=names.flatMap((x,i)=>x===colName?[i]:[]);
      if(matches.length===1)index[key]=matches[0];
    }
  }
  const indexed=['style','code','spec','actual'].every(k=>index[k]!==undefined);
  const rowNodes=[...document.querySelectorAll('.rowList > ._jt_row')];
  const rows=indexed?rowNodes.map(r=>({
    style:codeCell(r.children[index.style]),
    code:codeCell(r.children[index.code]),
    name:index.name!==undefined?cell(r.children[index.name]):'',
    spec:cell(r.children[index.spec]),
    actual:cell(r.children[index.actual]),
  })).filter(r=>r.style||r.code||r.spec||r.actual):[];

  const pager=one('#_jt_pagebar');
  const footer=t(pager?.innerText);
  const m=footer.match(/(?:总共|共)\s*([\d,]+)\s*页\s*([\d,]+)\s*条(?:记录)?/u);
  const pageCount=m?Number(m[1].replaceAll(',','')):null;
  const totalRows=m?Number(m[2].replaceAll(',','')):null;
  const tableReady=indexed&&!!m&&(totalRows===0||rows.length>0);

  const rowSet=one('.rowList');
  let scroller=rowSet;
  while(scroller&&scroller!==document.body){
    if(scroller.clientHeight>0&&scroller.scrollHeight>scroller.clientHeight&&
      /^(?:auto|scroll|overlay)$/u.test(getComputedStyle(scroller).overflowY))break;
    scroller=scroller.parentElement;
  }
  const hasScroller=Boolean(scroller&&scroller!==document.body);

  return {
    challenge,
    loginForm,
    barText,
    warehouseVerified,
    loading,
    queryValue:t(q?.value),
    queryMatched:t(q?.value)===queryStyle,
    queryReady,
    indexed,
    tableReady,
    pageCount,
    totalRows,
    scrollTop:hasScroller?scroller.scrollTop:0,
    scrollMax:hasScroller?Math.max(0,scroller.scrollHeight-scroller.clientHeight):0,
    clientHeight:hasScroller?scroller.clientHeight:0,
    rows,
  };
}

async function evalInFrame(page,frameId,fn,arg){
  const ctx=(await page.cdp('Page.createIsolatedWorld',{frameId,worldName:'erp321-combo-readonly-v1'})).executionContextId;
  if(!Number.isSafeInteger(ctx)||ctx<=0)throw new Error('ERP_COMBO_FRAME_CONTEXT_INVALID');
  const res=await page.cdp('Runtime.evaluate',{
    contextId:ctx,
    expression:`(${fn.toString()})(${JSON.stringify(arg)})`,
    returnByValue:true,
    silent:true,
  });
  if(res.exceptionDetails)throw new Error('ERP_COMBO_FRAME_EVAL_FAILED');
  return res.result?.value;
}

async function findComboFrame(page){
  const tree=await page.cdp('Page.getFrameTree',{});
  const frames=[];
  const walk=node=>{
    if(!node)return;
    if(node.frame)frames.push(node.frame);
    for(const child of node.childFrames||[])walk(child);
  };
  walk(tree.frameTree);
  return frames.find(f=>/\/CombineSku\/combinesku\.aspx/i.test(f.url||''))||
    frames.find(f=>/CombineSku/i.test(f.url||''))||null;
}

/**
 * Read-only query against Jushuitan `组合装商品及库存` (`combinesku.aspx`).
 * Never writes inventory or modifies warehouse configuration.
 */
export async function readComboPageStock(erpPage,{
  task=null,
  queryStyle,
  warehouseName,
  assertControl=async()=>{},
  report=()=>{},
  timeoutMs=28000,
}={}){
  if(typeof queryStyle!=='string'||!queryStyle.trim())throw new Error('ERP_COMBO_QUERY_STYLE_REQUIRED');
  if(typeof warehouseName!=='string'||!warehouseName.trim())throw new Error('ERP_COMBO_WAREHOUSE_REQUIRED');

  const deadline=Date.now()+timeoutMs;
  const checkDeadline=code=>{if(Date.now()>deadline)throw new Error(code);};
  const company=warehouseName.replace(/（本仓）$/u,'').trim();
  const isMainWarehouse=/（本仓）|\(本仓\)/u.test(warehouseName);

  await assertControl();
  if(task)await recoverErpHomeNotice(erpPage,task).catch(()=>{});

  let frame=await findComboFrame(erpPage);
  if(!frame){
    const nav=await erpPage.evaluate(inspectTopNavForCombo).catch(()=>null);
    if(nav?.challenge)throw new Error('VERIFICATION_REQUIRED');
    if(nav?.loginForm)throw new Error('ERP_LOGIN_REQUIRED');
    if(!nav?.hasSub){
      await erpPage.click('loc=role:link[name=" 商品"]',{timeout:4500,label:'打开商品导航'}).catch(async()=>{
        await erpPage.click('loc=role:link[name="商品"]',{timeout:3500,label:'打开商品导航'}).catch(()=>{});
      });
      await wait(450);
    }
    await erpPage.click(COMBO_MENU_ITEM,{timeout:6000,label:'打开组合装商品及库存'});
    while(!frame){
      checkDeadline('ERP_COMBO_FRAME_TIMEOUT');
      await wait(250);
      frame=await findComboFrame(erpPage);
    }
  }

  let state=await evalInFrame(erpPage,frame.id,inspectComboFrame,{company,isMainWarehouse,queryStyle});
  while(!state.queryReady){
    if(state.challenge)throw new Error('VERIFICATION_REQUIRED');
    if(state.loginForm)throw new Error('ERP_LOGIN_REQUIRED');
    checkDeadline(state.warehouseVerified?'ERP_COMBO_QUERY_NOT_READY':'ERP_WAREHOUSE_UNVERIFIED');
    await wait(250);
    state=await evalInFrame(erpPage,frame.id,inspectComboFrame,{company,isMainWarehouse,queryStyle});
  }

  // Dispatch read-only search inside the isolated frame
  await evalInFrame(erpPage,frame.id,({q})=>{
    const input=document.querySelector('input[name="i_id"]');
    if(!input)throw new Error('ERP_COMBO_INPUT_MISSING');
    input.focus();
    input.value=q;
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
    const btn=[...document.querySelectorAll('a,[role="link"],button')]
      .find(e=>e.getClientRects().length>0&&(e.innerText||e.textContent||'').trim()==='搜索');
    if(!btn)throw new Error('ERP_COMBO_SEARCH_BTN_MISSING');
    btn.click();
  },{q:queryStyle});

  await wait(450);
  state=await evalInFrame(erpPage,frame.id,inspectComboFrame,{company,isMainWarehouse,queryStyle});
  while(state.loading||!state.tableReady||!state.queryMatched){
    if(state.challenge)throw new Error('VERIFICATION_REQUIRED');
    if(state.loginForm)throw new Error('ERP_LOGIN_REQUIRED');
    checkDeadline('ERP_COMBO_SEARCH_TIMEOUT');
    await wait(250);
    state=await evalInFrame(erpPage,frame.id,inspectComboFrame,{company,isMainWarehouse,queryStyle});
  }

  if(!state.warehouseVerified)throw new Error('ERP_WAREHOUSE_UNVERIFIED');

  const collected=[];
  const seenKeys=new Set();
  const pushRows=rows=>{
    for(const r of rows){
      const k=`${r.style}|${r.code}|${r.spec}`;
      if(!seenKeys.has(k)){seenKeys.add(k);collected.push(r);}
    }
  };
  pushRows(state.rows);

  let steps=0;
  while(state.scrollMax>0&&state.scrollTop<state.scrollMax&&steps<15){
    checkDeadline('ERP_COMBO_SCROLL_TIMEOUT');
    steps++;
    const nextTop=Math.min(state.scrollMax,state.scrollTop+Math.max(120,Math.floor(state.clientHeight*0.65)));
    await evalInFrame(erpPage,frame.id,({top})=>{
      const rowSet=document.querySelector('.rowList');
      let scroller=rowSet;
      while(scroller&&scroller!==document.body){
        if(scroller.clientHeight>0&&scroller.scrollHeight>scroller.clientHeight&&
          /^(?:auto|scroll|overlay)$/u.test(getComputedStyle(scroller).overflowY))break;
        scroller=scroller.parentElement;
      }
      if(scroller&&scroller!==document.body)scroller.scrollTop=top;
    },{top:nextTop});
    await wait(160);
    state=await evalInFrame(erpPage,frame.id,inspectComboFrame,{company,isMainWarehouse,queryStyle});
    pushRows(state.rows);
  }

  report({phase:'erp-combo-page-verified',queryStyle,warehouseName,rawCount:collected.length,totalRows:state.totalRows});

  return {
    warehouseName,
    warehouseVerified:true,
    queryStyle,
    checkedAtMs:Date.now(),
    totalCountReported:state.totalRows,
    rawRowCount:collected.length,
    rawRows:collected,
  };
}
