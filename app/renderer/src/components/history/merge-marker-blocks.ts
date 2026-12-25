/** Locate complete Git conflict blocks without normalizing line endings or changing shared lines. */
export interface MarkerBlock {start:number;end:number;target:string;source:string}
export function markerBlocks(text:string):MarkerBlock[] {
  const blocks:MarkerBlock[]=[];
  const lines=text.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)??[];
  let pos=0,first=-1,width=0,source=-1,base=-1,target=-1;
  for(const raw of lines){const line=raw.replace(/[\r\n]+$/,'');
    if(first<0){const m=/^(<{7,})(?:\s|$)/.exec(line);if(m){first=pos;width=m[1]!.length;target=pos+raw.length;source=base=-1}}
    else if(source<0&&line==='='.repeat(width)){if(base<0)base=pos;source=pos+raw.length}
    else if(source<0&&base<0&&line.startsWith('|'.repeat(width))&&/^(?:\s|$)/.test(line.slice(width)))base=pos;
    else if(source>=0&&line.startsWith('>'.repeat(width))&&/^(?:\s|$)/.test(line.slice(width))){blocks.push({start:first,end:pos+raw.length,target:text.slice(target,base),source:text.slice(source,pos)});first=-1}
    pos+=raw.length;
  }
  return blocks;
}
export function chooseMarker(text:string,b:MarkerBlock,side:'target'|'source'):string{return text.slice(0,b.start)+b[side]+text.slice(b.end)}
