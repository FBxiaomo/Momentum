import { uiText } from "./i18n";
export function splitMlinMessage(text: string) {
  const title = (text.split(/\r?\n/, 1)[0] ?? "").slice(0,200);
  return { title, note: text.slice(title.length).trimStart() };
}

type Api = Pick<Window["electronAPI"],"project"|"todos"|"composerDrafts"|"conv">;
export async function prepareMlinTask(api:Api, storage:Pick<Storage,"getItem"|"setItem">, projectId:string,id:number,createdAt:number){
  const project=(await api.project.list()).find(p=>p.id===projectId&&p.exists!==false);
  if(!project||!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(createdAt)) throw Error(uiText("mlin.work.missing"));
  const res=await api.todos.list(project.path);
  if(!res.ok) throw Error(res.error||uiText("mlin.work.failed"));
  const item=res.data?.todos.find(i=>i.id===id&&i.createdAt===createdAt&&i.source==="mlin");
  if(!item) throw Error(uiText("mlin.work.missing"));
  const scope="mlin-task:"+encodeURIComponent(project.id)+":"+id+":"+createdAt;
  const linked=storage.getItem(scope+":session");
  let sid:string|undefined;
  if(linked){
    const sessions=await api.conv.list(project.path);
    if(sessions.some(s=>s.sessionId===linked)) sid=linked;
    else throw Error(uiText("mlin.work.sessionMissing"));
  }
  if(!sid&&!storage.getItem(scope+":seeded")){
    if(!api.composerDrafts) throw Error(uiText("ui.Mlin.restartRequired"));
    const key="project:"+scope;
    if(!(await api.composerDrafts.read(key))) await api.composerDrafts.save(key,[item.title,item.note].filter(Boolean).join("\n\n"));
    storage.setItem(scope+":seeded","1");
  }
  return {scope,name:project.name,path:project.path,title:item.title,sid};
}
