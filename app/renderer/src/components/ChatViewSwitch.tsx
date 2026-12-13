import { SelectionIndicator } from "./ui/SelectionIndicator";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { setChatViewMode, useChatViewMode } from "../stores/chat-view-mode";
import "./chat-view-switch.css";

export function ChatViewSwitch() {
  const id = useId();
  const { t } = useTranslation();
  const mode = useChatViewMode();
  return (
    <div className="sb-project-switch chat-view-switch" role="radiogroup" aria-label={t("chatView.switch")}>
      <SelectionIndicator value={mode} selector=".chat-view-option:has(input:checked)" />
      {(["work", "code"] as const).map(choice => (
        <label key={choice} className="chat-view-option" title={t("chatView.choose." + choice)}>
          <input type="radio" name={id} value={choice} checked={mode === choice}
            onChange={() => setChatViewMode(choice)} />
          <span>{choice === "work" ? "Work" : "Code"}</span>
        </label>
      ))}
    </div>
  );
}
