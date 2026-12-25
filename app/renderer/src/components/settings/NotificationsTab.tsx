import { useId } from "react";
import { NOTIFICATION_SOUNDS, NOTIFICATION_TURN_MODES, type NotificationSound, type NotificationTurnMode } from "@shared/notifications";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { Select } from "../Select";
import { SettingsGroup } from "./SettingsGroup";
import { Toggle } from "../ui/Toggle";
import { previewNotificationSound } from "../../lib/notification-sound";

/**
 * 通知设置页：桌面通知的三个开关 + 提示音音色。
 *
 * 提示音不在本地放任何音频文件——切换音色时用 Web Audio 现场合成并发声试听
 * （见 lib/notification-sound.ts），所以打包后不会丢资源。
 */
export function NotificationsTab(): JSX.Element {
  useUiLocale();
  const ids = {
    turn: useId(),
    permission: useId(),
    question: useId(),
    sound: useId(),
  };
  const turnComplete = useSettingsStore(state => state.notificationTurnComplete);
  const setTurnComplete = useSettingsStore(state => state.setNotificationTurnComplete);
  const permissionNotify = useSettingsStore(state => state.notificationPermission);
  const setPermissionNotify = useSettingsStore(state => state.setNotificationPermission);
  const questionNotify = useSettingsStore(state => state.notificationQuestion);
  const setQuestionNotify = useSettingsStore(state => state.setNotificationQuestion);
  const sound = useSettingsStore(state => state.notificationSound);
  const setSound = useSettingsStore(state => state.setNotificationSound);

  const turnOptions = NOTIFICATION_TURN_MODES.map(mode => ({
    value: mode,
    label: uiText(
      mode === "always" ? "ui.NotificationsTab.turnAlways"
        : mode === "unfocused" ? "ui.NotificationsTab.turnUnfocused"
          : "ui.NotificationsTab.turnOff",
    ),
  }));
  const soundOptions = NOTIFICATION_SOUNDS.map(option => ({
    value: option,
    label: uiText(
      option === "none" ? "ui.NotificationsTab.soundNone"
        : option === "default" ? "ui.NotificationsTab.soundDefault"
          : option === "crisp" ? "ui.NotificationsTab.soundCrisp"
            : "ui.NotificationsTab.soundSoft",
    ),
  }));

  return (
    <div className="settings-groups">
      <SettingsGroup title={uiText("ui.NotificationsTab.desktopSection")}>
        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor={ids.turn} className="settings-row-label">{uiText("ui.NotificationsTab.turnComplete")}</label>
            <p id={`${ids.turn}-hint`} className="settings-row-description">{uiText("ui.NotificationsTab.turnCompleteHint")}</p>
          </div>
          <div className="settings-row-control">
            <Select
              id={ids.turn}
              block
              aria-describedby={`${ids.turn}-hint`}
              value={turnComplete}
              onChange={value => setTurnComplete(value as NotificationTurnMode)}
              options={turnOptions}
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <p className="settings-row-label">{uiText("ui.NotificationsTab.permission")}</p>
            <p className="settings-row-description">{uiText("ui.NotificationsTab.permissionHint")}</p>
          </div>
          <Toggle
            checked={permissionNotify}
            ariaLabel={uiText("ui.NotificationsTab.permission")}
            onChange={setPermissionNotify}
          />
        </div>
        <div className="settings-row">
          <div className="settings-row-copy">
            <p className="settings-row-label">{uiText("ui.NotificationsTab.question")}</p>
            <p className="settings-row-description">{uiText("ui.NotificationsTab.questionHint")}</p>
          </div>
          <Toggle
            checked={questionNotify}
            ariaLabel={uiText("ui.NotificationsTab.question")}
            onChange={setQuestionNotify}
          />
        </div>
      </SettingsGroup>
      <SettingsGroup title={uiText("ui.NotificationsTab.presentationSection")}>
        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor={ids.sound} className="settings-row-label">{uiText("ui.NotificationsTab.sound")}</label>
            <p id={`${ids.sound}-hint`} className="settings-row-description">{uiText("ui.NotificationsTab.soundHint")}</p>
          </div>
          <div className="settings-row-control">
            <Select
              id={ids.sound}
              block
              aria-describedby={`${ids.sound}-hint`}
              value={sound}
              onChange={value => {
                const next = value as NotificationSound;
                setSound(next);
                // 试听：选中非「无」立刻响一次，让用户按耳朵挑音色
                if (next !== "none") previewNotificationSound(next);
              }}
              options={soundOptions}
            />
          </div>
        </div>
      </SettingsGroup>
    </div>
  );
}
