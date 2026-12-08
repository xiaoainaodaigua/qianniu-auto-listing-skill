import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE=path.dirname(fileURLToPath(import.meta.url));
const VAULT_ROOT=path.resolve(HERE,'../../..');
const AUTH_OUT=path.join(VAULT_ROOT,'98_Temp/store-authorized-categories.json');
const SIMILAR_OUT=path.join(VAULT_ROOT,'98_Temp/ambiguous-similar-lookup.json');

const wait=ms=>new Promise(r=>setTimeout(r,ms));

export async function runStoreAndSimilarProbe({taskSpace},{keywords=null}={}){
  const ts=new Date().toISOString().slice(11,19).replace(/:/g,'');
  const spaceName=`店铺授权类目与相似款反查 ${ts}`;
  const t=await taskSpace(spaceName);
  const p=t.page('p1');

  const searchTerms=Array.isArray(keywords)&&keywords.length?keywords:[
    '套装',
    '蕾丝套装',
    '运动套装',
    '鲨鱼裤',
    '防晒',
    'T恤',
    '打底衫',
    '收腹裤',
    '聚拢内衣',
    '除菌皂',
  ];

  const authorizedLeaves=[];
  const level1List=[];
  const similarResults=[];

  try{
    await p.goto('https://sell.publish.tmall.com/tmall/ai/category.htm',{waitUntil:'domcontentloaded',timeout:25000});
    await p.waitForSelector('loc=css:input[placeholder*="类目"],input[placeholder*="输入"]', {state:'visible',timeout:15000}).catch(()=>{});
    await wait(1200);
    const curUrl=await p.url().catch(()=>'');
    if(curUrl.includes('login')||curUrl.includes('passport')){
      throw new Error('QIANNIU_LOGIN_REQUIRED');
    }

    // 1. Probe authorized category tree columns
    const colInfo=await p.evaluate(()=>{
      const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none';
      const uls=[...document.querySelectorAll('ul,[role="listbox"],.category-list,.cate-list')].filter(vis);
      // Group visible scrollable category columns by left x position
      const cols=uls
        .map(u=>({el:u,rect:u.getBoundingClientRect(),items:[...u.querySelectorAll('li,[role="option"]')].filter(vis)}))
        .filter(c=>c.items.length>0&&c.rect.width>80&&c.rect.height>80)
        .sort((a,b)=>a.rect.left-b.rect.left);
      return cols.map((c,idx)=>({
        idx,
        left:Math.round(c.rect.left),
        count:c.items.length,
        sample:c.items.slice(0,5).map(i=>(i.innerText||'').replace(/\s+/g,' ').trim()),
      }));
    });

    const readCols=async()=>{
      return p.evaluate(()=>{
        const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none';
        const uls=[...document.querySelectorAll('ul,[role="listbox"],.category-list,.cate-list')].filter(vis);
        const cols=uls
          .map(u=>({el:u,rect:u.getBoundingClientRect(),items:[...u.querySelectorAll('li,[role="option"]')].filter(vis)}))
          .filter(c=>c.items.length>0&&c.rect.width>80&&c.rect.height>80)
          .sort((a,b)=>a.rect.left-b.rect.left);
        return cols.map((c,colIdx)=>c.items.map((item,itemIdx)=>{
          const txt=(item.innerText||'').replace(/\s+/g,' ').trim();
          const hasArrow=!!item.querySelector('svg,[class*="arrow"],[class*="right"],i')||txt.includes('>');
          const disabled=item.classList.contains('disabled')||item.getAttribute('aria-disabled')==='true'||getComputedStyle(item).color==='rgb(153, 153, 153)';
          return {colIdx,itemIdx,text:txt.replace(/\s*>\s*$/,'').trim(),hasArrow,disabled};
        }));
      });
    };

    const clickColItem=async(colIdx,itemIdx)=>{
      return p.evaluate(({cIdx,iIdx})=>{
        const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).display!=='none';
        const uls=[...document.querySelectorAll('ul,[role="listbox"],.category-list,.cate-list')].filter(vis);
        const cols=uls
          .map(u=>({el:u,rect:u.getBoundingClientRect(),items:[...u.querySelectorAll('li,[role="option"]')].filter(vis)}))
          .filter(c=>c.items.length>0&&c.rect.width>80&&c.rect.height>80)
          .sort((a,b)=>a.rect.left-b.rect.left);
        const target=cols[cIdx]?.items?.[iIdx];
        if(!target)return false;
        target.scrollIntoView({block:'center',behavior:'instant'});
        target.click();
        return true;
      },{cIdx:colIdx,iIdx:itemIdx});
    };

    const readSelectedPath=async()=>{
      return p.evaluate(()=>{
        const txt=document.body?.innerText||'';
        const m=txt.match(/已选[：:]\s*([^\n]+)/);
        return m?m[1].trim():null;
      }).catch(()=>null);
    };

    const initialCols=await readCols();
    if(initialCols.length>0){
      for(let i1=0;i1<initialCols[0].length;i1++){
        const l1=initialCols[0][i1];
        if(!l1.text||l1.disabled)continue;
        level1List.push(l1.text);
        await clickColItem(0,i1);
        await wait(450);
        const colsAfter1=await readCols();
        if(colsAfter1.length<2){
          const sel=await readSelectedPath();
          authorizedLeaves.push({path:[l1.text],selectedText:sel});
          continue;
        }
        const l2Items=colsAfter1[1]||[];
        for(let i2=0;i2<l2Items.length;i2++){
          const l2=l2Items[i2];
          if(!l2.text||l2.disabled)continue;
          await clickColItem(1,i2);
          await wait(350);
          const colsAfter2=await readCols();
          const l3Items=colsAfter2[2]||[];
          // Check if column 3 exists and its items belong to this selection (if col 2 had arrow or col 3 appeared)
          if(colsAfter2.length>=3&&l3Items.length>0&&l2.hasArrow){
            for(let i3=0;i3<l3Items.length;i3++){
              const l3=l3Items[i3];
              if(!l3.text||l3.disabled)continue;
              await clickColItem(2,i3);
              await wait(200);
              const sel=await readSelectedPath();
              authorizedLeaves.push({path:[l1.text,l2.text,l3.text],selectedText:sel});
            }
          }else{
            const sel=await readSelectedPath();
            authorizedLeaves.push({path:[l1.text,l2.text],selectedText:sel});
          }
        }
      }
    }

    fs.writeFileSync(AUTH_OUT,JSON.stringify({
      probedAt:new Date().toISOString(),
      colInfo,
      level1List,
      leafCount:authorizedLeaves.length,
      authorizedLeaves,
    },null,2),'utf8');
    console.log(JSON.stringify({stage:'authorizedTreeDone',level1Count:level1List.length,leafCount:authorizedLeaves.length}));

    // 2. Lookup similar items in "我的商品" tab for each ambiguous term
    for(const term of searchTerms){
      const entry={term,categoryMatches:[],myProducts:[],resolvedSamples:[]};
      try{
        await p.goto('https://sell.publish.tmall.com/tmall/ai/category.htm',{waitUntil:'domcontentloaded',timeout:20000});
        await wait(900);
        const searchInp=await p.evaluate(()=>{
          const vis=e=>!!e&&e.getClientRects().length>0;
          const inps=[...document.querySelectorAll('input[placeholder*="搜索"],input[placeholder*="输入商品名称"],input[placeholder*="类目"]')].filter(vis);
          if(!inps.length)return null;
          inps[0].setAttribute('data-qnv3-cat-search','1');
          return '[data-qnv3-cat-search="1"]';
        });
        if(!searchInp){
          entry.error='SEARCH_INPUT_NOT_FOUND';
          similarResults.push(entry);
          continue;
        }
        await p.fill(`loc=css:${searchInp}`,term);
        await wait(200);
        const clickedSearch=await p.evaluate(()=>{
          const vis=e=>!!e&&e.getClientRects().length>0;
          const btn=[...document.querySelectorAll('button')].filter(vis).find(b=>(b.innerText||'').trim()==='搜索');
          if(btn){btn.click();return true;}
          return false;
        });
        if(!clickedSearch)await p.press(`loc=css:${searchInp}`,'Enter').catch(()=>{});
        await wait(1600);

        // Grab authorized category matches from "类目" tab if visible
        await p.evaluate(()=>{
          const vis=e=>!!e&&e.getClientRects().length>0;
          const tab=[...document.querySelectorAll('[role="tab"],.next-tabs-tab,.ant-tabs-tab,div,span')].filter(vis).find(e=>(e.innerText||'').trim()==='类目');
          tab?.click();
        }).catch(()=>{});
        await wait(500);
        entry.categoryMatches=await p.evaluate(()=>{
          const vis=e=>!!e&&e.getClientRects().length>0;
          const rows=[...document.querySelectorAll('li,div')].filter(vis)
            .map(e=>(e.innerText||'').replace(/\s+/g,' ').trim())
            .filter(t=>t.includes('>>')&&t.length<120&&!t.includes('当前店铺无'));
          return [...new Set(rows)].slice(0,15);
        }).catch(()=>[]);

        // Switch to "我的商品" tab
        const switched=await p.evaluate(()=>{
          const vis=e=>!!e&&e.getClientRects().length>0;
          const tab=[...document.querySelectorAll('[role="tab"],.next-tabs-tab,.ant-tabs-tab,div,span,a')].filter(vis).find(e=>(e.innerText||'').trim()==='我的商品');
          if(tab){tab.click();return true;}
          return false;
        }).catch(()=>false);
        await wait(1200);

        if(switched){
          const cards=await p.evaluate(()=>{
            const vis=e=>!!e&&e.getClientRects().length>0;
            const btns=[...document.querySelectorAll('button,a')].filter(vis).filter(b=>(b.innerText||'').trim()==='发布');
            return btns.slice(0,8).map((b,idx)=>{
              b.setAttribute('data-qnv3-pub-btn',String(idx));
              let card=b.parentElement;
              for(let k=0;k<5&&card;k++){
                if((card.innerText||'').includes('¥')||(card.innerText||'').includes('参考价')||(card.innerText||'').length>30)break;
                card=card.parentElement;
              }
              const txt=(card?.innerText||'').replace(/\s+/g,' ').trim();
              return {idx,text:txt.slice(0,140),href:b.getAttribute('href')||null};
            });
          }).catch(()=>[]);
          entry.myProducts=cards;

          // Resolve catId from first 2 product cards cleanly
          for(let cIdx=0;cIdx<Math.min(2,cards.length);cIdx++){
            const c=cards[cIdx];
            if(c.href&&c.href.includes('catId=')){
              const m=c.href.match(/catId=(\d+)/);
              entry.resolvedSamples.push({title:c.text,catId:m?.[1]||null,source:'href'});
              continue;
            }
            const beforePages=t.pages?t.pages().length:1;
            const beforeUrl=await p.url().catch(()=>'');
            await p.click(`loc=css:[data-qnv3-pub-btn="${c.idx}"]`,{timeout:3500,label:`打开相似款:${term}:${cIdx}`}).catch(()=>{});
            await wait(2500);
            const allPages=t.pages?t.pages():[p];
            if(allPages.length>beforePages){
              const newPage=allPages[allPages.length-1];
              await newPage.waitForFunction(()=>location.href.includes('publish.htm')||location.href.includes('catId='),null,{timeout:8000}).catch(()=>{});
              const u=await newPage.url().catch(()=>'');
              const catText=await newPage.evaluate(()=>{
                const els=[...document.querySelectorAll('.category-path,.next-breadcrumb,[class*="category"]')];
                return (els.map(e=>(e.innerText||'').trim()).find(x=>x.includes('>')||x.includes('»'))||
                  (document.body?.innerText||'').split('\n').find(l=>l.includes('>>')||l.includes('当前类目'))||'').trim();
              }).catch(()=>'');
              const m=u.match(/catId=(\d+)/);
              entry.resolvedSamples.push({title:c.text,catId:m?.[1]||null,categoryPathText:catText||null,url:u.slice(0,180),source:'newTab'});
              await newPage.close().catch(()=>{});
            }else{
              const u=await p.url().catch(()=>'');
              if(u!==beforeUrl&&u.includes('catId=')){
                const m=u.match(/catId=(\d+)/);
                const catText=await p.evaluate(()=>{
                  const els=[...document.querySelectorAll('.category-path,.next-breadcrumb,[class*="category"]')];
                  return (els.map(e=>(e.innerText||'').trim()).find(x=>x.includes('>')||x.includes('»'))||'').trim();
                }).catch(()=>'');
                entry.resolvedSamples.push({title:c.text,catId:m?.[1]||null,categoryPathText:catText||null,url:u.slice(0,180),source:'sameTab'});
                await p.goto('https://sell.publish.tmall.com/tmall/ai/category.htm',{waitUntil:'domcontentloaded',timeout:20000});
                await wait(900);
                // Re-search to inspect next card if needed
                break;
              }
            }
          }
        }
      }catch(e){
        entry.error=String(e?.message||e);
      }
      similarResults.push(entry);
      console.log(JSON.stringify({stage:'similarTermDone',term,catMatches:entry.categoryMatches.length,myProducts:entry.myProducts.length,resolved:entry.resolvedSamples.map(s=>({catId:s.catId,catText:s.categoryPathText}))}));
    }

    fs.writeFileSync(SIMILAR_OUT,JSON.stringify({
      probedAt:new Date().toISOString(),
      termsCount:similarResults.length,
      results:similarResults,
    },null,2),'utf8');

    return {
      authorizedLeafCount:authorizedLeaves.length,
      similarTermsCount:similarResults.length,
      authOut:AUTH_OUT,
      similarOut:SIMILAR_OUT,
    };
  }finally{
    await t.finish().catch(()=>t.close?.()).catch(()=>{});
  }
}
