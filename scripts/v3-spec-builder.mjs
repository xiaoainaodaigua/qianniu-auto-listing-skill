import {styleKey} from './v3-core.mjs';
import {parseStyleAliases,inferCategoryProfile} from './v3-category-schema.mjs';
import {matchAttributesAgainstSchema,buildConfidenceReport} from './v3-attribute-matcher.mjs';

const STANDARD_BODY_CHART=Object.freeze({
  S:{heightCm:[150,158],weightKg:[40,47.5],waistCm:[58,64],bustCm:[78,84]},
  M:{heightCm:[155,163],weightKg:[45,57.5],waistCm:[62,70],bustCm:[82,88]},
  L:{heightCm:[160,168],weightKg:[57.5,70],waistCm:[70,78],bustCm:[86,92]},
  XL:{heightCm:[165,173],weightKg:[70,82.5],waistCm:[78,86],bustCm:[90,96]},
  XXL:{heightCm:[168,176],weightKg:[82.5,95],waistCm:[86,94],bustCm:[94,100]},
  XXXL:{heightCm:[170,178],weightKg:[95,105],waistCm:[94,102],bustCm:[98,104]},
});

const CUP_DIFF_MAP=Object.freeze({
  A:[9,11],
  AB:[10,13],
  B:[11,13],
  BC:[13,15],
  C:[14,16],
  CD:[15,18],
  D:[17,19],
  ABC:[10,16],
});

const text=v=>typeof v==='string'?v.trim():'';

function parsePriceNum(v){
  if(typeof v==='number'&&Number.isFinite(v))return v;
  const m=String(v??'').match(/(\d+(?:\.\d+)?)/u);
  return m?Number(m[1]):null;
}

function parseSizeRemarks(raw){
  const out={};
  const lines=Array.isArray(raw)?raw:String(raw??'').split(/\r?\n/u);
  for(const line of lines){
    const s=line.trim();
    if(!s)continue;
    const m1=s.match(/^(\d{3}\/\d{2,3})\s*\(\s*(XXXL|XXL|XL|XS|S|M|L)\s*\)$/iu);
    if(m1){out[m1[2].toUpperCase()]=`${m1[1]}(${m1[2].toUpperCase()})`;continue;}
    const m2=s.match(/^(XXXL|XXL|XL|XS|S|M|L)\s*[:：]\s*(\d{3}\/\d{2,3})$/iu);
    if(m2){out[m2[1].toUpperCase()]=`${m2[2]}(${m2[1].toUpperCase()})`;continue;}
  }
  return out;
}

/**
 * Normalize either a primary-table Feishu record (with AI上架资料提取 JSON)
 * or an archive-table Feishu record (flat columns) into a uniform structure.
 */
export function normalizeFeishuRecord(raw={}, {detailCopyText=null}={}){
  const extraCopy=Array.isArray(detailCopyText)?detailCopyText.filter(Boolean).join('\n'):text(detailCopyText);
  let extracted=raw.extracted||null;
  if(!extracted&&typeof raw['AI上架资料提取.输出结果']==='string'){
    const cleaned=raw['AI上架资料提取.输出结果'].replace(/^```(?:json)?\s*|\s*```$/g,'').trim();
    if(cleaned.startsWith('{')){
      try{extracted=JSON.parse(cleaned);}catch{extracted=null;}
    }
  }
  if(extracted){
    const base=extracted['商品基础与销售资料']||{};
    const attrs=extracted['类目专属属性']||{};
    const mat=extracted['材质标签与洗护']||{};
    const copy=extracted['上架文案']||{};
    const sizeInfo=extracted['尺码表与试穿资料']||{};
    const styleRaw=raw.style||raw['必填｜款号']||(Array.isArray(base['原款号'])?base['原款号'].join(' '):base['原款号'])||'';
    const corpus=[
      base['商品名称'],base['款式细节'],base['工艺'],base['功能'],base['穿着场景'],
      attrs['有无钢圈'],attrs['罩杯款式与结构'],attrs['胸垫设计'],attrs['承托结构'],attrs['搭扣设计'],attrs['侧翼设计'],attrs['功能'],
      copy['推荐标题'],copy['导购标题'],...(Array.isArray(copy['商品卖点'])?copy['商品卖点']:[]),
      extraCopy,
    ].filter(Boolean).join('\n');
    const sizeRemarks=parseSizeRemarks(sizeInfo['尺码列表']||[]);
    if(Array.isArray(sizeInfo)){
      for(const row of sizeInfo){
        if(row?.尺码&&row?.规格)sizeRemarks[String(row.尺码).toUpperCase()]=`${row.规格}(${String(row.尺码).toUpperCase()})`;
      }
    }
    return {
      sourceKind:'primary-extracted',
      style:String(raw.style||raw['必填｜款号']||'').trim().toUpperCase()||null,
      styleAliases:parseStyleAliases(styleRaw),
      productName:text(base['商品名称'])||null,
      brand:text(base['品牌'])||null,
      category:text(base['实际叶子类目'])||null,
      tagPrice:parsePriceNum(base['吊牌价']||base['商品售价/吊牌价']),
      salePrice:parsePriceNum(base['实际售价']),
      recommendedTitle:text(copy['推荐标题'])||null,
      guideTitle:text(copy['导购标题'])||null,
      materialText:[mat['面料成分'],mat['里料成分'],mat['侧翼面料成分']].filter(Boolean).join('\n'),
      sizeRemarks,
      feishuSizeInfo:Array.isArray(sizeInfo?.rows)?sizeInfo:null,
      createdDate:null,
      corpus,
      extracted,
      styleRaw,
    };
  }

  // Archive table flat shape
  const corpus=[
    raw['×产品名'],
    raw['卖点'],
    raw['AI采集资料汇总'],
    raw['×材质'],
    raw['分类执行标准'],
    ...(Array.isArray(raw['产品安全类别'])?raw['产品安全类别']:[raw['产品安全类别']]),
    extraCopy,
  ].filter(Boolean).join('\n');

  const brandVal=Array.isArray(raw['品牌'])?raw['品牌'][0]:raw['品牌'];
  const inferredCat=inferCategoryProfile({
    productName:text(raw['×产品名']),
    corpus,
    executionStandard:text(raw['分类执行标准']),
  });
  return {
    sourceKind:'archive-flat',
    style:text(raw['款号']).toUpperCase()||null,
    styleAliases:parseStyleAliases(raw['款号']),
    productName:text(raw['×产品名'])||null,
    brand:text(brandVal)||null,
    category:inferredCat?.label||'文胸',
    categoryProfile:inferredCat,
    tagPrice:parsePriceNum(raw['零售价']),
    salePrice:null,
    recommendedTitle:null,
    guideTitle:null,
    materialText:text(raw['×材质']),
    sizeRemarks:parseSizeRemarks(raw['×尺码']),
    feishuSizeInfo:Array.isArray(raw['工艺尺寸明细'])&&raw['工艺尺寸明细'].length?raw['工艺尺寸明细']:null,
    createdDate:text(raw['建档日期'])||null,
    corpus,
    extracted:null,
    styleRaw:text(raw['款号']),
  };
}

function inferSeason(corpus,createdDate){
  const mYear=corpus.match(/(202[4-9])\s*年?\s*(春季|夏季|秋季|冬季|春夏|秋冬)/u);
  if(mYear){
    const s=mYear[2]==='春夏'?'春季':mYear[2]==='秋冬'?'秋季':mYear[2];
    return {value:`${mYear[1]}年${s}`,confidence:'high',reason:'text-explicit'};
  }
  if(createdDate){
    const dm=createdDate.match(/^(202[4-9])[/-](\d{1,2})/u);
    if(dm){
      const y=dm[1],mo=Number(dm[2]);
      const s=mo>=2&&mo<=4?'春季':mo>=5&&mo<=7?'夏季':mo>=8&&mo<=10?'秋季':'冬季';
      return {value:`${y}年${s}`,confidence:'low',reason:`inferred-from-createdDate:${createdDate}`};
    }
  }
  return null;
}

function extractMaterialTokens(segment){
  if(!segment)return [];
  const known=['莫代尔','锦纶','氨纶','桑蚕丝','棉','粘纤','涤纶'];
  const hits=[];
  for(const tok of known){
    const idx=segment.indexOf(tok);
    if(idx>=0)hits.push({tok,idx});
  }
  return hits.sort((a,b)=>a.idx-b.idx).map(x=>x.tok);
}

function splitMaterialSegments(materialText){
  const s=String(materialText||'');
  const liningMatch=s.match(/里料[：:\s]*([\s\S]*?)(?=(?:面料|侧翼|罩杯)[：:]|$)/u);
  const outerMatch=s.match(/面料[：:\s]*([\s\S]*?)(?=(?:里料|侧翼|罩杯)[：:]|$)/u);
  return {
    outer:outerMatch?outerMatch[1]:s,
    lining:liningMatch?liningMatch[1]:'',
  };
}

/**
 * Derive Qianniu bra category (50008881) attributes from normalized Feishu data + store defaults.
 */
export function deriveBraAttributesFromFeishu(normalized,{storeDefaults={},overrides={}}={}){
  const corpus=String(normalized?.corpus||'');
  const {outer:outerMatText,lining:liningMatText}=splitMaterialSegments(normalized?.materialText);
  const attributes={};
  const provenance={};
  const lowConfidenceFields=[];

  const setAttr=(key,val,source,confidence='high')=>{
    if(val===undefined||val===null||(Array.isArray(val)&&!val.length))return;
    attributes[key]=val;
    provenance[key]={source,confidence};
    if(confidence==='low')lowConfidenceFields.push({key,value:val,source});
  };

  // 1. mall: default 是 unless overridden
  const mallVal=overrides.mall??storeDefaults.mall??'是';
  setAttr('mall',mallVal,overrides.mall?'override':'store-default');

  // 2. wire
  if(overrides.wire)setAttr('wire',overrides.wire,'override');
  else if(/无钢圈|软支撑|软承托|替代钢圈|零束缚/u.test(corpus))setAttr('wire','无','feishu-text');
  else if(/激光无痕|无车缝|一片式/u.test(corpus))setAttr('wire','无','feishu-inferred-from-seamless','low');

  // 3. shoulder
  if(overrides.shoulder)setAttr('shoulder',overrides.shoulder,'override');
  else if(/可拆卸双肩带|可拆肩带/u.test(corpus))setAttr('shoulder','可拆卸双肩带','feishu-text');
  else if(/无肩带/u.test(corpus))setAttr('shoulder','无肩带','feishu-text');
  else if(/固定双肩带/u.test(corpus))setAttr('shoulder','固定双肩带','feishu-text');
  else if(/细肩带|吊带/u.test(corpus))setAttr('shoulder','固定双肩带','feishu-inferred-from-strap','low');

  // 4. cup
  if(overrides.cup)setAttr('cup',overrides.cup,'override');
  else if(/兔耳杯/u.test(corpus))setAttr('cup','兔耳杯','feishu-text');
  else if(/3\/4\s*罩?杯/u.test(corpus))setAttr('cup','3/4','feishu-text');
  else if(/1\/2\s*罩?杯/u.test(corpus))setAttr('cup','1/2','feishu-text');
  else if(/全罩杯/u.test(corpus))setAttr('cup','全罩杯','feishu-text');
  else if(/三角杯/u.test(corpus))setAttr('cup','三角杯','feishu-text');

  // 5. detail (multi)
  if(overrides.detail)setAttr('detail',overrides.detail,'override');
  else{
    const details=[];
    if(/一片式/u.test(corpus))details.push('一片式');
    if(/无痕|激光无痕|无车缝/u.test(corpus))details.push('一片式');
    if(/蕾丝/u.test(corpus))details.push('蕾丝边');
    if(details.length)setAttr('detail',[...new Set(details)],'feishu-text');
  }

  // 6. functions (multi)
  if(overrides.functions)setAttr('functions',overrides.functions,'override');
  else{
    const funcs=[];
    if(/聚拢/u.test(corpus))funcs.push('聚拢');
    if(/收副乳|侧收/u.test(corpus))funcs.push('收副乳');
    if(/防下垂|抗下垂|提拉/u.test(corpus))funcs.push('防下垂');
    if(/美背/u.test(corpus))funcs.push('美背');
    if(/无痕|隐形/u.test(corpus))funcs.push('无痕');
    if(/透气|凉感|舒适/u.test(corpus))funcs.push('舒适');
    if(funcs.length)setAttr('functions',[...new Set(funcs)],'feishu-text');
  }

  // 7. season
  if(overrides.season)setAttr('season',overrides.season,'override');
  else{
    const s=inferSeason(corpus,normalized?.createdDate);
    if(s)setAttr('season',s.value,s.reason,s.confidence);
  }

  // 8. claspRows
  if(overrides.claspRows)setAttr('claspRows',overrides.claspRows,'override');
  else if(/三排两扣|三排扣/u.test(corpus))setAttr('claspRows','后三排搭扣','feishu-text');
  else if(/四排/u.test(corpus))setAttr('claspRows','后四排搭扣','feishu-text');
  else if(/套头|无搭扣/u.test(corpus))setAttr('claspRows','无搭扣','feishu-text');

  // 9. tagPrice
  const tp=overrides.tagPrice??normalized?.tagPrice;
  if(tp)setAttr('tagPrice',String(tp),overrides.tagPrice?'override':'feishu-price');

  // 10. Fabric & lining materials from ×材质
  if(overrides.liningMaterial)setAttr('liningMaterial',overrides.liningMaterial,'override');
  else{
    const liningToks=extractMaterialTokens(liningMatText);
    if(liningToks.length)setAttr('liningMaterial',liningToks,'feishu-material');
  }
  if(overrides.cupOuterMaterial)setAttr('cupOuterMaterial',overrides.cupOuterMaterial,'override');
  else{
    const outerToks=extractMaterialTokens(outerMatText);
    if(outerToks.length)setAttr('cupOuterMaterial',outerToks[0],'feishu-material');
  }
  if(overrides.moldCupFabric)setAttr('moldCupFabric',overrides.moldCupFabric,'override');
  else{
    const outerToks=extractMaterialTokens(outerMatText);
    if(outerToks.length)setAttr('moldCupFabric',outerToks[0],'feishu-material','low');
  }

  // 11. Sewing process
  if(overrides.sewingProcess)setAttr('sewingProcess',overrides.sewingProcess,'override');
  else if(/无车缝|激光无痕|点胶|压胶/u.test(corpus))setAttr('sewingProcess','无车缝','feishu-text','low');

  // 12. Option A: Fill any still-missing required bra attributes from storeDefaults.requiredBraDefaults
  const reqDefaults=storeDefaults.requiredBraDefaults||{};
  for(const reqKey of ['mall','wire','cup','shoulder','detail','functions']){
    if(attributes[reqKey]===undefined&&reqDefaults[reqKey]!==undefined){
      setAttr(reqKey,reqDefaults[reqKey],'store-default-fallback','low');
    }
  }

  return {attributes,provenance,lowConfidenceFields};
}

function parseCupDiff(cupStr){
  const m=String(cupStr||'').toUpperCase().match(/(ABC|AB|BC|CD|A|B|C|D)\s*$/u);
  if(!m)return null;
  return CUP_DIFF_MAP[m[1]]||null;
}

function parseWeightRangeKg(src){
  if(Array.isArray(src?.weightKg)&&src.weightKg.length===2)return src.weightKg.map(Number);
  if(Array.isArray(src?.weightJin)&&src.weightJin.length===2)return src.weightJin.map(n=>Math.round(Number(n)*5)/10);
  const rawStr=String(src?.weightText||src?.remark||'');
  const mJin=rawStr.match(/(\d+(?:\.\d+)?)\s*[-~～]\s*(\d+(?:\.\d+)?)\s*斤/u);
  if(mJin)return [Math.round(Number(mJin[1])*5)/10,Math.round(Number(mJin[2])*5)/10];
  const mKg=rawStr.match(/(\d+(?:\.\d+)?)\s*[-~～]\s*(\d+(?:\.\d+)?)\s*kg/iu);
  if(mKg)return [Number(mKg[1]),Number(mKg[2])];
  return null;
}

/**
 * Universal size chart builder:
 * - Bra (`上胸围`/`下胸围`/`上下胸围差`): preserves Tier 1 Feishu + Tier 2 image-pack calculation.
 * - Panty / Apparel (`身高(cm)`/`体重(kg)`/`腰围(cm)`): parses exact weight (jin->kg) and infers missing columns from standard body-type chart with yellow audit flags.
 */
export function buildSizeChartSpec({
  feishuSizeInfo=null,
  imagePackSizeData=null,
  validSizes=[],
  sizeChartType='bra',
  sizeRemarks={},
  categorySchema=null,
}={}){
  if(categorySchema?.sizeChart?.hasSizeChart===false||sizeChartType==='none'){
    return {
      status:'not-required',
      source:categorySchema?.sizeChart?.hasSizeChart===false?'schema':'preset',
      columns:[],
      rangeFlags:[],
      rows:[],
      inferredColumns:[],
      audit:{green:[{scope:'sizeChart',key:'sizeChart',label:'尺码表',value:'not-required',reason:'category-has-no-size-chart'}],yellow:[],red:[]},
    };
  }

  if(Array.isArray(feishuSizeInfo)&&feishuSizeInfo.length>0&&feishuSizeInfo[0]?.upperBust){
    return {
      status:'complete',
      source:'feishu',
      columns:['上胸围','下胸围','上下胸围差'],
      rangeFlags:feishuSizeInfo.rangeFlags||[true,false,true],
      rows:feishuSizeInfo,
      inferredColumns:[],
      audit:{green:[{scope:'sizeChart',key:'sizeChart',label:'尺码表',value:feishuSizeInfo.length,reason:'feishu'}],yellow:[],red:[]},
    };
  }

  const schemaCols=(categorySchema?.sizeChart?.modal?.columns||[]).map(c=>String(c?.name||c||'').trim()).filter(Boolean);
  const isTopChart=sizeChartType==='top'||schemaCols.some(c=>/胸围/u.test(c)&&!/上胸围|下胸围/u.test(c));
  const isPantyChart=sizeChartType==='panty'||(!isTopChart&&schemaCols.some(c=>/腰围/u.test(c)));
  const hasApparelSignals=
    isTopChart||
    isPantyChart||
    sizeChartType==='apparel'||
    (imagePackSizeData?.rows||[]).some(r=>r?.weightKg||r?.weightJin||r?.heightCm||r?.waistCm||r?.bustCm||/斤|kg/iu.test(String(r?.weightText||'')))||
    Object.values(sizeRemarks||{}).some(v=>/斤|kg/iu.test(String(v)));

  if(hasApparelSignals){
    const thirdColName=isTopChart?'胸围(cm)':'腰围(cm)';
    const cols=schemaCols.length>=2?schemaCols:['身高(cm)','体重(kg)',thirdColName];
    const srcRows=Array.isArray(imagePackSizeData?.rows)?imagePackSizeData.rows:[];
    const targetSizes=validSizes.length
      ?validSizes
      :(srcRows.length?srcRows.map(r=>r.size):Object.keys(sizeRemarks||{}));
    if(!targetSizes.length){
      return {
        status:'missing',
        source:'none',
        columns:cols,
        rangeFlags:cols.map(()=>true),
        rows:[],
        inferredColumns:[],
        audit:{green:[],yellow:[],red:[{scope:'sizeChart',key:'sizeChart',label:'尺码表',value:null,reason:'no-target-sizes'}]},
      };
    }

    const builtRows=[];
    const inferredCols=new Set();
    const audit={green:[],yellow:[],red:[]};
    for(const sz of targetSizes){
      const key=String(sz).toUpperCase();
      const src=srcRows.find(r=>String(r.size).toUpperCase()===key)||{size:key,remark:sizeRemarks?.[key]};
      const std=STANDARD_BODY_CHART[key];
      const exactWeight=parseWeightRangeKg(src);
      const exactHeight=Array.isArray(src?.heightCm)&&src.heightCm.length===2?src.heightCm.map(Number):null;
      const exactThird=isTopChart
        ?(Array.isArray(src?.bustCm)&&src.bustCm.length===2?src.bustCm.map(Number):null)
        :(Array.isArray(src?.waistCm)&&src.waistCm.length===2?src.waistCm.map(Number):null);

      const weightKg=exactWeight||std?.weightKg||null;
      const heightCm=exactHeight||std?.heightCm||null;
      const thirdVal=exactThird||(isTopChart?std?.bustCm:std?.waistCm)||null;
      if(!weightKg||!heightCm||!thirdVal)continue;

      if(!exactWeight)inferredCols.add('体重(kg)');
      if(!exactHeight)inferredCols.add('身高(cm)');
      if(!exactThird)inferredCols.add(thirdColName);

      if(isTopChart){
        builtRows.push({
          size:key,
          heightCm,
          weightKg,
          bustCm:thirdVal,
          values:[heightCm,weightKg,thirdVal],
        });
      }else{
        builtRows.push({
          size:key,
          heightCm,
          weightKg,
          waistCm:thirdVal,
        });
      }
    }

    if(builtRows.length&&builtRows.length===targetSizes.length){
      if(inferredCols.size){
        audit.yellow.push({
          scope:'sizeChart',
          key:'sizeChart',
          label:'尺码表缺列推算',
          value:[...inferredCols],
          reason:'inferred-missing-columns-from-standard-body-chart',
        });
      }else{
        audit.green.push({scope:'sizeChart',key:'sizeChart',label:'尺码表',value:builtRows.length,reason:'exact-all-columns'});
      }
      return {
        status:'complete',
        source:inferredCols.size?(imagePackSizeData?.source||'inferred-standard'):(imagePackSizeData?.source||'image-pack'),
        columns:cols,
        rangeFlags:cols.map(()=>true),
        rows:builtRows,
        inferredColumns:[...inferredCols],
        audit,
      };
    }
    return {
      status:'incomplete',
      source:imagePackSizeData?.source||'none',
      columns:cols,
      rangeFlags:cols.map(()=>true),
      rows:builtRows,
      inferredColumns:[...inferredCols],
      audit:{green:[],yellow:[],red:[{scope:'sizeChart',key:'sizeChart',label:'尺码表',value:builtRows.length,reason:'incomplete-apparel-size-chart'}]},
    };
  }

  if(!imagePackSizeData||!Array.isArray(imagePackSizeData.rows)||!imagePackSizeData.rows.length){
    return {status:'missing',source:'none',columns:['上胸围','下胸围','上下胸围差'],rangeFlags:[true,true,true],rows:[]};
  }

  const targetSizes=validSizes.length?validSizes:imagePackSizeData.rows.map(r=>r.size);
  const builtRows=[];
  for(const sz of targetSizes){
    const src=imagePackSizeData.rows.find(r=>String(r.size).toUpperCase()===String(sz).toUpperCase());
    if(!src)continue;
    const diff=src.diffRange||parseCupDiff(src.cup);
    let under=null;
    let underIsRange=false;
    if(Array.isArray(src.underbustRange)&&src.underbustRange.length===2){
      under=src.underbustRange.map(Number);
      underIsRange=true;
    }else if(Number.isFinite(Number(src.underbustCm))){
      under=[Number(src.underbustCm)];
      underIsRange=false;
    }
    if(!diff||!under)continue;
    const uMin=under[0];
    const uMax=under.length===2?under[1]:under[0];
    const upper=src.upperBustRange||[uMin+diff[0],uMax+diff[1]];
    builtRows.push({
      size:String(sz).toUpperCase(),
      cup:src.cup||null,
      upperBust:upper,
      underbust:under,
      difference:diff,
    });
  }

  if(!builtRows.length||builtRows.length!==targetSizes.length){
    return {status:'incomplete',source:imagePackSizeData.source||'image-pack',columns:['上胸围','下胸围','上下胸围差'],rangeFlags:[true,true,true],rows:builtRows};
  }

  const underIsRange=builtRows.some(r=>r.underbust.length===2);
  return {
    status:'complete',
    source:imagePackSizeData.source||'image-pack',
    columns:['上胸围','下胸围','上下胸围差'],
    rangeFlags:[true,underIsRange,true],
    rows:builtRows,
  };
}

/**
 * Assemble the standardized ListingSpec JSON consumed by the universal listing engine
 * (and by the future workbench UI).
 */
export function buildListingSpec({
  feishuRecord,
  erpStock,
  resolvedAssets,
  rules,
  overrides={},
  imagePackSizeData=null,
  packMode='single',
  qianniuStyle=null,
  price=null,
  title=null,
  shoppingTitle=null,
  detailCopyText=null,
  categorySchema=null,
  now=new Date(),
}={}){
  const normalized=normalizeFeishuRecord(feishuRecord,{detailCopyText});
  const style=styleKey(qianniuStyle||normalized.style||erpStock?.rows?.[0]?.style);
  const storeName=rules?.store;
  if(!storeName)throw new Error('SPEC_STORE_REQUIRED');
  const inferredCat=normalized.categoryProfile||null;
  const categoryLabel=overrides.categoryLabel||inferredCat?.label||rules?.category?.name||'文胸';
  const sameAsRuleCat=!rules?.category?.name||categoryLabel===rules.category.name;
  const leafId=(overrides.leafId!==undefined?overrides.leafId:(overrides.categoryId!==undefined?overrides.categoryId:(inferredCat?inferredCat.leafId:(sameAsRuleCat?(rules?.category?.id||null):null))));
  const categoryPath=overrides.categoryPath||inferredCat?.path||(sameAsRuleCat?rules?.category?.path:null)||null;
  const categorySearchKeyword=overrides.categorySearchKeyword||inferredCat?.label||categoryLabel;
  const brand=overrides.brand||rules?.storeDefaults?.brand||normalized.brand;
  if(!brand)throw new Error('SPEC_BRAND_REQUIRED');

  const isBra=String(leafId)==='50008881';
  let derived;
  let attributeChecklist={green:[],yellow:[],red:[]};
  if(categorySchema&&Array.isArray(categorySchema.fields)&&categorySchema.fields.length){
    const matched=matchAttributesAgainstSchema({
      schemaFields:categorySchema.fields,
      normalized,
      corpus:detailCopyText||'',
      materialText:overrides.materialText||normalized.materialText,
      overrides,
      storeDefaults:rules?.storeDefaults||{},
      packMode,
      now,
    });
    derived={
      attributes:matched.attributes,
      provenance:matched.provenance,
      lowConfidenceFields:matched.checklist.yellow.map(x=>({key:x.key,value:x.value,source:x.reason})),
    };
    attributeChecklist=matched.checklist;
  }else if(isBra){
    derived=deriveBraAttributesFromFeishu(normalized,{
      storeDefaults:rules?.storeDefaults||{},
      overrides,
    });
  }else{
    const attrs={...(overrides.attributes||{})};
    const prov={};
    for(const k of Object.keys(attrs))prov[k]={source:'override',confidence:'high'};
    const mallVal=attrs.mall??overrides.mall??rules?.storeDefaults?.mall??'是';
    if(mallVal!==undefined&&mallVal!==null){
      attrs.mall=mallVal;
      if(!prov.mall)prov.mall={source:overrides.mall?'override':'store-default',confidence:'high'};
    }
    const seasonVal=attrs.season??overrides.season;
    if(seasonVal){
      attrs.season=seasonVal;
      if(!prov.season)prov.season={source:'override',confidence:'high'};
    }
    const tp=attrs.tagPrice??overrides.tagPrice??normalized?.tagPrice;
    if(tp){
      attrs.tagPrice=String(tp);
      if(!prov.tagPrice)prov.tagPrice={source:overrides.tagPrice?'override':'feishu-price',confidence:'high'};
    }
    derived={attributes:attrs,provenance:prov,lowConfidenceFields:[]};
  }

  const erpColors=[...new Set((erpStock?.rows||[]).map(r=>r.color))];
  const erpSizes=[...new Set((erpStock?.rows||[]).map(r=>r.size))];
  const mergedSizeRemarks={...(normalized.sizeRemarks||{}),...(overrides.sizeRemarks||{})};
  const sizeChartType=overrides.sizeChartType||inferredCat?.sizeChartType||(isBra?'bra':(String(leafId)==='201774302'?'panty':'apparel'));
  const sizeChart=buildSizeChartSpec({
    feishuSizeInfo:normalized.feishuSizeInfo,
    imagePackSizeData,
    validSizes:erpSizes,
    sizeChartType,
    sizeRemarks:mergedSizeRemarks,
    categorySchema,
  });

  const finalPrice=Number(price??overrides.price??normalized.salePrice??normalized.tagPrice);
  if(!Number.isFinite(finalPrice)||finalPrice<=0)throw new Error('SPEC_PRICE_REQUIRED');
  const rawName=String(normalized.productName||style||'').trim();
  const brandTrim=String(brand||'').trim();
  const fallbackTitle=brandTrim&&rawName.toLowerCase().startsWith(brandTrim.toLowerCase())?rawName:`${brandTrim}${rawName}`;
  const finalTitle=title||overrides.title||normalized.recommendedTitle||fallbackTitle;
  const finalShoppingTitle=(shoppingTitle||overrides.shoppingTitle||normalized.guideTitle||finalTitle).slice(0,20);

  const meta={
    feishuStyle:normalized.style||style,
    qianniuStyle:style,
    packMode,
    storeName,
    leafId,
    categoryLabel,
    categoryPath,
    categorySearchKeyword,
    categoryConfidence:inferredCat?.confidence||null,
    ignored:Boolean(overrides.ignored??inferredCat?.ignored),
    ignoreReason:overrides.ignoreReason||inferredCat?.ignoreReason||null,
    brand,
    warehouseName:erpStock?.warehouseName||rules?.erp?.warehouse||null,
    erpSourceTab:erpStock?.sourceTab||null,
  };
  const matchContext={
    normalized,
    corpus:detailCopyText||'',
    materialText:overrides.materialText||normalized.materialText||'',
    overrides,
    storeDefaults:rules?.storeDefaults||{},
    packMode,
  };
  const confidenceReport=buildConfidenceReport({
    meta,
    attributeChecklist,
    assetAudit:resolvedAssets?.assetAudit||{green:[],yellow:[],red:[]},
    sizeChartAudit:sizeChart?.audit||{green:[],yellow:[],red:[]},
  });

  return {
    schemaVersion:4,
    meta,
    matchContext,
    assetAudit:resolvedAssets?.assetAudit||{green:[],yellow:[],red:[]},
    basic:{
      title:finalTitle,
      shoppingTitle:finalShoppingTitle,
      outerId:style,
      price:finalPrice,
    },
    attributes:derived.attributes,
    requiredFallbacks:isBra?(rules?.storeDefaults?.requiredBraDefaults||{}):(overrides.requiredFallbacks||{}),
    attributeProvenance:derived.provenance,
    lowConfidenceFields:derived.lowConfidenceFields,
    sizeChart,
    skus:{
      colors:erpColors,
      sizes:erpSizes,
      sizeRemarks:mergedSizeRemarks,
      rows:(erpStock?.rows||[]).map(r=>({
        color:r.color,
        size:r.size,
        code:r.code,
        available:r.available,
        rawAvailable:r.rawAvailable,
        clampedNegativeStock:!!r.clampedNegativeStock,
      })),
    },
    media:{
      uploadAssets:resolvedAssets?.assets||[],
      counts:resolvedAssets?.counts||{},
      certificateBinding:resolvedAssets?.certificateBinding||null,
      provenance:resolvedAssets?.provenance||{},
    },
    confidenceReport,
    audit:{
      feishuSourceKind:normalized.sourceKind,
      generatedAt:new Date().toISOString(),
    },
  };
}
