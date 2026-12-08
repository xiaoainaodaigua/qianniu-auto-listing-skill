const D='.next-drawer[role="dialog"]';
const F='#sell-field-sizeMapping';
const DEFAULT_COLS=['上胸围','下胸围','上下胸围差'];
const err=c=>Object.assign(new Error(c),{code:c});

export function validateUniversalSizeChart(sizeChart){
  if(!sizeChart||sizeChart.status!=='complete'||!Array.isArray(sizeChart.rows)||!sizeChart.rows.length){
    throw err('SIZE_CHART_INCOMPLETE');
  }
  const cols=Array.isArray(sizeChart.columns)&&sizeChart.columns.length>=1?sizeChart.columns:DEFAULT_COLS;
  const rangeFlags=Array.isArray(sizeChart.rangeFlags)&&sizeChart.rangeFlags.length===cols.length
    ?sizeChart.rangeFlags.map(Boolean)
    :cols.map(()=>true);
  const expected=sizeChart.rows.map(r=>{
    if(!r?.size)throw err('SIZE_CHART_ROW_INVALID:'+JSON.stringify(r));
    let vals=null;
    if(Array.isArray(r.values)&&r.values.length===cols.length){
      vals=r.values.map(v=>Array.isArray(v)?v:[v]);
    }else if(cols.length===3&&Array.isArray(r.upperBust)&&Array.isArray(r.underbust)&&Array.isArray(r.difference)){
      vals=[r.upperBust,r.underbust,r.difference];
    }else if(cols.length===3&&Array.isArray(r.heightCm)&&Array.isArray(r.weightKg)&&Array.isArray(r.waistCm)){
      vals=[r.heightCm,r.weightKg,r.waistCm];
    }else if(cols.length===3&&Array.isArray(r.heightCm)&&Array.isArray(r.weightKg)&&Array.isArray(r.bustCm)){
      vals=[r.heightCm,r.weightKg,r.bustCm];
    }else{
      throw err('SIZE_CHART_ROW_INVALID:'+JSON.stringify(r));
    }
    for(let k=0;k<cols.length;k++){
      const wantLen=rangeFlags[k]?2:1;
      if(!Array.isArray(vals[k])||vals[k].length!==wantLen||vals[k].some(n=>!Number.isFinite(Number(n)))){
        throw err('SIZE_CHART_RANGE_MISMATCH:'+r.size);
      }
    }
    return {size:String(r.size).trim(),values:vals.map(v=>v.map(Number))};
  });
  return {cols,rangeFlags,expected};
}

export function inspectUniversalSizeDrawer({drawer,field,cols,sizeOrder,mode='read',expectedChecks=null}){
  const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
  const normCol=s=>String(s||'').replace(/[*()\s（）]|cm|kg/giu,'').trim();
  const all=[...document.querySelectorAll(drawer)].filter(visible);
  const match=all.filter(e=>e.innerText.trimStart().startsWith('商品尺寸信息')&&e.innerText.includes('尺码尺寸表'));
  const challenge=[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(visible)
    .some(e=>/短信验证码|扫码验证|滑块验证|请完成身份验证/u.test(e.innerText));
  const invalidAssistant=[...document.querySelectorAll('[role=menuitem]')].filter(visible)
    .some(e=>e.innerText.includes('设置尺码表')&&e.innerText.includes('必填项未填'));
  if(mode==='saved')return !challenge&&match.length===0&&!invalidAssistant&&visible(document.querySelector(field));
  if(mode==='open')return challenge||match.length===1;
  if(match.length!==1||all.length!==1||challenge){
    if(mode==='ready')return challenge;
    return {challenge,opened:false,inputReady:false,invalidAssistant};
  }
  const d=match[0];
  const thEls=[...d.querySelectorAll('th[label]')];
  const domCols=cols.map(c=>{
    const exact=thEls.find(th=>th.getAttribute('label')===c);
    if(exact)return exact.getAttribute('label');
    const nc=normCol(c);
    const fuzzy=thEls.find(th=>normCol(th.getAttribute('label'))===nc||normCol(th.innerText)===nc);
    return fuzzy?fuzzy.getAttribute('label'):c;
  });
  const checked=domCols.map(c=>{
    const box=d.querySelectorAll('th[label="'+c+'"] input[type=checkbox]');
    return box.length===1?box[0].checked:null;
  });
  const rows=[...d.querySelectorAll('tbody tr')].map(tr=>{
    const label=tr.querySelector('td[label="尺寸"]')?.innerText.trim();
    const row=tr.querySelector('td[label="尺寸"]')?.getAttribute('data-next-table-row');
    return {
      label,
      row,
      values:domCols.map(c=>[...tr.querySelectorAll('td[label="'+c+'"] input:not([type=hidden])')]
        .map(i=>visible(i)&&!i.disabled&&!i.readOnly?i.value:null)),
    };
  });
  const footer=[...d.querySelectorAll('.drawer-with-footer-footer > button.next-btn-primary')].filter(visible);
  const btn=footer[0];
  const normLabel=s=>String(s||'').match(/^(XXXL|XXL|XL|XS|S|M|L)(?:\(|（|$)/u)?.[1]??String(s||'').trim();
  const inputReady=checked.length===cols.length&&checked.every(x=>typeof x==='boolean')&&rows.length===sizeOrder.length&&
    rows.every((r,i)=>normLabel(r.label)===sizeOrder[i]&&r.row===String(i)&&r.values.length===domCols.length&&
      r.values.every((inputs,j)=>inputs.length===(checked[j]?2:1)&&inputs.every(v=>typeof v==='string')));
  if(mode==='ready')return inputReady&&(!expectedChecks||checked.every((value,i)=>value===expectedChecks[i]));
  return {
    challenge,
    opened:true,
    inputReady,
    domCols,
    checked,
    rows,
    saveReady:footer.length===1&&btn.innerText.trim()==='保存'&&btn.type==='button'&&!btn.disabled,
    errors:[...d.querySelectorAll('[role=alert],.size-table-item-cell.next-error,.next-form-item-error')]
      .filter(visible).map(x=>x.innerText.trim()).filter(Boolean),
  };
}

/**
 * Style-agnostic size chart drawer filler & saver.
 * Only clicks the size drawer's own "保存" button — never product-level save.
 */
export async function applyUniversalSizeChart({p,task,assertScope=async()=>{},sizeChart,approval,clock=Date.now}){
  if(approval!=='save-size-drawer-only')throw err('SIZE_DRAWER_SAVE_APPROVAL_REQUIRED');
  const {cols,rangeFlags:desired,expected}=validateUniversalSizeChart(sizeChart);
  const sizeOrder=expected.map(e=>e.size);
  const started=clock();
  const opts={drawer:D,field:F,cols,sizeOrder};
  const read=()=>p.evaluate(inspectUniversalSizeDrawer,opts);
  const readGuard=async(expectedChecks=null)=>{
    const matches=s=>s.opened&&s.inputReady===true&&(!expectedChecks||s.checked.every((v,i)=>v===expectedChecks[i]));
    const stopForVerification=async state=>{if(state.challenge){await task.handOff();throw err('VERIFICATION_REQUIRED');}};
    let s=await read();
    await stopForVerification(s);
    if(matches(s))return s;
    let waitError;
    try{await p.waitForFunction(inspectUniversalSizeDrawer,{...opts,mode:'ready',expectedChecks},{timeout:5000});}
    catch(e){waitError=e;}
    s=await read();
    await stopForVerification(s);
    if(!matches(s)){
      throw Object.assign(err('SIZE_DRAWER_ROWS_NOT_READY'),{
        cause:waitError,
        details:[{visible:s.opened===true,rowCount:s.rows?.length??0,labels:s.rows?.map(r=>r.label??null)??[],checks:s.checked??[]}],
      });
    }
    return s;
  };

  await assertScope();
  const prev=await read();
  if(prev.challenge){await task.handOff();throw err('VERIFICATION_REQUIRED');}
  if(!prev.opened){
    const entry=await p.evaluate(f=>[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&b.innerText.trim()==='填写尺码表').map(b=>b.closest(f)!==null),F);
    if(entry.length!==1||!entry[0])throw err('SIZE_DRAWER_ENTRY_UNVERIFIED');
    await p.click('loc=role:button[name="填写尺码表"]',{label:'打开尺码表弹窗',timeout:4500});
  }

  let s=await readGuard();
  const domCols=Array.isArray(s.domCols)&&s.domCols.length===cols.length?s.domCols:cols;
  for(let k=0;k<domCols.length;k++){
    if(s.checked[k]!==desired[k]){
      if(s.rows.some(r=>r.values[k].some(x=>x!=='')))throw err('SIZE_RANGE_CHANGE_WOULD_REPLACE_VALUE');
      const next=s.checked.slice();
      next[k]=desired[k];
      await assertScope();
      await p.click('loc=css:'+D+' th[label="'+domCols[k]+'"] label.range-checkbox',{label:'切换尺码区间:'+domCols[k],timeout:3500});
      s=await readGuard(next);
    }
  }

  const blanks=s.rows.flatMap((r,i)=>r.values.flatMap((vals,col)=>{
    const data=expected[i].values[col];
    if(vals.length!==data.length||vals.some((v,n)=>v===null||(v!==''&&Number(v)!==data[n]))){
      throw err('SIZE_EXISTING_VALUE_CONFLICT');
    }
    return vals.flatMap((v,n)=>v===''?[{i,col,n,value:data[n]}]:[]);
  }));

  await assertScope();
  for(const b of blanks){
    const q='loc=css:'+D+' td[label="'+domCols[b.col]+'"][data-next-table-row="'+b.i+'"] input:not([type=hidden]) >> nth='+b.n;
    await p.fill(q,String(b.value));
  }
  const last=blanks.at(-1);
  if(last){
    await p.press('loc=css:'+D+' td[label="'+domCols[last.col]+'"][data-next-table-row="'+last.i+'"] input:not([type=hidden]) >> nth='+last.n,'Tab');
  }

  await assertScope();
  let done=await readGuard(desired);
  if(!done.errors.length&&done.checked.every((x,i)=>x===desired[i])){
    const remaining=done.rows.flatMap((r,i)=>r.values.flatMap((vals,col)=>
      vals.length===expected[i].values[col].length
        ?vals.flatMap((v,n)=>v===''?[{i,col,n,value:expected[i].values[col][n]}]:[])
        :[]
    ));
    if(remaining.length>0){
      await assertScope();
      for(const b of remaining){
        const q='loc=css:'+D+' td[label="'+domCols[b.col]+'"][data-next-table-row="'+b.i+'"] input:not([type=hidden]) >> nth='+b.n;
        await p.fill(q,String(b.value));
      }
      const retryLast=remaining.at(-1);
      await p.press('loc=css:'+D+' td[label="'+domCols[retryLast.col]+'"][data-next-table-row="'+retryLast.i+'"] input:not([type=hidden]) >> nth='+retryLast.n,'Tab');
      await assertScope();
      done=await readGuard(desired);
    }
  }
  if(done.errors.length||!done.saveReady||done.checked.some((x,i)=>x!==desired[i])||
    done.rows.some((r,i)=>r.values.some((v,k)=>v.length!==expected[i].values[k].length||v.some((x,n)=>x===''||Number(x)!==expected[i].values[k][n])))){
    throw err('SIZE_DRAWER_READBACK_MISMATCH');
  }

  try{
    await p.click('loc=css:'+D+' .drawer-with-footer-footer > button.next-btn-primary',{label:'保存尺码表弹窗',timeout:4500});
    await p.waitForFunction(inspectUniversalSizeDrawer,{...opts,mode:'saved'},{timeout:5500});
  }catch(e){
    throw Object.assign(err('SIZE_DRAWER_SAVE_OUTCOME_UNKNOWN_NO_REPEAT'),{cause:e});
  }

  return {
    saved:true,
    source:sizeChart.source,
    rowCount:expected.length,
    rangeFlags:desired,
    elapsedMs:clock()-started,
  };
}
