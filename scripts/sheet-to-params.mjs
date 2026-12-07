import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const TEMPLATE_HEADERS=[
  '款号',
  '产品名',
  '零售价',
  '材质',
  '尺码',
  '卖点',
  '详情文案',
  '图包目录',
  '上级目录',
  '上市年份季节',
  '主图11覆盖',
  '主图34覆盖',
  '详情图覆盖',
  '颜色图覆盖',
];

function csvEscape(val){
  const s=String(val??'');
  if(/[",\r\n]/u.test(s))return `"${s.replace(/"/g,'""')}"`;
  return s;
}

export function generateTemplateCsv(){
  const sampleRow=[
    'ST001',
    '无痕聚拢文胸',
    '298',
    '95%棉，5%氨纶',
    'M/L/XL/XXL',
    '无钢圈 聚拢 透气',
    '亲肤面料，舒适无痕',
    'D:\\REPLACE_WITH_IMAGE_PACK_ROOT\\ST001\\ST001-pack',
    'D:\\REPLACE_WITH_IMAGE_PACK_ROOT\\ST001',
    '2025年春季',
    '',
    '',
    '',
    '黑色=颜色图/1.jpg;肤色=颜色图/2.jpg',
  ];
  return '\uFEFF'+[
    TEMPLATE_HEADERS.map(csvEscape).join(','),
    sampleRow.map(csvEscape).join(','),
  ].join('\r\n')+'\r\n';
}

export function parseCsvText(text,{delimiter=null}={}){
  const clean=String(text??'').replace(/^\uFEFF/,'');
  if(!clean.trim())return [];
  const firstLine=clean.split(/\r?\n/u)[0]||'';
  const sep=delimiter||(firstLine.includes('\t')&&!firstLine.includes(',')?'\t':',');

  const rows=[];
  let row=[];
  let field='';
  let inQuotes=false;

  for(let i=0;i<clean.length;i++){
    const ch=clean[i];
    if(inQuotes){
      if(ch==='"'){
        if(clean[i+1]==='"'){
          field+='"';
          i++;
        }else{
          inQuotes=false;
        }
      }else{
        field+=ch;
      }
    }else if(ch==='"'){
      inQuotes=true;
    }else if(ch===sep){
      row.push(field);
      field='';
    }else if(ch==='\r'){
      if(clean[i+1]==='\n')i++;
      row.push(field);
      rows.push(row);
      row=[];
      field='';
    }else if(ch==='\n'){
      row.push(field);
      rows.push(row);
      row=[];
      field='';
    }else{
      field+=ch;
    }
  }
  if(field.length>0||row.length>0){
    row.push(field);
    rows.push(row);
  }

  const nonEmpty=rows.filter(r=>r.some(c=>String(c).trim()!==''));
  if(nonEmpty.length<2)return [];
  const headers=nonEmpty[0].map(h=>String(h).trim());
  return nonEmpty.slice(1).map(cells=>{
    const obj={};
    headers.forEach((h,idx)=>{
      if(h)obj[h]=String(cells[idx]??'').trim();
    });
    return obj;
  });
}

function splitListField(val){
  const s=String(val??'').trim();
  if(!s)return null;
  if(s.startsWith('[')){
    try{
      const arr=JSON.parse(s);
      if(Array.isArray(arr))return arr.map(x=>String(x).trim()).filter(Boolean);
    }catch{}
  }
  const items=s.split(/[;\r\n]+/u).map(x=>x.trim()).filter(Boolean);
  return items.length?items:null;
}

function parseColorMapField(val){
  const s=String(val??'').trim();
  if(!s)return null;
  if(s.startsWith('{')){
    try{
      const obj=JSON.parse(s);
      if(obj&&typeof obj==='object'&&!Array.isArray(obj))return obj;
    }catch{}
  }
  const out={};
  for(const part of s.split(/[;\r\n]+/u)){
    const idx=part.indexOf('=');
    if(idx<=0)continue;
    const k=part.slice(0,idx).trim();
    const v=part.slice(idx+1).trim();
    if(k&&v)out[k]=v;
  }
  return Object.keys(out).length?out:null;
}

export function buildParamsFromRow(row,{packMode='single'}={}){
  if(!row||typeof row!=='object')throw new Error('SHEET_ROW_REQUIRED');
  const style=String(row['款号']||row.qianniuStyle||row.style||'').trim();
  if(!style)throw new Error('SHEET_STYLE_REQUIRED');

  const rawPrice=row['零售价']??row['价格']??row.price??row.salePrice;
  const price=Number(rawPrice);
  if(!Number.isFinite(price)||price<=0)throw new Error('SHEET_PRICE_INVALID:'+String(rawPrice??''));

  const primaryPackDir=String(row['图包目录']||row.primaryPackDir||'').trim();
  if(!primaryPackDir)throw new Error('SHEET_PACK_DIR_REQUIRED');
  const parentStyleDir=String(row['上级目录']||row.parentStyleDir||'').trim()||path.dirname(primaryPackDir);

  const productName=String(row['产品名']||row['×产品名']||row.productName||style).trim();
  const material=String(row['材质']||row['×材质']||row.material||'').trim();
  const sizes=String(row['尺码']||row['×尺码']||row.sizes||'').trim();
  const sellingPoint=String(row['卖点']||row.sellingPoint||'').trim();
  const detailCopyText=String(row['详情文案']||row.detailCopyText||'').trim();

  const overrides={};
  const season=String(row['上市年份季节']||row.season||'').trim();
  if(season)overrides.season=season;
  const m11=splitListField(row['主图11覆盖']||row.main11Files);
  if(m11)overrides.main11Files=m11;
  const m34=splitListField(row['主图34覆盖']||row.main34Files);
  if(m34)overrides.main34Files=m34;
  const det=splitListField(row['详情图覆盖']||row.detailFiles);
  if(det)overrides.detailFiles=det;
  const colors=parseColorMapField(row['颜色图覆盖']||row.colorFiles);
  if(colors)overrides.colorFiles=colors;

  return {
    qianniuStyle:style,
    erpQueryStyle:String(row.erpQueryStyle||style).trim(),
    packMode,
    price,
    primaryPackDir,
    parentStyleDir,
    feishuWashLabelPath:null,
    detailCopyText,
    feishuRecord:{
      款号:style,
      '×产品名':productName,
      '×材质':material,
      '×尺码':sizes,
      卖点:sellingPoint,
      零售价:price,
    },
    imagePackSizeData:row.imagePackSizeData||null,
    overrides,
  };
}

function parseCliArgs(argv){
  const out={};
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(a==='--init-template')out.initTemplate=argv[++i];
    else if(a==='--input')out.input=argv[++i];
    else if(a==='--style')out.style=argv[++i];
    else if(a==='--row')out.row=Number(argv[++i]);
    else if(a==='--out')out.out=argv[++i];
    else if(a==='--pack-mode')out.packMode=argv[++i];
  }
  return out;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const args=parseCliArgs(process.argv.slice(2));
  try{
    if(args.initTemplate){
      fs.mkdirSync(path.dirname(path.resolve(args.initTemplate)),{recursive:true});
      fs.writeFileSync(args.initTemplate,generateTemplateCsv(),'utf8');
      console.log(JSON.stringify({ok:true,action:'init-template',out:path.resolve(args.initTemplate)}));
    }else if(args.input){
      const raw=fs.readFileSync(args.input,'utf8');
      const ext=path.extname(args.input).toLowerCase();
      let rows;
      if(ext==='.json'){
        const parsed=JSON.parse(raw);
        rows=Array.isArray(parsed)?parsed:[parsed];
      }else{
        rows=parseCsvText(raw,{delimiter:ext==='.tsv'?'\t':null});
      }
      let target=null;
      if(args.style){
        target=rows.find(r=>String(r['款号']||r.qianniuStyle||r.style||'').trim()===args.style.trim());
      }else if(Number.isInteger(args.row)&&args.row>=1){
        target=rows[args.row-1];
      }else{
        target=rows[0];
      }
      if(!target)throw new Error('SHEET_TARGET_ROW_NOT_FOUND');
      const params=buildParamsFromRow(target,{packMode:args.packMode||'single'});
      const json=JSON.stringify(params,null,2);
      if(args.out){
        fs.mkdirSync(path.dirname(path.resolve(args.out)),{recursive:true});
        fs.writeFileSync(args.out,json,'utf8');
        console.log(JSON.stringify({ok:true,action:'convert',style:params.qianniuStyle,out:path.resolve(args.out)}));
      }else{
        console.log(json);
      }
    }else{
      console.error(JSON.stringify({
        ok:false,
        error:'ARGS_REQUIRED',
        usage:[
          'node scripts/sheet-to-params.mjs --init-template <out.csv>',
          'node scripts/sheet-to-params.mjs --input <file.csv|file.tsv|file.json> [--style <CODE> | --row <1-based>] --out <params.json>',
        ],
      }));
      process.exitCode=1;
    }
  }catch(err){
    console.error(JSON.stringify({ok:false,error:err?.message||String(err)}));
    process.exitCode=1;
  }
}
