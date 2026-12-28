import type { HistoryCommit } from "../../../../shared/project-history";
export const COLUMN = 146;
export const ROW = 94;
export const PAD = 78;
export interface HistoryPoint { commit:HistoryCommit; x:number; y:number; lane:number }
export interface HistoryEdge { child:string; parent:string; d:string; lane:number; clipped:boolean; fromX:number; toX:number; minY:number; maxY:number }
/**
 * 先按 DAG 最长路径分层计算列号（允许同一竖坐标放置多个无因果依赖的并行提交），
 * 再按列从右到左分配通道，确保同列节点互不重叠、所有父子边严格左旧右新且不穿过无关节点。
 */
export function historyTopology(commits:HistoryCommit[],head?:string|null) {
  if (!commits.length) return { points: [] as HistoryPoint[], assigned: new Map<string, number>(), lanes: 0 };

  const objects = new Map(commits.map(c => [c.id, c]));
  const primary = new Set<string>();
  let cursor = head && objects.has(head) ? head : commits[0]?.id;
  while (cursor && !primary.has(cursor)) {
    primary.add(cursor);
    cursor = objects.get(cursor)?.parents[0];
  }

  // 1. 逆序（旧 → 新）计算每个提交的最早合法列号，使并行分支共享同一竖坐标。
  const colOf = new Map<string, number>();
  let maxCol = 0;
  for (let i = commits.length - 1; i >= 0; i--) {
    const commit = commits[i]!;
    let col = 0;
    for (const parent of commit.parents) {
      const parentCol = colOf.get(parent);
      if (parentCol !== undefined && parentCol + 1 > col) col = parentCol + 1;
    }
    colOf.set(commit.id, col);
    if (col > maxCol) maxCol = col;
  }

  // 2. 按列号分桶（每列内主线优先，其余保持原 topo-order 顺序）。
  const buckets: HistoryCommit[][] = Array.from({ length: maxCol + 1 }, () => []);
  for (const commit of commits) {
    buckets[colOf.get(commit.id)!]!.push(commit);
  }
  for (const bucket of buckets) {
    if (bucket.length > 1) {
      bucket.sort((a, b) => Number(primary.has(b.id)) - Number(primary.has(a.id)));
    }
  }

  // 3. 按列从右到左（maxCol → 0）分批分配通道，确保视觉 X 轴上的通道生命周期严格不重叠。
  const slots: (string | null)[] = [];
  const assigned = new Map<string, number>();
  const deferredRelease = new Map<string, number[]>();
  const points: HistoryPoint[] = [];

  const allocate = (blocked: Set<number>) => {
    for (let i = 1; i < slots.length; i++) {
      if (slots[i] == null && !blocked.has(i)) return i;
    }
    let next = Math.max(1, slots.length);
    while (blocked.has(next)) next++;
    return next;
  };

  const reserveUntil = (parent: string, lane: number) => {
    slots[lane] = `fork:${parent}`;
    const list = deferredRelease.get(parent);
    if (list) list.push(lane);
    else deferredRelease.set(parent, [lane]);
  };

  for (let col = maxCol; col >= 0; col--) {
    const columnCommits = buckets[col]!;
    if (!columnCommits.length) continue;

    // 预释放：起点在本列 lane 0 的分叉边向右延伸，不经过本列副道节点，本列可复用这些通道。
    for (const commit of columnCommits) {
      const toFree = deferredRelease.get(commit.id);
      if (toFree) {
        for (const l of toFree) {
          if (slots[l] === `fork:${commit.id}`) slots[l] = null;
        }
        deferredRelease.delete(commit.id);
      }
    }

    // 第一阶段：为本列所有提交确定各自通道（同列内绝不复用同一通道）。
    const usedInCol = new Set<number>();
    const placed: Array<{ commit: HistoryCommit; lane: number }> = [];
    for (const commit of columnCommits) {
      let lane: number;
      if (primary.has(commit.id)) {
        lane = 0;
      } else {
        const preset = assigned.get(commit.id);
        lane = preset !== undefined && !usedInCol.has(preset) ? preset : allocate(usedInCol);
      }
      usedInCol.add(lane);
      if (lane >= slots.length) slots.length = lane + 1;
      placed.push({ commit, lane });
    }

    // 第二阶段：释放到达本列的占位，并写入节点坐标。
    for (const { commit, lane } of placed) {
      assigned.delete(commit.id);
      if (slots[lane] === commit.id) slots[lane] = null;
      points.push({ commit, x: col, y: 42 + lane * ROW, lane });
    }

    // 第三阶段：为本列所有提交的父节点预留通道。
    for (const { commit, lane } of placed) {
      let primaryParent: string | undefined;
      for (const [i, parent] of commit.parents.entries()) {
        if (primary.has(parent)) {
          if (!primaryParent) primaryParent = parent;
          if (!assigned.has(parent)) {
            slots[0] = parent;
            assigned.set(parent, 0);
          }
          continue;
        }
        if (assigned.has(parent)) continue;
        const next = i === 0 && lane !== 0 && slots[lane] == null ? lane : allocate(usedInCol);
        slots[next] = parent;
        assigned.set(parent, next);
      }
      if (lane !== 0 && primaryParent && slots[lane] == null) {
        reserveUntil(primaryParent, lane);
      }
    }
  }

  return { points, assigned, lanes: slots.length };
}
/** Changing scale projects existing lanes, without walking Git ancestry again. */
export function projectHistory(topology:ReturnType<typeof historyTopology>,scale=1){
  const column=COLUMN*scale, {assigned,lanes}=topology;
  const points=topology.points.map(p=>({...p,x:PAD+p.x*column}));
  const lookup=new Map(points.map(p=>[p.commit.id,p]));
  const pointsByLane=new Map<number,number[]>();
  for(const p of points){
    const xs=pointsByLane.get(p.lane);
    if(xs) xs.push(p.x); else pointsByLane.set(p.lane,[p.x]);
  }
  const hasObstacleOnLane=(laneIdx:number, minX:number, maxX:number)=>{
    const xs=pointsByLane.get(laneIdx);
    if(!xs) return false;
    for(const px of xs){ if(px>minX && px<maxX) return true; }
    return false;
  };
  const edges:HistoryEdge[]=points.flatMap(child=>child.commit.parents.map(parent=>{
    const node=lookup.get(parent), lane=node?.lane??assigned.get(parent)??child.lane;
    const x=node?.x??10,y=42+ROW*lane;
    const elbow=Math.min(column*.40,(child.x-x)*.5);
    const fork=child.lane!==0 && lane===0 && !hasObstacleOnLane(child.lane, x, child.x);
    const d=child.y===y?`M ${x} ${y} H ${child.x}`:
      fork?`M ${x} ${y} C ${x+elbow} ${y},${x+elbow} ${child.y},${x+2*elbow} ${child.y} H ${child.x}`:
      `M ${x} ${y} H ${child.x-elbow*2} C ${child.x-elbow} ${y},${child.x-elbow} ${child.y},${child.x} ${child.y}`;
    return {child:child.commit.id,parent,d,lane:fork?child.lane:lane,clipped:!node,fromX:x,toX:child.x,minY:Math.min(y,child.y),maxY:Math.max(y,child.y)};
  }));
  const maxCol = topology.points.reduce((m, p) => Math.max(m, p.x), 0);
  return {points,edges,width:PAD*2+maxCol*column,height:Math.max(180,lanes*ROW+76),lanes};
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

/** 在横向图谱中按 ↑(−1)/↓(+1) 切换到相邻通道里水平位置最近的提交。 */
export function stepLane(points:HistoryPoint[], currentId:string, direction:-1|1):string|undefined {
  const cur = points.find(p => p.commit.id === currentId);
  if (!cur) return undefined;
  let best: HistoryPoint | undefined;
  let bestLaneDist = Infinity;
  let bestXDist = Infinity;
  for (const p of points) {
    const laneDiff = (p.lane - cur.lane) * direction;
    if (laneDiff <= 0) continue;
    const xDist = Math.abs(p.x - cur.x);
    if (laneDiff < bestLaneDist || (laneDiff === bestLaneDist && xDist < bestXDist)) {
      best = p;
      bestLaneDist = laneDiff;
      bestXDist = xDist;
    }
  }
  return best?.commit.id;
}

export const V_ROW = 38;
export const V_LANE = 16;
export const V_PAD = 14;
export interface VerticalHistoryEdge { child:string; parent:string; d:string; lane:number; clipped:boolean }
export interface VerticalHistoryPoint { commit:HistoryCommit; x:number; y:number; lane:number; index:number }

/** 将同一套拓扑投影为高密度纵向列表（最新在顶，较早在底）。 */
export function projectVerticalHistory(topology:ReturnType<typeof historyTopology>) {
  const { assigned, lanes } = topology;
  const points: VerticalHistoryPoint[] = topology.points.map((p, index) => ({
    commit: p.commit,
    lane: p.lane,
    index,
    x: V_PAD + p.lane * V_LANE,
    y: V_ROW / 2 + index * V_ROW,
  }));
  const lookup = new Map(points.map(p => [p.commit.id, p]));
  const height = Math.max(V_ROW, points.length * V_ROW);
  const width = Math.max(44, V_PAD * 2 + Math.max(0, lanes - 1) * V_LANE);
  const edges: VerticalHistoryEdge[] = points.flatMap(child => child.commit.parents.map(parent => {
    const node = lookup.get(parent);
    const lane = node?.lane ?? assigned.get(parent) ?? child.lane;
    const px = V_PAD + lane * V_LANE;
    const py = node ? node.y : height - 4;
    const elbow = Math.min(V_ROW * 0.5, Math.abs(py - child.y) * 0.45);
    const fork = child.lane !== 0 && lane === 0;
    const d = child.x === px
      ? `M ${child.x} ${child.y} V ${py}`
      : fork
        ? `M ${child.x} ${child.y} V ${py - elbow * 2} C ${child.x} ${py - elbow}, ${px} ${py - elbow}, ${px} ${py}`
        : `M ${child.x} ${child.y} C ${child.x} ${child.y + elbow}, ${px} ${child.y + elbow}, ${px} ${child.y + elbow * 2} V ${py}`;
    return { child: child.commit.id, parent, d, lane: fork ? child.lane : lane, clipped: !node };
  }));
  return { points, edges, width, height, lanes };
}
