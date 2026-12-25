import {useMergeCopy,type MergeLabel} from './merge-copy';
const hints:ReadonlyArray<readonly [RegExp,MergeLabel]>=[
 [/MERGE_UNSUPPORTED_LOCAL_FILTER/,'filters'],[/configured model changed/i,'aiChanged'],[/binary, deleted|Unsupported merge content/i,'aiFormat'],[/too large/i,'aiLarge'],[/incomplete or unusable proposal|Invalid.*merge proposal/i,'aiRetry'],[/abort|cancelled|timed out/i,'aiAbort'],[/analysis is already running/i,'aiRunning'],[/Conflict changed/i,'draftChanged'],[/No AI model configured/i,'aiMissing'],
 [/MERGE_DRAFT_CHANGED/,'draftChanged'],[/MERGE_UNRESOLVED_MARKERS/,'markers'],[/MERGE_(?:STALE|FINAL_REF_MISMATCH)/,'stale'],[/MERGE_DRAFT_EXPIRED/,'expired'],[/MERGE_BLOCKED/,'serverBlocked']
];
export function GitMergeError({message}:{message:string}){
 const tr=useMergeCopy();const match=hints.find(([pattern])=>pattern.test(message))?.[1];
 const technical=!!match||/Error:|MERGE_/i.test(message);
 return technical?<><p>{tr(match??'actionFailed')}</p><details><summary>{tr('technical')}</summary><code>{message}</code></details></>:<>{message}</>;
}