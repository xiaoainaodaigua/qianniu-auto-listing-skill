import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const PLACEHOLDER_RE=/REPLACE_WITH_|YOUR_/u;
const SKILL_ROOT=path.resolve(fileURLToPath(new URL('..',import.meta.url)));

function findPlaceholders(obj,prefix=''){
  const hits=[];
  if(obj===null||obj===undefined)return hits;
  if(typeof obj==='string'){
    if(PLACEHOLDER_RE.test(obj))hits.push({path:prefix,value:obj});
    return hits;
  }
  if(Array.isArray(obj)){
    obj.forEach((v,i)=>hits.push(...findPlaceholders(v,`${prefix}[${i}]`)));
    return hits;
  }
  if(typeof obj==='object'){
    for(const [k,v] of Object.entries(obj)){
      hits.push(...findPlaceholders(v,prefix?`${prefix}.${k}`:k));
    }
  }
  return hits;
}

export function mergeProfileAndRules(profile,rules={}){
  const merged={
    ...rules,
    ...profile,
    category:profile?.category||rules?.category,
    erp:profile?.erp||rules?.erp,
    feishu:profile?.feishu||rules?.feishu,
    imageRoots:profile?.imageRoots||rules?.imageRoots||[],
    storeDefaults:{
      ...(rules?.storeDefaults||{}),
      ...(profile?.storeDefaults||{}),
      requiredBraDefaults:{
        ...(rules?.storeDefaults?.requiredBraDefaults||{}),
        ...(profile?.storeDefaults?.requiredBraDefaults||{}),
      },
      certificate:profile?.storeDefaults?.certificate||rules?.storeDefaults?.certificate,
      assetFallback:profile?.storeDefaults?.assetFallback||rules?.storeDefaults?.assetFallback,
    },
  };
  if(!merged.storeDefaults.brand&&merged.brand)merged.storeDefaults.brand=merged.brand;
  return merged;
}

export function validateSkillConfig({profile,rules={},params=null,offline=false}={}){
  const errors=[];
  const warnings=[];

  if(!profile||typeof profile!=='object'){
    errors.push({code:'CONFIG_PROFILE_MISSING',message:'store-profile.json is required.'});
    return {ok:false,errors,warnings};
  }

  for(const hit of findPlaceholders(profile,'profile')){
    errors.push({code:'CONFIG_PLACEHOLDER_UNCONFIGURED',field:hit.path,value:hit.value});
  }
  for(const hit of findPlaceholders(rules,'rules')){
    // Allow EXAMPLE_STYLE inside rules.overrides as reference sample if desired, warn instead unless active
    if(hit.path.startsWith('rules.overrides.EXAMPLE_STYLE')){
      warnings.push({code:'RULES_EXAMPLE_OVERRIDE_PRESENT',field:hit.path});
    }else{
      errors.push({code:'CONFIG_PLACEHOLDER_UNCONFIGURED',field:hit.path,value:hit.value});
    }
  }
  if(params){
    for(const hit of findPlaceholders(params,'params')){
      errors.push({code:'CONFIG_PLACEHOLDER_UNCONFIGURED',field:hit.path,value:hit.value});
    }
  }

  const reqProfile=[
    ['store',profile.store],
    ['brand',profile.brand||profile.storeDefaults?.brand],
    ['category.id',profile.category?.id],
    ['erp.warehouse',profile.erp?.warehouse],
    ['storeDefaults.certificate.name',profile.storeDefaults?.certificate?.name],
    ['storeDefaults.certificate.key',profile.storeDefaults?.certificate?.key],
  ];
  for(const [field,val] of reqProfile){
    if(!val||!String(val).trim())errors.push({code:'CONFIG_FIELD_REQUIRED',field});
  }

  if(params){
    if(!params.qianniuStyle||!String(params.qianniuStyle).trim()){
      errors.push({code:'PARAMS_STYLE_REQUIRED',field:'params.qianniuStyle'});
    }
    if(!params.primaryPackDir||!String(params.primaryPackDir).trim()){
      errors.push({code:'PARAMS_PACK_DIR_REQUIRED',field:'params.primaryPackDir'});
    }else if(!offline&&!fs.existsSync(params.primaryPackDir)){
      errors.push({code:'PARAMS_PACK_DIR_NOT_FOUND',field:'params.primaryPackDir',path:params.primaryPackDir});
    }
    if(!params.feishuRecord||typeof params.feishuRecord!=='object'){
      errors.push({code:'PARAMS_FEISHU_RECORD_REQUIRED',field:'params.feishuRecord'});
    }
  }

  if(!offline&&Array.isArray(profile.imageRoots)){
    for(const root of profile.imageRoots){
      if(root&&!PLACEHOLDER_RE.test(root)&&!fs.existsSync(root)){
        warnings.push({code:'IMAGE_ROOT_NOT_FOUND',path:root});
      }
    }
  }

  return {ok:errors.length===0,errors,warnings};
}

function parseCliArgs(argv){
  const out={offline:false};
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(a==='--profile')out.profilePath=argv[++i];
    else if(a==='--rules')out.rulesPath=argv[++i];
    else if(a==='--params')out.paramsPath=argv[++i];
    else if(a==='--offline')out.offline=true;
  }
  return out;
}

if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(fileURLToPath(import.meta.url))){
  const args=parseCliArgs(process.argv.slice(2));
  const profilePath=path.resolve(args.profilePath||path.join(SKILL_ROOT,'config','store-profile.json'));
  const rulesPath=path.resolve(args.rulesPath||path.join(SKILL_ROOT,'config','rules.json'));
  const readJson=(p,required=false)=>{
    if(!fs.existsSync(p)){
      if(required)return {missing:true,path:p};
      return {};
    }
    return JSON.parse(fs.readFileSync(p,'utf8'));
  };
  const profile=readJson(profilePath,true);
  if(profile.missing){
    console.log(JSON.stringify({
      ok:false,
      errors:[{
        code:'CONFIG_PROFILE_MISSING',
        path:profilePath,
        hint:'Copy config/store-profile.example.json to config/store-profile.json and fill your store details.',
      }],
      warnings:[],
    },null,2));
    process.exit(2);
  }
  const rules=readJson(rulesPath,false);
  const params=args.paramsPath?readJson(path.resolve(args.paramsPath),true):null;
  if(params?.missing){
    console.log(JSON.stringify({ok:false,errors:[{code:'PARAMS_FILE_MISSING',path:params.path}],warnings:[]},null,2));
    process.exit(2);
  }
  const result=validateSkillConfig({profile,rules,params,offline:args.offline});
  console.log(JSON.stringify(result,null,2));
  if(!result.ok)process.exit(2);
}
