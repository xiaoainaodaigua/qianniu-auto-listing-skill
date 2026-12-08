const FIBER_CANONICAL_RULES=[
  {fiber:'棉',rx:/新疆长绒棉|长绒棉|精梳棉|有机棉|匹马棉|彩棉|棉/u},
  {fiber:'氨纶',rx:/氨纶|莱卡|弹性纤维/u},
  {fiber:'锦纶',rx:/锦纶|尼龙|聚酰胺/u},
  {fiber:'涤纶',rx:/涤纶|聚酯纤维/u},
  {fiber:'莫代尔',rx:/莫代尔/u},
  {fiber:'莱赛尔',rx:/莱赛尔|天丝/u},
  {fiber:'桑蚕丝',rx:/桑蚕丝|真丝|蚕丝/u},
  {fiber:'粘纤',rx:/粘纤|黏纤|粘胶/u},
  {fiber:'竹纤维',rx:/竹纤维|竹炭纤维/u},
  {fiber:'苎麻',rx:/苎麻|亚麻|麻/u},
  {fiber:'羊毛',rx:/羊毛|羊绒|山羊绒/u},
  {fiber:'腈纶',rx:/腈纶/u},
];

export const REDLINE_FIELD_PATTERNS=/成分|材质含量|吊牌价|价格|库存|安全类别|执行标准/u;

function isValidFiberName(rawName){
  const s=String(rawName||'').trim();
  return FIBER_CANONICAL_RULES.some(({rx})=>rx.test(s));
}

function canonicalizeFiber(rawName){
  const s=String(rawName||'').trim();
  for(const {fiber,rx} of FIBER_CANONICAL_RULES){
    if(rx.test(s))return fiber;
  }
  return s;
}

function parseCompositionSegment(segText){
  const s=String(segText||'').trim().replace(/^[^%0-9]+?[:：]\s*/u,'');
  if(!s)return [];
  const items=[];
  // Match either "91%棉" / "91.5%新疆长绒棉" OR "新疆长绒棉91%" / "棉58.9%"
  const rx=/(?:(\d+(?:\.\d+)?)\s*%\s*([\u4e00-\u9fa5A-Za-z]+))|(?:([\u4e00-\u9fa5A-Za-z]+?)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%)/gu;
  let m;
  while((m=rx.exec(s))!==null){
    const rawFiber=(m[2]||m[3]||'').trim();
    const pct=Number(m[1]||m[4]);
    if(!rawFiber||!Number.isFinite(pct))continue;
    items.push({
      fiber:canonicalizeFiber(rawFiber),
      raw:rawFiber,
      pct,
    });
  }
  return items;
}

function parsePercentlessSegment(segText){
  const s=String(segText||'').trim();
  if(!s)return [];
  const items=[];
  // Match space-separated percent-less numbers and valid fiber names, e.g. "87.7 莫代尔" or "莫代尔 87.7"
  const rx=/(?:^|[\s,，;；/+])(?:(\d+(?:\.\d+)?)\s+([\u4e00-\u9fa5A-Za-z]{1,12})|([\u4e00-\u9fa5A-Za-z]{1,12})\s+(\d+(?:\.\d+)?))(?=$|[\s,，;；/+])/gu;
  let m;
  while((m=rx.exec(s))!==null){
    const rawFiber=(m[2]||m[3]||'').trim();
    const pct=Number(m[1]||m[4]);
    if(!rawFiber||!Number.isFinite(pct)||pct<=0||pct>100)continue;
    if(!isValidFiberName(rawFiber))continue;
    items.push({
      fiber:canonicalizeFiber(rawFiber),
      raw:rawFiber,
      pct,
    });
  }
  return items;
}

/**
 * Parse multi-segment fiber composition text into structured outer/lining/crotch percentages.
 */
export function parseMaterialComposition(materialText){
  const raw=String(materialText||'').trim();
  if(!raw){
    return {outer:[],lining:[],crotch:[],hasExactPercentages:false};
  }
  const lines=raw.split(/\r?\n/u).map(x=>x.trim()).filter(Boolean);
  const segBuckets={outer:[],lining:[],crotch:[]};
  const percentlessBuckets={outer:[],lining:[],crotch:[]};
  for(const line of lines){
    const crotchMatch=line.match(/(?:裆部|底裆|里裆)(?:面料|材质|成分)?\s*[:：]\s*(.+)$/u);
    if(crotchMatch){
      const parsed=parseCompositionSegment(crotchMatch[1]);
      if(parsed.length)segBuckets.crotch.push(...parsed);
      else percentlessBuckets.crotch.push(...parsePercentlessSegment(crotchMatch[1]));
      continue;
    }
    const combinedOuterLiningMatch=line.match(/^(?:面料\s*\/\s*里料)\s*(?:成分)?\s*[:：]\s*(.+)$/u);
    if(combinedOuterLiningMatch){
      const parsed=parseCompositionSegment(combinedOuterLiningMatch[1]);
      if(parsed.length){
        segBuckets.outer.push(...parsed);
        segBuckets.lining.push(...parsed);
      }else{
        const pl=parsePercentlessSegment(combinedOuterLiningMatch[1]);
        percentlessBuckets.outer.push(...pl);
        percentlessBuckets.lining.push(...pl);
      }
      continue;
    }
    const liningMatch=line.match(/(?:里料|内里)(?:成分)?\s*[:：]\s*(.+)$/u);
    if(liningMatch){
      const parsed=parseCompositionSegment(liningMatch[1]);
      if(parsed.length)segBuckets.lining.push(...parsed);
      else percentlessBuckets.lining.push(...parsePercentlessSegment(liningMatch[1]));
      continue;
    }
    const trimMatch=line.match(/^(?:蕾丝(?:花边|面料)?|花边|网纱|里层网纱|贴片|橡筋|松紧带|辅料|装饰|后背面料|碗面(?:面料)?)\s*[:：]\s*(.+)$/u);
    if(trimMatch){
      continue;
    }
    const outerMatch=line.match(/(?:面料|主面料|主成分|大身|布身面料|身面料)\s*(?:成分)?\s*[:：]\s*(.+)$/u);
    if(outerMatch){
      const parsed=parseCompositionSegment(outerMatch[1]);
      if(parsed.length)segBuckets.outer.push(...parsed);
      else percentlessBuckets.outer.push(...parsePercentlessSegment(outerMatch[1]));
      continue;
    }
    const parsed=parseCompositionSegment(line);
    if(parsed.length)segBuckets.outer.push(...parsed);
    else percentlessBuckets.outer.push(...parsePercentlessSegment(line));
  }
  for(const key of ['outer','lining','crotch']){
    if(!segBuckets[key].length&&percentlessBuckets[key].length){
      const sum=percentlessBuckets[key].reduce((acc,x)=>acc+x.pct,0);
      if(sum>=99.5&&sum<=100.5){
        segBuckets[key].push(...percentlessBuckets[key]);
      }
    }
  }
  const hasExactPercentages=
    segBuckets.outer.some(x=>Number.isFinite(x.pct))||
    segBuckets.lining.some(x=>Number.isFinite(x.pct))||
    segBuckets.crotch.some(x=>Number.isFinite(x.pct));
  return {...segBuckets,hasExactPercentages};
}

/**
 * Match a dropdown fabric option strictly from parsed fiber percentages.
 * Never guesses "纯棉"/"全棉" from keywords alone when percentage is missing or below threshold.
 */
export function matchFabricOptionByPercentage(compositionList,availableOptions=[],{pureCottonMinPct=95}={}){
  const list=Array.isArray(compositionList)?compositionList.filter(x=>Number.isFinite(x?.pct)):[];
  if(!list.length){
    return {status:'red_blank',value:null,reason:'missing-exact-composition-percentage'};
  }
  const sorted=[...list].sort((a,b)=>b.pct-a.pct);
  const dominant=sorted[0];
  const opts=(availableOptions||[]).map(o=>String(o).trim()).filter(Boolean);
  if(!opts.length){
    return {status:'unmatched',value:null,reason:'no-available-options',dominant};
  }

  const isPureOption=o=>/纯棉|全棉|100%棉/u.test(o);
  const hasSpandex=list.some(x=>x.fiber==='氨纶'&&x.pct>0);

  if(dominant.fiber==='棉'){
    if(dominant.pct>=pureCottonMinPct){
      const pureHit=opts.find(o=>isPureOption(o));
      if(pureHit)return {status:'matched',value:pureHit,reason:`cotton-${dominant.pct}pct>=${pureCottonMinPct}pct`,confidence:'high'};
      const cottonHit=opts.find(o=>/^棉$|精梳棉|新疆棉|棉质/u.test(o));
      if(cottonHit)return {status:'matched',value:cottonHit,reason:`cotton-${dominant.pct}pct`,confidence:'high'};
    }else{
      const nonPureOpts=opts.filter(o=>!isPureOption(o));
      if(hasSpandex){
        const blendHit=nonPureOpts.find(o=>/棉氨|棉弹|棉混纺/u.test(o));
        if(blendHit)return {status:'matched',value:blendHit,reason:`cotton-${dominant.pct}pct+spandex-blend`,confidence:'high'};
      }
      const cottonHit=nonPureOpts.find(o=>/^棉$|棉质|精梳棉|新疆棉|长绒棉/u.test(o))||nonPureOpts.find(o=>/棉/u.test(o));
      if(cottonHit)return {status:'matched',value:cottonHit,reason:`cotton-${dominant.pct}pct<${pureCottonMinPct}pct-exclude-pure`,confidence:'high'};
      return {status:'red_blank',value:null,reason:`cotton-${dominant.pct}pct-only-pure-cotton-available`};
    }
  }

  // Non-cotton dominant fiber
  const exactFiberHit=opts.find(o=>o===dominant.fiber)||opts.find(o=>o.includes(dominant.fiber)&&!isPureOption(o));
  if(exactFiberHit){
    return {status:'matched',value:exactFiberHit,reason:`dominant-${dominant.fiber}-${dominant.pct}pct`,confidence:'high'};
  }
  return {status:'red_blank',value:null,reason:`no-option-for-${dominant.fiber}-${dominant.pct}pct`};
}

function inferSeasonFromNow(corpus,createdDate,now=new Date()){
  const mYear=String(corpus||'').match(/(202[4-9])\s*年?\s*(春季|夏季|秋季|冬季|春夏|秋冬)/u);
  if(mYear){
    const s=mYear[2]==='春夏'?'春季':mYear[2]==='秋冬'?'秋季':mYear[2];
    return {value:`${mYear[1]}年${s}`,confidence:'high',reason:'text-explicit'};
  }
  if(createdDate){
    const dm=String(createdDate).match(/^(202[4-9])[/-](\d{1,2})/u);
    if(dm){
      const y=dm[1],mo=Number(dm[2]);
      const s=mo>=2&&mo<=4?'春季':mo>=5&&mo<=7?'夏季':mo>=8&&mo<=10?'秋季':'冬季';
      return {value:`${y}年${s}`,confidence:'inferred',reason:`createdDate:${createdDate}`};
    }
  }
  const y=now.getFullYear();
  const mo=now.getMonth()+1;
  const s=mo>=2&&mo<=4?'春季':mo>=5&&mo<=7?'夏季':mo>=8&&mo<=10?'秋季':'冬季';
  return {value:`${y}年${s}`,confidence:'inferred',reason:'current-date-season'};
}

function matchGenderFromCorpus({productName='',corpus='',options=[]}){
  const opts=(options||[]).map(o=>String(o).trim()).filter(Boolean);
  if(!opts.length)return null;
  const pickOpt=cands=>{
    for(const c of cands){
      const exact=opts.find(o=>o===c);
      if(exact)return exact;
    }
    for(const c of cands){
      const inc=opts.find(o=>o.includes(c));
      if(inc)return inc;
    }
    return null;
  };
  const fullText=[productName,corpus].filter(Boolean).join('\n');
  const explicit=fullText.match(/(?:适用性别|性别)\s*[:：]\s*(男女通用|男女同款|情侣|亲子|孕妇|中老年|男士|男款|男装|男|女士|女款|女装|女)/u);
  if(explicit){
    const raw=explicit[1];
    let hit=null;
    if(/男女通用|男女同款/u.test(raw))hit=pickOpt(['男女通用','情侣']);
    else if(raw==='情侣')hit=pickOpt(['情侣','男女通用']);
    else if(raw==='亲子')hit=pickOpt(['亲子']);
    else if(raw==='孕妇')hit=pickOpt(['孕妇','女']);
    else if(raw==='中老年')hit=pickOpt(['中老年']);
    else if(raw.startsWith('男'))hit=pickOpt(['男']);
    else if(raw.startsWith('女'))hit=pickOpt(['女']);
    if(hit)return {value:hit,reason:'explicit-gender-label'};
  }
  const keywordRules=[
    {rx:/男女通用|男女同款|情侣款|情侣/u,cands:['男女通用','情侣']},
    {rx:/孕妇|哺乳|产后/u,cands:['孕妇','女']},
    {rx:/男士|男款|男装|男短袖|男长袖|男T恤|男内裤|男裤|男背心|男袜|男睡衣/u,cands:['男']},
    {rx:/女士|女款|女装|女短袖|女长袖|女内裤|女三角裤|女平角裤|文胸|胸罩|少女|收腹裤|塑身|吊带|抹胸|裹胸/u,cands:['女']},
  ];
  for(const scope of [productName,fullText]){
    if(!scope)continue;
    for(const {rx,cands} of keywordRules){
      if(!rx.test(scope))continue;
      const hit=pickOpt(cands);
      if(hit)return {value:hit,reason:'gender-keyword-match'};
    }
  }
  return null;
}

function matchBestOptionFromText(corpus,options=[],synonyms=[]){
  const opts=(options||[]).map(o=>String(o).trim()).filter(Boolean);
  if(!opts.length)return null;
  // 1. Exact option substring in corpus
  const sortedOpts=[...opts].sort((a,b)=>b.length-a.length);
  for(const opt of sortedOpts){
    if(opt.length>=2&&corpus.includes(opt))return {value:opt,tier:'L1-exact',confidence:'high'};
  }
  // 2. Explicit synonym rules
  for(const {rx,prefer} of synonyms){
    if(!rx.test(corpus))continue;
    for(const p of prefer){
      const hit=opts.find(o=>o===p||o.includes(p));
      if(hit)return {value:hit,tier:'L1-synonym',confidence:'high'};
    }
  }
  return null;
}

const GENERAL_SYNONYMS=[
  {rx:/无钢圈|软支撑|零束缚/u,prefer:['无','无钢圈']},
  {rx:/有钢圈|记忆钢圈/u,prefer:['有','有钢圈']},
  {rx:/一片式|无痕|激光/u,prefer:['一片式','无痕']},
  {rx:/纯色|素色/u,prefer:['纯色']},
  {rx:/高腰/u,prefer:['高腰']},
  {rx:/中腰/u,prefer:['中腰']},
  {rx:/低腰/u,prefer:['低腰']},
  {rx:/抗菌|抑菌/u,prefer:['抗菌','抑菌']},
  {rx:/透气/u,prefer:['透气']},
  {rx:/聚拢/u,prefer:['聚拢']},
  {rx:/收副乳|侧收/u,prefer:['收副乳']},
  {rx:/男士|男款/u,prefer:['男','男士']},
  {rx:/女士|女款|少女/u,prefer:['女','女士']},
  {rx:/冰丝|冰凉|凉感|冰感/u,prefer:['凉感','冰感','凉爽']},
  {rx:/圆领/u,prefer:['圆领']},
  {rx:/V领|v领/u,prefer:['V领']},
  {rx:/短袖/u,prefer:['短袖']},
  {rx:/长袖/u,prefer:['长袖']},
  {rx:/无袖/u,prefer:['无袖']},
];

/**
 * 4-tier matching funnel across arbitrary category schema fields:
 * L1 Exact/Synonym -> L2 Rule-based (percentage-gated fabric, season, packCount, gender)
 * -> L3 High-confidence token scoring -> L4 Tiered fallback (yellow for non-compliance, red for redline).
 */
export function matchAttributesAgainstSchema({
  schemaFields=[],
  normalized={},
  corpus='',
  materialText='',
  overrides={},
  storeDefaults={},
  packMode='single',
  now=new Date(),
}={}){
  const fullCorpus=[
    normalized?.productName,
    normalized?.recommendedTitle,
    normalized?.corpus,
    corpus,
  ].filter(Boolean).join('\n');
  const comp=parseMaterialComposition(materialText||normalized?.materialText||'');
  const attributes={};
  const provenance={};
  const checklist={green:[],yellow:[],red:[]};

  const record=(key,label,val,tier,confidence,reason)=>{
    attributes[key]=val;
    provenance[key]={tier,confidence,reason};
    if(confidence==='high'){
      checklist.green.push({scope:'attribute',key,label,value:val,reason});
    }else{
      checklist.yellow.push({scope:'attribute',key,label,value:val,reason});
    }
  };

  for(const field of schemaFields){
    const key=field.key;
    const label=field.label||key;
    const opts=Array.isArray(field.options)?field.options:[];
    const isRedline=REDLINE_FIELD_PATTERNS.test(label);

    // 0. Explicit override
    if(overrides&&overrides[key]!==undefined&&overrides[key]!==null){
      record(key,label,overrides[key],'override','high','explicit-override');
      continue;
    }

    // Store default exact (e.g. mall: 是)
    if(/商场同款/u.test(label)&&storeDefaults?.mall){
      const hit=opts.length?opts.find(o=>o===storeDefaults.mall)||storeDefaults.mall:storeDefaults.mall;
      record(key,label,hit,'store-default','high','store-default-mall');
      continue;
    }

    // L2a: Percentage-gated fabric / crotch material matching
    if(/面料|主面料|里料|裆部材质/u.test(label)&&!/成分|功能/u.test(label)){
      const targetComp=/裆部/u.test(label)?comp.crotch:/里料/u.test(label)?comp.lining:comp.outer;
      const res=matchFabricOptionByPercentage(targetComp,opts);
      if(res.status==='matched'){
        record(key,label,res.value,'L2-percentage-fabric','high',res.reason);
      }else{
        checklist.red.push({scope:'attribute',key,label,value:null,reason:res.reason});
      }
      continue;
    }

    // L2b: Tag price (redline)
    if(/吊牌价/u.test(label)){
      const tp=overrides?.tagPrice??normalized?.tagPrice;
      if(tp){
        record(key,label,String(tp),'L2-feishu-price','high','feishu-tag-price');
      }else if(field.required){
        checklist.red.push({scope:'attribute',key,label,value:null,reason:'missing-tag-price'});
      }
      continue;
    }

    // L2b-material: Verified fiber composition pairs for material compound widgets
    if(field.kind==='material'||/材质成分/u.test(label)){
      const targetComp=/裆部/u.test(label)?comp.crotch:/里料/u.test(label)?comp.lining:comp.outer;
      const sum=targetComp.reduce((acc,x)=>acc+(Number.isFinite(x.pct)?x.pct:0),0);
      if(targetComp.length>0&&sum>=99.5&&sum<=100.5){
        const pairs=targetComp.map(x=>({fiber:x.fiber,pct:x.pct}));
        record(key,label,pairs,'L2-material-composition','high',`verified-composition-${sum.toFixed(1)}pct`);
      }else if(field.required){
        checklist.red.push({scope:'attribute',key,label,value:null,reason:'missing-or-incomplete-composition-sum-100'});
      }
      continue;
    }

    // Redline protection for other redline fields (成分/执行标准/安全类别)
    if(isRedline){
      if(field.required){
        checklist.red.push({scope:'attribute',key,label,value:null,reason:'redline-requires-verified-source'});
      }
      continue;
    }

    // L2c: Season
    if(/上市年份季节|年份季节/u.test(label)){
      const s=inferSeasonFromNow(fullCorpus,normalized?.createdDate,now);
      const matchedOpt=opts.length
        ?(opts.find(o=>o===s.value)||opts.find(o=>o.includes(s.value.slice(0,4))&&o.includes(s.value.slice(-2)))||s.value)
        :s.value;
      record(key,label,matchedOpt,'L2-season',s.confidence,s.reason);
      continue;
    }

    // L2d: Pack count (条数/件数)
    if(/条数|件数|装/u.test(label)){
      const pm=fullCorpus.match(/(\d+)\s*(?:条|件|双)\s*装/u);
      if(pm){
        const n=pm[1];
        const hit=opts.find(o=>new RegExp(`^${n}(?:条|件|双)?$`,'u').test(o))||opts.find(o=>o.startsWith(n));
        if(hit){
          record(key,label,hit,'L2-pack-count','high',`matched-${pm[0]}`);
          continue;
        }
      }
    }

    // L2e: Gender (适用性别)
    if(/适用性别/u.test(label)){
      const g=matchGenderFromCorpus({productName:normalized?.productName||'',corpus:fullCorpus,options:opts});
      if(g){
        record(key,label,g.value,'L2-gender','high',g.reason);
        continue;
      }
      if(field.required){
        checklist.red.push({scope:'attribute',key,label,value:null,reason:'gender-ambiguous-left-blank'});
      }
      continue;
    }

    // L1: Exact / Synonym matching
    if(field.kind==='multi'){
      const hits=opts.filter(o=>o.length>=2&&fullCorpus.includes(o));
      if(hits.length){
        record(key,label,[...new Set(hits)],'L1-multi-exact','high','corpus-exact-multi');
        continue;
      }
    }else{
      const hit=matchBestOptionFromText(fullCorpus,opts,GENERAL_SYNONYMS);
      if(hit){
        record(key,label,hit.value,hit.tier,hit.confidence,'corpus-option-match');
        continue;
      }
    }

    // L4: Required non-compliance fallback (yellow)
    if(field.required){
      const fallbackMap=storeDefaults?.requiredFallbacks||storeDefaults?.requiredBraDefaults||{};
      let fb=fallbackMap[key];
      if(!fb&&opts.length){
        if(/图案/u.test(label))fb=opts.find(o=>o==='纯色')||opts[0];
        else if(/款式细节/u.test(label))fb=opts.find(o=>/一片式|简约|无痕|基础/u.test(o))||opts[0];
        else fb=opts[0];
      }
      if(fb){
        const val=field.kind==='multi'&&!Array.isArray(fb)?[fb]:fb;
        record(key,label,val,'L4-required-fallback','inferred','non-compliance-required-default');
      }else{
        checklist.red.push({scope:'attribute',key,label,value:null,reason:'required-field-no-options'});
      }
    }
  }

  return {attributes,provenance,checklist};
}

/**
 * Build unified green/yellow/red confidence report across attributes, assets, and size chart.
 */
export function buildConfidenceReport({
  meta={},
  attributeChecklist={green:[],yellow:[],red:[]},
  assetAudit={green:[],yellow:[],red:[]},
  sizeChartAudit={green:[],yellow:[],red:[]},
}={}){
  const green=[...(attributeChecklist.green||[]),...(assetAudit.green||[]),...(sizeChartAudit.green||[])];
  const yellow=[...(attributeChecklist.yellow||[]),...(assetAudit.yellow||[]),...(sizeChartAudit.yellow||[])];
  const red=[...(attributeChecklist.red||[]),...(assetAudit.red||[]),...(sizeChartAudit.red||[])];

  const lines=[
    `# 上架核对清单（${meta.qianniuStyle||meta.feishuStyle||'未命名'} / ${meta.categoryLabel||'未知类目'}）`,
    `- 🟢 准确命中：${green.length} 项`,
    `- 🟡 推算/兜底：${yellow.length} 项`,
    `- 🔴 留空待人工补：${red.length} 项`,
  ];
  if(yellow.length){
    lines.push('', '## 🟡 请重点扫一眼（高置信度推算 / 兜底）');
    for(const item of yellow){
      lines.push(`- **${item.label||item.key}**：\`${JSON.stringify(item.value)}\`（${item.reason||'inferred'}）`);
    }
  }
  if(red.length){
    lines.push('', '## 🔴 红线留空（需人工确认后补填）');
    for(const item of red){
      lines.push(`- **${item.label||item.key}**：未填（${item.reason||'missing'}）`);
    }
  }

  return {
    summary:{greenCount:green.length,yellowCount:yellow.length,redCount:red.length},
    green,
    yellow,
    red,
    markdown:lines.join('\n'),
  };
}
