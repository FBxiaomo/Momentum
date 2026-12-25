// Bundle only purpose-built fixture results. Never include actual source, Git objects, or browser profiles.
import fs from 'node:fs';
import path from 'node:path';
const dir=path.resolve(process.argv[2]),out=path.join(dir,'evidence');
fs.mkdirSync(out,{recursive:true});
const q=(xs,p)=>{const n=xs.filter(Number.isFinite).sort((a,b)=>a-b);return n.length?+(n[Math.ceil(n.length*p)-1].toFixed(1)):null};
const pairs=[];
for(const size of [100,200]){
  const pair={size};
  for(const variant of ['before','after']){
    const source=JSON.parse(fs.readFileSync(path.join(dir,variant,size+'-raw.json'),'utf8'));
    source.fixture.repo='isolated-fixture-'+size;
    fs.writeFileSync(path.join(out,variant+'-'+size+'.json'),JSON.stringify(source,null,2));
    const s=source.stats, allPages=s.flatMap(x=>x.pageMs), fr=s.flatMap(x=>x.firstFrames.intervals);
    pair[variant]={open:q(s.map(x=>x.openMs),.5),page:q(allPages,.5),p95:q(allPages,.95),
      intervals:q(fr,.95),longFrames:fr.filter(x=>x>50).length,zoom:q(s.flatMap(x=>x.firstFrames.zoom),.95),
      longTasks:s.flatMap(x=>x.firstFrames.long).length,bytes:s[0].historyBytes,dom:s[0].initial.dom,
      nodes:s[0].initial.nodes,deepNodes:s[0].deep.nodes,deepDOM:s[0].deep.dom,
      selected:q(s.map(x=>x.selectedMs),.5),branch:s.every(x=>x.branchLocated),beyond:s.every(x=>x.beyond),rank:source.fixture.targetHistoryRank};
  }pairs.push(pair)
}
const rows=pairs.flatMap(({size,before:a,after:b})=>[[size,'旧',a],[size,'新',b]]).map(([size,version,x])=>'| '+[size,version,x.open,x.page,x.p95,x.bytes,x.nodes+' / '+x.dom,x.deepNodes+' / '+x.deepDOM,x.intervals,x.zoom].join(' | ')+' |').join('\n');
const report=['# Momentum 横向 Git 图：大仓库实测','','测试对象是工作树中的生产界面、真实 preload 与项目历史 IPC、真实本机 Git。用的是隔离的 Electron 窗口与生成的 Git 仓库，不是用户项目现场或完整安装包。','','| 不同分支 tip | 版本 | 打开含 HEAD 详情，中位 ms | 翻页中位 ms | 翻页 P95 ms | 浏览前 384 条的历史响应 UTF‑8 JSON 字节 | 相同首屏：图节点 / 弹窗 DOM | 第八批：节点 / 弹窗 DOM¹ | 同首屏帧间隔 P95 ms | 缩放至下一帧 P95 ms |','|---:|:---|---:|---:|---:|---:|:---|:---|---:|---:|',rows,'','¹ 两版到达同一历史深度时，旧版保留前 384 条，新版停在第八页，只挂载当前视口附近的元素；两者第八批展示范围不同。首屏的 48 条、HEAD、1,200 项文件总数完全相同。','',...pairs.map(({size,after:b})=>' - '+size+' 分支：第九页可打开；搜索位于独立 git rev-list 第 '+b.rank+' 条的真实长名分支，点击至该 tip 选中的中位时间 '+b.selected+'ms，已核对同一 SHA 的实际文件变更。新版同首屏 300 个 rAF 间隔中 >50ms 的次数：'+b.longFrames+'，此段浏览器记录的长任务：'+b.longTasks+'。'),'','每种规模每版 3 次，翻页各 21 次。AMD Ryzen 7 8845HS，Windows 11，Electron 43.8.10；1380×780 离屏软件渲染，另实测 640px 窄窗。帧间隔不是物理显示器 FPS。测试仓为 2,100 / 5,200 提交、100 / 200 个不同 tip、相同 HEAD 上三份工作目录、单提交 1,200 条文件变更；不是 GB 级二进制素材或真实团队仓库。每页 48 条，不限 384 的历史窗口。明细首批挂载 24 个，最多展开前 240 个，实际总数另行标注。','','查看原始记录：before/after + 分支数 JSON 包含每次打开/翻页/动画的逐项数据；tail-check.json 为 Git 全量序列末页的独立对照。对用户提供的截图均来自真实渲染，但库数据为合成测试数据。'].join('\n');
fs.writeFileSync(path.join(out,'Momentum-Git-规模测试报告.md'),report);
for(const nm of ['200-overview.png','200-branch-search.png','200-narrow.png','tail-check.json'])fs.copyFileSync(path.join(dir,'after',nm),path.join(out,nm));
console.log(JSON.stringify(pairs));console.log(out);
