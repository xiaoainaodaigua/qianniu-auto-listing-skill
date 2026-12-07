import {parseErpSpec} from './erp-v3.mjs';
import {normalizeSubWarehouseActual,readSubWarehouseSingleStock} from './v3-erp-single-stock.mjs';

function parseSpecLoose(specRaw){
  const parsed=parseErpSpec(specRaw);
  let size=parsed.size;
  const frontSize=String(specRaw||'').match(/[;；]\s*(XXXL|XXL|XL|XS|S|M|L)\s*\(/u);
  if(frontSize)size=frontSize[1];
  return {color:parsed.color,size};
}

/**
 * Filter sub-warehouse rows for a multi-pack / combo style code (`expectedStyle`),
 * clamping negative stock to 0 while keeping `rawAvailable` for auditability.
 */
export function filterMultiPackSubWarehouseRows(rawRows,{expectedStyle,validColors=null,validSizes=null}={}){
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

    if(rowStyle!==style){
      excludedRows.push({style:rowStyle,code,name,spec:specRaw,actual:r?.actual??null,reason:'style-mismatch'});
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
  warehouseName,
  validColors=null,
  validSizes=null,
  assertControl=async()=>{},
  report=()=>{},
  timeoutMs=28000,
  comboReader=null,
  subWarehouseReader=readSubWarehouseSingleStock,
  subWarehouseRawReader=null,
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
  if(typeof comboReader==='function'){
    try{
      const comboRes=await comboReader(erpPage,{
        task,
        queryStyle,
        warehouseName,
        validColors,
        validSizes,
        assertControl,
        report,
        timeoutMs,
      });
      if(comboRes&&Array.isArray(comboRes.rows)&&comboRes.rows.length>0){
        assertWarehouseVerified(comboRes);
        return {
          ...comboRes,
          packMode:'combo',
          sourceTab:'combo-page',
        };
      }
      report({stage:'erp-unified',event:'combo-page-empty-fallback',queryStyle});
    }catch(err){
      if(err?.message==='ERP_WAREHOUSE_UNVERIFIED'||err?.message==='VERIFICATION_REQUIRED')throw err;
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
    });
    return {
      ...rawRes,
      ...filtered,
      packMode:'combo',
      sourceTab:'sub-warehouse-combo-fallback',
    };
  }

  throw new Error('ERP_UNIFIED_COMBO_NO_FALLBACK_READER');
}
