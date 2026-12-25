import { createRoot } from "react-dom/client";
import { ProjectWorktreeAction } from "../../app/renderer/src/components/TaskRecovery";
createRoot(document.getElementById("root")!).render(<ProjectWorktreeAction projectId="history-qa" root="fixture-repo"/>);
