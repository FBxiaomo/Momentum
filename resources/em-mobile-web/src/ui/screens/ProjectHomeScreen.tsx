import type { ConnectionStatus } from '../../core/types';
import { Icon } from '../components/icons';

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6 || hour >= 18) return '晚上好';
  return hour < 12 ? '早上好' : '下午好';
}

export function ProjectHomeScreen({ connection, draft, statusLabel, onDraftChange, onOpenProjects,
  onChooseProject, onManageDevices }: {
  connection: ConnectionStatus;
  draft: string;
  statusLabel: string;
  onDraftChange: (value: string) => void;
  onOpenProjects: () => void;
  onChooseProject: () => void;
  onManageDevices: () => void;
}) {
  const connected = connection === 'connected';
  return (
    <div className="screen project-home">
      <header className="project-home-header">
        <button type="button" className="project-home-icon" onClick={onOpenProjects} aria-label="浏览项目">
          <Icon name="folder" size={23} />
        </button>
        <button type="button" className="project-home-icon" onClick={onManageDevices}
          aria-label={`设备状态，${statusLabel}`}>
          <Icon name="system" size={23} />
          <span className="project-home-status" data-connection={connection} />
        </button>
      </header>
      <div className="project-home-greeting">
        <h1>{greeting()}</h1>
        <p>今天想推进哪件事？</p>
        {!connected && <p className="project-home-offline" role="status">{statusLabel}</p>}
      </div>
      <form className="project-home-composer" onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim() && connected) onChooseProject();
      }}>
        <button type="button" onClick={onOpenProjects} aria-label="选择项目">
          <Icon name="plus" size={23} />
        </button>
        <input aria-label="任务草稿" placeholder="写下你的任务" value={draft}
          onChange={(event) => onDraftChange(event.currentTarget.value)} />
        <button type="submit" disabled={!draft.trim() || !connected} aria-label="选择项目并继续">
          <Icon name="send" size={22} />
        </button>
      </form>
    </div>
  );
}
