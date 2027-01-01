import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  Gauge,
  Library,
  Loader2,
  Palette,
  Pause,
  Pencil,
  Play,
  Plus,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Wand2,
  Waves,
  X
} from "lucide-react";
import { type CSSProperties, type ChangeEvent, type Dispatch, type RefObject, type SetStateAction } from "react";

import type {
  AppTheme,
  SettingsSection,
  VoiceAvatar,
  VoiceAvatarPackId,
  VoiceManagerDraft,
  VoicePreset,
  VoiceReferencePreset,
  WaveformStatus
} from "../app-types";
import type { VocalCleanCapabilities, VocalCleanMode, VoiceQualityReport } from "../types";
import {
  formatDuration,
  getFileBaseName,
  modelIdentifierLabel,
  voiceAuthorizationLabel,
  voiceQualityLabel,
  voiceSourceLabel
} from "../utils/app-helpers";
import {
  VOICE_AVATAR_PACKS,
  resolveVoiceAvatarPack,
  voiceAvatarFor,
  voiceAvatarPackStyle,
  voiceAvatarStyle
} from "../utils/app-presets";
import { AudioWaveform } from "./AudioWaveform";

function formatReadableReferenceFileName(path?: string | null): string | null {
  if (!path) return null;
  const base = getFileBaseName(path).trim();
  if (!base) return null;
  const stem = base.replace(/\.[^.]+$/, "");
  if (/^[0-9a-f]{20,}$/i.test(stem) || /^[0-9a-f-]{32,}$/i.test(stem)) {
    return null;
  }
  return base;
}

export type VoiceManagerModalProps = {
  theme: AppTheme;
  visibleManagedVoices: VoicePreset[];
  filteredManagedVoices: VoicePreset[];
  visibleFavoriteVoiceCount: number;
  managedVoice: VoicePreset | null;
  managedReference: VoiceReferencePreset | null;
  managedReferenceRecognitionKey: string;
  managedReferenceQuality: VoiceQualityReport | null;
  managedReferenceQualityLoading: boolean;

  voiceAvatars: Record<string, VoiceAvatar>;
  voiceFavoriteIds: string[];
  voiceManagerQuery: string;
  setVoiceManagerQuery: (value: string) => void;
  voiceManagerFilter: "all" | "favorites";
  setVoiceManagerFilter: (value: "all" | "favorites") => void;
  voiceManagerDraft: VoiceManagerDraft;
  setVoiceManagerDraft: Dispatch<SetStateAction<VoiceManagerDraft>>;
  voiceManagerDirty: boolean;
  voiceManagerAction: string | null;
  voiceManagerError: string | null;
  voiceManagerMessage: string | null;
  voiceImporting: boolean;
  recognizingVoiceIds: string[];

  avatarPickerOpen: boolean;
  setAvatarPickerOpen: Dispatch<SetStateAction<boolean>>;
  avatarPickerPackId: VoiceAvatarPackId;
  setAvatarPickerPackId: (id: VoiceAvatarPackId) => void;
  avatarFileInputRef: RefObject<HTMLInputElement>;

  voiceManagerPreviewId: string | null;
  voiceManagerPreviewPlaying: boolean;
  voiceManagerPreviewLoading: boolean;
  voiceManagerPreviewPeaks: number[];
  voiceManagerPreviewWaveformStatus: WaveformStatus;
  voiceManagerPreviewDuration: number;
  voiceManagerPreviewTime: number;

  voiceCleanPanelOpen: boolean;
  setVoiceCleanPanelOpen: Dispatch<SetStateAction<boolean>>;
  voiceCleanMode: VocalCleanMode;
  setVoiceCleanMode: (mode: VocalCleanMode) => void;
  voiceCleanApplyMode: "append" | "replace";
  setVoiceCleanApplyMode: (mode: "append" | "replace") => void;
  voiceCleanTrimSilence: boolean;
  setVoiceCleanTrimSilence: (value: boolean) => void;
  voiceCleanCapabilities: VocalCleanCapabilities | null;

  closeVoiceManager: () => void;
  selectManagedVoice: (voice: VoicePreset) => Promise<void>;
  selectManagedReference: (referenceId: string) => Promise<void>;
  toggleVoiceFavorite: (voiceId: string) => void;
  selectVoiceAvatar: (index: number, packId: VoiceAvatarPackId) => void;
  onCustomAvatarSelected: (event: ChangeEvent<HTMLInputElement>) => void;
  onSaveVoiceManagerDetails: () => Promise<void>;
  onUseManagedVoiceAndClose: () => Promise<void>;
  onAddVoiceReference: () => Promise<void>;
  toggleVoiceManagerPreview: (reference: VoiceReferencePreset) => Promise<void>;
  onActivateManagedReference: (referenceId: string) => Promise<void>;
  onDeleteManagedReference: (referenceId: string) => Promise<void>;
  onReplaceVoiceReference: () => Promise<void>;
  onTrimManagedVoiceReference: () => Promise<void>;
  onRevealManagedReferenceFolder: () => Promise<void>;
  onCleanManagedVoiceReference: () => Promise<void>;
  onRecognizeManagedVoiceReference: () => Promise<void>;
  onRepairManagedVoiceAudio: () => Promise<void>;
  onDeleteManagedVoice: () => Promise<void>;
  onImportVoice: () => Promise<void>;
  onImportVoicePackage: () => Promise<void>;
  onExportVoicePackage: () => Promise<void>;
  openSettings: (section?: SettingsSection) => void;
};

export function VoiceManagerModal(props: VoiceManagerModalProps) {
  const {
    theme,
    visibleManagedVoices,
    filteredManagedVoices,
    visibleFavoriteVoiceCount,
    managedVoice,
    managedReference,
    managedReferenceRecognitionKey,
    managedReferenceQuality,
    managedReferenceQualityLoading,
    voiceAvatars,
    voiceFavoriteIds,
    voiceManagerQuery,
    setVoiceManagerQuery,
    voiceManagerFilter,
    setVoiceManagerFilter,
    voiceManagerDraft,
    setVoiceManagerDraft,
    voiceManagerDirty,
    voiceManagerAction,
    voiceManagerError,
    voiceManagerMessage,
    voiceImporting,
    recognizingVoiceIds,
    avatarPickerOpen,
    setAvatarPickerOpen,
    avatarPickerPackId,
    setAvatarPickerPackId,
    avatarFileInputRef,
    voiceManagerPreviewId,
    voiceManagerPreviewPlaying,
    voiceManagerPreviewLoading,
    voiceManagerPreviewPeaks,
    voiceManagerPreviewWaveformStatus,
    voiceManagerPreviewDuration,
    voiceManagerPreviewTime,
    voiceCleanPanelOpen,
    setVoiceCleanPanelOpen,
    voiceCleanMode,
    setVoiceCleanMode,
    voiceCleanApplyMode,
    setVoiceCleanApplyMode,
    voiceCleanTrimSilence,
    setVoiceCleanTrimSilence,
    voiceCleanCapabilities,
    closeVoiceManager,
    selectManagedVoice,
    selectManagedReference,
    toggleVoiceFavorite,
    selectVoiceAvatar,
    onCustomAvatarSelected,
    onSaveVoiceManagerDetails,
    onUseManagedVoiceAndClose,
    onAddVoiceReference,
    toggleVoiceManagerPreview,
    onActivateManagedReference,
    onDeleteManagedReference,
    onReplaceVoiceReference,
    onTrimManagedVoiceReference,
    onRevealManagedReferenceFolder,
    onCleanManagedVoiceReference,
    onRecognizeManagedVoiceReference,
    onRepairManagedVoiceAudio,
    onDeleteManagedVoice,
    onImportVoice,
    onImportVoicePackage,
    onExportVoicePackage,
    openSettings
  } = props;

  return (
    <div className="settingsOverlay voiceManagerOverlay" role="dialog" aria-modal="true" aria-label="角色音色库">
      <section className="settingsDialog voiceManagerDialog">
        <header className="settingsHeader voiceManagerHeader">
          <div className="voiceManagerHeaderTitle">
            <strong>角色音色库</strong>
            <span className="voiceCountBadge">{visibleManagedVoices.length}</span>
          </div>
          <button type="button" className="modalClose" title="关闭角色音色库" aria-label="关闭角色音色库" onClick={closeVoiceManager}>
            <X size={18} strokeWidth={2} />
          </button>
        </header>
        <div className="settingsBody voiceManagerBody">
          {visibleManagedVoices.length === 0 ? (
            <div className="voiceManagerEmpty">
              <Library size={24} strokeWidth={1.7} />
              <strong>还没有已保存的角色</strong>
              <span>可从左侧导入参考音频、B 站取样，或将生成结果加入音色库。</span>
            </div>
          ) : (
            <div className="voiceManagerLayout">
              <aside className="voiceManagerList" aria-label="角色列表">
                <div className="voiceManagerSearch">
                  <Search size={15} strokeWidth={1.9} />
                  <input value={voiceManagerQuery} onChange={(event) => setVoiceManagerQuery(event.target.value)} placeholder="搜索角色或片段" aria-label="搜索角色或片段" />
                  {voiceManagerQuery && (
                    <button
                      type="button"
                      className="voiceManagerSearchClear"
                      aria-label="清除角色搜索"
                      title="清除搜索"
                      onClick={() => setVoiceManagerQuery("")}
                    >
                      <X size={14} strokeWidth={2} />
                    </button>
                  )}
                </div>
                <div className="voiceManagerQuickFilters" role="group" aria-label="角色筛选">
                  <button type="button" className={voiceManagerFilter === "all" ? "active" : ""} aria-pressed={voiceManagerFilter === "all"} onClick={() => setVoiceManagerFilter("all")}>
                    <Library size={13} strokeWidth={1.9} />
                    <span>全部</span>
                    <em>{visibleManagedVoices.length}</em>
                  </button>
                  <button type="button" className={voiceManagerFilter === "favorites" ? "active" : ""} aria-pressed={voiceManagerFilter === "favorites"} onClick={() => setVoiceManagerFilter("favorites")}>
                    <Star size={13} strokeWidth={1.9} />
                    <span>收藏</span>
                    <em>{visibleFavoriteVoiceCount}</em>
                  </button>
                </div>
                <div className="voiceManagerListItems">
                  {filteredManagedVoices.map((voice) => (
                    <button
                      key={voice.id}
                      type="button"
                      className={voice.id === managedVoice?.id ? "voiceManagerListItem active" : "voiceManagerListItem"}
                      aria-current={voice.id === managedVoice?.id ? "true" : undefined}
                      onClick={() => void selectManagedVoice(voice)}
                    >
                      <span className="voiceAvatar hasImage" style={{ "--avatar-bg": voice.background, ...voiceAvatarStyle(voice, voiceAvatars) } as CSSProperties} aria-hidden="true" />
                      <span className="voiceManagerListCopy">
                        <strong>{voice.name}</strong>
                        <small>{voice.modelBinding ? "专属权重" : `${voice.references.length} 片段`}</small>
                      </span>
                      {voice.id === managedVoice?.id && <CheckCircle2 className="voiceManagerListCheck" size={15} strokeWidth={2.1} />}
                    </button>
                  ))}
                  {filteredManagedVoices.length === 0 && (
                    <div className="voiceManagerListNoResults">
                      <Search size={18} strokeWidth={1.7} />
                      <span>{voiceManagerFilter === "favorites" ? "还没有收藏的角色" : "没有匹配的角色"}</span>
                    </div>
                  )}
                </div>
              </aside>

              {managedVoice && (() => {
                const roleNameDirty = voiceManagerDraft.name.trim() !== managedVoice.name && voiceManagerDraft.name.trim().length > 0;
                const toggleAvatarPicker = () => {
                  setAvatarPickerOpen((open) => {
                    if (!open && managedVoice) {
                      const saved = voiceAvatars[managedVoice.id];
                      setAvatarPickerPackId(saved?.kind === "pack" ? (saved.packId ?? "studio") : "studio");
                    }
                    return !open;
                  });
                };
                const inspectorFileName = formatReadableReferenceFileName(managedReference?.referenceAudio);
                return (
                  <section className="voiceManagerDetail">
                    <div className="voiceManagerRoleHeading">
                      <div className="voiceManagerRoleIdentity">
                        <button
                          type="button"
                          className={avatarPickerOpen ? "voiceAvatarTrigger active" : "voiceAvatarTrigger"}
                          title={avatarPickerOpen ? "收起头像选择" : "点击更换角色头像"}
                          aria-label={avatarPickerOpen ? "收起头像选择" : "更换角色头像"}
                          aria-expanded={avatarPickerOpen}
                          onClick={toggleAvatarPicker}
                        >
                          <span className="voiceAvatar voiceAvatarRole hasImage" style={{ "--avatar-bg": managedVoice.background, ...voiceAvatarStyle(managedVoice, voiceAvatars) } as CSSProperties} aria-hidden="true" />
                          <span className="voiceAvatarTriggerBadge" aria-hidden="true">
                            <Palette size={11} strokeWidth={2.2} />
                          </span>
                        </button>

                        <div className="voiceManagerRoleNameBlock">
                          <div className="voiceRoleNameRow">
                            <div className={roleNameDirty ? "voiceRoleNameInputWrap dirty" : "voiceRoleNameInputWrap"}>
                              <input
                                type="text"
                                className="voiceRoleNameInput"
                                value={voiceManagerDraft.name}
                                disabled={voiceManagerAction !== null}
                                placeholder="输入角色名称"
                                aria-label="角色名称"
                                title="点击直接修改角色名称，按 Enter 保存"
                                onChange={(event) => setVoiceManagerDraft((draft) => ({ ...draft, name: event.target.value }))}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" && voiceManagerDraft.name.trim() && voiceManagerDirty) {
                                    event.preventDefault();
                                    void onSaveVoiceManagerDetails();
                                  } else if (event.key === "Escape") {
                                    event.preventDefault();
                                    setVoiceManagerDraft((draft) => ({ ...draft, name: managedVoice.name }));
                                    event.currentTarget.blur();
                                  }
                                }}
                              />
                              <Pencil className="voiceRoleNamePencil" size={13} strokeWidth={2} aria-hidden="true" />
                            </div>
                            {roleNameDirty && (
                              <button
                                type="button"
                                className="primaryAction voiceRoleRenameConfirm"
                                disabled={voiceManagerAction !== null}
                                onClick={() => void onSaveVoiceManagerDetails()}
                              >
                                {voiceManagerAction === "save" ? <Loader2 className="spin" size={13} /> : <CheckCircle2 size={13} strokeWidth={2.2} />}
                                <span>保存改名</span>
                              </button>
                            )}
                          </div>
                          <div className="voiceRoleSubMeta">
                            <span className={managedVoice.activeReferenceId ? "voiceRoleStatusPill ready" : "voiceRoleStatusPill"}>
                              <i aria-hidden="true" />
                              {managedVoice.modelBinding ? "模型专属权重" : managedVoice.activeReferenceId ? "就绪" : "待添加片段"}
                            </span>
                            {!managedVoice.modelBinding && (
                              <span className="voiceManagerRoleMeta">{managedVoice.references.length} 个参考片段</span>
                            )}
                            <button
                              type="button"
                              className="voiceInlineAvatarLink"
                              onClick={toggleAvatarPicker}
                            >
                              <Palette size={12} strokeWidth={2} />
                              <span>{avatarPickerOpen ? "收起头像" : "更换头像"}</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="voiceManagerRoleActions">
                        <button
                          className="secondaryAction voiceUseNowButton"
                          type="button"
                          disabled={voiceManagerAction !== null}
                          onClick={() => void onUseManagedVoiceAndClose()}
                          title="选用此角色并返回创作台"
                        >
                          <CheckCircle2 size={15} strokeWidth={1.9} />
                          <span>选用</span>
                        </button>
                        <button
                          className={voiceFavoriteIds.includes(managedVoice.id) ? "pathPickButton voiceFavoriteButton active" : "pathPickButton voiceFavoriteButton"}
                          type="button"
                          aria-pressed={voiceFavoriteIds.includes(managedVoice.id)}
                          title={voiceFavoriteIds.includes(managedVoice.id) ? "取消收藏" : "收藏角色"}
                          onClick={() => toggleVoiceFavorite(managedVoice.id)}
                        >
                          <Star size={15} strokeWidth={1.9} fill={voiceFavoriteIds.includes(managedVoice.id) ? "currentColor" : "none"} />
                          <span>{voiceFavoriteIds.includes(managedVoice.id) ? "已收藏" : "收藏"}</span>
                        </button>
                        {!managedVoice.modelBinding && (
                          <button className="pathPickButton" type="button" disabled={voiceManagerAction !== null} onClick={() => void onAddVoiceReference()} title="为该角色追加一条参考片段">
                            {voiceManagerAction === "add-reference" ? <Loader2 className="spin" size={15} /> : <Plus size={15} strokeWidth={1.9} />}
                            <span>添加片段</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {avatarPickerOpen && (() => {
                      const activeAvatarPack = resolveVoiceAvatarPack(avatarPickerPackId);
                      const currentAvatar = voiceAvatarFor(managedVoice, voiceAvatars);
                      return (
                        <section className="voiceAvatarPickerDrawer" aria-label="选择角色头像">
                          <div className="voiceAvatarPickerTop">
                            <div className="voiceAvatarPackTabs" role="tablist" aria-label="内置头像包">
                              {VOICE_AVATAR_PACKS.map((pack) => {
                                const active = pack.id === activeAvatarPack.id;
                                return (
                                  <button
                                    key={pack.id}
                                    type="button"
                                    role="tab"
                                    aria-selected={active}
                                    className={active ? "voiceAvatarPackTab active" : "voiceAvatarPackTab"}
                                    onClick={() => setAvatarPickerPackId(pack.id)}
                                  >
                                    <span>{pack.label}</span>
                                    <small>{pack.count}</small>
                                    {pack.badge && <em className="voiceAvatarPackBadge">{pack.badge}</em>}
                                  </button>
                                );
                              })}
                            </div>
                            <div className="voiceAvatarPickerTopActions">
                              <button className="secondaryAction voiceAvatarUploadBtn" type="button" onClick={() => avatarFileInputRef.current?.click()}>
                                <Upload size={14} strokeWidth={1.9} />
                                <span>自定义图片</span>
                              </button>
                              <input ref={avatarFileInputRef} type="file" accept="image/*" aria-label="上传自定义头像" hidden onChange={onCustomAvatarSelected} />
                            </div>
                          </div>
                          <div
                            className={activeAvatarPack.id === "studio" ? "voiceAvatarPickerGrid studioPack" : "voiceAvatarPickerGrid"}
                            role="list"
                            aria-label={activeAvatarPack.label}
                          >
                            {Array.from({ length: activeAvatarPack.count }, (_, index) => {
                              const currentPackId = currentAvatar.kind === "pack" ? (currentAvatar.packId ?? "classic") : null;
                              const selected = currentPackId === activeAvatarPack.id && currentAvatar.kind === "pack" && currentAvatar.index === index;
                              const optionLabel = activeAvatarPack.names?.[index] ?? `${activeAvatarPack.label} ${index + 1}`;
                              return (
                                <button
                                  key={`${activeAvatarPack.id}-${index}`}
                                  className={selected ? "voiceAvatarOption selected" : "voiceAvatarOption"}
                                  type="button"
                                  title={optionLabel}
                                  aria-label={optionLabel}
                                  aria-pressed={selected}
                                  onClick={() => selectVoiceAvatar(index, activeAvatarPack.id)}
                                  style={voiceAvatarPackStyle(activeAvatarPack.id, index)}
                                >
                                  {selected && <CheckCircle2 size={16} strokeWidth={2.4} />}
                                </button>
                              );
                            })}
                          </div>
                        </section>
                      );
                    })()}

                    <div className="voiceManagerWorkspaceGrid">
                      {managedVoice.references.length > 0 ? (
                        <section className="voiceReferenceSection" aria-label="参考片段">
                          <div className="voiceReferenceHeading">
                            <strong>参考片段</strong>
                            <small>{managedVoice.references.length} / 24</small>
                          </div>
                          <div className="voiceReferenceList">
                            {managedVoice.references.map((reference) => {
                              const isSelected = reference.id === managedReference?.id;
                              const isActive = reference.id === managedVoice.activeReferenceId;
                              const isPreviewing = reference.id === voiceManagerPreviewId;
                              const readableFileName = formatReadableReferenceFileName(reference.referenceAudio);
                              return (
                                <article
                                  key={reference.id}
                                  className={isSelected ? "voiceReferenceCard selected" : "voiceReferenceCard"}
                                  role="group"
                                  tabIndex={0}
                                  aria-label={`参考片段：${reference.name}${isSelected ? "，当前选中" : ""}`}
                                  onClick={() => void selectManagedReference(reference.id)}
                                  onKeyDown={(event) => {
                                    if (event.target !== event.currentTarget) {
                                      return;
                                    }
                                    if (event.key === "Enter" || event.key === " ") {
                                      event.preventDefault();
                                      void selectManagedReference(reference.id);
                                    }
                                  }}
                                >
                                  <div className="voiceReferenceCardTopline">
                                    <div className="voiceReferenceCardIdentity">
                                      <button
                                        className={isPreviewing && voiceManagerPreviewPlaying ? "voiceReferencePlay isPlaying" : "voiceReferencePlay"}
                                        type="button"
                                        disabled={voiceManagerAction !== null || voiceManagerPreviewLoading}
                                        title={isPreviewing && voiceManagerPreviewPlaying ? "暂停试听" : "试听片段"}
                                        aria-label={isPreviewing && voiceManagerPreviewPlaying ? `暂停试听 ${reference.name}` : `试听 ${reference.name}`}
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          void toggleVoiceManagerPreview(reference);
                                        }}
                                      >
                                        {isPreviewing && voiceManagerPreviewPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
                                      </button>
                                      <div className="voiceReferenceCardTitle">
                                        <strong>{reference.name}</strong>
                                        {readableFileName && (
                                          <span className="voiceReferenceFile" title={reference.referenceAudio}>{readableFileName}</span>
                                        )}
                                      </div>
                                    </div>
                                    {isActive && <span className="voiceReferenceBadge">当前</span>}
                                  </div>
                                  <div className="voiceReferenceWaveformWrap">
                                    {isSelected ? (
                                      <AudioWaveform
                                        className="voiceReferenceWaveform"
                                        peaks={voiceManagerPreviewPeaks}
                                        status={voiceManagerPreviewWaveformStatus}
                                        theme={theme}
                                        progressRatio={voiceManagerPreviewDuration > 0 ? voiceManagerPreviewTime / voiceManagerPreviewDuration : 0}
                                        ariaLabel="试听参考片段波形"
                                      />
                                    ) : (
                                      <div className="voiceReferenceWaveformPlaceholder"><Waves size={13} strokeWidth={1.8} /><span>点击选中查看波形</span></div>
                                    )}
                                  </div>
                                  {(!isActive || managedVoice.references.length > 1) && (
                                    <div className="voiceReferenceCardActions">
                                      {!isActive && (
                                        <button
                                          className="secondaryAction voiceReferenceCardAction"
                                          type="button"
                                          disabled={voiceManagerAction !== null}
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            void onActivateManagedReference(reference.id);
                                          }}
                                        >
                                          <span>设为当前</span>
                                        </button>
                                      )}
                                      {managedVoice.references.length > 1 && (
                                        <button
                                          className="voiceReferenceDelete"
                                          type="button"
                                          title={`删除参考片段 ${reference.name}`}
                                          disabled={voiceManagerAction !== null}
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            void onDeleteManagedReference(reference.id);
                                          }}
                                        >
                                          <Trash2 size={14} strokeWidth={1.9} />
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </article>
                              );
                            })}
                          </div>
                        </section>
                      ) : (
                        <section className="voiceReferenceSection voiceReferenceEmptySection">
                          <div className="voiceReferenceEmptyIcon"><Waves size={20} strokeWidth={1.7} /></div>
                          <strong>暂无参考片段</strong>
                          <span>点击上方“添加片段”导入音频后即可试听。</span>
                        </section>
                      )}

                      <aside className="voiceManagerInspector" aria-label="片段详情">
                        <div className="voiceInspectorHeading">
                          <div className="voiceInspectorTitle">
                            <strong>{managedReference?.name ?? "模型权重角色"}</strong>
                            {inspectorFileName && <span title={managedReference?.referenceAudio}>{inspectorFileName}</span>}
                          </div>
                          {managedReference && managedVoice.activeReferenceId === managedReference.id && (
                            <span className="voiceInspectorActiveBadge"><CheckCircle2 size={13} strokeWidth={2} />当前生成</span>
                          )}
                        </div>

                        {managedReference ? (
                          <>
                            <div className="voiceInspectorPlayer">
                              <button className="voiceInspectorPlay" type="button" disabled={voiceManagerAction !== null || voiceManagerPreviewLoading} onClick={() => void toggleVoiceManagerPreview(managedReference)} title={voiceManagerPreviewPlaying ? "暂停试听" : "播放试听"}>
                                {voiceManagerPreviewLoading ? <Loader2 className="spin" size={16} /> : voiceManagerPreviewPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                              </button>
                              <div>
                                <strong>{voiceManagerPreviewPlaying ? "正在试听" : "试听当前片段"}</strong>
                                <span>
                                  {voiceManagerPreviewId === managedReference.id && voiceManagerPreviewDuration > 0
                                    ? `${formatDuration(voiceManagerPreviewTime)} / ${formatDuration(voiceManagerPreviewDuration)}`
                                    : managedReferenceQuality?.duration_seconds
                                      ? formatDuration(managedReferenceQuality.duration_seconds)
                                      : "点击播放"}
                                </span>
                              </div>
                            </div>
                            <div className={`voiceInspectorQualityCard status-${managedReferenceQuality?.status ?? "unknown"}`}>
                              <div className="voiceInspectorQualityHeader">
                                <strong>
                                  <Gauge size={14} strokeWidth={2} />质量体检
                                </strong>
                                <span className={`voiceInspectorQualityBadge status-${managedReferenceQuality?.status ?? "unknown"}`}>
                                  {managedReferenceQualityLoading
                                    ? "检查中…"
                                    : managedReferenceQuality
                                      ? voiceQualityLabel(managedReferenceQuality)
                                      : "未检测"}
                                </span>
                              </div>
                              {managedReferenceQuality && managedReferenceQuality.exists && (
                                <div className="voiceInspectorQualityStats">
                                  {managedReferenceQuality.duration_seconds !== null && managedReferenceQuality.duration_seconds !== undefined && (
                                    <span>{managedReferenceQuality.duration_seconds.toFixed(1)}s</span>
                                  )}
                                  {managedReferenceQuality.sample_rate ? (
                                    <span>{(managedReferenceQuality.sample_rate / 1000).toFixed(1).replace(/\.0$/, "")} kHz</span>
                                  ) : null}
                                  {managedReferenceQuality.channels ? (
                                    <span>{managedReferenceQuality.channels === 1 ? "单声道" : `${managedReferenceQuality.channels} 声道`}</span>
                                  ) : null}
                                  {managedReferenceQuality.silence_ratio !== null && managedReferenceQuality.silence_ratio !== undefined && (
                                    <span>静音 {Math.round(managedReferenceQuality.silence_ratio * 100)}%</span>
                                  )}
                                </div>
                              )}
                              {managedReferenceQuality && managedReferenceQuality.warnings.length > 0 && (
                                <ul className="voiceInspectorQualityWarnings">
                                  {managedReferenceQuality.warnings.map((warning) => (
                                    <li key={warning}>{warning}</li>
                                  ))}
                                </ul>
                              )}
                            </div>
                            <div className="voiceInspectorActionRow">
                              <button className="pathPickButton" type="button" disabled={voiceManagerAction !== null || recognizingVoiceIds.includes(managedReferenceRecognitionKey)} onClick={() => void onReplaceVoiceReference()}>
                                {voiceManagerAction === "replace-audio" ? <Loader2 className="spin" size={14} /> : <Upload size={14} strokeWidth={1.9} />}
                                <span>替换片段</span>
                              </button>
                              <button
                                className="secondaryAction voiceReferenceTrimButton"
                                type="button"
                                title={managedReference.referenceAudioManaged ? "在应用内试听并重新裁切此片段" : "外部路径请先替换或重新导入后再裁切"}
                                disabled={voiceManagerAction !== null || !managedReference.referenceAudioManaged || recognizingVoiceIds.includes(managedReferenceRecognitionKey)}
                                onClick={() => void onTrimManagedVoiceReference()}
                              >
                                {voiceManagerAction === "trim-reference" ? <Loader2 className="spin" size={14} /> : <Waves size={14} strokeWidth={1.9} />}
                                <span>裁切片段</span>
                              </button>
                            </div>
                            <div className="voiceInspectorActionRow">
                              <button
                                className={voiceCleanPanelOpen ? "pathPickButton active" : "pathPickButton"}
                                type="button"
                                disabled={voiceManagerAction !== null || !managedReference.referenceAudio}
                                onClick={() => setVoiceCleanPanelOpen((open) => !open)}
                              >
                                {voiceManagerAction === "clean-vocal" ? <Loader2 className="spin" size={14} /> : <Sparkles size={14} strokeWidth={1.9} />}
                                <span>{voiceManagerAction === "clean-vocal" ? "正在净化" : "提取干净人声"}</span>
                              </button>
                              <button
                                className="secondaryAction voiceReferenceTrimButton"
                                type="button"
                                title="在资源管理器中显示音频文件"
                                disabled={voiceManagerAction !== null || !managedReference.referenceAudio || !window.desktopFiles?.revealInFolder}
                                onClick={() => void onRevealManagedReferenceFolder()}
                              >
                                <FolderOpen size={14} strokeWidth={1.9} />
                                <span>打开位置</span>
                              </button>
                            </div>
                            {voiceCleanPanelOpen && (
                              <div className="voiceInspectorCleanPanel">
                                <label className="settingsField">
                                  <span>净化模式</span>
                                  <select
                                    disabled={voiceManagerAction !== null}
                                    value={voiceCleanMode}
                                    onChange={(event) => setVoiceCleanMode(event.target.value as VocalCleanMode)}
                                  >
                                    <option value="separate_and_denoise" disabled={!voiceCleanCapabilities?.separation_ready}>
                                      去 BGM + 降噪（推荐）{!voiceCleanCapabilities?.separation_ready ? " [未装分轨模型]" : ""}
                                    </option>
                                    <option value="separate_vocals" disabled={!voiceCleanCapabilities?.separation_ready}>
                                      仅去 BGM（MDX-Net）{!voiceCleanCapabilities?.separation_ready ? " [未装分轨模型]" : ""}
                                    </option>
                                    <option value="denoise">
                                      仅轻量降噪（{voiceCleanCapabilities?.native_deepfilter_ready ? "DeepFilterNet3 极速" : voiceCleanCapabilities?.enhancement_ready ? "本地降噪" : "FFmpeg 回退"}）
                                    </option>
                                    <option value="ffmpeg_basic">基础语音滤镜（FFmpeg）</option>
                                  </select>
                                </label>
                                <label className="settingsField">
                                  <span>保存方式</span>
                                  <select
                                    disabled={voiceManagerAction !== null}
                                    value={voiceCleanApplyMode}
                                    onChange={(event) => setVoiceCleanApplyMode(event.target.value as "append" | "replace")}
                                  >
                                    <option value="append">另存为新片段并设为当前（保留原音频）</option>
                                    <option value="replace">直接替换当前参考片段</option>
                                  </select>
                                </label>
                                <label className="voiceInspectorCleanCheck">
                                  <input
                                    type="checkbox"
                                    checked={voiceCleanTrimSilence}
                                    disabled={voiceManagerAction !== null}
                                    onChange={(event) => setVoiceCleanTrimSilence(event.target.checked)}
                                  />
                                  <span>同时裁剪首尾静音空白</span>
                                </label>
                                {!voiceCleanCapabilities?.separation_ready && (
                                  <button
                                    type="button"
                                    className="voiceInlineRecognizeBtn"
                                    onClick={() => openSettings("tools")}
                                  >
                                    <Download size={12} strokeWidth={2} />
                                    <span>前往语音工具安装分轨模型（解锁去 BGM）</span>
                                  </button>
                                )}
                                <button
                                  className="primaryAction voiceInspectorCleanRun"
                                  type="button"
                                  disabled={voiceManagerAction !== null}
                                  onClick={() => void onCleanManagedVoiceReference()}
                                >
                                  {voiceManagerAction === "clean-vocal" ? <Loader2 className="spin" size={14} /> : <Wand2 size={14} />}
                                  <span>{voiceManagerAction === "clean-vocal" ? "正在提取干净人声…" : "开始提取干净人声"}</span>
                                </button>
                              </div>
                            )}
                            <div className="voiceInspectorDivider" />
                            <label className="settingsField">
                              <span>片段名称</span>
                              <input disabled={voiceManagerAction !== null} value={voiceManagerDraft.referenceName} onChange={(event) => setVoiceManagerDraft((draft) => ({ ...draft, referenceName: event.target.value }))} />
                            </label>
                            <label className="settingsField voiceManagerPromptField">
                              <div className="voicePromptLabelRow">
                                <span>参考原文</span>
                                <button className="voiceInlineRecognizeBtn" type="button" disabled={voiceManagerAction !== null || !managedReference.referenceAudio || recognizingVoiceIds.includes(managedReferenceRecognitionKey)} onClick={() => void onRecognizeManagedVoiceReference()}>
                                  {voiceManagerAction === "recognize" || recognizingVoiceIds.includes(managedReferenceRecognitionKey) ? <Loader2 className="spin" size={12} /> : <Wand2 size={12} strokeWidth={2} />}
                                  <span>{recognizingVoiceIds.includes(managedReferenceRecognitionKey) ? "识别中…" : "自动识别"}</span>
                                </button>
                              </div>
                              <textarea
                                value={voiceManagerDraft.referenceText}
                                placeholder="填写这条参考音频实际说的内容"
                                disabled={voiceManagerAction !== null || recognizingVoiceIds.includes(managedReferenceRecognitionKey)}
                                onChange={(event) => setVoiceManagerDraft((draft) => ({ ...draft, referenceText: event.target.value }))}
                              />
                            </label>
                            <button
                              className="voiceRepairButton"
                              type="button"
                              title="将当前托管参考音频转换为单声道 PCM 16-bit WAV，不会改动原始生成文件"
                              disabled={voiceManagerAction !== null || !managedReference.referenceAudioManaged || !managedReference.referenceAudio}
                              onClick={() => void onRepairManagedVoiceAudio()}
                            >
                              {voiceManagerAction === "repair-audio" ? <Loader2 className="spin" size={14} /> : <Gauge size={14} strokeWidth={1.9} />}
                              <span>{voiceManagerAction === "repair-audio" ? "正在修复" : "修复音频格式"}</span>
                            </button>
                          </>
                        ) : (
                          <div className="voiceInspectorModelCard"><Cpu size={18} strokeWidth={1.7} /><div><strong>模型专属权重</strong><span>此角色由模型权重直接驱动。</span></div></div>
                        )}

                        <div className="voiceManagerMetadata">
                          <span>{voiceSourceLabel(managedVoice.sourceType)}</span>
                          {managedVoice.modelBinding && <span>{modelIdentifierLabel(managedVoice.modelBinding.modelId)}</span>}
                          <span>{voiceAuthorizationLabel(managedVoice.authorizationStatus)}</span>
                        </div>
                      </aside>
                    </div>
                  </section>
                );
              })()}
            </div>
          )}

          {(voiceManagerError || voiceManagerMessage) && (
            <div role={voiceManagerError ? "alert" : "status"} aria-live={voiceManagerError ? "assertive" : "polite"} className={voiceManagerError ? "settingsFeedback error" : "settingsFeedback"}>
              {voiceManagerError ? <AlertCircle size={16} strokeWidth={1.9} /> : <CheckCircle2 size={16} strokeWidth={1.9} />}
              <span>{voiceManagerError ?? voiceManagerMessage}</span>
            </div>
          )}
        </div>

        <footer className="settingsFooter voiceManagerFooter">
          {managedVoice && (
            <button className="secondaryAction voiceManagerDelete" type="button" disabled={voiceManagerAction !== null} onClick={() => void onDeleteManagedVoice()}>
              {voiceManagerAction === "delete" ? <Loader2 className="spin" size={16} /> : <Trash2 size={16} strokeWidth={1.9} />}
              <span>删除档案</span>
            </button>
          )}
          <div className={voiceManagerDirty ? "voiceManagerSaveState dirty" : "voiceManagerSaveState"}>
            <span className="voiceManagerSaveDot" />
            <span>{voiceManagerDirty ? "有未保存修改" : "已保存"}</span>
          </div>
          <span className="settingsFooterSpacer" />
          <button className="secondaryAction settingsAction" type="button" disabled={voiceManagerAction !== null || voiceImporting} onClick={() => void onImportVoice()}>
            {voiceImporting ? <Loader2 className="spin" size={16} /> : <Plus size={16} strokeWidth={1.9} />}
            <span>导入本地音频</span>
          </button>
          <button className="secondaryAction settingsAction" type="button" disabled={voiceManagerAction !== null} onClick={() => void onImportVoicePackage()}>
            {voiceManagerAction === "import" ? <Loader2 className="spin" size={16} /> : <Download size={16} strokeWidth={1.9} />}
            <span>导入音色包</span>
          </button>
          {managedVoice && (
            <button className="secondaryAction settingsAction" type="button" title={managedVoice.modelBinding ? "模型专属权重不能导出为普通音色包" : undefined} disabled={voiceManagerAction !== null || Boolean(managedVoice.modelBinding)} onClick={() => void onExportVoicePackage()}>
              {voiceManagerAction === "export" ? <Loader2 className="spin" size={16} /> : <Upload size={16} strokeWidth={1.9} />}
              <span>导出音色包</span>
            </button>
          )}
          <button className="primaryAction settingsAction" type="button" disabled={!managedVoice || voiceManagerAction !== null || !voiceManagerDirty} onClick={() => void onSaveVoiceManagerDetails()}>
            {voiceManagerAction === "save" ? <Loader2 className="spin" size={16} /> : <Save size={16} strokeWidth={1.9} />}
            <span>{voiceManagerAction === "save" ? "正在保存" : voiceManagerDirty ? "保存修改" : "已保存"}</span>
          </button>
        </footer>
      </section>
    </div>
  );
}
