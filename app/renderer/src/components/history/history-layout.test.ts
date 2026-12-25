import { expect,it } from "vitest";
import { layoutHistory,historyTopology,projectHistory,viewportTile,graphPaintBounds,visibleHistory,preferredHistorySelection } from "./history-layout";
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
 expect(g.edges).toHaveLength(3);expect(g.lanes).toBe(3);expect(g.points.find(p=>p.commit.id==="X")!.commit.parents).toEqual([]);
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
