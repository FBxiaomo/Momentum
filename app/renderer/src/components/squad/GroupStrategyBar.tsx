import { useId } from "react";
import { groupStrategies, squadRoles, type GroupMember, type GroupStrategy } from "@shared/squad-team";
import { uiText } from "../../lib/i18n";
import { ProviderMark } from "../ui/ProviderLogo";
import { RoundedIcon } from "../ui/RoundedIcon";
import { SelectionIndicator } from "../ui/SelectionIndicator";
import type { GroupChoice } from "./group-members";
import "./group-strategy.css";

const icons = { auto: "wand", discuss: "chat", review: "shield" } as const;
export function strategyName(strategy: GroupStrategy, single: boolean) {
  return uiText("squad.strategy." + (single && strategy !== "discuss" ? strategy === "review" ? "selfReview" : "solo" : strategy));
}

function strategyHint(strategy: GroupStrategy, single: boolean) {
  const key = single ? ({ auto: "direct", review: "selfReview", discuss: "soloDiscuss" } as const)[strategy] : strategy;
  return uiText("squad.strategy." + key + "Help");
}

export function StrategyBar({ strategy, inspecting, fileCount, members, recipients, disabled, choose, select, configure }: {
  strategy: GroupStrategy;
  inspecting: boolean;
  fileCount: number;
  members: GroupMember[];
  recipients: GroupMember[];
  disabled: boolean;
  choose: (value: GroupStrategy) => void;
  select: (name: string) => void;
  configure: () => void;
}) {
  const single = recipients.length < 2;
  const all = members.length > 1 && members.length === recipients.length;
  const id = useId();
  function hint(value: GroupStrategy) {
    if (!inspecting || value === "discuss") return strategyHint(value, single);
    if (fileCount) return uiText(value === "review" ? "squad.strategy.splitReview" : "squad.strategy.split", { count: fileCount });
    if (value === "review") return uiText(single ? "squad.strategy.inspectSelfReview" : "squad.strategy.reviewInspect");
    return uiText(single ? "squad.strategy.inspectOne" : "squad.strategy.inspectHint");
  }
  const audience = members.length < 2 ? uiText("squad.team.add") :
    all ? uiText("squad.strategy.wholeTeam", { count: members.length }) : uiText("squad.strategy.inviteAll");
  const tooltip = members.length < 2 ? uiText("squad.team.solo") : all ?
    uiText("squad.strategy.onlyLead", { name: members[0]!.name }) : uiText("squad.strategy.allHelp", {
      names: members.map(member => member.name).join(" · "),
    });
  return <div className="group-strategy-bar">
    <div className="group-modes" role="group" aria-label={uiText("squad.strategy.choose")}>
      <SelectionIndicator value={strategy} />
      {groupStrategies.map(value => <button type="button" key={value} disabled={disabled} data-strategy={value}
        aria-pressed={value === strategy} title={hint(value)} aria-describedby={value === strategy ? id : undefined}
        onClick={() => { if (value !== strategy) choose(value); }}>
        <RoundedIcon name={icons[value]} size={14} />
        <span>{strategyName(value, single)}</span>
      </button>)}
    </div>
    <button type="button" className="group-invite-all" disabled={disabled} data-all={all || undefined}
      title={tooltip} aria-label={all ? tooltip : audience}
      onClick={() => members.length < 2 ? configure() : select(all ? members[0]!.name : uiText("squad.allTag"))}>
      <RoundedIcon name={members.length < 2 ? "add" : "squad"} size={15} />
      <span>{audience}</span>
      {all && <RoundedIcon name="close" size={12} />}
    </button>
    <span id={id} className={strategy === "auto" && !inspecting ? "sr-only" : "group-strategy-hint"}>
      {hint(strategy)}
    </span>
  </div>;
}

export function TeamWelcome({ members, choices, configure, address }: {
  members: GroupMember[];
  choices: GroupChoice[];
  configure: () => void;
  address: (name: string) => void;
}) {
  if (!members.length) return <div className="group-welcome">
    <p>{uiText(choices.length ? "squad.team.first" : "squad.emptyCatalog")}</p>
    <button type="button" className="settings-action group-start" onClick={configure}>
      <RoundedIcon name="add" size={15} />{uiText(choices.length ? "squad.chooseMember" : "squad.manageProviders")}
    </button>
  </div>;
  return <div className="group-welcome">
    <p>{members.length === 1 ? uiText("squad.strategy.soloHelp") :
      uiText("squad.strategy.welcome", { name: members[0]!.name })}</p>
    <div className="group-lineup" role="group" aria-label={uiText("squad.configure")}>
      {members.map((member, index) => {
        const choice = choices.find(item => item.route === member.route);
        const detail = choice ? uiText(index === 0 ? "squad.team.lead" : "squad.focus." + (member.focus ?? "auto")) : uiText("pi.unavailable");
        return <button key={member.route} type="button" title={choice?.display.label ?? uiText("squad.issue.model")}
          aria-label={uiText(choice ? "squad.address" : "squad.team.replace", { name: member.name })}
          data-unavailable={!choice || undefined} onClick={() => choice ? address(member.name) : configure()}>
          {choice ? <ProviderMark icon={choice.display.icon} /> : <RoundedIcon name="issue" size={20} />}
          <span className="min-w-0"><strong className="block truncate">{member.name}</strong><small>{detail}</small></span>
        </button>;
      })}
      {members.length < squadRoles.length && <button type="button" className="group-lineup-add"
        aria-label={uiText("squad.team.add")} title={uiText("squad.team.add")} onClick={configure}>
        <RoundedIcon name="add" size={17} />
      </button>}
    </div>
  </div>;
}
