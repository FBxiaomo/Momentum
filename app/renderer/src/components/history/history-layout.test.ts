import { expect,it } from "vitest";
import { layoutHistory,historyTopology,projectHistory,projectVerticalHistory,stepLane,viewportTile,graphPaintBounds,visibleHistory,preferredHistorySelection } from "./history-layout";
const c=(id:string,...parents:string[])=>({id,parents,subject:id,date:"",refs:"",author:""});
it("draws a real fork and convergence left to right; parent precedes child visually",()=>{
 const graph=layoutHistory([c("D","A","C"),c("C","B"),c("A","B"),c("B")]);
 expect(graph.points.find(p=>p.commit.id==="B")!.lane).toBe(0);
 expect(graph.edges).toHaveLength(4);expect(graph.lanes).toBe(2);
 for(const edge of graph.edges)expect(graph.points.find(p=>p.commit.id===edge.parent)!.x).toBeLessThan(graph.points.find(p=>p.commit.id===edge.child)!.x);
 expect(graph.edges.every(e=>!e.clipped)).toBe(true);
});
it("marks missing parents as clipped rather than inventing nodes or roots",()=>{
 const graph=layoutHistory([c("D","A","C")]);expect(graph.points).toHaveLength(1);
 expect(graph.edges.filter(e=>e.clipped)).toHaveLength(2);
});
it("handles disconnected roots and octopus merges without inventing edges",()=>{
 const g=layoutHistory([c("X"),c("M","A","B","C"),c("A"),c("B"),c("C")],1,"M");
 expect(g.edges).toHaveLength(3);expect(g.lanes).toBe(4);expect(g.points.find(p=>p.commit.id==="X")!.commit.parents).toEqual([]);
 // 四个独立根并列在最左同一列，不同通道互不重叠
 const rootCols=new Set(["A","B","C","X"].map(id=>g.points.find(p=>p.commit.id===id)!.x));
 expect(rootCols.size).toBe(1);
});

it("keeps selected nodes and crossing edges while culling off-screen nodes",()=>{
 const commits=Array.from({length:48},(_,i)=>c("c"+i,...(i<47?["c"+(i+1)]:[])));
 commits[0]!.parents.push("c47");const graph=layoutHistory(commits);
 const visible=visibleHistory(graph,{left:2000,top:0,width:300,height:200},"c0");
 expect(visible.points.length).toBeLessThan(9);expect(visible.points.some(p=>p.commit.id==="c0")).toBe(true);
 expect(visible.edges.some(e=>e.child==="c0"&&e.parent==="c47")).toBe(true);
});

it("selects the explicit branch tip even when HEAD is an ancestor on the page",()=>{
 const commits=[c("tip","HEAD"),c("HEAD","base"),c("base")];
 expect(preferredHistorySelection(commits,"","tip")).toBe("tip");
 expect(preferredHistorySelection(commits,"","HEAD")).toBe("HEAD");
 expect(preferredHistorySelection(commits,"base","tip")).toBe("base");
 expect(preferredHistorySelection([c("older")],"","tip")).toBe("older");
});

it("reuses the same tile across sub-tile pans and covers its visible right and bottom edges",()=>{
 const tile=(left:number,top:number)=>viewportTile({left,top,width:640,height:300});
 expect(tile(192,96)).toEqual(tile(383,191));expect(tile(384,192)).not.toEqual(tile(383,191));
 for(const [x,y] of [[0,0],[191,95],[192,96],[383,191],[2381,711]] as const){
   const t=tile(x,y);expect(t.left).toBeLessThanOrEqual(x);expect(t.top).toBeLessThanOrEqual(y);
   expect(t.left+t.width).toBeGreaterThanOrEqual(x+640);expect(t.top+t.height).toBeGreaterThanOrEqual(y+300);
 }
});
it("projection changes horizontal scale without changing the actual topology",()=>{
 const t=historyTopology([c("D","B","C"),c("C","A"),c("B","A"),c("A","outside")],"D");
 const narrow=projectHistory(t,.76),wide=projectHistory(t,1.48);
 expect(narrow.points.map(p=>[p.commit.id,p.lane,p.y])).toEqual(wide.points.map(p=>[p.commit.id,p.lane,p.y]));
 expect(narrow.edges.map(e=>[e.child,e.parent,e.clipped])).toEqual(wide.edges.map(e=>[e.child,e.parent,e.clipped]));
 expect(wide.width).toBeGreaterThan(narrow.width);
});

it("keeps the SVG inside the real canvas near both far edges without clipping the viewport",()=>{
 const size={width:7018,height:3360},v={left:6130,top:2500,width:888,height:860},bounds=graphPaintBounds(size,viewportTile(v));
 expect(bounds.left+bounds.width).toBe(size.width);expect(bounds.top+bounds.height).toBe(size.height);
 expect(bounds.left).toBeLessThan(v.left);expect(bounds.top).toBeLessThan(v.top);
});

it("does not route fork edges through unrelated branch nodes sharing the same base",()=>{
 const commits=[c("M2","M1"),c("A2","A1"),c("A1","P0"),c("B2","B1"),c("B1","P0"),c("M1","P0"),c("P0")];
 const graph=layoutHistory(commits,1,"M2");
 const byId=new Map(graph.points.map(p=>[p.commit.id,p]));
 expect(byId.get("A1")!.lane).not.toBe(byId.get("B1")!.lane);
 expect(byId.get("A2")!.lane).toBe(byId.get("A1")!.lane);
 expect(byId.get("B2")!.lane).toBe(byId.get("B1")!.lane);
 // 断言所有边的水平段不经过任何非端点节点
 for(const edge of graph.edges){
  const child=byId.get(edge.child)!;
  const parent=byId.get(edge.parent);
  if(!parent) continue;
  const isFork=edge.d.includes(" C ") && edge.d.endsWith(` H ${child.x}`);
  const horizontalY=isFork?child.y:parent.y;
  for(const p of graph.points){
   if(p.commit.id===edge.child || p.commit.id===edge.parent) continue;
   if(p.y===horizontalY && p.x>edge.fromX && p.x<edge.toX){
    // 主线内部直连除外（primary 自身单调）
    expect(horizontalY===42 && parent.lane===0 && child.lane!==0).toBe(true);
   }
  }
 }
});

it("handles side-branch back-merge from primary without passing through side-branch parents",()=>{
 // S2 在副道上合并更早的主线节点 P0，中间隔着同通道的 S1，不应走沿 S2 通道水平延伸的 fork 路径
 const commits=[c("M2","M1"),c("S2","S1","P0"),c("S1","P0"),c("M1","P0"),c("P0")];
 const graph=layoutHistory(commits,1,"M2");
 const byId=new Map(graph.points.map(p=>[p.commit.id,p]));
 const backMerge=graph.edges.find(e=>e.child==="S2"&&e.parent==="P0")!;
 expect(backMerge.d.endsWith(` H ${byId.get("S2")!.x}`)).toBe(false);
});

it("reuses a deferred fork lane after the primary base commit appears",()=>{
 const commits=[c("M2","M1"),c("A1","M1"),c("M1","P0"),c("B1","P0"),c("P0")];
 const graph=layoutHistory(commits,1,"M2");
 const byId=new Map(graph.points.map(p=>[p.commit.id,p]));
 expect(byId.get("A1")!.lane).toBe(1);
 expect(byId.get("B1")!.lane).toBe(1);
 // M1 与 B1 共享第 1 列，M2 与 A1 共享第 2 列，大幅提升信息密度
 expect(byId.get("M1")!.x).toBe(byId.get("B1")!.x);
 expect(byId.get("M2")!.x).toBe(byId.get("A1")!.x);
});

it("gives distinct lanes to parallel one-commit branches forked from the same base",()=>{
 const commits=[c("H","b0"),c("t0","b0"),c("t1","b0"),c("t2","b0"),c("b0")];
 const graph=layoutHistory(commits,1,"H");
 const lanes=["t0","t1","t2"].map(id=>graph.points.find(p=>p.commit.id===id)!.lane);
 expect(new Set(lanes).size).toBe(3);
 expect(graph.lanes).toBe(4);
 // 并行分支共享同一竖坐标，画布只需 2 列宽
 expect(new Set(["H","t0","t1","t2"].map(id=>graph.points.find(p=>p.commit.id===id)!.x)).size).toBe(1);
});

it("steps between adjacent lanes by nearest x coordinate",()=>{
 const commits=[c("M2","M1"),c("A2","A1"),c("A1","P0"),c("B2","B1"),c("B1","P0"),c("M1","P0"),c("P0")];
 const graph=layoutHistory(commits,1,"M2");
 expect(stepLane(graph.points,"M2",1)).toBe("A2");
 expect(stepLane(graph.points,"A2",1)).toBe("B2");
 expect(stepLane(graph.points,"B2",-1)).toBe("A2");
 expect(stepLane(graph.points,"M2",-1)).toBeUndefined();
});

it("projects vertical list graph from newest at top to oldest at bottom",()=>{
 const topology=historyTopology([c("D","A","C"),c("C","B"),c("A","B"),c("B","outside")],"D");
 const vertical=projectVerticalHistory(topology);
 expect(vertical.points.map(p=>p.commit.id)).toEqual(["D","A","C","B"]);
 expect(vertical.points[0]!.y).toBeLessThan(vertical.points[3]!.y);
 expect(vertical.edges.filter(e=>e.clipped)).toHaveLength(1);
});
