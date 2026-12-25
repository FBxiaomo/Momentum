/** A draft selection is inert. Only an explicit first send may materialize it. */
export type WorkspaceChoice = { kind:"local" } | { kind:"existing"; key:string; label?:string } | { kind:"new"; base:string };
export type WorkspaceLocation = { key:string|null; directory:string; branch:string|null; managed:boolean; missing?:boolean };
