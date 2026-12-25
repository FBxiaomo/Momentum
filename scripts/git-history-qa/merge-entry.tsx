import {createRoot} from 'react-dom/client';
import {ProjectWorktreeAction} from '../../app/renderer/src/components/TaskRecovery';
import '../../app/renderer/src/index.css';
import '../../app/renderer/src/labs-new-ui.css';
createRoot(document.getElementById('root')!).render(<ProjectWorktreeAction projectId="qa-merge" root="qa-merge"/>);