import {parseErpSpec} from './erp-v3.mjs';
import {normalizeSubWarehouseActual,readSubWarehouseSingleStock} from './v3-erp-single-stock.mjs';
import {readComboPageStock} from './v3-erp-combo-reader.mjs';

function parseSpecLoose(specRaw){
  const parsed=parseErpSpec(specRaw);
  let size=parsed.size;
  const frontSize=String(specRaw||'').match(/[;；]\s*(XXXL|XXL|XL|XS|S|M|L)\s*\(/u);
  if(frontSize)size=frontSize[1];
  return {color:parsed.color,size};
}

const COMBO_ROW_RE=/(?:[2-9二两三四五六七八九十]\s*[件条双盒套]装|多件装|组合装)/u;

function escapeRe(str){
  return String(str).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
}

/**
 * Match a combo ERP row's `style` against `expectedStyle`, allowing common
 * combo naming aliases (e.g. `SS1001` for `S1001`, `ZHS1001`, `S1001-2`, `S1001*2`)
 * while rejecting cross-style or digit-extended codes (`S10011`, `S1001+S1002`, `AS1001`).
 */
export function isComboStyleMatch(rowStyle,expectedStyle){
  const row=String(rowStyle??'').trim().toUpperCase();
  const exp=String(expectedStyle??'').trim().toUpperCase();
  if(!row||!exp)return false;
  if(row===exp)return true;

  const singlePrefixMatch=exp.match(/^([A-Z])(\d+[A-Z0-9-]*)$/);
  const core=singlePrefixMatch
    ? `${escapeRe(singlePrefixMatch[1])}{1,3}${escapeRe(singlePrefixMatch[2])}`
    : escapeRe(exp);

  const prefix='(?:(?:ZH|ZUHE|CB)[-_]?)?';
  const suffix=`(?:[-_](?:ZH|ZUHE|[2-9]\\d*[A-Z套条件双盒]?)|[*X×][2-9]\\d*|(?:\\+${core})+|(?:ZH|ZUHE))?`;
  const re=new RegExp(`^${prefix}${core}${suffix}$`,'u');
  return re.test(row);
}

function inferComboPackCount(color,name,specRaw){
  const colorParts=String(color||'').split(/[+＋]/u).map(s=>s.trim()).filter(Boolean);
  if(colorParts.length>=2)return colorParts.length;
  const text=`${specRaw||''} ${name||''}`;
  const digitMatch=text.match(/([2-9]|10)\s*[件条双盒套]装|([2-9]|10)\s*[套条双盒件]/u);
  if(digitMatch)return Number(digitMatch[1]||digitMatch[2]);
  const cnMap={二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10};
  const cnMatch=text.match(/([二两三四五六七八九十])\s*[件条双盒套]/u);
  if(cnMatch&&cnMap[cnMatch[1]])return cnMap[cnMatch[1]];
  return null;
}

/**
 * Filter sub-warehouse rows for a multi-pack / combo style code (`expectedStyle`),
 * clamping negative stock to 0 while keeping `rawAvailable` for auditability.
 */
export function filterMultiPackSubWarehouseRows(rawRows,{expectedStyle,validColors=null,validSizes=null,packCount=null,allowComboStyleAlias=true}={}){
  if(typeof expectedStyle!=='string'||!expectedStyle.trim())throw new Error('ERP_UNIFIED_EXPECTED_STYLE_REQUIRED');
  if(!Array.isArray(rawRows))throw new Error('ERP_UNIFIED_ROWS_REQUIRED');
  const style=expectedStyle.trim();
  const colorSet=validColors?new Set(validColors):null;
  const sizeSet=validSizes?new Set(validSizes):null;

  const rows=[];
  const excludedRows=[];
  const seen=new Map();

  for(const r of rawRows){
    const rowStyle=String(r?.style??'').trim();
    const code=String(r?.code??'').trim();
    const name=String(r?.name??'').trim();
    const specRaw=String(r?.spec??'').trim();
    if(!code||!rowStyle)continue;

    const styleMatched=allowComboStyleAlias
      ? isComboStyleMatch(rowStyle,style)
      : rowStyle.toUpperCase()===style.toUpperCase();
    if(!styleMatched){
      excludedRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'style-mismatch'});
      continue;
    }

    const isCombo=code.includes('+')||specRaw.includes('+')||specRaw.includes('＋')||COMBO_ROW_RE.test(`${name} ${specRaw}`);
    if(!isCombo){
      excludedRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'single-pack-excluded-in-combo-mode'});
      continue;
    }

    let parsedSpec;
    try{
      parsedSpec=parseSpecLoose(specRaw);
    }catch{
      excludedRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'spec-unparseable'});
      continue;
    }

    const {color,size}=parsedSpec;
    if(Number.isInteger(packCount)&&packCount>=2){
      const detectedCount=inferComboPackCount(color,name,specRaw);
      if(detectedCount!==null&&detectedCount!==packCount){
        excludedRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'pack-count-mismatch',detectedCount});
        continue;
      }
    }
    if(colorSet&&!colorSet.has(color)){
      excludedRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'color-outside-scope'});
      continue;
    }
    if(sizeSet&&!sizeSet.has(size)){
      excludedRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'size-outside-scope'});
      continue;
    }

    const stock=normalizeSubWarehouseActual(r?.actual);
    const key=`${color}|${size}`;
    if(seen.has(key)){
      const prev=seen.get(key);
      if(prev.code!==code||prev.available!==stock.available){
        throw new Error(`ERP_UNIFIED_DUPLICATE_CONFLICT:${key}:${prev.code}/${code}`);
      }
      continue;
    }

    const row={
      style:rowStyle,
      code,
      name,
      spec:specRaw,
      color,
      size,
      available:stock.available,
      rawAvailable:stock.rawAvailable,
      clampedNegativeStock:stock.clampedNegativeStock,
      packKind:'combo',
    };
    seen.set(key,row);
    rows.push(row);
  }

  const clampedCount=rows.filter(r=>r.clampedNegativeStock).length;
  return {
    rows,
    excludedRows,
    matchedStyles:[...new Set(rows.map(r=>r.style))],
    clampedCount,
    totalAvailable:rows.reduce((sum,r)=>sum+r.available,0),
  };
}

function assertWarehouseVerified(res){
  if(!res||res.warehouseVerified!==true){
    throw new Error('ERP_WAREHOUSE_UNVERIFIED');
  }
}

/**
 * Unified read-only ERP stock reader supporting both single-pack and combo-pack
 * with automatic sub-warehouse fallback when combo-page has no rows.
 */
export async function readUnifiedErpStock(erpPage,{
  task=null,
  queryStyle,
  packMode='single',
  packCount=null,
  warehouseName,
  validColors=null,
  validSizes=null,
  assertControl=async()=>{},
  report=()=>{},
  timeoutMs=28000,
  comboReader=readComboPageStock,
  subWarehouseReader=readSubWarehouseSingleStock,
  subWarehouseRawReader=subWarehouseReader,
}={}){
  if(typeof queryStyle!=='string'||!queryStyle.trim())throw new Error('ERP_UNIFIED_QUERY_STYLE_REQUIRED');
  if(!['single','combo'].includes(packMode))throw new Error('ERP_UNIFIED_PACK_MODE_INVALID:'+packMode);

  await assertControl();

  if(packMode==='single'){
    const res=await subWarehouseReader(erpPage,{
      task,
      queryStyle,
      warehouseName,
      validColors,
      validSizes,
      assertControl,
      report,
      timeoutMs,
    });
    assertWarehouseVerified(res);
    return {
      ...res,
      packMode:'single',
      sourceTab:'sub-warehouse-single',
    };
  }

  // Combo mode: try combo page first, fall back to sub-warehouse if empty/missing
  let comboExcludedRows=[];
  if(typeof comboReader==='function'){
    try{
      const comboRes=await comboReader(erpPage,{
        task,
        queryStyle,
        warehouseName,
        validColors,
        validSizes,
        packCount,
        assertControl,
        report,
        timeoutMs,
      });
      if(comboRes){
        assertWarehouseVerified(comboRes);
        const filtered=Array.isArray(comboRes.rows)&&comboRes.rows.length>0&&!Array.isArray(comboRes.rawRows)
          ? {rows:comboRes.rows,excludedRows:comboRes.excludedRows||[],clampedCount:comboRes.clampedCount||0,totalAvailable:comboRes.totalAvailable??comboRes.rows.reduce((s,r)=>s+r.available,0)}
          : filterMultiPackSubWarehouseRows(comboRes.rawRows||comboRes.rows||[],{
              expectedStyle:queryStyle,
              validColors,
              validSizes,
              packCount,
            });
        if(filtered.rows.length>0){
          return {
            ...comboRes,
            ...filtered,
            packMode:'combo',
            sourceTab:'combo-page',
          };
        }
        comboExcludedRows=filtered.excludedRows||[];
      }
      report({stage:'erp-unified',event:'combo-page-empty-fallback',queryStyle});
    }catch(err){
      if(err?.message==='ERP_WAREHOUSE_UNVERIFIED'||err?.message==='VERIFICATION_REQUIRED'||err?.message==='ERP_LOGIN_REQUIRED')throw err;
      report({stage:'erp-unified',event:'combo-page-fallback',reason:err?.message||String(err)});
    }
  }

  if(typeof subWarehouseRawReader==='function'){
    const rawRes=await subWarehouseRawReader(erpPage,{
      task,
      queryStyle,
      warehouseName,
      assertControl,
      report,
      timeoutMs,
    });
    assertWarehouseVerified(rawRes);
    const filtered=filterMultiPackSubWarehouseRows(rawRes.rawRows||[],{
      expectedStyle:queryStyle,
      validColors,
      validSizes,
      packCount,
    });
    const combinedExcluded=[...comboExcludedRows,...(filtered.excludedRows||[])];
    return {
      ...rawRes,
      ...filtered,
      rawRowCount:(rawRes.rawRowCount??rawRes.rawRows?.length??0)+comboExcludedRows.length,
      excludedRows:combinedExcluded,
      packMode:'combo',
      sourceTab:'sub-warehouse-combo-fallback',
    };
  }

  throw new Error('ERP_UNIFIED_COMBO_NO_FALLBACK_READER');
}
