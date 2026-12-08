import fs from 'node:fs';
import path from 'node:path';

export function detectSkuDrawerValidationError(errorTexts=[]){
  for(const text of errorTexts||[]){
    if(/请上传颜色图|颜色图.*必/u.test(String(text||'').trim())){
      return 'ENGINE_SKU_DRAWER_COLOR_IMAGE_REQUIRED';
    }
  }
  return null;
}
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {CATEGORY_URL,MATERIAL_URL,ERP_URL,exactUnsubmittedListing} from './v3-ego-bootstrap.mjs';
import {dismissRoutineOverlays} from './v3-common-popup-guard.mjs';
import {waitUntilReady,safeClick,safeFill} from './v3-common-action-guard.mjs';
import {
  OBSERVED_BRA_FIELDS,
  EXTENDED_BRA_FIELDS,
  OBSERVED_PANTY_FIELDS,
  fieldMapForCategory,
  readSkus,
  visibleAttributePopupReady,
  markVisibleAttributePopup,
  exactAttributeOptionState,
  attributeValueSelected,
  cleanupKnownPopup,
} from './v3-ego-form.mjs';
import {loadCategorySchema,saveCategorySchema} from './v3-category-schema.mjs';
import {matchAttributesAgainstSchema,buildConfidenceReport} from './v3-attribute-matcher.mjs';
import {FORM_IMAGE_TARGETS,canonicalMediaUrl,materialCheckboxRef,auditMediaSnapshot} from './v3-ego-media.mjs';
import {thumbnailLocator} from './v3-main11-media.mjs';
import {readSkuPictureDialog} from './v3-sku-media.mjs';
import {readNativeDetailDom} from './v3-native-details.mjs';
import {
  visibleVerification,
  selectCardWithFallback,
  fastViewportCheckboxRef,
  batchGalleryPresent,
  exactGroupOnly,
  bindTrialCertificate,
} from './v3-media-picker-helpers.mjs';
import {applyUniversalSizeChart} from './v3-size-chart-universal.mjs';

const basedir=fs.realpathSync(fileURLToPath(new URL('..',import.meta.url)));
const logEvent=(stage,fields={})=>console.log(JSON.stringify({stage,...fields}));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sha256File=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');

export function validateListingSpecForEngine(spec){
  if(!spec||spec.schemaVersion!==4)throw new Error('ENGINE_SPEC_SCHEMA_INVALID');
  const hasCat=Boolean(spec.meta?.leafId||spec.meta?.categoryLabel||(Array.isArray(spec.meta?.categoryPath)&&spec.meta.categoryPath.length));
  if(!spec.meta?.qianniuStyle||!spec.meta?.storeName||!hasCat)throw new Error('ENGINE_SPEC_META_INVALID');
  if(!spec.basic?.title||!spec.basic?.outerId||!(Number(spec.basic?.price)>0))throw new Error('ENGINE_SPEC_BASIC_INVALID');
  if(!Array.isArray(spec.skus?.rows)||!spec.skus.rows.length)throw new Error('ENGINE_SPEC_SKUS_EMPTY');
  if(!Array.isArray(spec.media?.uploadAssets))throw new Error('ENGINE_SPEC_MEDIA_INVALID');
  return true;
}

export const ALL_BRA_FIELDS=Object.freeze({...OBSERVED_BRA_FIELDS,...EXTENDED_BRA_FIELDS});

export function writeCheckpoint(file,state){
  if(!file)return;
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const tmp=`${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp,JSON.stringify(state,null,2),'utf8');
  fs.renameSync(tmp,file);
}

export function readCheckpoint(file){
  if(!file||!fs.existsSync(file))return null;
  return JSON.parse(fs.readFileSync(file,'utf8'));
}

/**
 * Pure DOM evaluator for per-field required-blank audit on Qianniu publish form.
 * Audits every visible `#sell-field-p-*` individually plus top-level required sections,
 * never letting one pre-filled child (e.g. Brand) mask blank required siblings.
 */
export function isAlreadyOnTargetEditor({url='',leafId=null,qianniuStyle='',curEpoch=null,checkpointEpoch=null,curOuterId='',resumed=false}={}){
  if(!url||!url.startsWith('https://sell.publish.tmall.com/tmall/publish.htm'))return false;
  if(leafId&&exactUnsubmittedListing(url,{category:{leafId},style:qianniuStyle}))return true;
  if(checkpointEpoch!=null&&curEpoch!=null&&Math.abs(curEpoch-checkpointEpoch)<1)return true;
  if(qianniuStyle&&curOuterId===qianniuStyle)return true;
  if(resumed&&(!leafId||url.includes(`catId=${leafId}`))&&(!curOuterId||curOuterId===qianniuStyle))return true;
  return false;
}
export function filterResolvedRequiredBlanks(requiredBlank=[],{sizeChartSaved=false}={}){
  const list=Array.isArray(requiredBlank)?requiredBlank:[];
  if(!sizeChartSaved)return list;
  return list.filter(label=>!/设置尺码表|尺码表/u.test(String(label||'')));
}

export function auditRequiredBlankInDom(){
  const vis=el=>{
    if(!el||!el.getClientRects().length)return false;
    const cs=getComputedStyle(el);
    return cs.display!=='none'&&cs.visibility!=='hidden';
  };
  const hasFieldValue=root=>{
    if(!root)return false;
    const tags=[...root.querySelectorAll('.next-tag-body')].map(x=>x.innerText.trim()).filter(Boolean);
    if(tags.length)return true;
    const sel=[...root.querySelectorAll('.next-select-values')].map(x=>x.innerText.trim()).filter(Boolean);
    if(sel.some(v=>!['请选择','请输入','请选择或输入'].includes(v)))return true;
    if(root.querySelector('input[type=radio]:checked,input[type=checkbox]:checked'))return true;
    if(root.id==='sell-field-sizeMapping'&&(root.innerText.includes('修改尺码表')||root.innerText.includes('编辑尺码表')||root.innerText.includes('查看尺码表')||root.innerText.includes('已设置')||root.querySelectorAll('table tbody tr').length>0||(!root.innerText.includes('必填项不能为空')&&!root.innerText.includes('填写尺码表'))))return true;
    const inputs=[...root.querySelectorAll('input:not([type=file]):not([type=checkbox]):not([type=radio]):not([type=hidden]),textarea,select')];
    if(inputs.some(n=>{
      const v=String(n.value||'').trim();
      return v&&!['请选择','请输入','请选择或输入'].includes(v);
    }))return true;
    const imgs=[...root.querySelectorAll('img')].filter(img=>{
      const src=img.currentSrc||img.src||'';
      return src&&!src.includes('.svg')&&!src.startsWith('data:image/svg');
    });
    return imgs.length>0;
  };
  const blanks=[];
  const seenRoots=new Set();

  // 1. Audit every individual product attribute field `#sell-field-p-*`
  for(const root of document.querySelectorAll('[id^="sell-field-p-"]')){
    if(!vis(root))continue;
    seenRoots.add(root);
    const labelEl=root.querySelector('.sell-component-info-wrapper-label')||root.querySelector('label');
    const txt=(labelEl?.innerText||root.innerText||'').split('\n')[0].trim();
    const isReq=txt.includes('*')||!!root.querySelector('.sell-component-info-wrapper-required,[class*="required"]');
    if(isReq&&!hasFieldValue(root)){
      blanks.push(txt.replace(/\s*\*\s*$/,'').replace(/\s*重要\s*$/,'').trim()||root.id);
    }
  }

  // 2. Audit top-level required sections (excluding catProp container & already-audited attribute fields)
  for(const k of document.querySelectorAll('.sell-component-info-wrapper-label')){
    let root=k;
    while(root&&!root.id)root=root.parentElement;
    if(!root||seenRoots.has(root)||root.id==='sell-field-catProp'||!vis(root))continue;
    seenRoots.add(root);
    const raw=k.innerText.trim();
    const isReq=raw.includes('*')||!!k.parentElement?.querySelector('.sell-component-info-wrapper-required,[class*="required"]');
    if(isReq&&!hasFieldValue(root)){
      blanks.push(raw.replace(/\s*\*\s*$/,'').trim());
    }
  }
  return blanks;
}

export function scopedPaths(qianniuStyle,runId,{workDir=null,outputDir=null}={}){
  if(typeof runId!=='string'||!/^[a-f0-9]{12}$/u.test(runId))throw new Error('ENGINE_RUN_ID_INVALID');
  const tempRoot=workDir?path.resolve(workDir):path.join(basedir,'runtime','runs');
  const runDir=path.join(tempRoot,`${qianniuStyle}-${runId}`);
  const photoDir=outputDir?path.resolve(outputDir):path.join(basedir,'runtime','screenshots');
  fs.mkdirSync(runDir,{recursive:true});
  fs.mkdirSync(photoDir,{recursive:true});
  return {
    runDir,
    checkpointFile:path.join(runDir,'checkpoint.json'),
    specFile:path.join(runDir,'listing-spec.json'),
    uploadReceiptFile:path.join(runDir,'upload-receipt.json'),
    receiptFile:path.join(runDir,'final-receipt.json'),
    screenshotFile:path.join(photoDir,`${qianniuStyle}_final_${runId}.png`),
    attrScreenshotFile:path.join(photoDir,`${qianniuStyle}_attrs_${runId}.png`),
  };
}

async function checkChallenge(page,task){
  const s=String(await page.snapshot({scope:'full_page'}));
  if(visibleVerification(s)){
    await task.handOff();
    throw new Error('VERIFICATION_REQUIRED');
  }
  const u=new URL(await page.url());
  if((u.origin==='https://ww.erp321.com'&&u.pathname==='/login.aspx')||
     ['https://login.taobao.com','https://login.tmall.com','https://login.m.taobao.com'].includes(u.origin)){
    await task.handOff();
    throw new Error('VERIFICATION_REQUIRED');
  }
  return s;
}

async function createAndUploadFreshMedia({m,task,ctrl,folder,assets,uploadReceiptFile}){
  const total=assets.length;
  await ctrl();
  await dismissRoutineOverlays(m,{handOff:()=>task.handOff()});

  const noticeClose=await m.evaluate(()=>{
    const vis=x=>x.getClientRects().length&&getComputedStyle(x).visibility==='visible';
    const a=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(vis);
    if(a.length===1&&a[0].innerText.includes('AI 假图预警')){
      return !!a[0].querySelector('a[aria-label="关闭"]');
    }
    return false;
  });
  if(noticeClose){
    await m.click('loc=css:[role="alertdialog"].next-dialog-quick a[aria-label="关闭"]',{timeout:3000,label:'关闭素材中心提示'});
    await wait(250);
  }

  await m.click('loc=role:button[name="新建文件夹"]',{timeout:4500,label:'打开新建文件夹弹窗'});
  const nameInputSel='loc=css:[role="dialog"] input:not([aria-valuetext]):not([type="hidden"])';
  await m.waitForSelector(nameInputSel,{state:'visible',timeout:4500});
  await m.fill(nameInputSel,folder);
  await m.click('loc=css:[role="dialog"] button.next-btn-primary',{timeout:3500,label:'确认新建测试目录'});

  const treeSel=`loc=role:treeitem[name="${folder}"]`;
  await m.waitForSelector(treeSel,{state:'visible',timeout:7000});
  await m.click(treeSel,{timeout:3500,label:'进入新建测试目录'});
  await m.waitForFunction(()=>document.body.innerText.split(/\r?\n/u).some(l=>l.trim()==='暂无图片'),null,{timeout:6500});

  await m.click('loc=role:button[name="上传文件"]',{timeout:4000,label:'打开上传弹窗'});
  const uploadDialogSel='[role="dialog"]:has(input[type="file"][multiple])';
  await m.waitForSelector('loc=css:'+uploadDialogSel,{state:'visible',timeout:5000});
  const fileInputId=await m.evaluate(sel=>{
    const d=document.querySelector(sel);
    const inp=d?.querySelector('input[type="file"][multiple]');
    return inp?.id||null;
  },uploadDialogSel);
  if(!fileInputId)throw new Error('ENGINE_UPLOAD_INPUT_NOT_FOUND');

  await m.setInputFiles(`loc=css:${uploadDialogSel} input[type="file"][multiple][id=${JSON.stringify(fileInputId)}]`,assets.map(a=>a.uploadPath));

  const deadline=Date.now()+75000;
  let uploadedReady=false;
  while(Date.now()<deadline){
    await ctrl();
    uploadedReady=await m.evaluate(({sel,folder,total})=>{
      const d=document.querySelector(sel);
      if(!d)return false;
      const t=d.innerText||'';
      const okRe=new RegExp(`(?:^|\\D)${total}\\s*个文件上传成功`,'u');
      const busyRe=/(?:^|\D)[1-9]\d*\s*个文件(?:上传失败|等待上传|上传中)/u;
      return d.querySelector('input#dir')?.getAttribute('aria-valuetext')===folder&&okRe.test(t)&&!busyRe.test(t)&&
        [...d.querySelectorAll('[class*="UploadPanel_footerBtn"]')].some(x=>x.getClientRects().length);
    },{sel:uploadDialogSel,folder,total});
    if(uploadedReady)break;
    await wait(600);
  }
  if(!uploadedReady)throw new Error('ENGINE_UPLOAD_TIMEOUT');

  await m.click(`loc=css:${uploadDialogSel} [class*="UploadPanel_footerBtn"]`,{timeout:3500,label:'关闭上传结果框'});
  await m.waitForFunction(n=>[...document.querySelectorAll('div[class*="PicturesShow_main-document-show"][id]')].filter(x=>x.getClientRects().length).length===n,total,{timeout:10000});

  const cards=await m.evaluate(()=>{
    const vis=e=>e.getClientRects().length>0;
    const nodes=[...document.querySelectorAll('div[class*="PicturesShow_main-document-show"][id]')].filter(vis);
    return nodes.map(c=>{
      const im=c.querySelector('div[class*="PicturesShow_pic_imgBox"] img');
      return {id:c.id,name:c.querySelector('span[class*="PicturesShow_tooltipText"]')?.textContent.trim(),url:im?.currentSrc||im?.src};
    });
  });
  if(cards.length!==total)throw new Error(`ENGINE_UPLOAD_CARD_COUNT_MISMATCH:${cards.length}/${total}`);

  const mapped=assets.map(a=>{
    const card=cards.find(c=>c.name===a.uploadName);
    if(!card)throw new Error('ENGINE_UPLOAD_CARD_MISSING:'+a.uploadName);
    return {
      slot:a.slot,
      role:a.role,
      order:a.order,
      color:a.color,
      alias:a.uploadName,
      name:a.uploadName,
      width:a.width,
      height:a.height,
      hash:a.sha256,
      id:card.id,
      key:canonicalMediaUrl(card.url),
    };
  });

  const receipt={kind:'universal-upload-receipt-v1',folder,total,atMs:Date.now(),assets:mapped};
  fs.writeFileSync(uploadReceiptFile,JSON.stringify(receipt,null,2),'utf8');
  return receipt;
}

export async function resolveCategoryViaMyProducts(p,keyword){
  const kw=String(keyword||'').trim();
  if(!kw)return null;
  await p.goto('https://sell.publish.tmall.com/tmall/ai/category.htm',{waitUntil:'domcontentloaded',timeout:25000});
  await p.waitForFunction(()=>Boolean(document.body?.innerText?.trim()),null,{timeout:12000}).catch(()=>{});
  await wait(800);
  const hasStartBtn=await p.evaluate(()=>!![...document.querySelectorAll('button.model-button')].find(b=>b.getClientRects().length>0)).catch(()=>false);
  if(hasStartBtn){
    await p.click('loc=css:button.model-button >> nth=0',{timeout:2500,label:'开启搜索发品'}).catch(()=>{});
    await wait(600);
  }
  const searchSel='loc=css:input[placeholder*="类目"],input[placeholder*="商品名称"],input[placeholder*="关键词"],input[placeholder*="搜索"] >> nth=0';
  await p.fill(searchSel,kw).catch(()=>{});
  await p.press(searchSel,'Enter').catch(()=>{});
  await wait(1200);
  const switched=await p.evaluate(()=>{
    const vis=e=>!!e&&e.getClientRects().length>0;
    const tab=[...document.querySelectorAll('[role="tab"],.next-tabs-tab,.ant-tabs-tab,div,span,a')].filter(vis).find(e=>(e.innerText||'').trim()==='我的商品');
    if(tab){tab.click();return true;}
    return false;
  }).catch(()=>false);
  if(!switched)return null;
  await wait(1200);
  const cards=await p.evaluate(()=>{
    const vis=e=>!!e&&e.getClientRects().length>0;
    const btns=[...document.querySelectorAll('button,a')].filter(vis).filter(b=>(b.innerText||'').trim()==='发布');
    return btns.slice(0,8).map(b=>{
      let card=b.parentElement;
      for(let k=0;k<5&&card;k++){
        if((card.innerText||'').includes('¥')||(card.innerText||'').includes('参考价')||(card.innerText||'').length>30)break;
        card=card.parentElement;
      }
      const href=b.getAttribute('href')||null;
      const m=href?href.match(/catId=(\d+)/):null;
      return {
        catId:m?.[1]||null,
        matchedTitle:(card?.innerText||'').replace(/\s+/g,' ').trim().slice(0,140),
        href,
      };
    });
  }).catch(()=>[]);
  return cards.find(c=>c.catId)||null;
}

export async function enterBlankEditor({p,task,ctrl,meta}){
  let searchAttempts=0;
  let switchedWrongCategory=false;
  const leafSeg=Array.isArray(meta.categoryPath)&&meta.categoryPath.length
    ?meta.categoryPath[meta.categoryPath.length-1]
    :meta.categoryLabel;
  await waitUntilReady(p,async()=>{
    const s=await p.evaluate(({storeName,categoryLabel,categoryPath,leafSeg:targetLeaf})=>{
      const vis=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
      const txt=document.body?.innerText||'';
      const tabs=[...document.querySelectorAll('[role="tab"]')].filter(e=>vis(e)&&(e.innerText||'').trim()===categoryLabel);
      const selected=tabs.length===1&&(tabs[0].getAttribute('aria-selected')==='true'||txt.includes('>'+categoryLabel)||txt.includes('»'+categoryLabel));
      const pathSelected=Boolean(targetLeaf&&(
        txt.includes('>'+targetLeaf)||
        txt.includes('»'+targetLeaf)||
        txt.includes('>>'+targetLeaf)||
        ((txt.includes('已选类目')||txt.includes('当前类目'))&&txt.includes(targetLeaf))||
        [...document.querySelectorAll('.next-breadcrumb,.category-path,.selected-category,[class*="selected-cat"],[class*="category-text"]')].some(e=>vis(e)&&(e.innerText||'').includes(targetLeaf))
      ));
      const hasStyleInput=!!document.querySelector('input[name="p-13021751"]');
      const ready=location.origin==='https://sell.publish.tmall.com'&&
        location.pathname==='/tmall/ai/category.htm'&&
        txt.includes(storeName)&&(selected||pathSelected);
      const wrongPreselected=hasStyleInput&&!selected&&!pathSelected;
      const treeVisible=Array.isArray(categoryPath)&&categoryPath.length>0&&
        [...document.querySelectorAll('li,span,div,[role="treeitem"],[role="menuitem"],[role="option"]')].some(e=>vis(e)&&(e.innerText||'').trim()===categoryPath[0]);
      const hasAiStart=txt.includes('搜索发品')&&!![...document.querySelectorAll('button.model-button')].find(vis);
      const hasSearchInput=!![...document.querySelectorAll('input[placeholder*="类目"],input[placeholder*="商品名称"],input[placeholder*="关键词"],input[placeholder*="搜索"]')].find(vis);
      return {ready,wrongPreselected,hasTab:tabs.length===1,treeVisible,hasAiStart,hasSearchInput,hasStyleInput};
    },{storeName:meta.storeName,categoryLabel:meta.categoryLabel,categoryPath:meta.categoryPath||null,leafSeg});
    if(s.ready&&s.hasStyleInput)return {status:'ready',value:true};
    if(s.wrongPreselected&&!switchedWrongCategory&&!s.hasTab&&!s.treeVisible&&!s.hasSearchInput){
      switchedWrongCategory=true;
      await p.evaluate(()=>{
        const vis=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
        const btn=[...document.querySelectorAll('button,a,span')]
          .filter(vis)
          .find(e=>/^(切换类目|选择类目|修改类目|重新选择)$/u.test((e.innerText||'').trim()));
        if(btn)btn.click();
      }).catch(()=>{});
      await wait(350);
    }else if(s.hasAiStart&&!s.hasTab&&!s.treeVisible){
      await p.click('loc=css:button.model-button >> nth=0',{timeout:2500,label:'开启搜索发品'}).catch(()=>{});
      await wait(400);
    }else if(s.hasTab){
      await p.click(`loc=role:tab[name="${meta.categoryLabel}"]`,{timeout:2500,label:`选择${meta.categoryLabel}类目`}).catch(()=>{});
    }else if(Array.isArray(meta.categoryPath)&&meta.categoryPath.length&&s.treeVisible){
      for(const seg of meta.categoryPath){
        await p.evaluate(label=>{
          const vis=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
          const cand=[...document.querySelectorAll('li,span,div,a,button,[role="treeitem"],[role="menuitem"],[role="option"]')]
            .filter(e=>vis(e)&&(e.innerText||'').trim()===label&&!e.closest('.next-breadcrumb'));
          const target=cand.sort((a,b)=>a.querySelectorAll('*').length-b.querySelectorAll('*').length)[0];
          if(target)target.click();
        },seg).catch(()=>{});
        await wait(250);
      }
    }else if(searchAttempts<2&&s.hasSearchInput&&(meta.categorySearchKeyword||leafSeg||meta.categoryLabel)){
      searchAttempts+=1;
      const kw=meta.categorySearchKeyword||leafSeg||meta.categoryLabel;
      const searchSel='loc=css:input[placeholder*="类目"],input[placeholder*="商品名称"],input[placeholder*="关键词"],input[placeholder*="搜索"] >> nth=0';
      await p.fill(searchSel,kw).catch(()=>{});
      await p.press(searchSel,'Enter').catch(()=>{});
      await wait(600);
      await p.evaluate(({kw:searchKw,leaf})=>{
        const vis=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
        const items=[...document.querySelectorAll('li,div,span,a,button,[role="option"],[role="treeitem"]')]
          .filter(e=>vis(e)&&(e.innerText||'').length>0&&(e.innerText||'').length<100);
        const leafHit=leaf?items.find(e=>(e.innerText||'').trim()===leaf)||items.find(e=>(e.innerText||'').includes(leaf)):null;
        const kwHit=items.find(e=>(e.innerText||'').trim()===searchKw)||items.find(e=>(e.innerText||'').includes(searchKw));
        const chosen=leafHit||kwHit;
        if(chosen)chosen.click();
      },{kw,leaf:leafSeg}).catch(()=>{});
      await wait(350);
    }else if(Array.isArray(meta.categoryPath)&&meta.categoryPath.length&&!s.treeVisible){
      await p.click('loc=text="选择类目"',{timeout:2500,label:'打开类目选择'}).catch(()=>{});
      await wait(250);
    }
    return {status:'loading',detail:'waiting-category-portal'};
  },{guard:ctrl,stage:'category-portal',reason:'ENGINE_CATEGORY_NOT_READY',handOff:()=>task.handOff()});

  const brandSelected=await p.evaluate(b=>{
    const els=[...document.querySelectorAll('#struct-p-20000,.sell-o-select')];
    return els.some(box=>(box.innerText||'').includes(b)||[...box.querySelectorAll('input')].some(i=>(i.value||'').includes(b)));
  },meta.brand).catch(()=>false);
  if(!brandSelected){
    const brandInpSel=await p.evaluate(()=>{
      const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
      const groups=[
        '#struct-p-20000 input',
        'input[placeholder="请选择"]',
        '#struct-p-20000 .sell-o-select',
        '.sell-o-select input',
      ];
      for(const g of groups){
        const hit=[...document.querySelectorAll(g)].find(vis);
        if(hit){
          hit.setAttribute('data-qnv3-brand-inp','1');
          return '[data-qnv3-brand-inp="1"]';
        }
      }
      return null;
    }).catch(()=>null);
    if(brandInpSel){
      await p.click(`loc=css:${brandInpSel}`,{timeout:3000,label:'打开品牌下拉'}).catch(()=>{});
      const optReady=await p.waitForSelector('.sell-o-select-popup-overlay .options-item',{state:'visible',timeout:2500}).then(()=>true).catch(()=>false);
      if(!optReady){
        await p.fill(`loc=css:${brandInpSel}`,meta.brand).catch(()=>{});
        await p.waitForSelector('.sell-o-select-popup-overlay .options-item',{state:'visible',timeout:2500}).catch(()=>{});
      }
      const brandOpt=`loc=css:.sell-o-select-popup-overlay .options-item[title="${meta.brand}"] .info-content`;
      const hasExact=await p.waitForSelector(brandOpt,{state:'visible',timeout:2500}).then(()=>true).catch(()=>false);
      if(hasExact){
        await p.click(brandOpt,{timeout:3000,label:`选择品牌:${meta.brand}`});
      }else{
        const clicked=await p.evaluate(b=>{
          const vis=e=>!!e&&e.getClientRects().length>0;
          const opts=[...document.querySelectorAll('.sell-o-select-popup-overlay .options-item')].filter(vis);
          const hit=opts.find(o=>(o.getAttribute('title')||o.innerText||'').includes(b))||opts[0];
          if(hit){(hit.querySelector('.info-content')||hit).click();return true;}
          return false;
        },meta.brand).catch(()=>false);
        if(!clicked){
          // Some categories on portal don't expose brand dropdown or pre-bind it
          console.log('[v3] brand option popup not found, continuing to style input');
        }
      }
    }
  }

  const styleInput='loc=css:input[name="p-13021751"]';
  await p.fill(styleInput,meta.qianniuStyle);
  await p.press(styleInput,'Tab');
  await p.waitForFunction(()=>[...document.querySelectorAll('button')].filter(q=>q.getClientRects().length&&q.innerText.trim()==='确认，下一步'&&!q.disabled).length===1,null,{timeout:4000});

  await p.click('loc=role:button[name="确认，下一步"]',{timeout:4500,label:`进入${meta.qianniuStyle}空白发品表单`});
  await p.waitForFunction(({style,leafId})=>{
    const u=new URL(location.href);
    const kp=JSON.parse(u.searchParams.get('kp')||'{}');
    const catOk=leafId?u.searchParams.get('catId')===String(leafId):Boolean(u.searchParams.get('catId'));
    return u.origin==='https://sell.publish.tmall.com'&&
      u.pathname==='/tmall/publish.htm'&&
      catOk&&
      (kp['p-13021751']?.text??kp['p-13021751'])===style&&
      !!document.querySelector('#sell-field-title input:not([type])');
  },{style:meta.qianniuStyle,leafId:meta.leafId||null},{timeout:30000});

  const resolvedCatId=await p.evaluate(()=>new URL(location.href).searchParams.get('catId'));
  if(resolvedCatId&&!meta.leafId)meta.leafId=String(resolvedCatId);

  const pageCatText=await p.evaluate(()=>{
    const els=[...document.querySelectorAll('.category-path,.next-breadcrumb,[class*="category"]')];
    const line=els.map(e=>(e.innerText||'').trim()).find(t=>t.includes('>')||t.includes('»'));
    if(line)return line;
    return (document.body?.innerText||'').split('\n').find(l=>l.includes('>>')||l.includes('类目'))||'';
  }).catch(()=>'');
  if(leafSeg&&pageCatText&&!pageCatText.includes(leafSeg)){
    throw new Error(`ENGINE_CATEGORY_MISMATCH:${leafSeg}:${pageCatText.slice(0,80)}`);
  }

  await dismissRoutineOverlays(p,{includePreviewPanel:true,handOff:()=>task.handOff()});
  return {editorEpoch:await p.evaluate(()=>performance.timeOrigin),leafId:meta.leafId};
}

async function readAttributeDomValue(p,fieldSel,kind){
  return p.evaluate(({fSel,kind:k})=>{
    const e=document.querySelector(fSel);
    if(!e)return null;
    if(k==='material'){
      const pctInputs=[...e.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden])')].filter(inp=>!inp.readOnly&&!inp.closest('.next-select'));
      const rows=[];
      for(const inp of pctInputs){
        const row=inp.closest('.material-item')||inp.closest('[class*="material"] > div')||inp.parentElement?.parentElement;
        if(!row)continue;
        const selEl=row.querySelector('.next-select-values,.next-select-inner,.next-select,[role="combobox"]');
        const fiber=(selEl?.innerText||'').replace(/\s+/g,' ').trim();
        const pctStr=(inp.value||'').trim();
        const pct=Number(pctStr);
        if(fiber&&!/^(请选择|请输入)$/u.test(fiber)&&pctStr&&Number.isFinite(pct)){
          rows.push({fiber,pct});
        }
      }
      return rows.length?rows:null;
    }
    const tags=[...e.querySelectorAll('.next-tag-body')].map(x=>x.innerText.trim()).filter(Boolean);
    if(k==='multi')return tags;
    if(tags.length)return tags[0];
    const sel=e.querySelector('.next-select-values')?.innerText?.trim();
    if(sel&&!['请选择','请输入','请选择或输入'].includes(sel))return sel;
    const inp=e.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=hidden])')?.value?.trim();
    return inp||null;
  },{fSel:fieldSel,kind});
}

export async function probePublishPageLayout(p){
  return p.evaluate(()=>{
    const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
    const catEls=[...document.querySelectorAll('.category-path,.next-breadcrumb,[class*="category"]')];
    const categoryPathText=(catEls.map(e=>(e.innerText||'').trim()).find(t=>t.includes('>')||t.includes('»'))||
      (document.body?.innerText||'').split('\n').find(l=>l.includes('>>')||l.includes('类目'))||'').trim();
    const hasSaleProp=vis(document.querySelector('#sell-field-saleProp'));
    const hasSkuField=vis(document.querySelector('#sell-field-sku'));
    let skuMode='unknown';
    if(hasSaleProp){
      const hasLegacy=!!document.querySelector('#sell-field-saleProp input[placeholder="请选择尺码"],#sell-field-saleProp .size-option-add-btn');
      skuMode=hasLegacy?'saleProp-legacy':'saleProp-common';
    }else if(hasSkuField){
      const hasDrawerBtn=[...document.querySelectorAll('#sell-field-sku button')].some(b=>vis(b)&&b.innerText.includes('创建规格'));
      skuMode=hasDrawerBtn?'sku-drawer':'sku-inline';
    }
    const hasSizeMapping=vis(document.querySelector('#sell-field-sizeMapping'));
    const hasWhiteBg=vis(document.querySelector('#sell-field-yinHeWhiteBgImage'));
    const hasMain34=vis(document.querySelector('#sell-field-threeToFourImages'));
    const hasTransparent=vis(document.querySelector('#sell-field-guideImageGroup #struct-whiteBgImage'));
    const hasCertificate=vis(document.querySelector('#sell-field-diaopai'))||!![...document.querySelectorAll('[id^="sell-field-"]')]
      .find(el=>vis(el)&&/合格证|质检|资质|证书/u.test(el.innerText||''));
    return {
      categoryPathText,
      skuMode,
      hasSaleProp,
      hasSkuField,
      hasSizeMapping,
      hasWhiteBg,
      hasMain34,
      hasTransparent,
      hasCertificate,
    };
  });
}

export async function probeSizeChartAfterFillingSize(p,layout={}){
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  let testSizeFilled=false;
  let testSizeValue=null;
  let note=null;

  try{
    if(layout.skuMode==='saleProp-legacy'){
      const sizeInp='loc=css:#sell-field-saleProp input[placeholder="请选择尺码"] >> nth=0';
      const hasSizeInp=await p.evaluate(()=>!!document.querySelector('#sell-field-saleProp input[placeholder="请选择尺码"]'));
      if(hasSizeInp){
        await p.click(sizeInp,{timeout:3000,label:'打开尺码下拉'}).catch(()=>{});
        await wait(350);
        const picked=await p.evaluate(()=>{
          const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none';
          const opts=[...document.querySelectorAll('.sell-o-select-popup-overlay .options-item,.next-overlay-wrapper .next-menu-item')].filter(vis);
          const isSizeTxt=t=>/^(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|均码|1[5-8]\d|\d{2}[A-E])$/i.test(t)||/^(S|M|L|XL|均码)\b/i.test(t);
          const prefer=['M','均码','L','S','160/84A(M)','75B'];
          let chosen=null;
          for(const pv of prefer){
            chosen=opts.find(o=>((o.getAttribute('title')||o.innerText||'').trim()===pv))||
                   opts.find(o=>((o.getAttribute('title')||o.innerText||'').includes(pv))&&isSizeTxt((o.getAttribute('title')||o.innerText||'').trim()));
            if(chosen)break;
          }
          if(!chosen)chosen=opts.find(o=>isSizeTxt((o.getAttribute('title')||o.innerText||'').trim()))||null;
          if(chosen){
            const txt=(chosen.getAttribute('title')||chosen.innerText||'').trim();
            (chosen.querySelector('.info-content')||chosen).click();
            return txt||'selected';
          }
          return null;
        }).catch(()=>null);
        const afterVal=await p.evaluate(()=>document.querySelector('#sell-field-saleProp input[placeholder="请选择尺码"]')?.value||'').catch(()=>'');
        if(picked&&afterVal){
          testSizeFilled=true;
          testSizeValue=afterVal||picked;
        }else{
          await p.press('loc=css:body','Escape').catch(()=>{});
          await p.fill(sizeInp,'M').catch(()=>{});
          await p.press(sizeInp,'Enter').catch(()=>{});
          await p.press(sizeInp,'Tab').catch(()=>{});
          await wait(350);
          const v2=await p.evaluate(()=>document.querySelector('#sell-field-saleProp input[placeholder="请选择尺码"]')?.value||'').catch(()=>'');
          if(!v2){
            // Try clicking first popup item after typing M
            const p2=await p.evaluate(()=>{
              const vis=e=>!!e&&e.getClientRects().length>0;
              const opt=[...document.querySelectorAll('.sell-o-select-popup-overlay .options-item,.next-overlay-wrapper .next-menu-item')].filter(vis)[0];
              if(opt){(opt.querySelector('.info-content')||opt).click();return (opt.getAttribute('title')||opt.innerText||'').trim();}
              return null;
            }).catch(()=>null);
            testSizeFilled=Boolean(p2);
            testSizeValue=p2||'M';
          }else{
            testSizeFilled=true;
            testSizeValue=v2;
          }
        }
      }
    }else if(layout.skuMode==='saleProp-common'){
      const sizeSel='#sell-field-saleProp .common-wrap:not(#struct-p-1627207) input[placeholder="请输入"]';
      const hasInp=await p.evaluate(q=>!!document.querySelector(q),sizeSel).catch(()=>false);
      if(hasInp){
        await p.click(`loc=css:${sizeSel} >> nth=0`,{timeout:2500,label:'聚焦通用尺码框'}).catch(()=>{});
        await p.fill(`loc=css:${sizeSel} >> nth=0`,'M').catch(()=>{});
        await p.press(`loc=css:${sizeSel} >> nth=0`,'Enter').catch(()=>{});
        await p.press(`loc=css:${sizeSel} >> nth=0`,'Tab').catch(()=>{});
        testSizeFilled=true;
        testSizeValue='M';
      }else{
        const siblingPicked=await p.evaluate(()=>{
          const vis=e=>!!e&&e.getClientRects().length>0;
          for(const id of ['sell-field-p-20509','sell-field-p-122508275']){
            const el=document.querySelector('#'+id);
            if(!el||!vis(el))continue;
            el.scrollIntoView({block:'center',behavior:'instant'});
            const chip=[...el.querySelectorAll('label,span,li,div')].filter(vis).find(e=>/^(M|均码|75B)$/u.test((e.innerText||'').trim()));
            if(chip){chip.click();return (chip.innerText||'').trim();}
          }
          return null;
        }).catch(()=>null);
        if(siblingPicked){
          testSizeFilled=true;
          testSizeValue=siblingPicked;
        }
      }
    }else if(layout.skuMode==='sku-drawer'){
      const openedDrawer=await p.evaluate(()=>{
        const btn=[...document.querySelectorAll('#sell-field-sku button')].find(b=>b.innerText.includes('创建规格'));
        if(!btn)return false;
        btn.scrollIntoView({block:'center',behavior:'instant'});
        btn.click();
        return true;
      }).catch(()=>false);
      if(openedDrawer){
        const dVisible=await p.waitForSelector('loc=css:.sku-decouple-drawer',{state:'visible',timeout:3500}).then(()=>true).catch(()=>false);
        if(dVisible){
          const dColorSel='.sku-decouple-drawer #struct-p-1627207 input[placeholder="主色(必选)"]';
          const dSizeSel='.sku-decouple-drawer .common-wrap:not(#struct-p-1627207) input[placeholder="请输入"], .sku-decouple-drawer #struct-p-20509 input[placeholder="请输入"]';
          const hasColorAndSize=await p.evaluate(({c,s})=>!!document.querySelector(c)&&!!document.querySelector(s),{c:dColorSel,s:dSizeSel}).catch(()=>false);
          if(!hasColorAndSize){
            await p.evaluate(()=>{
              const d=document.querySelector('.sku-decouple-drawer');
              if(!d)return;
              const vis=e=>!!e&&e.getClientRects().length>0;
              const chips=[...d.querySelectorAll('span,div,button,li')].filter(vis).filter(e=>/^(弹力|数量|颜色|尺码)$/u.test((e.innerText||'').trim())&&e.children.length<=2);
              for(const name of ['弹力','数量','颜色','尺码']){
                const c=chips.find(e=>(e.innerText||'').trim()===name);
                if(c)c.click();
              }
            }).catch(()=>{});
            await wait(450);
          }
          if(await p.evaluate(q=>!!document.querySelector(q),dColorSel).catch(()=>false)){
            await p.fill(`loc=css:${dColorSel} >> nth=0`,'白色').catch(()=>{});
            await p.press(`loc=css:${dColorSel} >> nth=0`,'Tab').catch(()=>{});
          }
          if(await p.evaluate(q=>!!document.querySelector(q),dSizeSel).catch(()=>false)){
            await p.fill(`loc=css:${dSizeSel} >> nth=0`,'M').catch(()=>{});
            await p.press(`loc=css:${dSizeSel} >> nth=0`,'Tab').catch(()=>{});
            testSizeFilled=true;
            testSizeValue='M';
          }
          await p.evaluate(()=>{
            const d=document.querySelector('.sku-decouple-drawer');
            const confirm=[...(d?.querySelectorAll('button')||[])].find(b=>b.innerText.trim()==='确认创建');
            confirm?.setAttribute('data-qnv3-probe-confirm','1');
          }).catch(()=>{});
          await p.click('loc=css:[data-qnv3-probe-confirm="1"]',{timeout:3500,label:'探测确认创建SKU'}).catch(()=>{});
          await wait(600);
        }
      }
    }
  }catch(e){
    note=`sizeFillError:${String(e?.message||e)}`;
  }

  await wait(1200);
  await p.evaluate(()=>{
    const sm=document.querySelector('#sell-field-sizeMapping')||
      [...document.querySelectorAll('[id^="sell-field-"],section,div')].find(el=>/设置尺码表|填写尺码表/u.test(el.innerText||'')&&el.getClientRects().length>0);
    sm?.scrollIntoView({block:'center',behavior:'instant'});
  }).catch(()=>{});
  await wait(400);

  const summary=await p.evaluate(()=>{
    const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
    const sizeField=document.querySelector('#sell-field-sizeMapping')||
      [...document.querySelectorAll('[id^="sell-field-"]')].find(el=>vis(el)&&/尺码信息|设置尺码表|填写尺码表/u.test(el.innerText||''));
    const fillBtn=[...document.querySelectorAll('button,a')].find(b=>vis(b)&&/填写尺码表/u.test((b.innerText||'').trim()));
    if(fillBtn)fillBtn.setAttribute('data-qnv3-fill-sizechart','1');
    const secText=sizeField?(sizeField.innerText||''):'';
    const bodyText=document.body?.innerText||'';
    const hasSizeChart=Boolean((sizeField&&vis(sizeField))||fillBtn||/设置尺码表/u.test(bodyText));
    const required=Boolean(
      (sizeField&&(/设置尺码表\s*\*|必填项不能为空/u.test(secText)||!!sizeField.querySelector('.sell-component-info-wrapper-required,[class*="required"]')))||
      /尺码信息[\s\S]{0,60}设置尺码表[\s\S]{0,40}必填项未填/u.test(bodyText)
    );
    const hasModelTryOn=/模特试穿信息/u.test(bodyText);
    const hasRecommendSize=/推荐尺码设置|尺码推荐表/u.test(secText);
    return {hasSizeChart,required,hasFillButton:!!fillBtn,hasModelTryOn,hasRecommendSize};
  }).catch(()=>({hasSizeChart:false,required:false,hasFillButton:false,hasModelTryOn:false,hasRecommendSize:false}));

  let modal=null;
  if(summary.hasFillButton){
    try{
      await p.click('loc=css:[data-qnv3-fill-sizechart="1"]',{timeout:3500,label:'打开填写尺码表弹窗'});
      await p.waitForFunction(()=>[...document.querySelectorAll('[role="dialog"],.next-dialog,.ant-modal')].some(d=>d.getClientRects().length>0&&/商品尺寸信息|尺码尺寸表|尺码推荐表/u.test(d.innerText||'')),null,{timeout:4500});
      await wait(400);
      modal=await p.evaluate(()=>{
        const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none';
        const dlg=[...document.querySelectorAll('[role="dialog"],.next-dialog,.ant-modal')].filter(vis)
          .find(d=>/商品尺寸信息|尺码尺寸表|尺码推荐表/u.test(d.innerText||''));
        if(!dlg)return null;
        const tabs=[...dlg.querySelectorAll('.next-tabs-tab,.ant-tabs-tab,[role="tab"]')]
          .filter(vis)
          .map(t=>(t.innerText||'').replace(/\s+/g,' ').trim())
          .filter(Boolean);
        const ths=[...dlg.querySelectorAll('table thead th, .next-table-header th, [role="columnheader"]')]
          .filter(vis)
          .map(th=>{
            const raw=(th.innerText||'').replace(/\s+/g,' ').trim();
            const clean=raw.replace(/\*/g,'').replace(/区间值/g,'').trim();
            return {name:clean,raw,required:raw.includes('*')||!!th.querySelector('[class*="required"]')};
          })
          .filter(c=>c.name&&c.name!=='尺寸'&&c.name!=='操作');
        const txt=dlg.innerText||'';
        const hasParseImage=/解析图片/u.test(txt);
        const hasUploadExcel=/上传表格/u.test(txt);
        const tplTrigger=[...dlg.querySelectorAll('.next-select,.ant-select,input[placeholder*="选择"]')].find(vis);
        if(tplTrigger)tplTrigger.setAttribute('data-qnv3-sizechart-tpl','1');
        return {tabs,columns:ths,hasParseImage,hasUploadExcel,hasTplTrigger:!!tplTrigger,templates:[]};
      });
      if(modal?.hasTplTrigger){
        await p.click('loc=css:[data-qnv3-sizechart-tpl="1"]',{timeout:2500,label:'打开尺码表模板下拉'}).catch(()=>{});
        await wait(350);
        const tpls=await p.evaluate(()=>{
          const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none';
          return [...document.querySelectorAll('.next-overlay-wrapper .next-menu-item,.sell-o-select-popup-overlay .options-item,.ant-select-item-option')]
            .filter(vis)
            .map(el=>(el.getAttribute('title')||el.innerText||'').replace(/\s+/g,' ').trim())
            .filter(t=>t&&t!=='请选择');
        }).catch(()=>[]);
        modal.templates=[...new Set(tpls)];
        await p.press('loc=css:body','Escape').catch(()=>{});
        await wait(150);
      }
      if(modal)delete modal.hasTplTrigger;
      // Close size chart modal safely
      await p.evaluate(()=>{
        const vis=e=>!!e&&e.getClientRects().length>0;
        const dlg=[...document.querySelectorAll('[role="dialog"],.next-dialog,.ant-modal')].filter(vis)
          .find(d=>/商品尺寸信息|尺码尺寸表|尺码推荐表/u.test(d.innerText||''));
        const closeBtn=dlg?.querySelector('.next-dialog-close,.ant-modal-close,[aria-label="Close"],button[aria-label*="关闭"]');
        if(closeBtn)closeBtn.click();
      }).catch(()=>{});
      await p.press('loc=css:body','Escape').catch(()=>{});
      await wait(200);
    }catch(e){
      note=(note?note+'; ':'')+`modalError:${String(e?.message||e)}`;
    }
  }

  return {
    testSizeFilled,
    testSizeValue,
    hasSizeChart:summary.hasSizeChart,
    required:summary.required,
    hasFillButton:summary.hasFillButton,
    hasModelTryOn:summary.hasModelTryOn,
    hasRecommendSize:summary.hasRecommendSize,
    modal,
    note,
  };
}

export async function scanCategoryAttributesOnPage(p,{leafId,categoryLabel=null,categorySchemaDir=null,includeOptional=true,fullScroll=true}={}){
  const layout=await probePublishPageLayout(p).catch(()=>null);
  const rawFields=await p.evaluate(()=>{
    const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
    const out=[];
    for(const root of document.querySelectorAll('[id^="sell-field-p-"]')){
      if(!vis(root))continue;
      const fieldId=root.id.replace(/^sell-field-/,'');
      if(fieldId==='p-13021751'||fieldId==='p-20000')continue;
      const labelEl=root.querySelector('.sell-component-info-wrapper-label')||root.querySelector('label');
      const rawLabel=(labelEl?.innerText||root.innerText||'').split('\n')[0].trim();
      const required=rawLabel.includes('*')||!!root.querySelector('.sell-component-info-wrapper-required,[class*="required"]');
      const label=rawLabel.replace(/\s*\*\s*$/,'').replace(/\s*重要\s*$/,'').trim()||fieldId;
      const cl=root.classList;
      let kind='input';
      if(cl.contains('material'))kind='material';
      else if(cl.contains('checkbox')||!!root.querySelector('.next-select-multiple,[aria-multiselectable="true"]'))kind='multi';
      else if(cl.contains('select')||cl.contains('combobox')||!!root.querySelector('.next-select,.sell-o-select,input[placeholder*="选择"]'))kind='select';
      out.push({key:fieldId,fieldId,label,required,kind,options:[]});
    }
    return out;
  });

  const popupSelector='.sell-o-select-popup-overlay';
  const ensurePopupsClosed=async()=>{
    await p.press('loc=css:body','Escape').catch(()=>{});
    await p.waitForFunction(sel=>{
      const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
      return [...document.querySelectorAll(sel)].filter(e=>vis(e)&&e.getAttribute?.('aria-hidden')!=='true').length===0;
    },popupSelector,{timeout:900}).catch(()=>{});
  };

  for(const f of rawFields){
    if(f.kind==='input'||(!f.required&&!includeOptional))continue;
    await ensurePopupsClosed();
    const fieldSel=`#sell-field-${f.fieldId}`;
    const inpSel=f.kind==='material'
      ?`${fieldSel} .material-item .next-select, ${fieldSel} input:not([type=checkbox]):not([type=radio]):not([type=hidden])`
      :`${fieldSel} input:not([type=checkbox]):not([type=radio]):not([type=hidden])`;
    const hasInp=await p.evaluate(s=>!!document.querySelector(s),inpSel);
    if(!hasInp)continue;
    await p.evaluate(s=>{document.querySelector(s)?.scrollIntoView({block:'center',behavior:'instant'});},fieldSel);
    await wait(80);
    try{
      await p.click(`loc=css:${inpSel} >> nth=0`,{timeout:1800,label:`扫描属性选项:${f.label}`});
      await p.waitForFunction(sel=>{
        const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
        return [...document.querySelectorAll(sel+',.next-overlay-wrapper .next-menu')].filter(e=>vis(e)&&e.getAttribute?.('aria-hidden')!=='true').length>=1;
      },popupSelector,{timeout:1800});
      if(!fullScroll){
        f.options=await p.evaluate(sel=>{
          const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
          const panels=[...document.querySelectorAll(sel+',.next-overlay-wrapper .next-menu')].filter(e=>vis(e)&&e.getAttribute?.('aria-hidden')!=='true');
          if(!panels.length)return [];
          const panel=panels[panels.length-1];
          const items=[...panel.querySelectorAll('.options-item,.next-menu-item,[role="option"]')];
          const vals=items.map(o=>o.getAttribute('title')||o.innerText.trim()).filter(Boolean);
          return [...new Set(vals)];
        },popupSelector);
      }else{
        const collected=[];
        const seen=new Set();
        let noNewCount=0;
        let lastTop=-1;
        for(let step=0;step<260;step++){
          const stepRes=await p.evaluate(({sel,isFirst})=>{
            const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
            const panels=[...document.querySelectorAll(sel+',.next-overlay-wrapper .next-menu')].filter(e=>vis(e)&&e.getAttribute?.('aria-hidden')!=='true');
            if(!panels.length)return {vals:[],canScroll:false,top:0,atEnd:true};
            const panel=panels[panels.length-1];
            const scroller=[panel,...panel.querySelectorAll('*')].find(el=>
              el.scrollHeight>el.clientHeight+4&&/(auto|scroll|overlay)/i.test(getComputedStyle(el).overflowY)
            )||panel.querySelector('.options-content,.next-menu')||panel;
            if(isFirst&&scroller.scrollTop>0){
              scroller.scrollTop=0;
              scroller.dispatchEvent(new Event('scroll',{bubbles:true}));
            }
            const items=[...panel.querySelectorAll('.options-item,.next-menu-item,[role="option"]')];
            const vals=items.map(o=>(o.getAttribute('title')||o.innerText||'').trim()).filter(Boolean);
            const prevTop=scroller.scrollTop||0;
            const delta=Math.max(Math.floor((scroller.clientHeight||220)*0.7),120);
            const maxTop=Math.max(0,(scroller.scrollHeight||0)-(scroller.clientHeight||0));
            if(maxTop<=0){
              return {vals,canScroll:false,top:prevTop,atEnd:true};
            }
            const nextTop=Math.min(maxTop,prevTop+delta);
            scroller.scrollTop=nextTop;
            scroller.dispatchEvent(new Event('scroll',{bubbles:true}));
            return {vals,canScroll:nextTop>prevTop,top:scroller.scrollTop,atEnd:nextTop>=maxTop};
          },{sel:popupSelector,isFirst:step===0});
          let added=0;
          for(const v of stepRes.vals){
            if(!seen.has(v)){seen.add(v);collected.push(v);added++;}
          }
          if(collected.length>=2500)break;
          if(added===0&&stepRes.top===lastTop&&stepRes.atEnd){
            noNewCount++;
            if(noNewCount>=2)break;
          }else{
            noNewCount=0;
          }
          if(!stepRes.canScroll&&stepRes.atEnd&&added===0&&step>0)break;
          lastTop=stepRes.top;
          await wait(60);
        }
        f.options=collected;
      }
    }catch{}
    await cleanupKnownPopup(p,{popupSelector,targetSelector:inpSel,allowNeutral:true,key:f.fieldId}).catch(()=>{});
    await ensurePopupsClosed();
    await wait(60);
  }

  const schema={
    schemaVersion:2,
    leafId:String(leafId||'').trim()||null,
    categoryLabel:categoryLabel||null,
    categoryPathText:layout?.categoryPathText||null,
    layout:layout||null,
    capturedAt:new Date().toISOString(),
    fields:rawFields,
  };
  let schemaPath=null;
  if(categorySchemaDir&&schema.leafId){
    schemaPath=saveCategorySchema(categorySchemaDir,schema.leafId,schema);
  }
  return {schema,schemaPath};
}

export async function fillBraAttributesResilient({p,attributes,previouslySkipped=[],requiredFallbacks={},leafId='50008881',categorySchema=null}){
  const FIELD_MAP=fieldMapForCategory(leafId,categorySchema);
  const applied={};
  const skipped=[];
  const fallbacksApplied=[];
  const knownMissing=new Set(
    (previouslySkipped||[])
      .filter(x=>x&&x.reason==='option-not-found')
      .map(x=>`${x.key}::${String(x.value)}`)
  );
  const popupSelector='.sell-o-select-popup-overlay';
  const option='.options-item';

  const selectFromPopup=async({key,fieldSel,inpSel,meta,existingVal,targetValues,allExpected})=>{
    await p.evaluate(s=>{document.querySelector(s)?.scrollIntoView({block:'center',behavior:'instant'});},fieldSel);
    await wait(100);
    let opened=false;
    for(let openTry=0;openTry<2;openTry++){
      try{
        if(p.press)await p.press('loc=css:body','Escape').catch(()=>{});
        await p.click(`loc=css:${inpSel} >> nth=0`,{timeout:2500,label:`打开属性:${key}`});
        await p.waitForFunction(visibleAttributePopupReady,popupSelector,{timeout:2500});
        opened=true;
        break;
      }catch{
        if(openTry===0)await dismissRoutineOverlays(p,{includePreviewPanel:false}).catch(()=>{});
      }
    }
    if(!opened){
      skipped.push({key,value:targetValues,reason:'popup-not-opened'});
      await cleanupKnownPopup(p,{popupSelector,targetSelector:inpSel,allowNeutral:true,key}).catch(()=>{});
      return false;
    }
    for(const valStr of targetValues){
      let found=await p.evaluate(markVisibleAttributePopup,{popupSelector,option,value:valStr});
      if(found.panels!==1){
        skipped.push({key,value:valStr,reason:'popup-ambiguous'});
        continue;
      }
      if(found.found!==1&&found.search){
        await p.fill('loc=css:[data-qnv3-active-popup="1"] .options-search input',valStr).catch(()=>{});
        try{
          await p.waitForFunction(({popup,option:opt,value})=>
            [...document.querySelectorAll(`${popup} ${opt}`)].some(e=>e.getAttribute('title')===value&&e.getClientRects().length),
            {popup:'[data-qnv3-active-popup="1"]',option,value:valStr},{timeout:1000}
          );
        }catch{}
        found=await p.evaluate(markVisibleAttributePopup,{popupSelector,option,value:valStr});
      }
      if(found.found>=1){
        const chosen=`[data-qnv3-active-popup="1"] ${option}[title=${JSON.stringify(valStr)}]`;
        const optState=await p.evaluate(exactAttributeOptionState,{
          selector:chosen,target:inpSel,field:fieldSel,popupSelector,option,value:valStr,baseline:Array.isArray(existingVal)?existingVal:(existingVal?[existingVal]:[]),
        }).catch(()=>null);
        if(optState&&optState.selected){continue;}
        if(optState&&optState.disabled){skipped.push({key,value:valStr,reason:'option-disabled'});continue;}
        try{
          await p.click(`loc=css:${chosen} >> nth=0`,{timeout:2500,label:`选择属性:${key}=${valStr}`});
          await p.waitForFunction(attributeValueSelected,{selector:fieldSel,value:valStr,kind:meta.kind,expected:allExpected},{timeout:1200}).catch(()=>{});
        }catch{
          skipped.push({key,value:valStr,reason:'option-click-failed'});
        }
        await wait(100);
      }else{
        skipped.push({key,value:valStr,reason:'option-not-found'});
      }
    }
    await cleanupKnownPopup(p,{popupSelector,targetSelector:inpSel,allowNeutral:true,key}).catch(()=>{});
    await wait(120);
    return true;
  };

  for(const [key,rawVal] of Object.entries(attributes||{})){
    const meta=FIELD_MAP[key];
    if(!meta||rawVal===undefined||rawVal===null)continue;
    const fieldSel=`#sell-field-${meta.fieldId}`;
    const exists=await p.evaluate(s=>!!document.querySelector(s),fieldSel);
    if(!exists){skipped.push({key,value:rawVal,reason:'field-not-in-dom'});continue;}

    // Idempotent check: skip if already filled with target value(s)
    const existingVal=await readAttributeDomValue(p,fieldSel,meta.kind);
    if(meta.kind==='material'&&Array.isArray(rawVal)){
      if(Array.isArray(existingVal)&&existingVal.length===rawVal.length&&rawVal.every((v,idx)=>
        existingVal[idx]&&existingVal[idx].fiber.includes(v.fiber)&&Math.abs(existingVal[idx].pct-Number(v.pct))<0.05
      )){
        applied[key]=existingVal;
        continue;
      }
    }else if(meta.kind==='multi'&&Array.isArray(rawVal)){
      if(Array.isArray(existingVal)&&rawVal.every(v=>existingVal.includes(String(v)))){
        applied[key]=existingVal;
        continue;
      }
    }else if(existingVal&&String(existingVal)===String(rawVal)){
      applied[key]=existingVal;
      continue;
    }

    const inpSel=`${fieldSel} ${meta.inputSelector||'input:not([type=checkbox]):not([type=radio]):not([type=hidden])'}`;
    if(meta.kind==='material'&&Array.isArray(rawVal)){
      await p.evaluate(s=>{document.querySelector(s)?.scrollIntoView({block:'center',behavior:'instant'});},fieldSel);
      await wait(120);
      let matFailed=false;
      const tagMaterialRows=async idx=>p.evaluate(({fSel,idx:rowIdx})=>{
        const root=document.querySelector(fSel);
        if(!root)return {count:0,fiber:'',pct:''};
        root.querySelectorAll('[data-qnv3-mat-row],[data-qnv3-mat-sel],[data-qnv3-mat-pct]').forEach(el=>{
          el.removeAttribute('data-qnv3-mat-row');
          el.removeAttribute('data-qnv3-mat-sel');
          el.removeAttribute('data-qnv3-mat-pct');
        });
        let rows=[...root.querySelectorAll('.material-item')];
        if(!rows.length){
          rows=[...root.querySelectorAll('.next-select,[role="combobox"]')].map(sel=>sel.closest('div')).filter(Boolean);
        }
        const row=rows[rowIdx];
        if(row){
          row.setAttribute('data-qnv3-mat-row',String(rowIdx));
          const sel=row.querySelector('.next-select,[role="combobox"],.next-select-inner');
          if(sel)sel.setAttribute('data-qnv3-mat-sel',String(rowIdx));
          const pctInp=[...row.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden])')]
            .find(inp=>!inp.readOnly&&!inp.closest('.next-select'));
          if(pctInp)pctInp.setAttribute('data-qnv3-mat-pct',String(rowIdx));
          const curFiber=(row.querySelector('.next-select-values,.next-select-inner')?.innerText||'').replace(/\s+/g,' ').trim();
          const curPct=(pctInp?.value||'').trim();
          return {count:rows.length,fiber:curFiber,pct:curPct};
        }
        return {count:rows.length,fiber:'',pct:''};
      },{fSel:fieldSel,idx});

      for(let i=0;i<rawVal.length;i++){
        const item=rawVal[i];
        const fiber=String(item.fiber||'').trim();
        const pct=String(item.pct??'').trim();
        if(!fiber||!pct)continue;
        let rowState=await tagMaterialRows(i);
        if(rowState.count<=i){
          await p.evaluate(fSel=>{
            const root=document.querySelector(fSel);
            const btn=root?.querySelector('button.add-new')||[...(root?.querySelectorAll('button,a,span')||[])].find(el=>/添加|新增|\+/u.test((el.innerText||'').trim()));
            if(btn)btn.click();
          },fieldSel);
          await wait(250);
          rowState=await tagMaterialRows(i);
        }
        if(rowState.count<=i){
          skipped.push({key,value:item,reason:'material-row-missing'});
          matFailed=true;
          break;
        }
        if(rowState.fiber&&rowState.fiber.includes(fiber)&&Math.abs(Number(rowState.pct)-Number(pct))<0.05){
          continue;
        }
        if(!rowState.fiber||!rowState.fiber.includes(fiber)){
          await p.press('loc=css:body','Escape').catch(()=>{});
          await p.click(`loc=css:${fieldSel} [data-qnv3-mat-sel="${i}"]`,{timeout:2500,label:`打开材质:${fiber}`});
          const popupFound=await p.waitForFunction(()=>{
            const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
            return [...document.querySelectorAll('.sell-o-select-popup-overlay,.next-overlay-wrapper,[role="listbox"],.next-menu')].some(vis);
          },null,{timeout:2500}).then(()=>true).catch(()=>false);
          if(!popupFound){
            skipped.push({key,value:item,reason:'material-popup-not-opened'});
            matFailed=true;
            break;
          }
          const searchReady=await p.evaluate(()=>{
            const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
            document.querySelectorAll('[data-qnv3-mat-search]').forEach(el=>el.removeAttribute('data-qnv3-mat-search'));
            const overlays=[...document.querySelectorAll('.sell-o-select-popup-overlay,.next-overlay-wrapper')].filter(vis);
            for(const ov of overlays){
              const inp=ov.querySelector('input:not([type=hidden])');
              if(inp&&vis(inp)){
                inp.setAttribute('data-qnv3-mat-search','1');
                return true;
              }
            }
            return false;
          });
          if(searchReady){
            await p.fill('loc=css:[data-qnv3-mat-search="1"]',fiber).catch(()=>{});
            await wait(350);
          }
          const optMatched=await p.evaluate(targetFiber=>{
            const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
            document.querySelectorAll('[data-qnv3-mat-opt]').forEach(el=>el.removeAttribute('data-qnv3-mat-opt'));
            const overlays=[...document.querySelectorAll('.sell-o-select-popup-overlay,.next-overlay-wrapper,[role="listbox"],.next-menu')].filter(vis);
            const cands=[];
            for(const ov of overlays){
              for(const el of ov.querySelectorAll('.options-item,[role="option"],li.next-menu-item')){
                if(!vis(el))continue;
                const t=(el.getAttribute('title')||el.innerText||'').trim();
                if(t)cands.push({el,t});
              }
            }
            const exactParen=cands.find(c=>c.t.endsWith(`(${targetFiber})`)||c.t.endsWith(`（${targetFiber}）`));
            const exact=cands.find(c=>c.t===targetFiber);
            const inc=cands.filter(c=>c.t.includes(targetFiber)).sort((a,b)=>a.t.length-b.t.length)[0];
            const win=exactParen||exact||inc;
            if(!win)return null;
            win.el.setAttribute('data-qnv3-mat-opt','1');
            return win.t;
          },fiber);
          if(!optMatched){
            await p.press('loc=css:body','Escape').catch(()=>{});
            skipped.push({key,value:item,reason:'material-option-not-found'});
            matFailed=true;
            break;
          }
          await p.click('loc=css:[data-qnv3-mat-opt="1"]',{timeout:2500,label:`选择材质:${optMatched}`});
          await wait(220);
        }
        const pctReady=await p.waitForFunction(({fSel,idx})=>{
          const row=document.querySelector(`${fSel} [data-qnv3-mat-row="${idx}"]`);
          if(!row)return false;
          const pctInp=[...row.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden])')]
            .find(inp=>!inp.readOnly&&!inp.closest('.next-select'));
          if(!pctInp)return false;
          pctInp.setAttribute('data-qnv3-mat-pct',String(idx));
          return true;
        },{fSel:fieldSel,idx:i},{timeout:1500}).then(()=>true).catch(()=>false);
        if(!pctReady){
          skipped.push({key,value:item,reason:'material-pct-input-missing'});
          matFailed=true;
          break;
        }
        await safeFill(p,`loc=css:${fieldSel} [data-qnv3-mat-pct="${i}"]`,pct,{stage:`attr-${key}-pct-${i}`,label:`填写成分比例:${fiber}=${pct}%`,readBack:async()=>{
          const ok=await p.evaluate(({fSel,idx,v})=>document.querySelector(`${fSel} [data-qnv3-mat-pct="${idx}"]`)?.value===v,{fSel:fieldSel,idx:i,v:pct});
          return ok?{status:'ready',value:pct}:{status:'absent'};
        }});
        await p.press(`loc=css:${fieldSel} [data-qnv3-mat-pct="${i}"]`,'Tab').catch(()=>{});
        await wait(180);
      }
      if(!matFailed){
        const readMat=await readAttributeDomValue(p,fieldSel,'material');
        if(Array.isArray(readMat)&&readMat.length===rawVal.length){
          applied[key]=readMat;
        }else if(!skipped.some(x=>x.key===key)){
          skipped.push({key,value:rawVal,reason:'material-readback-mismatch'});
        }
      }
      continue;
    }

    if(meta.kind==='input'){
      await p.evaluate(s=>{document.querySelector(s)?.scrollIntoView({block:'center',behavior:'instant'});},fieldSel);
      await safeFill(p,'loc=css:'+inpSel,String(rawVal),{stage:`attr-${key}`,label:`填写属性:${key}`});
      await p.press('loc=css:'+inpSel,'Tab');
      const rb=await p.evaluate(s=>document.querySelector(s)?.value??'',inpSel);
      applied[key]=rb;
      continue;
    }

    const values=(Array.isArray(rawVal)?rawVal:[rawVal]).map(String);
    const existingArr=Array.isArray(existingVal)?existingVal.map(String):(existingVal?[String(existingVal)]:[]);
    const pendingValues=[];
    for(const valStr of values){
      if(meta.kind==='multi'&&existingArr.includes(valStr))continue;
      if(knownMissing.has(`${key}::${valStr}`)){
        skipped.push({key,value:valStr,reason:'option-not-found'});
        continue;
      }
      pendingValues.push(valStr);
    }
    if(pendingValues.length>0){
      await selectFromPopup({key,fieldSel,inpSel,meta,existingVal,targetValues:pendingValues,allExpected:values});
    }

    let readVal=await readAttributeDomValue(p,fieldSel,meta.kind);
    const hasReadVal=Boolean(readVal&&(Array.isArray(readVal)?readVal.length:true));
    if(!hasReadVal&&requiredFallbacks&&requiredFallbacks[key]!==undefined&&requiredFallbacks[key]!==null){
      const fbValues=(Array.isArray(requiredFallbacks[key])?requiredFallbacks[key]:[requiredFallbacks[key]])
        .map(String)
        .filter(v=>!values.includes(v)&&!knownMissing.has(`${key}::${v}`));
      if(fbValues.length>0){
        await selectFromPopup({key,fieldSel,inpSel,meta,existingVal,targetValues:fbValues,allExpected:fbValues});
        readVal=await readAttributeDomValue(p,fieldSel,meta.kind);
        if(readVal&&(Array.isArray(readVal)?readVal.length:true)){
          applied[key]=readVal;
          fallbacksApplied.push({key,value:readVal,reason:'required-fallback-applied'});
          continue;
        }
      }
    }

    if(readVal&&(Array.isArray(readVal)?readVal.length:true)){
      applied[key]=readVal;
    }else if(!skipped.some(x=>x.key===key)){
      skipped.push({key,value:rawVal,reason:'readback-mismatch'});
    }
  }
  return {applied,skipped,fallbacksApplied};
}

async function selectFolderInPicker(p,folder,assets){
  const sr='loc=css:input[placeholder="搜索图片名称"]';
  const q='loc=css:input[placeholder="请输入文件夹名称"]';
  await p.waitForSelector(sr,{state:'visible',timeout:5000});
  const snap=String(await p.snapshot({scope:'full_page'}));
  if(batchGalleryPresent(snap,folder,assets)&&auditMediaSnapshot(snap,folder).inFolder)return;
  const tree='loc=role:treeitem[name="'+folder+'"]';
  const choice='loc=role:option[name="'+folder+'"]';
  if(snap.includes(tree.substring(4))){
    await p.click(tree,{timeout:3500,label:'选择测试目录'});
  }else{
    await p.fill(q,folder);
    await p.waitForSelector(choice,{state:'visible',timeout:4500});
    await p.click(choice,{timeout:3500,label:'选择测试目录'});
  }
  await wait(350);
}

async function filterGroupGallery({p,task,folder,assets,prefix,ctrl}){
  const sr='loc=css:input[placeholder="搜索图片名称"]';
  const snap=await checkChallenge(p,task);
  if(exactGroupOnly(snap,folder,assets))return;
  await ctrl();
  await p.fill(sr,prefix);
  await p.press(sr,'Enter');
  const deadline=Date.now()+6500;
  while(Date.now()<deadline){
    const cur=await checkChallenge(p,task);
    if(exactGroupOnly(cur,folder,assets)||batchGalleryPresent(cur,folder,assets.slice(0,5)))return;
    await wait(180);
  }
  throw new Error('ENGINE_GROUP_FILTER_TIMEOUT:'+prefix);
}

async function pickCardRef(p,task,item,label){
  const exactThumb=thumbnailLocator(item.name)+'[contains(@src,'+JSON.stringify(item.key)+')]';
  const picked=await selectCardWithFallback({
    mode:'fast',
    stage:'engine-picker',
    itemLabel:label,
    report:()=>{},
    fastResolve:()=>fastViewportCheckboxRef({p,task,thumbLocator:exactThumb,name:item.name,label}),
    strictResolve:async()=>{
      await p.waitForSelector('text='+JSON.stringify(item.name),{state:'visible',timeout:4000});
      for(let i=0;i<3;i++){
        await p.hover(thumbnailLocator(item.name),{label,timeout:4500});
        const snap=String(await p.snapshot({scope:'full_page'}));
        try{return materialCheckboxRef(snap,item.name);}catch(e){if(i===2)throw e;}
      }
    },
  });
  return picked.ref;
}

/**
 * Style-agnostic listing engine executing any standardized ListingSpec JSON.
 * Never saves, warehouses, or publishes the product.
 */
export async function executeListingSpecOnOpenPages({
  task,
  p,
  m,
  ctrl,
  spec,
  runId,
  paths,
  spaceName=null,
  startedAt=Date.now(),
  autoFinish=false,
  checkpoint=null,
  checkpointFile=null,
  existingUploadReceipt=null,
  stopAfterStage=null,
  resumed=false,
  categorySchemaDir=null,
}){
  validateListingSpecForEngine(spec);
  const {meta,basic,attributes,sizeChart,skus,media}=spec;
  if(meta.ignored){
    throw new Error(`CATEGORY_IGNORED:${meta.ignoreReason||'store-category-not-authorized'}`);
  }
  let run6=runId.slice(0,6).toUpperCase();
  const shortStyle=meta.qianniuStyle.slice(0,12);
  let folder=checkpoint?.materialFolder||`测试-${meta.qianniuStyle}-${run6}`;
  const spaceId=task.spaceId;
  const resolvedSpaceName=spaceName||task.spaceName||`${meta.qianniuStyle} ${runId}`;
  fs.writeFileSync(paths.specFile,JSON.stringify(spec,null,2),'utf8');

  const cpFile=checkpointFile||paths.checkpointFile;
  const completedStages=new Set(checkpoint?.completedStages||[]);
  const cpState={
    schemaVersion:1,
    runId,
    qianniuStyle:meta.qianniuStyle,
    feishuStyle:meta.feishuStyle,
    packMode:meta.packMode,
    spaceId,
    spaceName:resolvedSpaceName,
    materialFolder:folder,
    erpStockFile:checkpoint?.erpStockFile||path.join(paths.runDir,'erp-stock.json'),
    specFile:paths.specFile,
    uploadReceiptFile:paths.uploadReceiptFile,
    completedStages:[...completedStages],
    status:'running',
    lastFailedStage:null,
    lastError:null,
    updatedAt:new Date().toISOString(),
  };
  let currentStage='init';
  const markStage=(stage,extra={})=>{
    completedStages.add(stage);
    Object.assign(cpState,extra,{
      completedStages:[...completedStages],
      lastFailedStage:null,
      lastError:null,
      updatedAt:new Date().toISOString(),
    });
    writeCheckpoint(cpFile,cpState);
    if(stopAfterStage===stage){
      cpState.status='paused_at_stage';
      cpState.pausedAfterStage=stage;
      writeCheckpoint(cpFile,cpState);
      return {
        paused:true,
        pausedAfterStage:stage,
        runId,
        spaceId,
        spaceName:resolvedSpaceName,
        checkpointFile:cpFile,
        completedStages:[...completedStages],
        savedProduct:false,
        warehouse:false,
        published:false,
      };
    }
    return null;
  };
  writeCheckpoint(cpFile,cpState);

  try{
    // 2. Upload all staged local media to fresh folder (or reuse existing upload receipt on resume)
    currentStage='media_uploaded';
    let uploadReceipt=existingUploadReceipt;
    if(!uploadReceipt&&completedStages.has('media_uploaded')&&fs.existsSync(paths.uploadReceiptFile)){
      uploadReceipt=JSON.parse(fs.readFileSync(paths.uploadReceiptFile,'utf8'));
    }
    if(uploadReceipt?.folder){
      folder=uploadReceipt.folder;
      cpState.materialFolder=folder;
      const m6=folder.match(/-([A-Za-z0-9]{6})$/u);
      if(m6)run6=m6[1].toUpperCase();
      logEvent('mediaReused',{folder,count:uploadReceipt.total});
    }else{
      uploadReceipt=await createAndUploadFreshMedia({
        m,task,ctrl,folder,assets:media.uploadAssets,uploadReceiptFile:paths.uploadReceiptFile,
      });
      logEvent('mediaUploaded',{folder,count:uploadReceipt.total});
    }
    {const paused=markStage('media_uploaded',{materialFolder:folder});if(paused)return paused;}

    // 3. Enter blank editor (skip if already on target unsubmitted publish.htm)
    currentStage='editor_entered';
    const curUrl=await p.url().catch(()=>'');
    const curEpoch=await p.evaluate(()=>performance.timeOrigin).catch(()=>null);
    const curOuterId=await p.evaluate(()=>document.querySelector('#sell-field-outerId input:not([type])')?.value||'').catch(()=>'');
    const alreadyOnEditor=isAlreadyOnTargetEditor({
      url:curUrl,
      leafId:meta.leafId,
      qianniuStyle:meta.qianniuStyle,
      curEpoch,
      checkpointEpoch:checkpoint?.editorEpoch??null,
      curOuterId,
      resumed:!!resumed,
    });
    let editorEpoch;
    if(alreadyOnEditor){
      await dismissRoutineOverlays(p,{includePreviewPanel:true,handOff:()=>task.handOff()}).catch(()=>{});
      const clickExitConfirm=async()=>{
        await p.evaluate(()=>{
          for(const dlg of document.querySelectorAll('[role="dialog"],.next-dialog')){
            const t=dlg.innerText||'';
            if(t.includes('确认退出')){
              const ok=[...dlg.querySelectorAll('button')].find(b=>b.innerText.trim()==='确定');
              ok?.click();
            }else if(t.includes('批量填充规格主图')){
              const cancel=[...dlg.querySelectorAll('button')].find(b=>b.innerText.trim()==='取消');
              cancel?.click();
            }
          }
        }).catch(()=>{});
      };
      await clickExitConfirm();
      const hasOpenDrawer=await p.evaluate(()=>!!document.querySelector('.sku-decouple-drawer')).catch(()=>false);
      if(hasOpenDrawer){
        await p.evaluate(()=>{
          const d=document.querySelector('.sku-decouple-drawer');
          const cancelBtn=[...(d?.querySelectorAll('button')||[])].find(b=>b.innerText.trim()==='取消');
          cancelBtn?.click();
        }).catch(()=>{});
        await wait(300);
        await clickExitConfirm();
        await p.waitForFunction(()=>!document.querySelector('.sku-decouple-drawer'),null,{timeout:4000}).catch(()=>{});
      }
      editorEpoch=await p.evaluate(()=>performance.timeOrigin);
      const urlCatId=await p.evaluate(()=>new URL(location.href).searchParams.get('catId')).catch(()=>null);
      if(urlCatId&&!meta.leafId)meta.leafId=String(urlCatId);
      logEvent('editorReconnected',{epoch:editorEpoch,leafId:meta.leafId});
    }else{
      if(!meta.leafId&&meta.categorySearchKeyword){
        const resolved=await resolveCategoryViaMyProducts(p,meta.categorySearchKeyword).catch(()=>null);
        if(resolved?.catId){
          meta.leafId=String(resolved.catId);
          logEvent('categoryResolvedViaMyProducts',{keyword:meta.categorySearchKeyword,catId:meta.leafId,matchedTitle:resolved.matchedTitle});
        }
      }
      const entered=await enterBlankEditor({p,task,ctrl,meta});
      editorEpoch=entered.editorEpoch;
      if(entered.leafId)meta.leafId=entered.leafId;
      logEvent('editorEntered',{epoch:editorEpoch,leafId:meta.leafId});
    }
    const sameEditorSession=alreadyOnEditor&&checkpoint?.editorEpoch!=null&&Math.abs(editorEpoch-checkpoint.editorEpoch)<1;
    {const paused=markStage('editor_entered',{editorEpoch,leafId:meta.leafId});if(paused)return paused;}

    // 3.5 Load or scan live category schema, then run 4-tier attribute matching & confidence report
    let activeSchema=categorySchemaDir&&meta.leafId?loadCategorySchema(categorySchemaDir,meta.leafId):null;
    let schemaPath=null;
    if(!activeSchema||!Array.isArray(activeSchema.fields)||!activeSchema.fields.length){
      const scanned=await scanCategoryAttributesOnPage(p,{
        leafId:meta.leafId,
        categoryLabel:meta.categoryLabel,
        categorySchemaDir,
        includeOptional:true,
      });
      activeSchema=scanned.schema;
      schemaPath=scanned.schemaPath;
      logEvent('categorySchemaScanned',{leafId:meta.leafId,fieldCount:activeSchema?.fields?.length||0,schemaPath});
    }
    let effectiveAttributes={...attributes};
    let confidenceReport=spec.confidenceReport||null;
    if(activeSchema?.fields?.length&&spec.matchContext){
      const matched=matchAttributesAgainstSchema({
        schemaFields:activeSchema.fields,
        ...spec.matchContext,
      });
      effectiveAttributes={...matched.attributes,...attributes};
      confidenceReport=buildConfidenceReport({
        meta,
        attributeChecklist:matched.checklist,
        assetAudit:spec.assetAudit||{green:[],yellow:[],red:[]},
        sizeChartAudit:spec.sizeChart?.audit||{green:[],yellow:[],red:[]},
      });
      fs.writeFileSync(path.join(paths.runDir,'confidence-report.json'),JSON.stringify(confidenceReport,null,2),'utf8');
      fs.writeFileSync(path.join(paths.runDir,'confidence-report.md'),confidenceReport.markdown,'utf8');
    }

    // 4. Fill basic fields (idempotent)
    currentStage='basic_filled';
    for(const [field,val] of [
      ['title',basic.title],
      ['shopping_title',basic.shoppingTitle],
      ['outerId',basic.outerId],
      ['price',String(basic.price)],
    ]){
      const cssSel=`#sell-field-${field} input:not([type])`;
      const curVal=await p.evaluate(s=>document.querySelector(s)?.value??'',cssSel);
      if(curVal===val)continue;
      await safeFill(p,'loc=css:'+cssSel,val,{stage:`basic-${field}`,label:`填写基础信息:${field}`});
      await p.press('loc=css:'+cssSel,'Tab');
    }
    {const paused=markStage('basic_filled');if(paused)return paused;}

    // 5. Fill derived bra attributes (idempotent + Option A)
    currentStage='attributes_filled';
    let attrResult;
    if(sameEditorSession&&completedStages.has('attributes_filled')&&checkpoint?.attributesApplied){
      attrResult={applied:checkpoint.attributesApplied,skipped:checkpoint.attributesSkipped||[]};
      logEvent('attributesReused',{appliedCount:Object.keys(attrResult.applied).length,skippedCount:attrResult.skipped.length});
    }else{
      attrResult=await fillBraAttributesResilient({p,attributes:effectiveAttributes,previouslySkipped:checkpoint?.attributesSkipped||[],requiredFallbacks:spec.requiredFallbacks||{},leafId:meta.leafId,categorySchema:activeSchema});
      logEvent('attributesFilled',attrResult);
    }
    {const paused=markStage('attributes_filled',{attributesApplied:attrResult.applied,attributesSkipped:attrResult.skipped});if(paused)return paused;}

    // 6. Fill SKU colors, sizes, remarks, batch price, qty & merchant codes (idempotent)
    currentStage='skus_filled';
    const normSize=s=>s.match(/^(XXXL|XXL|XL|XS|S|M|L)(?:\(|（|$)/u)?.[1]??s.trim();
    const existingSkus=await readSkus(p).catch(()=>({rows:[]}));
    const skusAlreadyDone=existingSkus.rows.length===skus.rows.length&&existingSkus.rows.every(r=>{
      const mRow=skus.rows.find(x=>x.color===r.color&&x.size===normSize(r.size));
      return mRow&&r.code===mRow.code&&r.qty===String(mRow.available)&&Number(r.price)===basic.price;
    });
    let verifiedSkus=existingSkus;
    let drawerSkuImagesBound=false;
    const skuAssets=(uploadReceipt?.assets||[]).filter(a=>a.role==='sku');
    if(!skusAlreadyDone){
      const hasLegacySaleProp=await p.evaluate(()=>!!document.querySelector('#sell-field-saleProp'));
      if(!hasLegacySaleProp){
        const hasDrawerBtn=await p.evaluate(()=>[...document.querySelectorAll('#sell-field-sku button')].some(b=>b.innerText.includes('创建规格')));
        if(hasDrawerBtn){
          await p.evaluate(()=>{
            const btn=[...document.querySelectorAll('#sell-field-sku button')].find(b=>b.innerText.includes('创建规格'));
            btn?.scrollIntoView({block:'center',behavior:'instant'});
            btn?.click();
          });
          await p.waitForSelector('loc=css:.sku-decouple-drawer',{state:'visible',timeout:4000});
          const dColorSel='.sku-decouple-drawer #struct-p-1627207 input[placeholder="主色(必选)"]';
          const dColorAdd='.sku-decouple-drawer #struct-p-1627207 button.add';
          const dSizeSel='.sku-decouple-drawer .common-wrap:not(#struct-p-1627207) input[placeholder="请输入"], .sku-decouple-drawer #struct-p-20509 input[placeholder="请输入"]';
          const dSizeAdd='.sku-decouple-drawer .common-wrap:not(#struct-p-1627207) button.add, .sku-decouple-drawer #struct-p-20509 button.add';
          const hasDrawerColorAndSize=await p.evaluate(({c,s})=>!!document.querySelector(c)&&!!document.querySelector(s),{c:dColorSel,s:dSizeSel}).catch(()=>false);
          if(!hasDrawerColorAndSize){
            await p.evaluate(()=>{
              const d=document.querySelector('.sku-decouple-drawer');
              if(!d)return;
              const vis=e=>!!e&&e.getClientRects().length>0;
              const chips=[...d.querySelectorAll('span,div,button,li')].filter(vis).filter(e=>/^(弹力|数量|颜色|尺码)$/u.test((e.innerText||'').trim())&&e.children.length<=2);
              for(const name of ['弹力','数量']){
                const c=chips.find(e=>(e.innerText||'').trim()===name);
                if(c)c.click();
              }
              if(!d.querySelector('#struct-p-1627207')){
                const c=chips.find(e=>(e.innerText||'').trim()==='颜色');
                if(c)c.click();
              }
              if(!d.querySelector('#struct-p-20509')){
                const c=chips.find(e=>(e.innerText||'').trim()==='尺码');
                if(c)c.click();
              }
            }).catch(()=>{});
            await wait(450);
          }
          for(let i=0;i<skus.colors.length;i++){
            const cur=await p.evaluate(q=>[...document.querySelectorAll(q)].map(x=>x.value),dColorSel);
            if(cur.length<=i){
              await p.click('loc=css:'+dColorAdd,{timeout:2500,label:'抽屉增加颜色'});
              await wait(150);
            }
            if(cur[i]!==skus.colors[i]){
              await safeFill(p,`loc=css:${dColorSel} >> nth=${i}`,skus.colors[i],{stage:'sku-drawer-color',handOff:()=>task.handOff(),readBack:async()=>{
                const ok=await p.evaluate(({q,i,v})=>document.querySelectorAll(q)[i]?.value===v,{q:dColorSel,i,v:skus.colors[i]});
                return ok?{status:'ready',value:skus.colors[i]}:{status:'absent'};
              }});
              await p.press(`loc=css:${dColorSel} >> nth=${i}`,'Tab').catch(()=>{});
            }
          }
          for(let i=0;i<skus.sizes.length;i++){
            const cur=await p.evaluate(q=>[...document.querySelectorAll(q)].map(x=>x.value),dSizeSel);
            if(cur.length<=i){
              await p.click('loc=css:'+dSizeAdd,{timeout:2500,label:'抽屉增加尺码'});
              await wait(150);
            }
            if(cur[i]!==skus.sizes[i]){
              await safeFill(p,`loc=css:${dSizeSel} >> nth=${i}`,skus.sizes[i],{stage:'sku-drawer-size',handOff:()=>task.handOff(),readBack:async()=>{
                const ok=await p.evaluate(({q,i,v})=>document.querySelectorAll(q)[i]?.value===v,{q:dSizeSel,i,v:skus.sizes[i]});
                return ok?{status:'ready',value:skus.sizes[i]}:{status:'absent'};
              }});
              await p.press(`loc=css:${dSizeSel} >> nth=${i}`,'Tab').catch(()=>{});
              await wait(150);
            }
            const remark=skus.sizeRemarks?.[skus.sizes[i]];
            if(remark){
              const rSel='loc=css:.sku-decouple-drawer .common-wrap:not(#struct-p-1627207) input[placeholder="备注(可选)"] >> nth='+i;
              await p.fill(rSel,remark).catch(()=>{});
              await p.press(rSel,'Tab').catch(()=>{});
            }
          }
          if(skuAssets.length){
            await p.evaluate(()=>{
              const cb=document.querySelector('.sku-decouple-drawer #struct-p-1627207 input[type="checkbox"]');
              if(cb&&!cb.checked)cb.click();
            });
            await p.waitForSelector('loc=css:.sku-decouple-drawer #struct-p-1627207 .sell-color-option-image-entry >> nth=0',{state:'visible',timeout:3000});
            const boundDrawerImgs=await p.evaluate(()=>[...document.querySelectorAll('.sku-decouple-drawer #struct-p-1627207 .sell-color-option-image-entry img')].map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')).length);
            if(boundDrawerImgs<skuAssets.length){
              await p.click('loc=css:.sku-decouple-drawer #struct-p-1627207 .sell-color-option-image-entry >> nth=0',{timeout:4000,label:'抽屉打开颜色图菜单'});
              const batchBtn='loc=css:.sell-color-option-image-dropdown[aria-hidden="false"] .dropdown-section:first-child .dropdown-image-item';
              await p.waitForSelector(batchBtn,{state:'visible',timeout:4000});
              await p.click(batchBtn,{timeout:3500,label:'抽屉批量填充规格主图'});
              await selectFolderInPicker(p,folder,skuAssets);
              await filterGroupGallery({p,task,folder,assets:skuAssets,prefix:`${shortStyle}-${run6}-sku-`,ctrl});
              for(const item of skuAssets){
                const rs=await p.evaluate(readSkuPictureDialog);
                const row=rs.find(x=>x.color===item.color);
                if(!row)throw new Error('ENGINE_SKU_DIALOG_COLOR_MISSING:'+item.color);
                if(!row.selected){
                  await p.click(`loc=css:[role=dialog] .sku-list li.sku-item:nth-child(${row.index}) .sku-image-container`,{timeout:3000,label:`选择颜色行 ${item.color}`});
                  await wait(250);
                }
                let ref=await pickCardRef(p,task,item,`sku-${item.color}`);
                try{
                  await p.click(ref,{timeout:3500,label:`绑定颜色图 ${item.color}`});
                }catch{
                  await wait(250);
                  ref=await pickCardRef(p,task,item,`sku-${item.color}`);
                  await p.click(ref,{timeout:3500,label:`重试绑定颜色图 ${item.color}`});
                }
                await wait(250);
              }
              await p.click('loc=css:[role=dialog] .next-btn-primary',{timeout:3500,label:'确认SKU颜色图'});
              await p.waitForFunction(n=>[...document.querySelectorAll('.sku-decouple-drawer #struct-p-1627207 .sell-color-option-image-entry img')].map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')).length>=n,skuAssets.length,{timeout:6000});
            }
            drawerSkuImagesBound=true;
          }
          await p.evaluate(()=>{
            const d=document.querySelector('.sku-decouple-drawer');
            const confirm=[...(d?.querySelectorAll('button')||[])].find(b=>b.innerText.trim()==='确认创建');
            confirm?.setAttribute('data-qnv3-confirm-sku','1');
          });
          await p.click('loc=css:[data-qnv3-confirm-sku="1"]',{timeout:4000,label:'确认创建SKU规格'});
          await p.waitForFunction(()=>{
            const drawer=document.querySelector('.sku-decouple-drawer');
            if(!drawer&&document.querySelectorAll('table.sell-sku-body-table tbody > tr.sku-table-row').length>0)return true;
            if(!drawer)return false;
            return [...drawer.querySelectorAll('.msg-content.error,.next-form-item-help')]
              .some(e=>/请上传颜色图|颜色图.*必/u.test((e.innerText||'').trim()));
          },null,{timeout:8000});
          const drawerErrs=await p.evaluate(()=>[...document.querySelectorAll('.sku-decouple-drawer .msg-content.error,.sku-decouple-drawer .next-form-item-help')].map(e=>(e.innerText||'').trim()).filter(Boolean));
          if(detectSkuDrawerValidationError(drawerErrs)==='ENGINE_SKU_DRAWER_COLOR_IMAGE_REQUIRED'){
            const missingColors=skus.colors.filter(c=>!skuAssets.some(a=>a.color===c));
            throw new Error(`ENGINE_SKU_DRAWER_COLOR_IMAGE_REQUIRED:${missingColors.length?missingColors.join(','):skus.colors.join(',')}`);
          }
        }
      }else{
      const hasSalePropInputs=await p.evaluate(()=>!!document.querySelector('#sell-field-saleProp input'));
      const skuRoot=hasSalePropInputs?'#sell-field-saleProp ':'#sell-field-p-1627207 ';
      const colorSel=skuRoot+'input[placeholder="主色(必选)"]';
      const colorAdd=skuRoot+(hasSalePropInputs?'.sell-color-item-container button.add':'button.add');
      for(let i=0;i<skus.colors.length;i++){
        const cur=await p.evaluate(q=>[...document.querySelectorAll(q)].map(x=>x.value),colorSel);
        if(cur.length===i){
          await safeClick(p,'loc=css:'+colorAdd,{label:'增加颜色',stage:'sku-color',handOff:()=>task.handOff(),verifyAfter:async()=>{
            const len=await p.evaluate(q=>document.querySelectorAll(q).length,colorSel);
            return len>i?{status:'ready',value:len}:{status:'absent'};
          }});
        }
        if(cur[i]!==skus.colors[i]){
          await safeFill(p,`loc=css:${colorSel} >> nth=${i}`,skus.colors[i],{stage:'sku-color',handOff:()=>task.handOff(),readBack:async()=>{
            const ok=await p.evaluate(({q,i,v})=>document.querySelectorAll(q)[i]?.value===v,{q:colorSel,i,v:skus.colors[i]});
            return ok?{status:'ready',value:skus.colors[i]}:{status:'absent'};
          }});
        }
      }

      if(!hasSalePropInputs){
        for(const sz of skus.sizes){
          const clickedChip=await p.evaluate(targetSz=>{
            const vis=e=>!!e&&e.getClientRects().length>0;
            const norm=s=>String(s||'').trim().toUpperCase();
            const want=norm(targetSz);
            for(const id of ['sell-field-p-20509','sell-field-p-122508275']){
              const el=document.querySelector('#'+id);
              if(!el||!vis(el))continue;
              const hit=[...el.querySelectorAll('label,span,li,div')].filter(vis).find(e=>norm(e.innerText)===want);
              if(hit){hit.click();return true;}
            }
            return false;
          },sz).catch(()=>false);
          if(!clickedChip){
            await p.evaluate(()=>{
              const vis=e=>!!e&&e.getClientRects().length>0;
              const el=document.querySelector('#sell-field-p-20509')||document.querySelector('#sell-field-p-122508275');
              const btn=[...(el?.querySelectorAll('button')||[])].filter(vis).find(b=>(b.innerText||'').includes('添加'));
              btn?.click();
            }).catch(()=>{});
            await wait(250);
            const customSel='loc=css:#sell-field-p-20509 input[placeholder="请输入自定义值"], #sell-field-p-122508275 input[placeholder="请输入自定义值"] >> nth=0';
            await p.fill(customSel,sz).catch(()=>{});
            await p.press(customSel,'Enter').catch(()=>{});
          }
          await wait(150);
        }
      }else{
      const hasLegacySize=await p.evaluate(r=>!!document.querySelector(r+'input[placeholder="请选择尺码"]')||!!document.querySelector(r+'.size-option-add-btn'),skuRoot);
      const sizeSel=hasLegacySize?(skuRoot+'input[placeholder="请选择尺码"]'):(skuRoot+'.common-wrap:not(#struct-p-1627207) input[placeholder="请输入"]');
      const sizeAdd=hasLegacySize?(skuRoot+'.size-option-add-btn'):(skuRoot+'.common-wrap:not(#struct-p-1627207) button.add');
      const sizeRemarkCss=hasLegacySize?(skuRoot+'input[placeholder="规格备注"]'):(skuRoot+'.common-wrap:not(#struct-p-1627207) input[placeholder="备注(可选)"]');
      for(let i=0;i<skus.sizes.length;i++){
        const cur=await p.evaluate(q=>[...document.querySelectorAll(q)].map(x=>x.value),sizeSel);
        if(cur.length<=i){
          await safeClick(p,'loc=css:'+sizeAdd,{label:'增加尺码',stage:'sku-size',handOff:()=>task.handOff(),verifyAfter:async()=>{
            const len=await p.evaluate(q=>document.querySelectorAll(q).length,sizeSel);
            return len>i?{status:'ready',value:len}:{status:'absent'};
          }});
        }
        if(cur[i]!==skus.sizes[i]){
          await safeFill(p,`loc=css:${sizeSel} >> nth=${i}`,skus.sizes[i],{stage:'sku-size',handOff:()=>task.handOff(),readBack:async()=>{
            const ok=await p.evaluate(({q,i,v})=>document.querySelectorAll(q)[i]?.value===v,{q:sizeSel,i,v:skus.sizes[i]});
            return ok?{status:'ready',value:skus.sizes[i]}:{status:'absent'};
          }});
        }
        const remark=skus.sizeRemarks?.[skus.sizes[i]];
        if(remark){
          const hasRemark=await p.evaluate(({q,idx})=>document.querySelectorAll(q).length>idx,{q:sizeRemarkCss,idx:i});
          if(hasRemark){
            const rSel=`loc=css:${sizeRemarkCss} >> nth=${i}`;
            await p.fill(rSel,remark);
            await p.press(rSel,'Tab');
          }
        }
      }
      }
      }

      const initialGrid=await readSkus(p);
      if(initialGrid.rows.length!==skus.rows.length){
        throw new Error(`ENGINE_SKU_GRID_COUNT_MISMATCH:${initialGrid.rows.length}/${skus.rows.length}`);
      }

      const multiRoot='#sell-field-sku .sku-multi ';
      await p.fill('loc=css:'+multiRoot+'.batch-select input#skuPrice',String(basic.price));
      await p.click('loc=css:'+multiRoot+'.button-set .front > button:not([aria-haspopup])',{label:'批量填写SKU价格'});
      await wait(300);

      for(const r of initialGrid.rows){
        const match=skus.rows.find(x=>x.color===r.color&&x.size===normSize(r.size));
        if(!match)throw new Error(`ENGINE_SKU_ROW_UNMAPPED:${r.color}|${r.size}`);
        await p.fill('loc=css:'+r.selectors.qty,String(match.available));
        await p.press('loc=css:'+r.selectors.qty,'Tab');
        await p.fill('loc=css:'+r.selectors.code,match.code);
        await p.press('loc=css:'+r.selectors.code,'Tab');
      }
      verifiedSkus=await readSkus(p);
    }

    const skuDiff=[];
    for(const r of verifiedSkus.rows){
      const mRow=skus.rows.find(x=>x.color===r.color&&x.size===normSize(r.size));
      if(!mRow||r.code!==mRow.code||r.qty!==String(mRow.available)||Number(r.price)!==basic.price){
        skuDiff.push({color:r.color,size:r.size,got:{code:r.code,qty:r.qty,price:r.price},expected:mRow});
      }
    }
    if(skuDiff.length)throw new Error('ENGINE_SKU_READBACK_MISMATCH:'+JSON.stringify(skuDiff));
    logEvent('skusFilled',{count:verifiedSkus.rows.length,reused:skusAlreadyDone});
    {const paused=markStage('skus_filled');if(paused)return paused;}

    // 7. Bind main11, main34, transparent (requires 确定（1）!), whiteBg
    currentStage='guide_media_bound';
    const skippedMedia=[];
    for(const role of ['main11','main34','transparent','whiteBg']){
      const list=uploadReceipt.assets.filter(a=>a.role===role).sort((a,b)=>a.order-b.order);
      if(!list.length)continue;
      const tSpec=FORM_IMAGE_TARGETS[role];
      await p.evaluate(r=>{document.querySelector(r)?.scrollIntoView({block:'center',behavior:'instant'});},tSpec.root);
      await wait(150);

      const boundCount=await p.evaluate(({root,items})=>
        [...document.querySelectorAll(`${root} ${items} img, ${root} img`)].map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')&&!u.startsWith('data:image/svg')).length,
        {root:tSpec.root,items:tSpec.items}
      );
      if(boundCount>=list.length){
        logEvent('mediaRoleAlreadyBound',{role,boundCount});
        continue;
      }

      if(['transparent','whiteBg'].includes(role)){
        const slotVisible=await p.evaluate(sel=>{
          const el=document.querySelector(sel);
          if(!el)return false;
          const st=getComputedStyle(el);
          const rect=el.getBoundingClientRect();
          return st.display!=='none'&&st.visibility!=='hidden'&&rect.width>0&&rect.height>0;
        },`${tSpec.root} .drag-item:nth-child(1) .empty-container`);
        if(!slotVisible){
          skippedMedia.push({role,reason:'slot-hidden-in-dom'});
          continue;
        }
      }

      const isCounted=role==='transparent';
      let pickerOpen=false;
      for(const item of list){
        const cell=`${tSpec.root} .drag-item:nth-child(${item.order})`;
        if(!pickerOpen){
          await p.click(`loc=css:${cell} .empty-container`,{timeout:4500,label:`打开${role}选择器`});
          await selectFolderInPicker(p,folder,list);
          await filterGroupGallery({p,task,folder,assets:list,prefix:`${shortStyle}-${run6}-${role}-`,ctrl});
          pickerOpen=true;
        }
        const ref=await pickCardRef(p,task,item,`${role}-${item.order}`);
        await p.click(ref,{timeout:3500,label:`绑定${role}-${item.order}`});
        if(isCounted){
          const confirmBtn=`loc=role:button[name="确定（1）"]`;
          await p.waitForSelector(confirmBtn,{state:'visible',timeout:4500});
          await p.click(confirmBtn,{timeout:3500,label:`确认${role}-${item.order}`});
          try{
            await p.waitForFunction(({root,key})=>{
              const imgs=[...document.querySelectorAll(`${root} img`)].map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')&&!u.startsWith('data:image/svg'));
              return imgs.some(u=>!key||u.includes(key))||imgs.length>=1;
            },{root:tSpec.root,key:item.key||''},{timeout:5000});
          }catch{
            throw new Error(`ENGINE_TRANSPARENT_BIND_FAILED:${item.name}`);
          }
          pickerOpen=false;
        }else{
          await wait(250);
        }
      }
      if(!isCounted){
        const labelRoot=role==='transparent'?'#sell-field-guideImageGroup':tSpec.root;
        await p.click(`loc=css:${labelRoot} .sell-component-info-wrapper-label`,{timeout:3000,label:`收起${role}选择器`}).catch(()=>{});
        if(p.keyboard?.press)await p.keyboard.press('Escape').catch(()=>{});
        await wait(200);
      }
    }
    {const paused=markStage('guide_media_bound',{skippedMedia});if(paused)return paused;}

    // 8. Bind SKU color images (idempotent; skipped if already bound inside drawer)
    currentStage='sku_images_bound';
    if(skuAssets.length&&!drawerSkuImagesBound){
      const hasLegacySalePropForImg=await p.evaluate(()=>!!document.querySelector('#sell-field-saleProp'));
      const existingSkuImgs=await p.evaluate(root=>
        [...document.querySelectorAll(`${root} .sell-color-item-container > div .sell-color-option-image-entry img, #sell-field-sku img`)]
          .map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')&&!u.startsWith('data:image/svg')).length,
        FORM_IMAGE_TARGETS.sku.root
      );
      if(hasLegacySalePropForImg&&existingSkuImgs<skuAssets.length){
        await p.evaluate(()=>{document.querySelector('#sell-field-saleProp')?.scrollIntoView({block:'center',behavior:'instant'});});
        await p.click('loc=css:#sell-field-saleProp .sell-color-item-container > div:nth-child(1) .sell-color-option-image-entry',{timeout:4000,label:'打开颜色图菜单'});
        const batchBtn='loc=css:.sell-color-option-image-dropdown[aria-hidden="false"] .dropdown-section:first-child .dropdown-image-item';
        await p.waitForSelector(batchBtn,{state:'visible',timeout:4000});
        await p.click(batchBtn,{timeout:3500,label:'批量填充规格主图'});
        await selectFolderInPicker(p,folder,skuAssets);
        await filterGroupGallery({p,task,folder,assets:skuAssets,prefix:`${shortStyle}-${run6}-sku-`,ctrl});
        for(const item of skuAssets){
          const rs=await p.evaluate(readSkuPictureDialog);
          const row=rs.find(x=>x.color===item.color);
          if(!row)throw new Error('ENGINE_SKU_DIALOG_COLOR_MISSING:'+item.color);
          if(!row.selected){
            await p.click(`loc=css:[role=dialog] .sku-list li.sku-item:nth-child(${row.index}) .sku-image-container`,{timeout:3000,label:`选择颜色行 ${item.color}`});
          }
          const ref=await pickCardRef(p,task,item,`sku-${item.color}`);
          await p.click(ref,{timeout:3500,label:`绑定颜色图 ${item.color}`});
          await wait(200);
        }
        await p.click('loc=css:[role=dialog] .next-btn-primary',{timeout:3500,label:'确认SKU颜色图'});
        await wait(300);
      }
    }
    {const paused=markStage('sku_images_bound');if(paused)return paused;}

    // 9. Bind detail images (idempotent: skip if already bound)
    currentStage='detail_bound';
    const detailAssets=uploadReceipt.assets.filter(a=>a.role==='detail').sort((a,b)=>a.order-b.order);
    if(detailAssets.length){
      const existingDetail=await p.evaluate(readNativeDetailDom,FORM_IMAGE_TARGETS.detail);
      if((existingDetail.blocks?.length??0)<detailAssets.length){
        await p.evaluate(()=>{document.querySelector('#sell-field-descRepublicOfSell')?.scrollIntoView({block:'center',behavior:'instant'});});
        await p.click('loc=css:#sell-field-descRepublicOfSell [data-type="pic"]',{timeout:4500,label:'打开详情图选择器'});
        await selectFolderInPicker(p,folder,detailAssets.slice(0,5));
        await filterGroupGallery({p,task,folder,assets:detailAssets,prefix:`${shortStyle}-${run6}-detail-`,ctrl});
        for(let j=0;j<detailAssets.length;j++){
          const item=detailAssets[j];
          const ref=await pickCardRef(p,task,item,`detail-${j+1}`);
          await p.click(ref,{timeout:3500,label:`勾选详情图 ${j+1}`});
          await p.waitForSelector(`loc=role:button[name="确定（${j+1}）"]`,{state:'visible',timeout:4500});
        }
        await p.click(`loc=role:button[name="确定（${detailAssets.length}）"]`,{timeout:4500,label:'插入详情图'});
        await wait(500);
      }
    }
    {const paused=markStage('detail_bound');if(paused)return paused;}

    // 10. Bind certificate / wash-label image (tag, idempotent)
    currentStage='certificate_bound';
    let certificateResult=checkpoint?.certificateResult||{bound:false,mode:media.certificateBinding?.mode||'none'};
    const existingTagCount=await p.evaluate(root=>
      [...document.querySelectorAll(`${root} img`)].map(i=>i.currentSrc||i.src).filter(u=>u&&!u.includes('.svg')).length,
      FORM_IMAGE_TARGETS.tag.root
    );
    if(existingTagCount>=1){
      certificateResult={bound:true,mode:media.certificateBinding?.mode||'existing',name:media.certificateBinding?.name||null,outcome:'already-bound'};
    }else if(media.certificateBinding?.mode==='store-default'){
      const cleanStrayFrames=async()=>{
        const state=await p.evaluate(()=>{
          const vis=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).display!=='none';
          const certFrames=[...document.querySelectorAll('.tmall-o-images-media-popup iframe')].filter(vis);
          const strayFrames=[...document.querySelectorAll('iframe[src*="sucai.wangpu.taobao.com"]')].filter(e=>vis(e)&&!e.closest('.tmall-o-images-media-popup'));
          if(certFrames.length===1)certFrames[0].scrollIntoView({block:'center',behavior:'instant'});
          return {certCount:certFrames.length,strayCount:strayFrames.length};
        });
        if(state.strayCount>0){
          if(p.keyboard?.press)await p.keyboard.press('Escape').catch(()=>{});
          await p.click(`loc=css:${FORM_IMAGE_TARGETS.tag.root} .sell-component-info-wrapper-label`).catch(()=>{});
          await wait(300);
        }
        return state;
      };
      await p.evaluate(r=>{document.querySelector(r)?.scrollIntoView({block:'center',behavior:'instant'});},FORM_IMAGE_TARGETS.tag.root);
      await wait(250);
      await cleanStrayFrames();
      const certPage=new Proxy(p,{
        get(target,prop){
          if(prop==='label')return null;
          const v=target[prop];
          return typeof v==='function'?v.bind(target):v;
        },
      });
      const outcome=await bindTrialCertificate({
        p:certPage,
        task,
        guard:ctrl,
        certificate:media.certificateBinding,
        report:ev=>logEvent('certificate',ev),
      });
      certificateResult={bound:true,mode:'store-default',name:media.certificateBinding.name,outcome};
    }else if(media.certificateBinding?.mode==='uploaded'){
      const tagItem=uploadReceipt.assets.find(a=>a.role==='tag');
      if(tagItem){
        await p.evaluate(r=>{document.querySelector(r)?.scrollIntoView({block:'center',behavior:'instant'});},FORM_IMAGE_TARGETS.tag.root);
        await p.click(`loc=css:${FORM_IMAGE_TARGETS.tag.root} ${FORM_IMAGE_TARGETS.tag.open}`,{timeout:4500,label:'打开吊牌水洗唛选择器'});
        await selectFolderInPicker(p,folder,[tagItem]);
        await filterGroupGallery({p,task,folder,assets:[tagItem],prefix:`${shortStyle}-${run6}-tag-`,ctrl});
        const ref=await pickCardRef(p,task,tagItem,'tag-1');
        await p.click(ref,{timeout:3500,label:'绑定吊牌水洗唛图'});
        certificateResult={bound:true,mode:'uploaded',name:tagItem.name};
      }
    }
    {const paused=markStage('certificate_bound',{certificateResult});if(paused)return paused;}

    // 11. Fill & save size chart drawer (drawer-only save, never product save)
    currentStage='size_chart_saved';
    let sizeChartResult=checkpoint?.sizeChartResult||{saved:false,status:sizeChart?.status||'missing',source:sizeChart?.source||'none'};
    if(!completedStages.has('size_chart_saved')){
      if(sizeChart?.status==='not-required'){
        sizeChartResult={saved:false,status:'not-required',source:sizeChart?.source||'schema'};
      }else if(sizeChart?.status==='complete'){
        const hasSizeMapping=await p.evaluate(()=>!!document.querySelector('#sell-field-sizeMapping'));
        if(hasSizeMapping){
          await p.evaluate(()=>{document.querySelector('#sell-field-sizeMapping')?.scrollIntoView({block:'center',behavior:'instant'});});
          await wait(150);
          const scRes=await applyUniversalSizeChart({
            p,
            task,
            assertScope:ctrl,
            sizeChart,
            approval:'save-size-drawer-only',
          });
          sizeChartResult=scRes;
        }else{
          sizeChartResult={saved:false,status:'skipped-not-in-dom',source:sizeChart?.source||'none'};
        }
      }
    }
    {const paused=markStage('size_chart_saved',{sizeChartResult});if(paused)return paused;}

    // 12. Final readback & screenshots (attributes + overview)
    currentStage='finalized';
    const readback=await p.evaluate(T=>{
      const val=id=>document.querySelector(`#sell-field-${id} input:not([type])`)?.value??null;
      const mediaRead={};
      for(const role of ['main11','main34','transparent','whiteBg','tag']){
        const q=T[role];
        mediaRead[role]=[...document.querySelectorAll(`${q.root} ${q.items} img, ${q.root} img`)]
          .map(i=>i.currentSrc||i.src)
          .filter(u=>u&&!u.includes('.svg')&&!u.startsWith('data:image/svg'));
      }
      mediaRead.sku=[...document.querySelectorAll(`${T.sku.root} .sell-color-item-container > div`)].map(r=>({
        color:r.querySelector('input')?.value||null,
        urls:[...r.querySelectorAll('.sell-color-option-image-entry img')].map(i=>i.currentSrc||i.src).filter(Boolean),
      }));
      return {
        epoch:performance.timeOrigin,
        title:val('title'),
        shoppingTitle:val('shopping_title'),
        outerId:val('outerId'),
        price:val('price'),
        media:mediaRead,
      };
    },FORM_IMAGE_TARGETS);

    const requiredBlank=filterResolvedRequiredBlanks(await p.evaluate(auditRequiredBlankInDom),{sizeChartSaved:Boolean(sizeChartResult?.saved)});
    const detailDom=await p.evaluate(readNativeDetailDom,FORM_IMAGE_TARGETS.detail);

    await p.evaluate(()=>{document.querySelector('#sell-field-catProp,#sell-field-itemProp')?.scrollIntoView({block:'start',behavior:'instant'});});
    await wait(150);
    await p.screenshot({path:paths.attrScreenshotFile});

    await p.evaluate(()=>{document.querySelector('#sell-field-sku .sell-sku-thead')?.scrollIntoView({block:'center',behavior:'instant'});});
    await wait(150);
    await p.screenshot({path:paths.screenshotFile});

    const receipt={
      kind:'universal-listing-preview-v1',
      runId,
      resumed,
      completedStages:[...completedStages,'finalized'],
      spaceId,
      spaceName:resolvedSpaceName,
      pageLabel:'p1',
      epoch:readback.epoch,
      finalizedAtMs:Date.now(),
      elapsedMs:Date.now()-startedAt,
      savedProduct:false,
      warehouse:false,
      published:false,
      storeName:meta.storeName,
      leafId:meta.leafId,
      categoryLabel:meta.categoryLabel,
      schemaPath,
      confidenceSummary:confidenceReport?.summary||null,
      confidenceReportFile:confidenceReport?path.join(paths.runDir,'confidence-report.md'):null,
      warehouseName:meta.warehouseName,
      feishuStyle:meta.feishuStyle,
      qianniuStyle:meta.qianniuStyle,
      packMode:meta.packMode,
      title:readback.title,
      shoppingTitle:readback.shoppingTitle,
      outerId:readback.outerId,
      price:readback.price,
      attributes:attrResult.applied,
      skippedAttributes:attrResult.skipped,
      skippedMedia,
      skuCount:verifiedSkus.rows.length,
      diff:skuDiff,
      images:{
        folder,
        main11:readback.media.main11.length,
        main34:readback.media.main34.length,
        transparent:readback.media.transparent.length,
        whiteBg:readback.media.whiteBg.length,
        tag:readback.media.tag.length,
        skuColors:readback.media.sku.filter(x=>x.urls.length===1).length,
        detailBlocks:detailDom.blocks?.length??0,
      },
      certificateResult,
      sizeChart:sizeChartResult,
      requiredBlank,
      specFile:paths.specFile,
      uploadReceiptFile:paths.uploadReceiptFile,
      checkpointFile:cpFile,
      attrScreenshot:paths.attrScreenshotFile,
      screenshot:paths.screenshotFile,
      screenshotSha256:sha256File(paths.screenshotFile),
    };
    fs.writeFileSync(paths.receiptFile,JSON.stringify(receipt,null,2),'utf8');
    markStage('finalized',{status:'completed'});
    logEvent('UNIVERSAL_LISTING_DONE',receipt);

    if(autoFinish){
      await task.finish({keep:['p1']});
    }
    return receipt;
  }catch(err){
    cpState.status='failed';
    cpState.lastFailedStage=currentStage;
    cpState.lastError=err?.message||String(err);
    cpState.updatedAt=new Date().toISOString();
    writeCheckpoint(cpFile,cpState);
    throw err;
  }
}

/**
 * Style-agnostic listing engine executing any standardized ListingSpec JSON.
 * Never saves, warehouses, or publishes the product.
 */
export async function runUniversalListingEngine(api,{
  spec,
  runId=randomUUID().replaceAll('-','').slice(0,12),
  autoFinish=false,
}={}){
  validateListingSpecForEngine(spec);
  const startedAt=Date.now();
  const {meta}=spec;
  const paths=scopedPaths(meta.qianniuStyle,runId);
  const date=new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Shanghai'}).format(new Date());
  const spaceName=`${meta.qianniuStyle} ${meta.packMode==='single'?'单件':'组合'}试填 ${date} ${runId}`;
  if((await api.listTaskSpaces()).some(x=>x.name===spaceName))throw new Error('ENGINE_RUN_ALREADY_EXISTS');

  const task=await api.taskSpace(spaceName);
  const p=task.page('p1'),m=await task.newPage(),e=await task.newPage();
  const spaceId=task.spaceId;
  logEvent('workspace',{spaceId,spaceName,qianniuStyle:meta.qianniuStyle});

  const ctrl=async()=>{
    const rows=(await api.listTaskSpaces()).filter(x=>x.id===spaceId||x.name===spaceName);
    if(rows.length!==1||rows[0].id!==spaceId||rows[0].ownership!=='agent')throw new Error('WORKSPACE_CONTROL_CHANGED');
  };

  try{
    await Promise.all([
      p.goto(CATEGORY_URL,{waitUntil:'domcontentloaded',timeout:12000}),
      m.goto(MATERIAL_URL,{waitUntil:'domcontentloaded',timeout:12000}),
      e.goto(ERP_URL,{waitUntil:'domcontentloaded',timeout:12000}),
    ]);
    return await executeListingSpecOnOpenPages({task,p,m,ctrl,spec,runId,paths,spaceName,startedAt,autoFinish});
  }catch(err){
    logEvent('UNIVERSAL_LISTING_ERROR',{message:err?.message||String(err),code:err?.code||null,spaceId});
    throw err;
  }
}
