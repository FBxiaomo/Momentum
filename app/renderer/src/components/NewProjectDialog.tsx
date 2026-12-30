import { DialogCloseButton } from "./ui/DialogCloseButton";
import { applyFeatureRecommendations } from "./new-project/feature-recommendations";
import { CreationStepViewport } from "./new-project/CreationStepViewport";
import { appText } from "../lib/i18n";
import { uiText, useUiLocale } from "../lib/i18n";
import { useState, useRef, useEffect, useCallback } from "react";
import { buildFeatureRecommendPrompt, buildInitTriggerPrompt, buildInitInstruction, systemMessage } from "../../../shared/prompts";
import type { SystemMessagePayload } from "../../../shared/prompts";
import { ProjectBasics, FeatureList, DeliveryForm, platformLabels } from "./new-project/StepComponents";
import { DEFAULT_DATA, SCENE_OPTIONS, TARGET_OPTIONS, UI_STYLE_OPTIONS, type ProjectFormData, type FeatureItem } from "./new-project/ProjectFormTypes";
import { useMintChat } from "./new-project/useMintChat";
import { useSettingsStore } from "../stores/settings-store";
import { Modal } from "./ui/Modal";
import { createVisualSpec, visualSpecPrompt, type VisualSelection } from "../../../shared/visual-design/spec";
function visualSelection(data: ProjectFormData): VisualSelection { return {projectName:data.name,projectDescription:data.description,styleId:data.uiStyle,palette:"default",effect:data.uiEffect,brandId:"",layout:data.uiLayout,targets:data.targets}; }
import { deliveryContext, projectProfile } from "./new-project/project-requirements";
import { deploymentChoices, freshCreationData, updateCreationData } from "./new-project/creation-rules";
import { isRecoverableProject, matchesCreationInput, prepareCreationProject, recommendationContextChanged, type PendingCreation } from "./new-project/project-creation";
import { PROJECT_DRAFT_KEY, parseProjectDraft } from "./new-project/project-draft";

// ---- Helpers ----

/** IPC 错误剥壳：invoke 抛错被 Electron 包装成 "Error invoking remote method 'x': Error: 中文"，
 *  去掉包装只留业务文案（技术报错不展示原始堆栈） */
function cleanIpcError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  const m = msg.match(/^Error invoking remote method '[^']+': (?:Error: )?([\s\S]+)$/);
  return (m?.[1]?.trim() || msg).trim() || uiText("ui.NewProjectDialog.couldNotCreateProject");
}

function buildContext(data: ProjectFormData, step?: number): string {
  const targets = data.targets.map((v) => TARGET_OPTIONS.find((o) => o.value === v)?.label || v).join("、");
  const sceneLabel = SCENE_OPTIONS.find((o) => o.value === data.scene)?.label || data.scene;
  const parts: string[] = [];
  const push = (s: string) => parts.push(s);

  // Step 1: basics
  push(`名称「${data.name}」，项目形式「${targets}」`);
  if (data.description) push(`描述「${data.description}」`);
  if (data.scene && data.scene !== "unknown") push(`项目场景「${sceneLabel}」`);

  // Step 2+: features
  if (!step || step >= 2) {
    const features = data.features.map((f) => f.name.trim()).filter(Boolean).join("；");
    push(`功能清单：「${features || "待补充"}」`);
  }

  // Step 3+: UI style
  if ((!step || step >= 3) && data.targets.some((target) => target !== "cli")) {
    const uiLabel = UI_STYLE_OPTIONS.find((o) => o.value === data.uiStyle)?.label || data.uiStyle;
    push(`UI 风格「${uiLabel || "未指定"}」`);
    const designContext = visualSpecPrompt(createVisualSpec(visualSelection(data)));
    if (designContext) push(designContext);
  }

  // Step 3: appearance and delivery preferences use the same resolved values as initialization.
  if (!step || step >= 3) parts.push(...deliveryContext(data));

  return `项目信息：${parts.join("。")}。`;
}

async function saveProjectProfile(projectPath: string, specification: string, visual?: VisualSelection): Promise<string> {
  const result: unknown = await window.electronAPI.project.saveProfile(projectPath, specification, visual);
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true) {
    throw new Error(result && typeof result === "object" && "error" in result && typeof result.error === "string" ? result.error : uiText("creation.profileSaveFailed"));
  }
  if(!("creationRevision" in result)||typeof result.creationRevision!=="string"||!/^[a-f0-9]{64}$/u.test(result.creationRevision))throw new Error(uiText("creation.profileSaveFailed"));
  return result.creationRevision;
}

// ---- Main Component ----

interface NewProjectDialogProps {
  onClose: () => void;
  onCreated: (project: Project, sessionId?: string | null) => void;
}

export function NewProjectDialog({ onClose, onCreated }: NewProjectDialogProps): JSX.Element {
  useUiLocale();
  const [draft] = useState(() => parseProjectDraft(sessionStorage.getItem(PROJECT_DRAFT_KEY)));
  // Preserve existing drafts: 0 was basics, 1 the feature list, 2 or 3 style and delivery.
  const [reviewing, setReviewing] = useState(() => (draft?.step ?? 0) >= 2);
  const [featuresOpen, setFeaturesOpen] = useState(() =>
    draft?.step === 1 || !!draft?.data.features.some(item => item.name.trim()));
  const draftStep = reviewing ? 2 : featuresOpen ? 1 : 0;
  const [data, setData] = useState<ProjectFormData>(() => draft?.data ?? { ...freshCreationData(), dir: useSettingsStore.getState().defaultProjectDir || DEFAULT_DATA.dir });
  const [initializing, setInitializing] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const pathRef = useRef<string | null>(null);
  const [pendingCreation, setPendingCreation] = useState<PendingCreation | undefined>(draft?.pendingCreation);
  const [recoveredProject, setRecoveredProject] = useState<Project | null>(null);
  const [checkingRecovery, setCheckingRecovery] = useState(!!draft?.pendingCreation);
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const creationCompleteRef = useRef(false);
  const recommendationGenerationRef = useRef(0);
  const [loadingRec, setLoadingRec] = useState<string | null>(null);
  const [recommendationFailed, setRecommendationFailed] = useState(false);
  const { startSession, askForm, disposeFormRequests } = useMintChat(pathRef);

  const [deploymentNotice, setDeploymentNotice] = useState(draft?.deploymentReset ?? false);
  const updateData = useCallback((patch: Partial<ProjectFormData>) => {
    if (recommendationContextChanged(data, patch)) {
      recommendationGenerationRef.current++;
      setLoadingRec(null);
      setRecommendationFailed(false);
    }
    if (patch.targets) setDeploymentNotice(!deploymentChoices(patch.targets).includes(data.deployPlatform));
    if (patch.deployPlatform) setDeploymentNotice(false);
    setData(previous => updateCreationData(previous, patch));
  }, [data]);

  useEffect(() => {
    if (!creationCompleteRef.current) sessionStorage.setItem(PROJECT_DRAFT_KEY, JSON.stringify({ data, step: draftStep, pendingCreation }));
  }, [data, draftStep, pendingCreation]);

  // A draft supplies only a hint. Never exempt a directory from conflict checks without main-process validation.
  useEffect(() => {
    let cancelled = false;
    setRecoveredProject(null);
    setRecoveryFailed(false);
    if (!pendingCreation) { setCheckingRecovery(false); return; }
    setCheckingRecovery(true);
    void window.electronAPI.project.get(pendingCreation.projectId).then(project => {
      if (cancelled) return;
      if (isRecoverableProject(pendingCreation, project)) setRecoveredProject(project);
      else { setPendingCreation(undefined); setCreateError(uiText("creation.recoveryChanged")); }
    }).catch(() => { if (!cancelled) setRecoveryFailed(true); })
      .finally(() => { if (!cancelled) setCheckingRecovery(false); });
    return () => { cancelled = true; };
  }, [pendingCreation, recoveryAttempt]);

  const continuingCreation = !!recoveredProject && matchesCreationInput(pendingCreation, data);

  // Closing the dialog cancels only its form requests; formal project sessions are independent.
  useEffect(() => () => { recommendationGenerationRef.current++; disposeFormRequests(); }, [disposeFormRequests]);

  // Windows and macOS support Unicode folder names. The preview and both create paths
  // use the same name without starting a background model request.
  const previewDirName = continuingCreation && pendingCreation ? pendingCreation.directoryName : data.name.trim();
  const resolveDirName = async (name: string) => name.trim();

  // 目录冲突即时预检：目录名与基目录确定后探测「已存在非空」——Step1 就红字预警（创建必被拒）
  const [dirConflict, setDirConflict] = useState(false);
  useEffect(() => {
    if (continuingCreation || !previewDirName || !data.dir.trim()) { setDirConflict(false); return; }
    let cancelled = false;
    const name = data.name.trim(), baseDir = data.dir.trim();
    window.electronAPI.project.checkDir(baseDir, previewDirName, name)
      .then(({ conflict, resumeProject }) => {
        if (cancelled) return;
        setDirConflict(conflict);
        if (resumeProject && !matchesCreationInput(pendingCreation, data)) {
          setPendingCreation({ projectId: resumeProject.id, projectPath: resumeProject.path, directoryName: resumeProject.directoryName, name, baseDir });
        }
      })
      .catch(() => { if (!cancelled) setDirConflict(false); });
    return () => { cancelled = true; };
  }, [previewDirName, data.dir, data.name, continuingCreation, pendingCreation]);

  const hasUi = data.targets.some((target) => target !== "cli");
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (createError) bodyRef.current?.querySelector<HTMLElement>(".creation-wizard-pane:not([hidden])")?.scrollTo({ top: 0 }); }, [createError]);

  const canNext = () => {
    return data.name.trim() !== "" && data.dir.trim() !== "" && (!dirConflict || continuingCreation) && !initializing && !checkingRecovery && !recoveryFailed;
  };

  const handleRecommendFeatures = async () => {
    const generation = ++recommendationGenerationRef.current;
    setLoadingRec("features");
    setRecommendationFailed(false);
    const ctx = `项目名称：${data.name}，${buildContext(data, 1)}`;
    const featurePrompt = buildFeatureRecommendPrompt(ctx);
    // 表单辅助仅请求文本，沿用当前默认模型。
    const resp = await askForm(featurePrompt, "features");
    if (generation !== recommendationGenerationRef.current) return;
    setLoadingRec(null);
    if (resp) {
      // Extract the first contiguous block of bullet-point lines only.
      const parsed: FeatureItem[] = [];
      for (const raw of resp.split("\n")) {
        const line = raw.trim();
        if (/^[-•*]\s/.test(line)) {
          const name = line.replace(/^[-•*]\s*/, "");
          if (name) parsed.push({ name });
        } else if (parsed.length > 0) {
          break; // end of bullet block — skip commentary below
        }
      }
      if (parsed.length > 0) setData((current) => {
        if (generation !== recommendationGenerationRef.current) return current;
        return { ...current, features: applyFeatureRecommendations(current.features, parsed) };
      });
      else setRecommendationFailed(true);
    }
    else setRecommendationFailed(true);
  };

  // Closing preserves the draft, including a verifiable hint if submission already created a project.
  const handleCancel = () => {
    if (!creatingRef.current) onClose();
  };

  const creatingRef = useRef(false);

  /** Only a successful startup identity completes creation; failures retain the project and draft for retry. */
  const launchSession = useCallback(async (project: Project, prompt: string, payload: SystemMessagePayload,creationRevision:string): Promise<void> => {
    const identity = await startSession(prompt, {...payload,details:{...payload.details,creationProjectId:project.id,creationRevision}});
    creationCompleteRef.current = true;
    sessionStorage.removeItem(PROJECT_DRAFT_KEY);
    onCreated(project, identity.sessionId);
  }, [startSession, onCreated]);

  const prepareProject = async (): Promise<Project> => {
    recommendationGenerationRef.current++;
    setLoadingRec(null);
    const result = await prepareCreationProject(data, pendingCreation, window.electronAPI.project, resolveDirName);
    if (!result) {
      setPendingCreation(undefined);
      setRecoveredProject(null);
      throw new Error(uiText("creation.recoveryChanged"));
    }
    pathRef.current = result.project.path;
    setPendingCreation(result.pending);
    setRecoveredProject(result.project);
    // Persist immediately: later profile/session failures must not orphan the created project on reopen.
    sessionStorage.setItem(PROJECT_DRAFT_KEY, JSON.stringify({ data, step: draftStep, pendingCreation: result.pending }));
    return result.project;
  };

  /** Submit: resolve or recover the project, persist its configuration, start a session, then navigate. */
  const handleCreate = async () => {
    if (creatingRef.current || !canNext()) return;
    if (!data.name.trim()) { setCreateError(uiText("ui.NewProjectDialog.enterAProjectNameFirst")); return; }
    creatingRef.current = true;
    setInitializing(true);
    try {
      const project = await prepareProject();
      setCreateError(null);

      // 流程深度（原型/文档/编码）的判定权在 Mint（creation-guide skill），前端不参与——
      // 这里只按 产品形态 / 部署 / AI / 存储 四个维度生成技术规范 platformSpec
      const profile = projectProfile(data);
      // 初始化/重试时同步宿主仍拥有的项目规则，后续按项目规则的既有流程加载。
      const creationRevision=await saveProjectProfile(project.path, [profile.platformSpec, profile.initSteps, ...deliveryContext(data)].join("\n"), hasUi ? visualSelection(data) : undefined);
      const initPrompt = buildInitTriggerPrompt(project.path, buildContext(data), buildInitInstruction(profile), data.targets, profile);
      await launchSession(project, initPrompt, systemMessage("project-created", initPrompt),creationRevision);
    } catch (e: unknown) {
      setCreateError(cleanIpcError(e));
      console.error("[NewProjectDialog] create failed:", e);
    } finally {
      setInitializing(false);
      creatingRef.current = false;
    }
  };

  const handleCreateBlank = async () => {
    if (!canNext() || creatingRef.current || continuingCreation) return;
    creatingRef.current = true;
    setInitializing(true);
    recommendationGenerationRef.current++;
    setLoadingRec(null);
    disposeFormRequests();
    try {
      const project = await window.electronAPI.project.create({ name: data.name.trim(), path: data.dir.trim(), kind: "blank" });
      creationCompleteRef.current = true;
      sessionStorage.removeItem(PROJECT_DRAFT_KEY);
      onCreated(project);
    } catch (e: unknown) {
      setCreateError(cleanIpcError(e));
      console.error("[NewProjectDialog] blank create failed:", e);
    } finally {
      setInitializing(false);
      creatingRef.current = false;
    }
  };

  const title = reviewing ? uiText(hasUi ? "ui.ProjectFormTypes.appearanceAndDelivery" : "ui.ProjectFormTypes.delivery") : uiText("nav.newProject");
  const featuresCount = data.features.filter(item => item.name.trim()).length;
  const summary = [data.name.trim(), ...platformLabels(data.targets),
    featuresCount ? uiText("creation.wizard.featureCount", { count: featuresCount }) : ""].filter(Boolean).join(" · ");

  const notices = <>
    {deploymentNotice && <p role="status" className="creation-wizard-notice">{uiText("creation.deploymentReset")}</p>}
    {checkingRecovery && <p role="status" className="creation-wizard-notice">{uiText("creation.checkingRecovery")}</p>}
    {recoveryFailed && <p role="alert" className="creation-wizard-notice text-danger">{uiText("creation.recoveryFailed")} <button type="button" className="underline" onClick={() => setRecoveryAttempt(value => value + 1)}>{uiText("creation.checkAgain")}</button></p>}
    {!checkingRecovery && !recoveryFailed && recoveredProject && <p role="status" className="creation-wizard-notice">{uiText(continuingCreation ? "creation.resumeHint" : "creation.newIdentityHint")}</p>}
    {reviewing && dirConflict && <p role="alert" className="creation-wizard-notice text-danger">{uiText("ui.StepComponents.thisDirectoryExistsAndIsNonemptyOr")}</p>}
    {reviewing && loadingRec && <p role="status" className="creation-wizard-notice">{uiText("ui.StepComponents.mintIsSuggestingFeatures")}</p>}
    {createError && <p role="alert" className="creation-wizard-notice text-danger whitespace-pre-wrap break-all">{appText(createError)}</p>}
  </>;

  return (
    <Modal overlayClassName="creation-dialog-overlay modal-overlay" overlayClose={false} onClose={handleCancel}>
      <div ref={bodyRef} className="creation-dialog creation-wizard modal-card" data-step={reviewing ? 2 : 1}
        role="dialog" aria-modal="true" aria-labelledby="new-project-title">
        <header className="creation-wizard-header">
          <h2 id="new-project-title" className="creation-wizard-step-title" tabIndex={-1}>
            <span key={title} className="title-change">{title}</span>
          </h2>
          <span className="creation-progress-count" aria-label={uiText("creation.progress")}>{reviewing ? "2 / 2" : "1 / 2"}</span>
          <DialogCloseButton disabled={initializing} onClick={handleCancel} />
        </header>
        <CreationStepViewport step={reviewing ? 2 : 1} pages={[
          { id: 1, content: <>
            {!reviewing && notices}
            <fieldset disabled={initializing} className="creation-step-content" aria-label={uiText("ui.ProjectFormTypes.basicInformation")}>
              <ProjectBasics data={data} onChange={updateData} previewDirName={previewDirName} dirConflict={dirConflict} />
              <FeatureList data={data} onChange={updateData} open={featuresOpen} onOpenChange={setFeaturesOpen}
                onRecommendFeatures={handleRecommendFeatures} loading={!!loadingRec} failed={recommendationFailed} />
            </fieldset>
          </> },
          { id: 2, content: <>
            {reviewing && notices}
            <p className="creation-review-summary" title={summary}>{summary}</p>
            <fieldset disabled={initializing} className="creation-step-content" aria-label={uiText("ui.ProjectFormTypes.delivery")}>
              <DeliveryForm data={data} onChange={updateData} />
            </fieldset>
          </> },
        ]} />
        <footer className="creation-wizard-footer">
          {/* 快速双击切页按钮时，第二次点击不能变成同位置的创建操作。键盘点击的 detail 为 0。 */}
          {reviewing ? (
            <button type="button" className="settings-action creation-wizard-previous" disabled={initializing}
              onClick={() => setReviewing(false)}>{uiText("ui.NewProjectDialog.previousStep")}</button>
          ) : (
            <button type="button" className="settings-action creation-wizard-direct" data-tone="quiet"
              disabled={!canNext() || continuingCreation} title={uiText("creation.directHint")}
              onClick={event => { if (event.detail <= 1) void handleCreateBlank(); }}>{uiText("creation.blankProject")}</button>
          )}
          {data.name.trim() && !initializing && <span className="creation-wizard-draft">{uiText("creation.wizard.draftSaved")}</span>}
          {reviewing ? (
            <button type="button" className="btn-accent creation-wizard-next" disabled={!canNext()}
              onClick={event => { if (event.detail <= 1) void handleCreate(); }}>{uiText(initializing ? "ui.NewProjectDialog.creating" : "ui.NewProjectDialog.createProject")}</button>
          ) : (
            <button type="button" className="btn-accent creation-wizard-next" disabled={!canNext()}
              onClick={() => setReviewing(true)}>{uiText("common.next")}
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2.5 8h11M9 3.5 13.5 8 9 12.5"/>
              </svg>
            </button>
          )}
        </footer>
      </div>
    </Modal>
  );
}
