import type { HistoryCommit } from "../../../../shared/project-history";
export const COLUMN = 146;
export const ROW = 87;
export const PAD = 78;
export interface HistoryPoint { commit:HistoryCommit; x:number; y:number; lane:number }
export interface HistoryEdge { child:string; parent:string; d:string; lane:number; clipped:boolean; fromX:number; toX:number; minY:number; maxY:number }
/** Input is Git's topo-order (children first). Reserve each outstanding parent's lane until it arrives. */
export function historyTopology(commits:HistoryCommit[],head?:string|null) {
  const slots:(string|null)[]=[], points:HistoryPoint[]=[];
  // Keep HEAD's first-parent chain straight even when Git visits the side branch first.
  const objects=new Map(commits.map(c=>[c.id,c]));
  const primary=new Set<string>();
  let cursor=head&&objects.has(head)?head:commits[0]?.id;
  while(cursor&&!primary.has(cursor)){primary.add(cursor);cursor=objects.get(cursor)?.parents[0];}
  const allocate=()=>{const i=slots.indexOf(null,1);return i<0?Math.max(1,slots.length):i};
  const assigned = new Map<string,number>();
  for(const [idx,commit] of commits.entries()){
    const lane=primary.has(commit.id)?0:assigned.get(commit.id)??allocate();
    assigned.delete(commit.id); slots[lane]=null;
    points.push({commit,x:commits.length-idx-1,y:42+lane*ROW,lane});
    for(const [i,parent] of commit.parents.entries()){
      if(assigned.has(parent)) continue;
      const next=primary.has(parent)?0:(i===0&&lane!==0?lane:allocate());
      slots[next]=parent; assigned.set(parent,next);
    }
  }
  return {points,assigned,lanes:slots.length};
}
/** Changing scale projects existing lanes, without walking Git ancestry again. */
export function projectHistory(topology:ReturnType<typeof historyTopology>,scale=1){
  const column=COLUMN*scale, {assigned,lanes}=topology;
  const points=topology.points.map(p=>({...p,x:PAD+p.x*column}));
  const lookup=new Map(points.map(p=>[p.commit.id,p]));
  const edges:HistoryEdge[]=points.flatMap(child=>child.commit.parents.map(parent=>{
    const node=lookup.get(parent), lane=node?.lane??assigned.get(parent)??child.lane;
    const x=node?.x??10,y=42+ROW*lane;
    const elbow=Math.min(column*.40,(child.x-x)*.5);
    const fork=child.lane!==0 && lane===0;
    const d=child.y===y?`M ${x} ${y} H ${child.x}`:
      fork?`M ${x} ${y} C ${x+elbow} ${y},${x+elbow} ${child.y},${x+2*elbow} ${child.y} H ${child.x}`:
      `M ${x} ${y} H ${child.x-elbow*2} C ${child.x-elbow} ${y},${child.x-elbow} ${child.y},${child.x} ${child.y}`;
    return {child:child.commit.id,parent,d,lane:fork?child.lane:lane,clipped:!node,fromX:x,toX:child.x,minY:Math.min(y,child.y),maxY:Math.max(y,child.y)};
  }));
  return {points,edges,width:PAD*2+Math.max(0,points.length-1)*column,height:Math.max(156,lanes*ROW+54),lanes};
}

export const layoutHistory=(commits:HistoryCommit[],scale=1,head?:string|null)=>projectHistory(historyTopology(commits,head),scale);

export type GraphViewport = {left:number;top:number;width:number;height:number};
/** Quantize to a reusable tile. Native scrolling moves painted pixels between tile boundaries. */
export function viewportTile(v:GraphViewport):GraphViewport {
  const x=192,y=96,left=Math.floor(Math.max(0,v.left)/x)*x,top=Math.floor(Math.max(0,v.top)/y)*y;
  return {left,top,width:v.width+x,height:v.height+y};
}
/** The paint surface never extends past either end of the actual drawing.
 * Guard space covers half a node and ordinary compositor movement between updates. */
export function graphPaintBounds(graph:{width:number;height:number},v:GraphViewport):GraphViewport{
  const left=Math.max(0,Math.min(graph.width,v.left-96)),top=Math.max(0,Math.min(graph.height,v.top-80));
  return {left,top,width:Math.max(0,Math.min(graph.width,v.left+v.width+96)-left),
    height:Math.max(0,Math.min(graph.height,v.top+v.height+80)-top)};
}
export function visibleHistory(graph:ReturnType<typeof layoutHistory>, v:GraphViewport, selected:string){
  if(graph.points.length<=12)return graph;
  const {left:l,top:t,width,height}=graphPaintBounds(graph,v),r=l+width,b=t+height;
  return {points:graph.points.filter(p=>p.commit.id===selected||(p.x>=l&&p.x<=r&&p.y>=t&&p.y<=b)),
    edges:graph.edges.filter(e=>e.fromX<=r&&e.toX>=l&&e.minY<=b&&e.maxY>=t)};
}

/** Preserve a still-visible choice; otherwise prefer the requested tip over the current HEAD. */
export function preferredHistorySelection(commits:HistoryCommit[],previous:string,preferred:string|null){
  return commits.some(c=>c.id===previous)?previous:commits.find(c=>c.id===preferred)?.id??commits[0]?.id??"";
}
