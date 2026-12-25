import { createRoot } from "react-dom/client";
import { TurnFileChangesCard } from "../../app/renderer/src/components/TurnFileChanges";
import { WorkspaceCommitIndicator } from "../../app/renderer/src/components/history/WorkspaceCommitIndicator";
import "../../app/renderer/src/index.css";
import "../../app/renderer/src/labs-new-ui.css";
const props = { projectId: "qa-project", sessionId: "qa-session" };
createRoot(document.getElementById("root")!).render(<main className="p-5">
  <TurnFileChangesCard {...props} root="QA" summaryOnly record={{id:"qa-turn",anchorEntryId:"qa-message",
    expiresAt: Date.now()+90000, files:[{path:"layout.ts",kind:"modified",added:1,removed:1,hasDiff:true}]}}/>
  <WorkspaceCommitIndicator {...props}/>
</main>);
