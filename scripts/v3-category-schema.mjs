import fs from 'node:fs';
import path from 'node:path';

/**
 * Parse Feishu/ERP multi-line or annotated style strings into an ordered, deduplicated
 * list of uppercase style tokens (e.g. "工厂款号：F1001\n品牌款号：ST001" -> ["F1001", "ST001"]).
 */
export function parseStyleAliases(rawStyle){
  if(Array.isArray(rawStyle)){
    const out=[];
    const seen=new Set();
    for(const item of rawStyle){
      for(const tok of parseStyleAliases(item)){
        if(!seen.has(tok)){seen.add(tok);out.push(tok);}
      }
    }
    return out;
  }
  const s=String(rawStyle??'').trim();
  if(!s)return [];
  const out=[];
  const seen=new Set();
  const add=tok=>{
    const clean=String(tok||'').trim().replace(/^[#\-_.]+|[#\-_.]+$/g,'').toUpperCase();
    if(!clean||clean.length<2)return;
    if(/^(工厂款号|品牌款号|店铺款号|款号|货号|通标|老人款|合集|新款)$/u.test(clean))return;
    if(!seen.has(clean)){seen.add(clean);out.push(clean);}
  };

  // Split by newlines, slashes, Chinese/English delimiters, parentheses
  const parts=s.split(/[\r\n/\\,，、;；+]+/u);
  for(const part of parts){
    const stripped=part.replace(/(?:工厂款号|[\u4e00-\u9fa5]{1,6}款号|款号|货号)\s*[:：]?\s*/gu,' ').trim();
    // Extract tokens outside and inside parentheses e.g. "3009（L1009）"
    const bracketMatches=stripped.matchAll(/[（(]([^）)]+)[）)]/gu);
    for(const m of bracketMatches)add(m[1]);
    const main=stripped.replace(/[（(][^）)]*[）)]/gu,' ').trim();
    for(const seg of main.split(/\s+/u)){
      // Also split suffix labels like "8063通标" or "9291-老人款"
      const mAlnum=seg.match(/^([A-Za-z0-9]{2,20})(?:[-_]?[\u4e00-\u9fa5]+)?$/u);
      if(mAlnum)add(mAlnum[1]);
      else add(seg);
    }
  }
  return out;
}

export const STORE_AUTHORIZED_CATEGORIES=Object.freeze({
  '女士内衣/男士内衣/家居服':Object.freeze([
    '保暖背心','保暖裤','保暖上装','保暖套装','插片/胸垫','晨袍','搭扣','带胸垫背心',
    '吊带/背心/T恤/打底/肌底衣','吊袜带','肚兜','短袜/打底袜/丝袜/美腿袜（新）','短袖打底',
    '肩带','美背文胸','抹胸','男士内裤','内衣配件','女士内裤（不含男士）','乳贴',
    '少女文胸','睡裤/家居裤','睡袍/浴袍','睡裙','睡衣/家居服套装','睡衣上装',
    '塑身分体套装','塑身连体衣','塑身美体裤','塑身上衣','塑身腰封/腰夹','文胸',
    '文胸套装','鱼骨胸衣','中老年文胸',
    // Known leaf names under the above level-2 folders
    '女三角裤','平角裤','男平角内裤','连裤袜/打底袜',
  ]),
  '其他':Object.freeze([
    '阿里健康服务','阿里健康卡','补差价/邮费','测试专用勿发商品','搭配商品','有价优惠券','赠品',
  ]),
});

export function isCategoryAuthorizedForStore(labelOrPath){
  const items=Array.isArray(labelOrPath)?labelOrPath:[labelOrPath];
  const normalized=items.map(x=>String(x||'').trim()).filter(Boolean);
  if(!normalized.length)return false;
  const allAllowed=new Set([
    ...STORE_AUTHORIZED_CATEGORIES['女士内衣/男士内衣/家居服'],
    ...STORE_AUTHORIZED_CATEGORIES['其他'],
  ]);
  return normalized.some(x=>allAllowed.has(x));
}

export const CATEGORY_PRESETS=Object.freeze({
  bra:{
    presetKey:'bra',
    leafId:'50008881',
    label:'文胸',
    path:['女士内衣/男士内衣/家居服','文胸'],
    vdriveDirs:['00-----文胸内衣'],
    standards:['FZ/T 73012-2017','FZ/T73069-2022','FZ/T 73024-2014'],
    sizeChartType:'bra',
  },
  bra_set:{
    presetKey:'bra_set',
    leafId:'50008883',
    label:'文胸套装',
    path:['女士内衣/男士内衣/家居服','文胸套装'],
    vdriveDirs:['00-----文胸内衣'],
    standards:['FZ/T 73012-2017','FZ/T 73024-2014'],
    sizeChartType:'none',
  },
  panty_women:{
    presetKey:'panty_women',
    leafId:'201774302',
    label:'女三角裤',
    path:['女士内衣/男士内衣/家居服','女士内裤（不含男士）','女三角裤'],
    vdriveDirs:['01-----内裤'],
    standards:['GB/T 8878-2023','FZ/T 73024-2014','T/CTES 1020-2019'],
    sizeChartType:'panty',
  },
  panty_women_boxer:{
    presetKey:'panty_women_boxer',
    leafId:'50008882',
    label:'平角裤',
    path:['女士内衣/男士内衣/家居服','女士内裤（不含男士）','平角裤'],
    vdriveDirs:['01-----内裤'],
    standards:['GB/T 8878-2023','FZ/T 73024-2014'],
    sizeChartType:'panty',
  },
  panty_men:{
    presetKey:'panty_men',
    leafId:'201775802',
    label:'男平角内裤',
    path:['女士内衣/男士内衣/家居服','男士内裤','男平角内裤'],
    vdriveDirs:['01-----内裤'],
    standards:['FZ/T 73024-2014','GB/T 8878-2023'],
    sizeChartType:'panty',
  },
  shapewear:{
    presetKey:'shapewear',
    leafId:'50012774',
    label:'塑身美体裤',
    path:['女士内衣/男士内衣/家居服','塑身美体裤'],
    vdriveDirs:['02-----塑身'],
    standards:['FZ/T 73019.2-2020','FZ/T 73019.1-2017','FZ/T 73029-2019'],
    sizeChartType:'none',
  },
  thermal_vest:{
    presetKey:'thermal_vest',
    leafId:'201346214',
    label:'保暖背心',
    path:['女士内衣/男士内衣/家居服','保暖背心'],
    vdriveDirs:['03-----保暖+背心'],
    standards:['FZ/T 73022-2019'],
    sizeChartType:'none',
  },
  thermal_set:{
    presetKey:'thermal_set',
    leafId:'50012778',
    label:'保暖套装',
    path:['女士内衣/男士内衣/家居服','保暖套装'],
    vdriveDirs:['03-----保暖+背心'],
    standards:['FZ/T 73022-2019'],
    sizeChartType:'none',
  },
  thermal_top:{
    presetKey:'thermal_top',
    leafId:'50008885',
    label:'保暖上装',
    path:['女士内衣/男士内衣/家居服','保暖上装'],
    vdriveDirs:['03-----保暖+背心'],
    standards:['FZ/T 73022-2019'],
    sizeChartType:'top',
  },
  camisole:{
    presetKey:'camisole',
    leafId:'50010394',
    label:'吊带/背心/T恤/打底/肌底衣',
    path:['女士内衣/男士内衣/家居服','吊带/背心/T恤/打底/肌底衣'],
    vdriveDirs:['03-----保暖+背心'],
    standards:['GB/T 22849-2024','FZ/T 73020-2019'],
    sizeChartType:'top',
  },
  homewear:{
    presetKey:'homewear',
    leafId:'50012772',
    label:'睡衣/家居服套装',
    path:['女士内衣/男士内衣/家居服','睡衣/家居服套装'],
    vdriveDirs:['04-----家居服+瑜伽'],
    standards:['FZ/T 73017-2023'],
    sizeChartType:'none',
  },
  socks:{
    presetKey:'socks',
    leafId:'201581901',
    label:'连裤袜/打底袜',
    path:['女士内衣/男士内衣/家居服','短袜/打底袜/丝袜/美腿袜（新）','连裤袜/打底袜'],
    vdriveDirs:['05-----日用品'],
    standards:['FZ/T 73001-2016'],
    sizeChartType:'none',
  },
  ignored_daily:{
    presetKey:'ignored_daily',
    leafId:null,
    label:'日用品/洗护（店铺无类目权限）',
    path:null,
    vdriveDirs:['05-----日用品'],
    standards:['Q/YDTN001-2023','QB/T 2485','GB3003-2013'],
    sizeChartType:'none',
    ignored:true,
    ignoreReason:'store-category-not-authorized',
  },
});

const PRESET_RULES=[
  {key:'ignored_daily',rx:/除菌皂|香皂|肥皂|洗衣液|洗衣凝珠/u},
  {key:'bra_set',rx:/运动套装|蕾丝套装|文胸套装|兔耳朵杯套装/u},
  {key:'panty_men',rx:/男士.*(?:内裤|平角|三角|底裤|空调裤)|男款.*内裤/u},
  {key:'panty_women_boxer',rx:/平角裤/u},
  {key:'panty_women',rx:/女.*(?:三角裤|内裤|生理裤|安全裤|底裤|蚕丝裤)|(?:三角裤|生理裤|安全裤|底裤|蚕丝裤|内裤)/u},
  {key:'shapewear',rx:/鲨鱼裤|芭比裤|收腹裤|塑身|束腰|提臀|美体|束胸/u},
  {key:'homewear',rx:/家居服|睡衣|睡裙|浴袍|珊瑚绒|法兰绒/u},
  {key:'thermal_set',rx:/保暖套装|秋衣秋裤/u},
  {key:'thermal_vest',rx:/保暖背心|暖背心/u},
  {key:'thermal_top',rx:/保暖.*(?:打底衫|上装|上衣|长袖)|德绒.*打底衫/u},
  {key:'bra',rx:/文胸|胸罩|乳贴|抹胸|裹胸|背心文胸|运动内衣|少女内衣|无痕内衣|提拉内衣|聚拢内衣/u},
  {key:'camisole',rx:/防晒衣|防晒服|防晒打底|吊带|小背心|美背背心|T恤|短袖|打底衫|肌底衣|背心/u},
  {key:'socks',rx:/连裤袜|打底袜|丝袜|美腿袜|袜/u},
];

/**
 * Infer category profile from explicit request, Feishu product name/corpus/standard, or V-drive dir.
 */
export function inferCategoryProfile({
  explicitCategory=null,
  productName='',
  corpus='',
  packDir='',
  executionStandard='',
}={}){
  const explicit=String(explicitCategory||'').trim();
  if(explicit){
    for(const preset of Object.values(CATEGORY_PRESETS)){
      if(preset.leafId&&preset.leafId===explicit)return {...preset,source:'explicit',confidence:'high'};
      if(preset.label===explicit||explicit.includes(preset.label))return {...preset,source:'explicit',confidence:'high'};
    }
    return {
      presetKey:'custom',
      leafId:/^\d+$/.test(explicit)?explicit:null,
      label:explicit,
      path:null,
      vdriveDirs:[],
      standards:[],
      sizeChartType:'apparel',
      source:'explicit',
      confidence:'high',
    };
  }

  const combinedText=[productName,corpus].filter(Boolean).join('\n');
  for(const {key,rx} of PRESET_RULES){
    if(rx.test(combinedText)){
      // Extra disambiguation: if panty_women matched but text has 男士/男款, promote to panty_men
      if(key==='panty_women'&&/男士|男款/u.test(combinedText)){
        return {...CATEGORY_PRESETS.panty_men,source:'text-keywords',confidence:'high'};
      }
      return {...CATEGORY_PRESETS[key],source:'text-keywords',confidence:'high'};
    }
  }

  const std=String(executionStandard||'').trim().toUpperCase();
  if(std){
    for(const preset of Object.values(CATEGORY_PRESETS)){
      if(preset.standards.some(s=>std.includes(s.toUpperCase()))){
        return {...preset,source:'execution-standard',confidence:'high'};
      }
    }
  }

  const dirNorm=String(packDir||'');
  if(dirNorm){
    for(const preset of Object.values(CATEGORY_PRESETS)){
      if(preset.vdriveDirs.some(d=>dirNorm.includes(d))){
        return {...preset,source:'vdrive-parent-dir',confidence:'medium'};
      }
    }
  }

  return {
    presetKey:'unknown',
    leafId:null,
    label:null,
    path:null,
    vdriveDirs:[],
    standards:[],
    sizeChartType:'apparel',
    source:'qianniu-search-fallback',
    confidence:'low',
  };
}

export function loadCategorySchema(cacheDir,leafId){
  if(!cacheDir||!leafId)return null;
  const filePath=path.join(cacheDir,`${String(leafId).trim()}.json`);
  if(!fs.existsSync(filePath))return null;
  try{
    return JSON.parse(fs.readFileSync(filePath,'utf8'));
  }catch{
    return null;
  }
}

export function saveCategorySchema(cacheDir,leafId,schema){
  if(!cacheDir||!leafId)throw new Error('CATEGORY_SCHEMA_TARGET_REQUIRED');
  fs.mkdirSync(cacheDir,{recursive:true});
  const filePath=path.join(cacheDir,`${String(leafId).trim()}.json`);
  const payload={
    schemaVersion:schema?.schemaVersion||2,
    leafId:String(leafId).trim(),
    categoryLabel:schema?.categoryLabel||null,
    categoryPathText:schema?.categoryPathText||null,
    layout:schema?.layout||null,
    sizeChart:schema?.sizeChart||null,
    capturedAt:schema?.capturedAt||new Date().toISOString(),
    fields:Array.isArray(schema?.fields)?schema.fields:[],
  };
  fs.writeFileSync(filePath,JSON.stringify(payload,null,2),'utf8');
  return filePath;
}

/**
 * Merge a cached live category schema with an optional static fallback field map
 * so v3-ego-form can drive any newly discovered category without code changes.
 */
export function buildFieldMapFromSchema(leafId,schema,fallbackMap={}){
  const merged={...(fallbackMap||{})};
  if(!schema||!Array.isArray(schema.fields))return merged;
  for(const f of schema.fields){
    if(!f?.key||!f?.fieldId)continue;
    const prev=merged[f.key]||{};
    merged[f.key]={
      ...prev,
      fieldId:f.fieldId,
      kind:f.kind||prev.kind||'select',
      label:f.label||prev.label||f.key,
      required:typeof f.required==='boolean'?f.required:!!prev.required,
      options:Array.isArray(f.options)?f.options:(prev.options||[]),
    };
  }
  return merged;
}
