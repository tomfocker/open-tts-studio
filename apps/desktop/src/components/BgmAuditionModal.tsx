import {
  AlertCircle,
  Download,
  FolderOpen,
  Library,
  Loader2,
  Mic,
  Music,
  Pause,
  Play,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X
} from "lucide-react";
import { type ChangeEvent, type DragEvent, useEffect, useRef, useState } from "react";

import type { AppTheme } from "../app-types";
import type { SavedBgmClip } from "../types";
import { AudioWaveform, clampWaveformRatio, formatWaveformClock } from "./AudioWaveform";
import {
  BgmBedController,
  BgmEnsembleController,
  type BgmMixSettings,
  type BgmTrack,
  decodeBgmFile,
  normalizeBgmSelection,
  renderMixedWavBlob,
  renderTrimmedBgmWavBlob
} from "../utils/bgmMixer";
import "./bgm-audition.css";

export type BgmVoiceSourceKind = "generated" | "voice_sample";

export type BgmAuditionModalProps = {
  open: boolean;
  theme: AppTheme;
  tracks: BgmTrack[];
  activeTrackId: string | null;
  savedClips: SavedBgmClip[];
  loadingSavedClipId: string | null;
  mixSettings: BgmMixSettings;
  hasGeneratedAudio: boolean;
  generatedAudioLabel: string;
  hasVoiceSample: boolean;
  voiceSampleLabel: string;
  loadVoiceBuffer: (kind: BgmVoiceSourceKind) => Promise<AudioBuffer>;
  onAddTrack: (track: BgmTrack) => void;
  onSelectTrack: (trackId: string) => void;
  onRemoveTrack: (trackId: string) => void;
  onUpdateTrackTrim: (trackId: string, startSeconds: number, endSeconds: number) => void;
  onSaveClipToLibrary: (payload: {
    blob: Blob;
    name: string;
    sourceName: string;
    durationSeconds: number;
    sourceTrimStartSeconds: number;
    sourceTrimEndSeconds: number;
  }) => Promise<SavedBgmClip>;
  onLoadSavedClip: (clip: SavedBgmClip) => Promise<void>;
  onDeleteSavedClip: (clipId: string) => Promise<void>;
  onChangeMixSettings: (updater: (prev: BgmMixSettings) => BgmMixSettings) => void;
  onClose: () => void;
};

export function BgmAuditionModal({
  open,
  theme,
  tracks,
  activeTrackId,
  savedClips,
  loadingSavedClipId,
  mixSettings,
  hasGeneratedAudio,
  generatedAudioLabel,
  hasVoiceSample,
  voiceSampleLabel,
  loadVoiceBuffer,
  onAddTrack,
  onSelectTrack,
  onRemoveTrack,
  onUpdateTrackTrim,
  onSaveClipToLibrary,
  onLoadSavedClip,
  onDeleteSavedClip,
  onChangeMixSettings,
  onClose
}: BgmAuditionModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const soloPlayerRef = useRef<BgmBedController | null>(null);
  const ensemblePlayerRef = useRef<BgmEnsembleController | null>(null);

  const [dragOver, setDragOver] = useState(false);
  const [importing, setImporting] = useState(false);
  const [soloPlaying, setSoloPlaying] = useState(false);
  const [bgmPlayhead, setBgmPlayhead] = useState(0);
  const [clipNameDraft, setClipNameDraft] = useState("");
  const [savingClip, setSavingClip] = useState(false);
  const [exportingTrim, setExportingTrim] = useState(false);
  const [deletingClipId, setDeletingClipId] = useState<string | null>(null);

  const [voiceSource, setVoiceSource] = useState<BgmVoiceSourceKind>(() =>
    hasGeneratedAudio ? "generated" : "voice_sample"
  );
  const [ensembleLoading, setEnsembleLoading] = useState(false);
  const [ensemblePlaying, setEnsemblePlaying] = useState(false);
  const [ensembleElapsed, setEnsembleElapsed] = useState(0);
  const [ensembleTotal, setEnsembleTotal] = useState(0);
  const [bgmMutedAb, setBgmMutedAb] = useState(false);
  const [exportingMix, setExportingMix] = useState(false);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeTrack = tracks.find((t) => t.id === activeTrackId) ?? tracks[0] ?? null;

  useEffect(() => {
    if (activeTrack) {
      setClipNameDraft(`${activeTrack.name} 片段`);
    } else {
      setClipNameDraft("");
    }
  }, [activeTrack?.id, activeTrack?.name]);

  useEffect(() => {
    if (voiceSource === "generated" && !hasGeneratedAudio && hasVoiceSample) {
      setVoiceSource("voice_sample");
    } else if (voiceSource === "voice_sample" && !hasVoiceSample && hasGeneratedAudio) {
      setVoiceSource("generated");
    }
  }, [hasGeneratedAudio, hasVoiceSample, voiceSource]);

  const stopAllAuditions = () => {
    soloPlayerRef.current?.stop(0);
    ensemblePlayerRef.current?.stop();
    setSoloPlaying(false);
    setEnsemblePlaying(false);
    setEnsembleElapsed(0);
  };

  useEffect(() => {
    if (!open) {
      stopAllAuditions();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      soloPlayerRef.current?.dispose();
      ensemblePlayerRef.current?.dispose();
    };
  }, []);

  // Live volume updates during active audition
  useEffect(() => {
    if (soloPlaying && soloPlayerRef.current) {
      soloPlayerRef.current.setVolume(mixSettings.bgmVolume > 0.02 ? mixSettings.bgmVolume : 0.65);
    }
    if (ensemblePlaying && ensemblePlayerRef.current) {
      ensemblePlayerRef.current.setVoiceVolume(mixSettings.voiceVolume);
      ensemblePlayerRef.current.setBgmVolume(bgmMutedAb ? 0 : mixSettings.bgmVolume);
    }
  }, [bgmMutedAb, ensemblePlaying, mixSettings.bgmVolume, mixSettings.voiceVolume, soloPlaying]);

  if (!open) {
    return null;
  }

  const handleImportFile = async (file: File | null | undefined) => {
    if (!file) return;
    stopAllAuditions();
    setImporting(true);
    setError(null);
    setFeedback(null);
    try {
      const decoded = await decodeBgmFile(file);
      onAddTrack(decoded);
      setBgmPlayhead(0);
      setFeedback(`已导入「${decoded.name}」（${formatWaveformClock(decoded.durationSeconds)}），可直接在波形上拖拽框选并截取保存。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "导入背景音乐失败，请检查音频格式。");
    } finally {
      setImporting(false);
    }
  };

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    void handleImportFile(file);
  };

  const onDropFile = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files?.[0];
    void handleImportFile(file);
  };

  const updateTrimRangeByRatio = (startRatio: number, endRatio: number) => {
    if (!activeTrack || activeTrack.durationSeconds <= 0) return;
    const norm = normalizeBgmSelection(
      clampWaveformRatio(startRatio, 0) * activeTrack.durationSeconds,
      clampWaveformRatio(endRatio, 1) * activeTrack.durationSeconds,
      activeTrack.durationSeconds
    );
    onUpdateTrackTrim(activeTrack.id, norm.start, norm.end);
  };

  const updateTrimInput = (edge: "start" | "end", rawValue: string) => {
    if (!activeTrack || activeTrack.durationSeconds <= 0) return;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) return;
    const nextStart = edge === "start" ? parsed : activeTrack.trimStartSeconds;
    const nextEnd = edge === "end" ? parsed : activeTrack.trimEndSeconds;
    const norm = normalizeBgmSelection(nextStart, nextEnd, activeTrack.durationSeconds);
    onUpdateTrackTrim(activeTrack.id, norm.start, norm.end);
  };

  const toggleSoloBgm = (seekStartSeconds?: number) => {
    if (!activeTrack) return;
    if (soloPlaying && seekStartSeconds === undefined) {
      soloPlayerRef.current?.stop(0.08);
      setSoloPlaying(false);
      return;
    }
    ensemblePlayerRef.current?.stop();
    setEnsemblePlaying(false);
    setError(null);

    if (!soloPlayerRef.current) {
      soloPlayerRef.current = new BgmBedController();
    }
    setSoloPlaying(true);
    soloPlayerRef.current.startSolo(activeTrack, mixSettings, {
      startAtSeconds: seekStartSeconds,
      onProgress: (pos) => setBgmPlayhead(pos),
      onEnded: () => setSoloPlaying(false)
    });
  };

  const handleSaveTrimmedClip = async () => {
    if (!activeTrack) return;
    const finalName = clipNameDraft.trim() || `${activeTrack.name} 片段`;
    setSavingClip(true);
    setError(null);
    setFeedback(null);
    try {
      const trimmed = await renderTrimmedBgmWavBlob(activeTrack, { fadeEnabled: mixSettings.fadeEnabled });
      const saved = await onSaveClipToLibrary({
        blob: trimmed.blob,
        name: finalName,
        sourceName: activeTrack.name,
        durationSeconds: trimmed.durationSeconds,
        sourceTrimStartSeconds: trimmed.startSeconds,
        sourceTrimEndSeconds: trimmed.endSeconds
      });
      setFeedback(`已将截取的 ${trimmed.durationSeconds.toFixed(1)} 秒配乐保存到本地配乐库：「${saved.name}」（下次打开软件自动保留）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存截取的 BGM 片段失败。");
    } finally {
      setSavingClip(false);
    }
  };

  const handleExportTrimmedWav = async () => {
    if (!activeTrack) return;
    setExportingTrim(true);
    setError(null);
    setFeedback(null);
    try {
      const trimmed = await renderTrimmedBgmWavBlob(activeTrack, { fadeEnabled: mixSettings.fadeEnabled });
      const url = URL.createObjectURL(trimmed.blob);
      const anchor = document.createElement("a");
      const safeName = (clipNameDraft.trim() || activeTrack.name)
        .replace(/[<>:"/\\|?*]/g, "_")
        .slice(0, 48) || "bgm-clip";
      anchor.href = url;
      anchor.download = `${safeName}.wav`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback(`已导出截取的 BGM 片段（${trimmed.durationSeconds.toFixed(1)} 秒 WAV）。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出 BGM 选区 WAV 失败。");
    } finally {
      setExportingTrim(false);
    }
  };

  const handleSelectSavedClip = async (clip: SavedBgmClip) => {
    stopAllAuditions();
    setError(null);
    setFeedback(null);
    try {
      await onLoadSavedClip(clip);
      setBgmPlayhead(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载已保存配乐失败。");
    }
  };

  const handleDeleteSavedClip = async (clip: SavedBgmClip) => {
    stopAllAuditions();
    setDeletingClipId(clip.id);
    setError(null);
    setFeedback(null);
    try {
      await onDeleteSavedClip(clip.id);
      setFeedback(`已从本地配乐库移除「${clip.name}」。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除已保存配乐失败。");
    } finally {
      setDeletingClipId(null);
    }
  };

  const toggleEnsemblePlayback = async () => {
    if (ensemblePlaying) {
      ensemblePlayerRef.current?.stop();
      setEnsemblePlaying(false);
      return;
    }
    const canPlayVoice = voiceSource === "generated" ? hasGeneratedAudio : hasVoiceSample;
    if (!canPlayVoice) {
      setError("请先生成一段语音，或在左侧音色库中选择一个带参考音频的角色。");
      return;
    }
    soloPlayerRef.current?.stop(0);
    setSoloPlaying(false);
    setEnsembleLoading(true);
    setError(null);
    setFeedback(null);
    try {
      const voiceBuffer = await loadVoiceBuffer(voiceSource);
      if (!ensemblePlayerRef.current) {
        ensemblePlayerRef.current = new BgmEnsembleController();
      }
      const { totalSeconds } = ensemblePlayerRef.current.start(voiceBuffer, activeTrack, mixSettings, {
        bgmMuted: bgmMutedAb,
        onProgress: (elapsed, total, bgmPos) => {
          setEnsembleElapsed(elapsed);
          setEnsembleTotal(total);
          if (bgmPos !== null) setBgmPlayhead(bgmPos);
        },
        onEnded: () => {
          setEnsemblePlaying(false);
          setEnsembleElapsed(0);
        }
      });
      setEnsembleTotal(totalSeconds);
      setEnsemblePlaying(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法启动人声与配乐合奏试听。");
    } finally {
      setEnsembleLoading(false);
    }
  };

  const handleExportMixedWav = async () => {
    if (!activeTrack) return;
    const canPlayVoice = voiceSource === "generated" ? hasGeneratedAudio : hasVoiceSample;
    if (!canPlayVoice) {
      setError("请先生成语音或选择带样音的角色后再导出混音。");
      return;
    }
    setExportingMix(true);
    setError(null);
    setFeedback(null);
    try {
      const voiceBuffer = await loadVoiceBuffer(voiceSource);
      const blob = await renderMixedWavBlob(voiceBuffer, activeTrack, mixSettings);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const safeName = (voiceSource === "generated" ? generatedAudioLabel : voiceSampleLabel)
        .replace(/[<>:"/\\|?*]/g, "_")
        .slice(0, 32) || "voice";
      anchor.href = url;
      anchor.download = `${safeName}+${activeTrack.name.slice(0, 24)}-mix.wav`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback("混音试听 WAV 已导出。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出混音 WAV 失败。");
    } finally {
      setExportingMix(false);
    }
  };

  const selectionDuration = activeTrack
    ? Math.max(0, activeTrack.trimEndSeconds - activeTrack.trimStartSeconds)
    : 0;
  const canAuditionVoice = voiceSource === "generated" ? hasGeneratedAudio : hasVoiceSample;
  const ensembleProgress = ensembleTotal > 0 ? Math.min(100, (ensembleElapsed / ensembleTotal) * 100) : 0;

  return (
    <div
      className="settingsOverlay"
      role="dialog"
      aria-modal="true"
      aria-label="配乐混音试听台"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          stopAllAuditions();
          onClose();
        }
      }}
    >
      <section className="settingsDialog bgmAuditionDialog">
        <header className="settingsHeader">
          <div>
            <strong>配乐试听台（音色 + BGM）</strong>
          </div>
          <div className="bgmAuditionHeaderRight">
            <label
              className={`bgmSyncToggle${mixSettings.enabled && activeTrack ? " active" : ""}`}
              title="开启后，点击主界面播控条或舞台样音试听时自动同步播放选定 BGM 选区"
            >
              <input
                type="checkbox"
                checked={mixSettings.enabled}
                disabled={!activeTrack}
                onChange={(event) => onChangeMixSettings((prev) => ({ ...prev, enabled: event.target.checked }))}
              />
              <span>随主界面同步配乐</span>
            </label>
            <button
              type="button"
              className="modalClose"
              title="关闭"
              aria-label="关闭配乐试听台"
              onClick={() => {
                stopAllAuditions();
                onClose();
              }}
            >
              <X size={18} strokeWidth={2} />
            </button>
          </div>
        </header>

        <div className="settingsBody bgmAuditionBody">
          <input
            ref={fileInputRef}
            className="hiddenFile"
            type="file"
            accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg,.aac,.opus"
            aria-label="导入背景音乐文件"
            onChange={onFileInputChange}
          />

          {/* 1. BGM 导入、已保存配乐库与波形选区截取 */}
          <section className="bgmSectionCard">
            <div className="bgmSectionHead">
              <div className="bgmSectionTitle">
                <Music size={16} />
                <span>背景音乐选区</span>
                {activeTrack && (
                  <span className="bgmSectionSub">
                    总长 {formatWaveformClock(activeTrack.durationSeconds)} · 已选 {selectionDuration.toFixed(1)} 秒
                  </span>
                )}
              </div>
              <div className="bgmTrimActions">
                <button
                  type="button"
                  className="bgmSmallBtn"
                  disabled={importing}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {importing ? <Loader2 className="spin" size={13} /> : <Upload size={13} />}
                  <span>{activeTrack ? "导入新配乐" : "导入本地 BGM"}</span>
                </button>
                {activeTrack && (
                  <button
                    type="button"
                    className="bgmSmallBtn danger"
                    onClick={() => {
                      stopAllAuditions();
                      onRemoveTrack(activeTrack.id);
                    }}
                  >
                    <Trash2 size={13} />
                    <span>关闭当前</span>
                  </button>
                )}
              </div>
            </div>

            {savedClips.length > 0 && (
              <div className="bgmSavedLibrary" aria-label="本地已保存配乐库">
                <div className="bgmSavedLibraryHead">
                  <span>
                    <Library size={13} />
                    <strong>已保存配乐库</strong>
                    <small>{savedClips.length} 条 · 重启软件自动保留</small>
                  </span>
                </div>
                <div className="bgmSavedClipList">
                  {savedClips.map((clip) => {
                    const isActiveClip = activeTrack?.savedClipId === clip.id;
                    const isLoadingThis = loadingSavedClipId === clip.id;
                    const isDeletingThis = deletingClipId === clip.id;
                    return (
                      <div key={clip.id} className={isActiveClip ? "bgmSavedClipItem active" : "bgmSavedClipItem"}>
                        <button
                          type="button"
                          className="bgmSavedClipSelect"
                          disabled={isLoadingThis || isDeletingThis}
                          onClick={() => void handleSelectSavedClip(clip)}
                        >
                          {isLoadingThis ? <Loader2 className="spin" size={13} /> : <Music size={13} />}
                          <span title={clip.name}>{clip.name}</span>
                          <small>{formatWaveformClock(clip.duration_seconds, true)}</small>
                        </button>
                        <div className="bgmSavedClipItemActions">
                          {window.desktopFiles?.revealInFolder && (
                            <button
                              type="button"
                              className="bgmSavedClipIconBtn"
                              title={`打开文件位置：${clip.file_path}`}
                              aria-label={`打开 ${clip.name} 文件位置`}
                              onClick={() => void window.desktopFiles?.revealInFolder(clip.file_path)}
                            >
                              <FolderOpen size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="bgmSavedClipIconBtn danger"
                            title="从配乐库删除"
                            aria-label={`删除配乐 ${clip.name}`}
                            disabled={isDeletingThis}
                            onClick={() => void handleDeleteSavedClip(clip)}
                          >
                            {isDeletingThis ? <Loader2 className="spin" size={12} /> : <Trash2 size={12} />}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {tracks.length > 1 && (
              <div className="bgmTrackChips" role="tablist" aria-label="本次已载入配乐">
                {tracks.map((track) => (
                  <button
                    key={track.id}
                    type="button"
                    role="tab"
                    aria-selected={track.id === activeTrack?.id}
                    className={track.id === activeTrack?.id ? "bgmTrackChip active" : "bgmTrackChip"}
                    onClick={() => {
                      stopAllAuditions();
                      onSelectTrack(track.id);
                      setBgmPlayhead(track.trimStartSeconds);
                    }}
                  >
                    <Music size={12} />
                    <span title={track.name}>{track.name}</span>
                  </button>
                ))}
              </div>
            )}

            {activeTrack ? (
              <>
                <AudioWaveform
                  peaks={activeTrack.peaks}
                  status={activeTrack.peaks.length > 0 ? "ready" : "unavailable"}
                  theme={theme}
                  durationSeconds={activeTrack.durationSeconds}
                  minSelectionSeconds={0.2}
                  progressRatio={activeTrack.durationSeconds > 0 ? bgmPlayhead / activeTrack.durationSeconds : 0}
                  selectionStartRatio={activeTrack.durationSeconds > 0 ? activeTrack.trimStartSeconds / activeTrack.durationSeconds : 0}
                  selectionEndRatio={activeTrack.durationSeconds > 0 ? activeTrack.trimEndSeconds / activeTrack.durationSeconds : 1}
                  editableSelection
                  compact
                  onSeekRatio={(r) => {
                    const sec = clampWaveformRatio(r, 0) * activeTrack.durationSeconds;
                    setBgmPlayhead(sec);
                    if (soloPlaying) {
                      toggleSoloBgm(sec);
                    }
                  }}
                  onSelectionRangeChange={updateTrimRangeByRatio}
                  onSelectionMove={updateTrimRangeByRatio}
                  ariaLabel="背景音乐波形，支持鼠标拖拽框选配乐段落与滚轮放大"
                />

                <div className="bgmTrimRow">
                  <div className="bgmTrimInputs">
                    <label className="bgmTrimInputField">
                      <span>起点（秒）</span>
                      <input
                        type="number"
                        min={0}
                        max={Math.max(0, activeTrack.trimEndSeconds - 0.2)}
                        step={0.1}
                        value={Number(activeTrack.trimStartSeconds.toFixed(1))}
                        onChange={(event) => updateTrimInput("start", event.target.value)}
                      />
                    </label>
                    <label className="bgmTrimInputField">
                      <span>终点（秒）</span>
                      <input
                        type="number"
                        min={Math.min(activeTrack.durationSeconds, activeTrack.trimStartSeconds + 0.2)}
                        max={Number(activeTrack.durationSeconds.toFixed(1))}
                        step={0.1}
                        value={Number(activeTrack.trimEndSeconds.toFixed(1))}
                        onChange={(event) => updateTrimInput("end", event.target.value)}
                      />
                    </label>
                  </div>

                  <div className="bgmTrimActions">
                    <button
                      type="button"
                      className="bgmSmallBtn"
                      onClick={() => onUpdateTrackTrim(activeTrack.id, 0, activeTrack.durationSeconds)}
                    >
                      <RotateCcw size={13} />
                      <span>整首</span>
                    </button>
                    <button
                      type="button"
                      className={soloPlaying ? "bgmSmallBtn active" : "bgmSmallBtn"}
                      onClick={() => toggleSoloBgm()}
                    >
                      {soloPlaying ? <Square size={12} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
                      <span>{soloPlaying ? "停止仅听" : "仅听 BGM 选区"}</span>
                    </button>
                  </div>
                </div>

                {/* 截取保存当前 BGM 选区 */}
                <div className="bgmSaveClipBar">
                  <label className="bgmSaveClipNameField">
                    <Scissors size={13} />
                    <input
                      type="text"
                      maxLength={80}
                      placeholder="输入截取后的配乐片段名称"
                      aria-label="截取配乐片段名称"
                      value={clipNameDraft}
                      onChange={(event) => setClipNameDraft(event.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="bgmSmallBtn primary"
                    disabled={savingClip || selectionDuration < 0.2}
                    onClick={() => void handleSaveTrimmedClip()}
                  >
                    {savingClip ? <Loader2 className="spin" size={13} /> : <Save size={13} />}
                    <span>{savingClip ? "保存中…" : "截取保存到配乐库"}</span>
                  </button>
                  <button
                    type="button"
                    className="bgmSmallBtn"
                    disabled={exportingTrim || selectionDuration < 0.2}
                    onClick={() => void handleExportTrimmedWav()}
                  >
                    {exportingTrim ? <Loader2 className="spin" size={13} /> : <Download size={13} />}
                    <span>导出选区 WAV</span>
                  </button>
                </div>
              </>
            ) : (
              <div
                className={dragOver ? "bgmDropZone dragOver" : "bgmDropZone"}
                role="button"
                tabIndex={0}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDropFile}
              >
                {importing ? <Loader2 className="spin" size={24} /> : <Upload size={24} />}
                <strong>点击导入或拖入本地背景音乐</strong>
                <small>支持 MP3 / WAV / M4A / FLAC / OGG，可框选副歌并截取保存到本地配乐库</small>
              </div>
            )}
          </section>

          {/* 2. 人声 + BGM 混音试听与实时调音 */}
          <section className="bgmSectionCard">
            <div className="bgmSectionHead">
              <div className="bgmSectionTitle">
                <Sparkles size={16} />
                <span>音色 + BGM 综合试听</span>
                <span className="bgmSectionSub">实时混音不改原文件</span>
              </div>
            </div>

            <div className="bgmVoiceSourceTabs" role="radiogroup" aria-label="选择混音人声来源">
              <button
                type="button"
                className={voiceSource === "generated" ? "bgmVoiceSourceTab active" : "bgmVoiceSourceTab"}
                disabled={!hasGeneratedAudio}
                onClick={() => {
                  if (ensemblePlaying) {
                    ensemblePlayerRef.current?.stop();
                    setEnsemblePlaying(false);
                  }
                  setVoiceSource("generated");
                }}
              >
                <Volume2 size={16} />
                <span>
                  <strong>当前生成配音</strong>
                  <small>{hasGeneratedAudio ? generatedAudioLabel : "尚未生成音频"}</small>
                </span>
              </button>
              <button
                type="button"
                className={voiceSource === "voice_sample" ? "bgmVoiceSourceTab active" : "bgmVoiceSourceTab"}
                disabled={!hasVoiceSample}
                onClick={() => {
                  if (ensemblePlaying) {
                    ensemblePlayerRef.current?.stop();
                    setEnsemblePlaying(false);
                  }
                  setVoiceSource("voice_sample");
                }}
              >
                <Mic size={16} />
                <span>
                  <strong>当前选中角色样音</strong>
                  <small>{hasVoiceSample ? voiceSampleLabel : "未选择带样音的角色"}</small>
                </span>
              </button>
            </div>

            <div className="bgmMixerSliders">
              <label className="bgmSliderField">
                <span className="bgmSliderHead">
                  <span>人声音量</span>
                  <output>{Math.round(mixSettings.voiceVolume * 100)}%</output>
                </span>
                <input
                  type="range"
                  min={0}
                  max={150}
                  step={5}
                  value={Math.round(mixSettings.voiceVolume * 100)}
                  onChange={(event) =>
                    onChangeMixSettings((prev) => ({ ...prev, voiceVolume: Number(event.target.value) / 100 }))
                  }
                />
              </label>
              <label className="bgmSliderField">
                <span className="bgmSliderHead">
                  <span>BGM 音量</span>
                  <output>{Math.round(mixSettings.bgmVolume * 100)}%</output>
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(mixSettings.bgmVolume * 100)}
                  onChange={(event) =>
                    onChangeMixSettings((prev) => ({ ...prev, bgmVolume: Number(event.target.value) / 100 }))
                  }
                />
              </label>
              <label className="bgmSliderField">
                <span className="bgmSliderHead">
                  <span>BGM 前奏铺垫</span>
                  <output>{mixSettings.introDelaySeconds.toFixed(1)}s</output>
                </span>
                <input
                  type="range"
                  min={0}
                  max={50}
                  step={5}
                  value={Math.round(mixSettings.introDelaySeconds * 10)}
                  onChange={(event) =>
                    onChangeMixSettings((prev) => ({ ...prev, introDelaySeconds: Number(event.target.value) / 10 }))
                  }
                />
              </label>
            </div>

            <div className="bgmOptionRow">
              <label className="bgmOptionCheck">
                <input
                  type="checkbox"
                  checked={mixSettings.loopSelection}
                  onChange={(event) => onChangeMixSettings((prev) => ({ ...prev, loopSelection: event.target.checked }))}
                />
                <span>选区循环铺底</span>
              </label>
              <label className="bgmOptionCheck">
                <input
                  type="checkbox"
                  checked={mixSettings.fadeEnabled}
                  onChange={(event) => onChangeMixSettings((prev) => ({ ...prev, fadeEnabled: event.target.checked }))}
                />
                <span>首尾平滑淡入淡出</span>
              </label>
            </div>

            <div className="bgmTransportDeck">
              <button
                type="button"
                className="bgmEnsemblePlayBtn"
                disabled={ensembleLoading || !canAuditionVoice}
                onClick={() => void toggleEnsemblePlayback()}
              >
                {ensembleLoading ? (
                  <Loader2 className="spin" size={16} />
                ) : ensemblePlaying ? (
                  <Pause size={16} fill="currentColor" />
                ) : (
                  <Play size={16} fill="currentColor" />
                )}
                <span>
                  {ensemblePlaying
                    ? "停止合奏"
                    : activeTrack
                      ? "合奏试听（人声 + BGM）"
                      : "仅试听人声"}
                </span>
              </button>

              <div className="bgmTransportProgress">
                <div className="bgmTransportBar">
                  <span style={{ width: `${ensembleProgress}%` }} />
                </div>
                <div className="bgmTransportClock">
                  <span>{formatWaveformClock(ensembleElapsed, true)}</span>
                  <span>{ensembleTotal > 0 ? formatWaveformClock(ensembleTotal, true) : "待播放"}</span>
                </div>
              </div>

              <button
                type="button"
                className={bgmMutedAb ? "bgmSmallBtn active" : "bgmSmallBtn"}
                disabled={!activeTrack}
                title="切换静音 BGM，便于 A/B 对比纯人声与配乐效果"
                onClick={() => setBgmMutedAb((prev) => !prev)}
              >
                {bgmMutedAb ? <VolumeX size={14} /> : <Volume2 size={14} />}
                <span>{bgmMutedAb ? "已静音 BGM" : "静音 BGM 对比"}</span>
              </button>

              <button
                type="button"
                className="bgmSmallBtn"
                disabled={!activeTrack || !canAuditionVoice || exportingMix}
                onClick={() => void handleExportMixedWav()}
              >
                {exportingMix ? <Loader2 className="spin" size={14} /> : <Download size={14} />}
                <span>导出混音 WAV</span>
              </button>
            </div>
          </section>

          {(error || feedback) && (
            <div className={error ? "bgmFeedback error" : "bgmFeedback"} role={error ? "alert" : "status"}>
              <AlertCircle size={15} />
              <span>{error || feedback}</span>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
