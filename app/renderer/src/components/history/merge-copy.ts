import {useUiLocale} from '../../lib/i18n';
import entries from '../../../../shared/i18n/git-merge-ui.json';
export type MergeLabel = keyof typeof entries;
export function useMergeCopy() {
  const idx=useUiLocale().startsWith('zh')?0:1;
  return (key:MergeLabel)=>entries[key][idx]!;
}
export function blockerLabel(code:string): MergeLabel {
  return ['unrelated','dirty','busy','locked','operation','unsupported-conflict','target-changed','unavailable','repository-hooks','signing-policy','merge-options'].includes(code) ? code as MergeLabel : 'unknown';
}