import {createHash} from 'node:crypto';
import {parseErpSpec} from './erp-v3.mjs';
import {recoverErpHomeNotice} from './v3-media-picker-helpers.mjs';

const STOCK_VIEW_PATH=/\/stockWmsInventoryManagement\/?$/u;
const COMBO_NAME_RE=/(?:[2-9二两三四五六七八九十]\s*件装|多件装|组合装)/u;

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function normalizeSubWarehouseActual(rawActual){
  if(typeof rawActual==='number'&&Number.isSafeInteger(rawActual)){
    return {rawAvailable:rawActual,available:Math.max(0,rawActual),clampedNegativeStock:rawActual<0};
  }
  const text=String(rawActual??'').trim();
  if(!/^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/u.test(text)){
    throw new Error('ERP_SINGLE_ACTUAL_INVALID:'+text);
  }
  const parsed=Number(text.replaceAll(',',''));
  if(!Number.isSafeInteger(parsed))throw new Error('ERP_SINGLE_ACTUAL_INVALID:'+text);
  return {rawAvailable:parsed,available:Math.max(0,parsed),clampedNegativeStock:parsed<0};
}

/**
 * Filter raw sub-warehouse rows strictly to single-pack SKUs for `expectedStyle`.
 * Any multi-pack / combo row found in sub-warehouse is excluded and returned in
 * `excludedComboRows` for auditability. Negative stock is clamped to 0.
 */
export function filterSinglePackSubWarehouseRows(rawRows,{expectedStyle,validColors=null,validSizes=null}={}){
  if(typeof expectedStyle!=='string'||!expectedStyle.trim())throw new Error('ERP_SINGLE_EXPECTED_STYLE_REQUIRED');
  if(!Array.isArray(rawRows))throw new Error('ERP_SINGLE_ROWS_REQUIRED');
  const style=expectedStyle.trim();
  const colorSet=validColors?new Set(validColors):null;
  const sizeSet=validSizes?new Set(validSizes):null;

  const rows=[];
  const excludedComboRows=[];
  const seen=new Map();

  for(const r of rawRows){
    const rowStyle=String(r?.style??'').trim();
    const code=String(r?.code??'').trim();
    const name=String(r?.name??'').trim();
    const specRaw=String(r?.spec??'').trim();
    if(!code||!rowStyle)continue;

    const comboReason=rowStyle!==style
      ?'style-mismatch'
      :code.includes('+')
      ?'code-has-plus'
      :specRaw.includes('+')||specRaw.includes('＋')
      ?'spec-has-plus'
      :COMBO_NAME_RE.test(name)
      ?'name-indicates-multipack'
      :null;

    if(comboReason){
      excludedComboRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:comboReason});
      continue;
    }

    let parsedSpec;
    try{
      parsedSpec=parseErpSpec(specRaw);
    }catch{
      excludedComboRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'spec-unparseable'});
      continue;
    }

    const rawSize=parsedSpec.size||parsedSpec.originalSize||'';
    const leadingSizeMatch=parsedSpec.originalSize?.match(/^(XXXL|XXL|XL|XS|S|M|L)\s*[（(]/u);
    const size=sizeSet&&!sizeSet.has(rawSize)&&leadingSizeMatch&&sizeSet.has(leadingSizeMatch[1])
      ?leadingSizeMatch[1]
      :rawSize;

    if(!parsedSpec?.color||!size||parsedSpec.color.includes('+')){
      excludedComboRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'combo-or-incomplete-spec'});
      continue;
    }
    if(colorSet&&!colorSet.has(parsedSpec.color)){
      excludedComboRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'unexpected-color'});
      continue;
    }
    if(sizeSet&&!sizeSet.has(size)){
      excludedComboRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'unexpected-size'});
      continue;
    }

    const stock=normalizeSubWarehouseActual(r?.actual);
    const normalized={
      style:rowStyle,
      code,
      name,
      spec:specRaw,
      color:parsedSpec.color,
      size,
      available:stock.available,
      rawAvailable:stock.rawAvailable,
      clampedNegativeStock:stock.clampedNegativeStock,
      packCount:1,
    };

    if(seen.has(code)){
      const prev=seen.get(code);
      if(prev.spec!==normalized.spec||prev.rawAvailable!==normalized.rawAvailable){
        throw new Error('ERP_SINGLE_DUPLICATE_CONFLICT:'+code);
      }
      continue;
    }
    seen.set(code,normalized);
    rows.push(normalized);
  }

  return {
    rows,
    excludedComboRows,
    clampedCount:rows.filter(r=>r.clampedNegativeStock).length,
  };
}

function findChildStockFrames(tree){
  const frames=[];
  function walk(node){
    for(const child of node?.childFrames||[]){
      const f=child?.frame;
      if(f?.url){
        try{
          const u=new URL(f.url);
          if(u.origin==='https://src.erp321.com'&&STOCK_VIEW_PATH.test(u.pathname)){
            frames.push(f);
          }
        }catch{}
      }
      walk(child);
    }
  }
  walk(tree);
  return frames;
}

function inspectTopNav(){
  const visible=e=>e&&e.getClientRects().length>0&&e.getBoundingClientRect().width>0&&
    e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).opacity!=='0';
  const all=s=>[...document.querySelectorAll(s)].filter(visible);
  const txt=e=>(e.innerText||'').trim();
  const challenge=all('input[autocomplete="one-time-code"],input[id*="captcha" i],iframe[src*="captcha" i]').length>0||
    /拖动.{0,14}滑块|扫码验证|请完成安全验证|请输入短信验证码|请完成身份验证/u.test(document.body?.innerText||'');
  const menus=all('a,[role=link]').filter(e=>[' 库存','库存','库存'].includes(txt(e)));
  const section=all('h2').filter(e=>txt(e)==='库存查看');
  const subs=all('div.title___1Uqyk').filter(e=>txt(e)==='商品库存（分仓）'&&section.length===1&&
    [...section[0].parentElement.children].some(p=>p.tagName==='DIV'&&p.contains(e)&&(section[0].compareDocumentPosition(p)&4)));
  return {
    origin:location.origin,
    path:location.pathname,
    challenge,
    hasMenu:menus.length===1,
    hasSub:subs.length===1,
    loginForm:all('input[type="password"]').length>0,
  };
}

function inspectSubWarehouseFrame({warehouseName,queryStyle}){
  const visible=e=>!!e&&e.isConnected&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&
    getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).opacity!=='0';
  const all=(s,r=document)=>[...r.querySelectorAll(s)].filter(visible);
  const one=a=>a.length===1?a[0]:null;
  const txt=e=>(e?.innerText||'').trim();
  const challenge=all('input[autocomplete="one-time-code"],input[id*="captcha" i],iframe[src*="captcha" i]').length>0||
    /拖动.{0,14}滑块|扫码验证|请完成安全验证|请输入短信验证码|请完成身份验证/u.test(document.body?.innerText||'');
  const dialogs=all('[role=dialog]'),d=one(dialogs),side=all('[class*=partnerSideBar___]');
  const input=one(all('input[placeholder="款式编码"]'));
  const mode=one(all('span.goods-input-affix-wrapper:has(> input[placeholder="款式编码"]) .j-bmi-mode'));
  const modeLabel=mode?.getAttribute('aria-label')||'';
  const searchBtn=one(all('button').filter(b=>txt(b)==='搜 索'||txt(b)==='搜索'));
  const grid=one(all('.art-table-wrapper').filter(w=>w.querySelector('table')?.rows[0]?.innerText.includes('款式编码')));
  const head=grid?.querySelector('table')?.rows[0];
  const headers=head?[...head.cells].map(txt):[];
  const wanted=['款式编码','商品编码','商品名称','颜色及规格','实际库存数'];
  const headersReady=wanted.every(k=>headers.filter(h=>h===k).length===1);
  const pager=one(all('.jst-erp-pagination'));
  const body=grid?.querySelector('.art-table-body table');
  const busy=all('.art-loading-indicator-wrapper,.goods-spin-spinning,[aria-busy=true]').length>0;

  const selector='[data-rbd-draggable-id*="-wms-droppable-"]';
  const choices=d?all(selector,d):[],active=d?all(selector+' .active',d):[];
  const exactChoices=d?choices.filter(c=>c.innerText.includes(warehouseName)||c.querySelector('[title]')?.getAttribute('title')===warehouseName):[];
  const mainTagChoices=d?all('span',d).filter(e=>!e.childElementCount&&txt(e)==='本仓').map(e=>e.closest(selector)).filter(Boolean):[];
  const targetRow=one(exactChoices)||one(mainTagChoices);
  const picked=one(active);
  const targetSelected=!!targetRow&&!!picked&&picked.closest(selector)===targetRow&&all('[aria-label=check]',picked).length===1;
  const targetId=targetRow?.getAttribute('data-rbd-draggable-id')||null;

  const rows=body&&headersReady?[...body.rows].map(tr=>{
    const get=k=>txt(tr.cells[headers.indexOf(k)]);
    return {
      style:get('款式编码'),
      code:get('商品编码'),
      name:get('商品名称'),
      spec:get('颜色及规格'),
      actual:get('实际库存数'),
    };
  }).filter(r=>r.code||r.style||r.spec||r.actual):[];

  const countText=pager?txt(pager):'';
  const totalMatch=countText.match(/共\s*(\d+)\s*条/u);
  const totalCount=totalMatch?Number(totalMatch[1]):null;

  return {
    origin:location.origin,
    path:location.pathname,
    challenge,
    busy,
    drawerOpen:dialogs.length===1,
    drawerCount:dialogs.length,
    sideReady:side.length===1,
    inputReady:!!input&&!input.disabled&&!input.readOnly,
    inputValue:input?.value??'',
    queryMatched:input?.value===queryStyle,
    exact:/^匹配方式：精确匹配(?:，|$)/u.test(modeLabel),
    fuzzy:modeLabel.includes('模糊匹配'),
    searchReady:!!searchBtn&&!searchBtn.disabled&&searchBtn.getAttribute('aria-disabled')!=='true',
    headersReady,
    pagerReady:!!pager,
    totalCount,
    targetSelected,
    targetId,
    canClickWarehouse:!targetSelected&&!!targetRow,
    scrollTop:grid?.scrollTop??0,
    scrollMax:grid?Math.max(0,grid.scrollHeight-grid.clientHeight):0,
    clientHeight:grid?.clientHeight??0,
    rows,
  };
}

async function evalInFrame(page,frameId,fn,arg){
  const ctx=(await page.cdp('Page.createIsolatedWorld',{frameId,worldName:'erp321-single-readonly-v1'})).executionContextId;
  if(!Number.isSafeInteger(ctx)||ctx<=0)throw new Error('ERP_SINGLE_FRAME_CONTEXT_INVALID');
  const res=await page.cdp('Runtime.evaluate',{
    contextId:ctx,
    expression:`(${fn.toString()})(${JSON.stringify(arg)})`,
    returnByValue:true,
    silent:true,
  });
  if(res.exceptionDetails)throw new Error('ERP_SINGLE_FRAME_EVAL_FAILED');
  return res.result?.value;
}

function findDrawerCloseRef(snapshot){
  const lines=String(snapshot).split(/\r?\n/u);
  const frameIdx=lines.findIndex(l=>/\biframe \[ref=\d+, url=https:\/\/src\.erp321\.com\/erp-web-group\/erp-scm-goods\/stockWmsInventoryManagement/u.test(l));
  if(frameIdx<0)return null;
  const level=lines[frameIdx].search(/\S/u);
  for(const line of lines.slice(frameIdx+1)){
    if(!line.trim())continue;
    if(line.search(/\S/u)<=level||/^\s*iframe \[/u.test(line))break;
    const m=line.match(/^\s*image "close" \[ref=(\d+)(?:,|\])/u);
    if(m)return '@'+m[1];
  }
  return null;
}

/**
 * Read-only live sub-warehouse single-pack stock query in Jushuitan.
 */
export async function readSubWarehouseSingleStock(erpPage,{
  task=null,
  queryStyle,
  warehouseName,
  validColors=null,
  validSizes=null,
  assertControl=async()=>{},
  report=()=>{},
  timeoutMs=28000,
}={}){
  const startedAt=Date.now();
  const deadline=startedAt+timeoutMs;
  const checkDeadline=code=>{
    if(Date.now()>deadline)throw new Error(code||'ERP_SINGLE_TIMEOUT');
  };

  await assertControl();
  if(task){
    await recoverErpHomeNotice({p:erpPage,task,report});
  }

  let frame=null;
  let clickedMenu=false;
  let clickedSub=false;
  while(!frame){
    checkDeadline('ERP_SINGLE_NAV_TIMEOUT');
    await assertControl();
    const tree=await erpPage.cdp('Page.getFrameTree',{});
    const frames=findChildStockFrames(tree?.frameTree);
    if(frames.length===1){
      frame=frames[0];
      break;
    }
    const top=await erpPage.evaluate(inspectTopNav);
    if(top.challenge||top.loginForm){
      if(task)await task.handOff();
      throw new Error('VERIFICATION_REQUIRED');
    }
    if(top.hasSub&&!clickedSub){
      clickedSub=true;
      await erpPage.click('xpath=//h2[normalize-space()="库存查看"]/following-sibling::div//div[contains(@class,"title___1Uqyk") and normalize-space()="商品库存（分仓）"]',{timeout:3500,label:'进入商品库存（分仓）'});
    }else if(top.hasMenu&&!clickedMenu&&!top.hasSub){
      clickedMenu=true;
      await erpPage.click('loc=role:link[name=" 库存"]',{timeout:3500,label:'展开库存导航'});
    }
    await wait(180);
  }

  let state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
  while(state.busy||!state.inputReady||!state.searchReady||!state.headersReady||!state.pagerReady){
    checkDeadline('ERP_SINGLE_FRAME_NOT_READY');
    if(state.challenge){if(task)await task.handOff();throw new Error('VERIFICATION_REQUIRED');}
    await wait(160);
    await assertControl();
    state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
  }

  // Verify warehouse selection via sidebar drawer; select target warehouse if not selected.
  await assertControl();
  await erpPage.click('loc=css:[class*="partnerSideBar___"]',{timeout:3500,label:'核验当前分仓选择'});
  for(let i=0;i<20;i++){
    await wait(120);
    state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
    if(state.drawerOpen)break;
  }
  if(!state.drawerOpen)throw new Error('ERP_SINGLE_WAREHOUSE_DRAWER_NOT_OPEN');
  if(!state.targetSelected){
    if(!state.canClickWarehouse)throw new Error('ERP_SINGLE_WAREHOUSE_NOT_FOUND:'+warehouseName);
    await evalInFrame(erpPage,frame.id,({targetId})=>{
      const row=document.querySelector(`[data-rbd-draggable-id="${targetId}"]`);
      const target=row?.querySelector('[title]')||row;
      target?.click();
    },{targetId:state.targetId});
    for(let i=0;i<15;i++){
      await wait(120);
      state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
      if(state.targetSelected)break;
    }
    if(!state.targetSelected)throw new Error('ERP_SINGLE_WAREHOUSE_NOT_SELECTED');
  }
  const verifiedTargetId=state.targetId;
  const closeSnapshot=await erpPage.snapshot({scope:'full_page'});
  const closeRef=findDrawerCloseRef(closeSnapshot);
  if(closeRef){
    await erpPage.click(closeRef,{timeout:3000,label:'关闭分仓抽屉'});
  }else{
    await evalInFrame(erpPage,frame.id,()=>{
      document.querySelector('[role=dialog] [aria-label=close]')?.click();
    });
  }
  for(let i=0;i<15;i++){
    await wait(100);
    state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
    if(!state.drawerOpen)break;
  }
  if(state.drawerOpen)throw new Error('ERP_SINGLE_WAREHOUSE_DRAWER_NOT_CLOSED');

  // Switch to exact match if currently fuzzy
  if(!state.exact){
    await erpPage.click('loc=css:span.goods-input-affix-wrapper:has(> input[placeholder="款式编码"]) .j-bmi-mode',{timeout:3000,label:'切换为精确匹配'});
    for(let i=0;i<12;i++){
      await wait(100);
      state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
      if(state.exact)break;
    }
    if(!state.exact)throw new Error('ERP_SINGLE_EXACT_MODE_FAILED');
  }

  // Fill queryStyle and search
  await assertControl();
  await erpPage.fill('loc=css:span.goods-input-affix-wrapper > input[placeholder="款式编码"]',queryStyle);
  for(let i=0;i<10;i++){
    await wait(80);
    state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
    if(state.queryMatched)break;
  }
  if(!state.queryMatched)throw new Error('ERP_SINGLE_QUERY_FILL_FAILED');

  const priorRowsDigest=digest(state.rows);
  const searchStart=Date.now();
  await erpPage.click('loc=role:button[name="搜 索"]',{timeout:3500,label:'搜索分仓单件库存'});

  for(let i=0;i<50;i++){
    checkDeadline('ERP_SINGLE_SEARCH_TIMEOUT');
    await wait(150);
    state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
    if(state.challenge){if(task)await task.handOff();throw new Error('VERIFICATION_REQUIRED');}
    if(state.busy)continue;
    if(state.totalCount!==null&&(state.rows.length>0||state.totalCount===0)){
      const allMatchStyle=state.rows.length===0||state.rows.some(r=>r.style===queryStyle);
      if(allMatchStyle&&(digest(state.rows)!==priorRowsDigest||Date.now()-searchStart>900))break;
    }
  }

  // Collect all rows across virtual scroll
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
  while(state.scrollMax>0&&state.scrollTop<state.scrollMax&&steps<10){
    checkDeadline('ERP_SINGLE_SCROLL_TIMEOUT');
    steps++;
    const nextTop=Math.min(state.scrollMax,state.scrollTop+Math.max(120,Math.floor(state.clientHeight*0.65)));
    await evalInFrame(erpPage,frame.id,({top})=>{
      const w=[...document.querySelectorAll('.art-table-wrapper')].find(x=>x.querySelector('table')?.rows[0]?.innerText.includes('款式编码'));
      if(w)w.scrollTop=top;
    },{top:nextTop});
    await wait(140);
    state=await evalInFrame(erpPage,frame.id,inspectSubWarehouseFrame,{warehouseName,queryStyle});
    pushRows(state.rows);
  }

  const checkedAtMs=Date.now();
  const filtered=filterSinglePackSubWarehouseRows(collected,{expectedStyle:queryStyle,validColors,validSizes});
  report({phase:'erp-single-stock-verified',queryStyle,warehouseName,rawCount:collected.length,singleCount:filtered.rows.length,excludedComboCount:filtered.excludedComboRows.length});

  return {
    warehouseName,
    warehouseId:verifiedTargetId,
    warehouseVerified:true,
    queryStyle,
    checkedAtMs,
    totalCountReported:state.totalCount,
    rawRowCount:collected.length,
    rawRows:collected,
    rows:filtered.rows,
    excludedComboRows:filtered.excludedComboRows,
    clampedCount:filtered.clampedCount,
  };
}
