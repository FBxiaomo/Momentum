// Export original Mlin companion art as editable SVGs and a self-contained offline gallery.
// Usage: node scripts/export-mlin-cats.cjs "D:\其他文件\想法\UI动画\Mlin\猫猫ip\03-猫猫伙伴"
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const catsDir = path.join(root, 'app/renderer/src/components/mlin/cats');
const destArg = process.argv[2];
if (!destArg || !path.isAbsolute(destArg)) throw Error('Provide an absolute export directory.');
const dest = path.resolve(destArg);
const tag = '<!-- mlin-cats-gallery:2026.1 -->';
const defs = [
  ['puff','云团','Puff','薄荷蝴蝶结和小铃铛','每天洗两遍脸，偶尔会在耳朵旁留下一颗泡泡。','#c3dfd3','泡泡洗脸'],
  ['ember','橘灯','Ember','红方巾和虎斑尾巴','盯紧小鱼，屁股压低，扑！抓到了就抱紧晃一晃。','#f8d4ae','扑鱼抱抱'],
  ['ink','墨月','Ink','月牙和白手套','星星掉下来的时候，墨月会悄悄把它托回天上。','#dad5e4','接住星星'],
  ['miso','三米','Miso','豆绿色小挎包','在口袋里翻了半天，原来藏着一朵要送给你的花。','#dbe5bf','口袋献花'],
  ['cloud','雾信','Cloud','淡紫色信封','收到你的信，它会折一架小飞机，目送它飞远。','#d3dbf1','放纸飞机'],
];
const code = buildSync({entryPoints:[path.join(catsDir,'art/index.ts')], bundle:true, platform:'node', format:'cjs', write:false, logLevel:'silent'}).outputFiles[0].text;
const mod = {exports:{}};
new Function('module','exports','require',code)(mod,mod.exports,createRequire(__filename));
const { CAT_ART } = mod.exports;
const motion = buildSync({
  stdin: {
    contents: 'export { createCatAnimation } from "./cat-animation"; export { CAT_GESTURE_DURATION } from "./cat-state";',
    resolveDir: catsDir,
  },
  bundle: true, platform: 'browser', format: 'iife', globalName: 'MlinMotion', write: false,
}).outputFiles[0].text;
const idleCss = fs.readFileSync(path.join(__dirname, 'mlin-cat-gallery/svg-idle.css'), 'utf8');
const template = fs.readFileSync(path.join(__dirname,'mlin-cat-gallery/index.template.html'),'utf8');
const cats = defs.map(([id,name,en,item,blurb,color,special],i)=>({id,name,en,item,blurb,color,special,n:String(i+1).padStart(2,'0'),svg:CAT_ART[id]}));
if(cats.some(c=>typeof c.svg!=='string'||!c.svg.includes('cat-body')))throw Error('Missing layered art');
const out=new Map();
for(const c of cats){
 const svg = '<svg xmlns="http://www.w3.org/2000/svg" class="mlin-cat-visual" viewBox="0 0 180 146" data-cat="'+c.id+'" data-activity="idle" role="img" aria-label="'+c.name+'">'+c.svg+'</svg>';
 out.set('SVG/'+c.n+'-'+c.name+'.svg','<?xml version="1.0" encoding="UTF-8"?>\n'+tag+'\n'+svg.replace('>'+c.svg,'><title>'+c.name+' · '+c.en+'</title><style><![CDATA[\n'+idleCss+'\n]]></style>'+c.svg));
}
const html=template.replace('<!-- EXPORT_TAG -->',tag).replace('/* EXPORT_MOTION */',()=>motion).replace('/* EXPORT_CATS */',()=>JSON.stringify(cats).replace(/</g,'\\u003c'));
out.set('index.html',html);
fs.mkdirSync(dest,{recursive:true});
for (const rel of out.keys()){
 const target=path.join(dest,rel); let cursor=dest;
 for(const seg of rel.split('/')){
   cursor=path.join(cursor,seg);
   if(fs.existsSync(cursor)&&fs.lstatSync(cursor).isSymbolicLink()) throw Error('Not replacing a linked path: '+cursor);
 }
 if(fs.existsSync(target)&&!fs.readFileSync(target,'utf8').slice(0,200).includes(tag))throw Error('Refusing to replace a file not created by this exporter: '+target);
}
for(const [rel,body] of out){
 const p=path.join(dest,rel);fs.mkdirSync(path.dirname(p),{recursive:true});
 fs.writeFileSync(p,body,'utf8');
}
console.log('Wrote '+out.size+' files to '+dest);
