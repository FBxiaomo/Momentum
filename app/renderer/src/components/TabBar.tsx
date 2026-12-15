import { useTranslation } from "react-i18next";
import { useTabStore } from "../stores/tab-store";
import { WindowControls } from "./WindowControls";
import { BlurMorphText } from "./ui/BlurMorphText";

interface TabBarProps {
  /** 当前项目名称（用于顶部栏显示「项目名 / 对话名称」） */
  projectName?: string;
}

function renderProjectPrefix(name: string) {
  return name && (
    <>
      <span className="tabbar-project-name" title={name}>{name}</span>
      <span className="tabbar-title-sep" aria-hidden="true">/</span>
    </>
  );
}

export function TabBar({ projectName }: TabBarProps): JSX.Element {
  const { t } = useTranslation();
  const tabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const closeTab = useTabStore((s) => s.closeTab);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  // 空会话保留文字层以便淡出，Mlin 在首条消息前也有独立标题。
  const visible = activeTab && (activeTab.isMlin || activeTab.sessionId || activeTab.type !== "chat");
  const prefix = visible && !activeTab.isMlin && activeTab.type !== "squad" ? projectName ?? "" : "";
  const title = visible ? (activeTab.titleKey ? t(activeTab.titleKey) : activeTab.title) : "";

  return (
    <div className="tabbar-v3">
      <WindowControls />
      <div className="tabbar-title-group">
        <BlurMorphText className="tabbar-prefix" text={prefix} renderText={renderProjectPrefix} />
        {activeTab?.type === "file" && activeTab.dirty && <span className="w-1.5 h-1.5 mr-1.5 rounded-full bg-accent shrink-0" />}
        <BlurMorphText className="tabbar-session-title" text={title}
          renderText={name => <span title={name}>{name}</span>} />
        {activeTab?.type === "file" && (
          <button
            type="button"
            aria-label={`${t("common.close")}: ${title}`}
            title={t("common.close")}
            className="tabbar-file-close no-drag"
            onClick={() => closeTab(activeTab.id)}
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}
