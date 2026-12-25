import {describe,it,expect} from 'vitest';
import {chooseMarker,markerBlocks} from './merge-marker-blocks';
describe('reviewing a conflict block',()=>{
  it('keeps shared hunks, CRLF, later conflicts and eof',()=>{
    const input='unchanged\r\n<<<<<<< HEAD\r\ntarget\r\n||||||| ancestor\r\nold\r\n=======\r\nsource\r\n>>>>>>> topic\r\nshared\r\n<<<<<<< HEAD\r\nleft\r\n=======\r\nright\r\n>>>>>>> topic\r\nend';
    const [first,second]=markerBlocks(input);expect(first?.target).toBe('target\r\n');expect(second?.source).toBe('right\r\n');
    const after=chooseMarker(input,first!,'source');expect(after).toContain('unchanged\r\nsource\r\nshared\r\n<<<<<<< HEAD');expect(chooseMarker(after,markerBlocks(after)[0]!,'target')).toBe('unchanged\r\nsource\r\nshared\r\nleft\r\nend');
  });
  it('leaves incomplete / mismatched markers for manual editing',()=>{expect(markerBlocks('<<<<<<<< HEAD\na\n=======\nb\n>>>>>>> tip')).toEqual([])});
  it('handles empty sides without duplicating the common lines',()=>{const s='a\n<<<<<<< HEAD\n=======\nadded\n>>>>>>> topic\nb';expect(chooseMarker(s,markerBlocks(s)[0]!,'target')).toBe('a\nb')});
});