import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Library,
  Loader2,
  Pause,
  RefreshCw,
  Search,
  Trash2,
  X
} from "lucide-react";

import type { TaskSummary } from "../types";
import {
  displayTaskTitle,
  formatHistoryTime,
  taskEventStageLabel,
  taskSourceLabel,
  taskStatusLabel
} from "../utils/app-helpers";

export type TaskCenterDrawerProps = {
  taskCenterTasks: TaskSummary[];
  visibleTaskCenterTasks: TaskSummary[];
  taskCenterSources: Array<{ source: string; count: number }>;
  taskCenterStatusFilter: string;
  setTaskCenterStatusFilter: (value: string) => void;
  taskCenterTaskSearch: string;
  setTaskCenterTaskSearch: (value: string) => void;
  taskCenterTaskSourceFilter: string;
  setTaskCenterTaskSourceFilter: (value: string) => void;
  taskCenterFiltersActive: boolean;

  activeTaskCount: number;
  completedTaskCount: number;
  failedTaskCount: number;
  cancelledTaskCount: number;
  retryableTaskCount: number;
  retryableManageTaskCount: number;

  taskCenterAction: string | null;
  taskCenterRefreshing: boolean;
  taskSummariesLoading: boolean;
  taskCenterError: string | null;
  taskCenterMessage: string | null;

  taskHistoryClearConfirmOpen: boolean;
  taskHistoryClearTargetLabel: string;
  taskHistoryClearTargetIds: string[];
  taskHistoryClearScopeLabel: string;
  taskHistoryClearCandidates: TaskSummary[];

  isTaskDeletable: (task: TaskSummary) => boolean;
  closeTaskCenter: () => void;
  openAudioLibrary: (focusResultId?: string, autoPlay?: boolean) => void;
  refreshTaskCenter: () => Promise<void>;
  openTaskHistoryClearConfirm: () => void;
  closeTaskHistoryClearConfirm: () => void;
  onClearSpeechHistory: () => Promise<void>;
  copyTaskDiagnostics: (task: TaskSummary) => Promise<void>;
  openTaskLog: (task: TaskSummary) => Promise<void>;
  onCancelTask: (task: TaskSummary) => Promise<void>;
  onRetryTask: (task: TaskSummary) => Promise<void>;
  onClearMissingTaskRecords: (task: TaskSummary) => Promise<void>;
  onDeleteTaskHistoryRecord: (task: TaskSummary) => Promise<void>;
  onRetryAllManageableTasks: () => Promise<void>;
};

export function TaskCenterDrawer(props: TaskCenterDrawerProps) {
  const {
    taskCenterTasks,
    visibleTaskCenterTasks,
    taskCenterSources,
    taskCenterStatusFilter,
    setTaskCenterStatusFilter,
    taskCenterTaskSearch,
    setTaskCenterTaskSearch,
    taskCenterTaskSourceFilter,
    setTaskCenterTaskSourceFilter,
    taskCenterFiltersActive,
    activeTaskCount,
    completedTaskCount,
    failedTaskCount,
    cancelledTaskCount,
    retryableTaskCount,
    retryableManageTaskCount,
    taskCenterAction,
    taskCenterRefreshing,
    taskSummariesLoading,
    taskCenterError,
    taskCenterMessage,
    taskHistoryClearConfirmOpen,
    taskHistoryClearTargetLabel,
    taskHistoryClearTargetIds,
    taskHistoryClearScopeLabel,
    taskHistoryClearCandidates,
    isTaskDeletable,
    closeTaskCenter,
    openAudioLibrary,
    refreshTaskCenter,
    openTaskHistoryClearConfirm,
    closeTaskHistoryClearConfirm,
    onClearSpeechHistory,
    copyTaskDiagnostics,
    openTaskLog,
    onCancelTask,
    onRetryTask,
    onClearMissingTaskRecords,
    onDeleteTaskHistoryRecord,
    onRetryAllManageableTasks
  } = props;

  return (
    <div
      className="taskQueueOverlay"
      role="dialog"
      aria-modal="true"
      aria-label="任务队列"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          closeTaskCenter();
        }
      }}
    >
      <aside className="taskQueueDrawer taskCenterDrawer">
        <header className="taskQueueHeader">
          <div>
            <strong>任务中心</strong>
            <span>{taskCenterTasks.length > 0 ? `共 ${taskCenterTasks.length} 条记录 · 清理记录不影响已生成文件` : "清理记录不影响已生成文件"}</span>
          </div>
          <button type="button" className="modalClose" title="关闭任务中心" aria-label="关闭任务中心" onClick={closeTaskCenter}>
            <X size={18} strokeWidth={2} />
          </button>
        </header>

        <div className="taskCenterDashboardSummary" aria-label="任务统计">
          <button type="button" className={taskCenterStatusFilter === "all" ? "active" : ""} aria-pressed={taskCenterStatusFilter === "all"} onClick={() => setTaskCenterStatusFilter("all")}><span>全部</span><strong>{taskCenterTasks.length}</strong></button>
          <button type="button" className={taskCenterStatusFilter === "active" ? "active" : ""} aria-pressed={taskCenterStatusFilter === "active"} onClick={() => setTaskCenterStatusFilter("active")}><span>进行中</span><strong>{activeTaskCount}</strong></button>
          <button type="button" className={taskCenterStatusFilter === "completed" ? "active" : ""} aria-pressed={taskCenterStatusFilter === "completed"} onClick={() => setTaskCenterStatusFilter("completed")}><span>已完成</span><strong>{completedTaskCount}</strong></button>
          <button type="button" className={taskCenterStatusFilter === "failed" ? "attention active" : failedTaskCount > 0 ? "attention" : ""} aria-pressed={taskCenterStatusFilter === "failed"} onClick={() => setTaskCenterStatusFilter("failed")}><span>失败</span><strong>{failedTaskCount}</strong></button>
          <button type="button" className={taskCenterStatusFilter === "cancelled" ? "active" : ""} aria-pressed={taskCenterStatusFilter === "cancelled"} onClick={() => setTaskCenterStatusFilter("cancelled")}><span>已取消</span><strong>{cancelledTaskCount}</strong></button>
          <button type="button" className={taskCenterStatusFilter === "attention" ? "attention active" : retryableTaskCount > 0 ? "attention" : ""} aria-pressed={taskCenterStatusFilter === "attention"} onClick={() => setTaskCenterStatusFilter("attention")}><span>可重试</span><strong>{retryableTaskCount}</strong></button>
          <button type="button" className="taskCenterSummaryLink" onClick={() => { closeTaskCenter(); openAudioLibrary(); }}>
            打开成果中心<ChevronRight size={15} strokeWidth={1.9} />
          </button>
        </div>

        <div className="taskCenterFilterBar" aria-label="任务筛选">
          <div className="taskCenterTaskSearch">
            <Search size={15} strokeWidth={1.9} />
            <input
              value={taskCenterTaskSearch}
              aria-label="搜索任务、错误或最近事件"
              placeholder="搜索任务、错误或最近事件"
              onChange={(event) => setTaskCenterTaskSearch(event.target.value)}
            />
            {taskCenterTaskSearch && (
              <button type="button" className="taskCenterSearchClear" aria-label="清除任务搜索" title="清除搜索" onClick={() => setTaskCenterTaskSearch("")}>
                <X size={14} strokeWidth={2} />
              </button>
            )}
          </div>
          <select value={taskCenterStatusFilter} onChange={(event) => setTaskCenterStatusFilter(event.target.value)} aria-label="任务状态">
            <option value="all">全部状态</option>
            <option value="active">进行中</option>
            <option value="completed">已完成</option>
            <option value="failed">失败</option>
            <option value="attention">待处理 / 可重试</option>
            <option value="cancelled">已取消</option>
            <option value="missing">文件缺失</option>
          </select>
          <select value={taskCenterTaskSourceFilter} onChange={(event) => setTaskCenterTaskSourceFilter(event.target.value)} aria-label="任务类型">
            <option value="all">全部功能</option>
            <option value="batch">批量任务（旁白 / 电子书）</option>
            {taskCenterSources.map(({ source, count }) => (
              <option key={source} value={source}>{taskSourceLabel(source)}（{count}）</option>
            ))}
          </select>
          <button
            type="button"
            className="pathPickButton"
            aria-label={taskCenterRefreshing ? "正在刷新任务" : "刷新任务"}
            disabled={taskCenterAction !== null || taskCenterRefreshing}
            onClick={() => void refreshTaskCenter()}
          >
            <RefreshCw className={taskCenterRefreshing ? "spin" : undefined} size={15} strokeWidth={1.9} />
            <span>{taskCenterRefreshing ? "刷新中" : "刷新"}</span>
          </button>
        </div>

        <div className="taskCenterFilterMeta">
          <span>显示 {visibleTaskCenterTasks.length} / {taskCenterTasks.length} 项任务</span>
          {taskCenterFiltersActive && (
            <button
              className="taskQueueLink taskCenterClearFilters"
              type="button"
              onClick={() => {
                setTaskCenterTaskSearch("");
                setTaskCenterStatusFilter("all");
                setTaskCenterTaskSourceFilter("all");
              }}
            >
              清除筛选
            </button>
          )}
        </div>

        <div className="taskQueueBody">
          {taskHistoryClearConfirmOpen && (
            <div className="taskHistoryClearConfirm taskCenterInlineConfirm" role="alertdialog" aria-label="确认清理生成历史">
              <Trash2 size={19} strokeWidth={1.8} />
              <div>
                <strong>清理{taskHistoryClearTargetLabel} {taskHistoryClearTargetIds.length} 条已结束任务记录？</strong>
                <span>覆盖全部已结束任务类型（配音、转写、对齐、增强、分轨、批量与电子书）；只删除任务流水与日志，成果中心里的音频与文件会完整保留。</span>
              </div>
              <span className="taskHistoryClearActions">
                <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={closeTaskHistoryClearConfirm}>取消</button>
                <button type="button" className="pathPickButton runtimeStopButton" disabled={taskCenterAction !== null} onClick={() => void onClearSpeechHistory()}>
                  {taskCenterAction === "clear-history" ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} strokeWidth={1.9} />}
                  <span>确认清理</span>
                </button>
              </span>
            </div>
          )}

          {(taskCenterError || taskCenterMessage) && (
            <div role={taskCenterError ? "alert" : "status"} aria-live={taskCenterError ? "assertive" : "polite"} className={taskCenterError ? "settingsFeedback error" : "settingsFeedback"}>
              {taskCenterError ? <AlertCircle size={15} strokeWidth={1.9} /> : <CheckCircle2 size={15} strokeWidth={1.9} />}
              <span>{taskCenterError ?? taskCenterMessage}</span>
            </div>
          )}

          {taskSummariesLoading && taskCenterTasks.length === 0 ? (
            <div className="taskQueueEmpty"><Loader2 className="spin" size={25} strokeWidth={1.8} /><strong>正在读取任务记录</strong></div>
          ) : visibleTaskCenterTasks.length === 0 ? (
            <div className="taskQueueEmpty">
              <CheckCircle2 size={25} strokeWidth={1.8} />
              <strong>{taskCenterTasks.length === 0 ? (taskCenterError ? "任务记录读取失败" : "暂无任务记录") : "无匹配任务"}</strong>
              {taskCenterTasks.length === 0 && taskCenterError ? (
                <span>原有记录未受影响，请点击刷新重试。</span>
              ) : taskCenterTasks.length > 0 ? (
                <span>可调整筛选条件或关键词</span>
              ) : null}
              {taskCenterFiltersActive && (
                <button
                  className="taskQueueLink"
                  type="button"
                  onClick={() => {
                    setTaskCenterTaskSearch("");
                    setTaskCenterStatusFilter("all");
                    setTaskCenterTaskSourceFilter("all");
                  }}
                >
                  清除筛选
                </button>
              )}
            </div>
          ) : (
            visibleTaskCenterTasks.map((task) => {
              const latestEvent = task.events[task.events.length - 1];
              const isCancelling = taskCenterAction === `cancel-${task.id}`;
              const isRetrying = taskCenterAction === `retry-${task.id}`;
              const missingResultCount = (task.results ?? []).filter((result) => !result.exists).length;
              const existingResults = (task.results ?? []).filter((result) => result.exists);
              const firstExistingResult = existingResults[0] ?? null;
              const firstIsAudio = firstExistingResult ? ["audio", "enhancement", "separation"].includes(firstExistingResult.kind) : false;
              const canClearMissing =
                missingResultCount > 0 &&
                task.source === "batch_project" &&
                task.id.startsWith("project:") &&
                (task.results ?? []).some((result) => !result.exists && result.id.includes(":segment:"));
              const isClearingMissing = taskCenterAction === `clear-missing-${task.id}`;
              const taskIsActive = ["queued", "running", "cancelling", "processing", "pending"].includes(task.status);
              const canDeleteHistory = isTaskDeletable(task);
              const isDeletingHistory = taskCenterAction === `delete-history-${task.id}`;
              const retryLabel = task.source === "batch_project" && task.status === "cancelled" ? "继续" : "重试";

              return (
                <article key={task.id} className={`taskQueueItem source-${task.source} ${task.status}`}>
                  <header>
                    <div>
                      <span className={`taskSourceTag source-${task.source}`}>{taskSourceLabel(task.source)}</span>
                      <strong title={task.title}>{displayTaskTitle(task.title)}</strong>
                    </div>
                    <em className={task.status}>{taskStatusLabel(task.status)}</em>
                  </header>
                  {taskIsActive ? (
                    <div className="taskQueueProgress"><span style={{ width: `${task.progress_percent}%` }} /></div>
                  ) : (
                    <div className={`taskQueueStateLine ${task.status}`}>
                      <span>
                        {task.status === "failed" || task.status === "partial"
                          ? "任务没有全部完成"
                          : task.status === "cancelled"
                            ? "任务已停止，可按需继续"
                            : task.status === "paused"
                              ? "任务已暂停，可继续预制"
                              : firstExistingResult
                                ? "产物已归入成果中心"
                                : missingResultCount > 0
                                  ? "输出文件已从成果中心删除"
                                  : "任务已完成"}
                      </span>
                      <strong>
                        {task.status === "succeeded" || task.status === "completed"
                          ? "100%"
                          : task.status === "failed" || task.status === "partial"
                            ? "待处理"
                            : task.status === "paused"
                              ? "暂停"
                              : "已取消"}
                      </strong>
                    </div>
                  )}
                  <div className="taskQueueMeta">
                    <span>{task.error ?? latestEvent?.message ?? "等待任务事件"}</span>
                    <strong>{taskIsActive ? `${task.progress_percent}%` : formatHistoryTime(task.updated_at)}</strong>
                  </div>
                  {task.error && (
                    <div className="taskQueueError"><AlertCircle size={14} strokeWidth={1.9} /><span>{task.error}</span></div>
                  )}
                  {task.events.length > 0 && (
                    <details className="taskQueueEventDisclosure" open={taskIsActive || task.status === "failed" || task.status === "partial"}>
                      <summary><span>最近事件</span><em>{Math.min(task.events.length, 3)} 条</em><ChevronDown size={14} strokeWidth={1.9} /></summary>
                      <div className="taskQueueEvents">
                        {task.events.slice(-3).reverse().map((event, index) => (
                          <div key={`${event.occurred_at}-${index}`} className={event.level === "error" ? "error" : ""}>
                            <time>{formatHistoryTime(event.occurred_at)}</time>
                            <strong>{taskEventStageLabel(event.stage)}</strong>
                            <span>{event.message}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                  <div className="taskQueueActions">
                    {firstExistingResult && (
                      <button
                        type="button"
                        className="taskQueueLink"
                        onClick={() => {
                          closeTaskCenter();
                          openAudioLibrary(firstExistingResult.id, firstIsAudio);
                        }}
                      >
                        {firstIsAudio ? "去成果中心试听" : "去成果中心查看"} <ChevronRight size={14} strokeWidth={1.9} />
                      </button>
                    )}
                    <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void copyTaskDiagnostics(task)}>
                      <Copy size={15} strokeWidth={1.9} /><span>复制诊断</span>
                    </button>
                    {task.log_file && (
                      <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void openTaskLog(task)}>
                        <FileText size={15} strokeWidth={1.9} /><span>打开日志</span>
                      </button>
                    )}
                    {task.cancelable && (
                      <button type="button" className="pathPickButton runtimeStopButton" disabled={taskCenterAction !== null} onClick={() => void onCancelTask(task)}>
                        {isCancelling ? <Loader2 className="spin" size={15} /> : <Pause size={15} strokeWidth={1.9} />}
                        <span>{isCancelling ? "取消中" : "取消"}</span>
                      </button>
                    )}
                    {task.retryable && (
                      <button type="button" className="pathPickButton" disabled={taskCenterAction !== null} onClick={() => void onRetryTask(task)}>
                        {isRetrying ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} strokeWidth={1.9} />}
                        <span>{isRetrying ? `${retryLabel}中` : retryLabel}</span>
                      </button>
                    )}
                    {canClearMissing && (
                      <button
                        type="button"
                        className="pathPickButton taskQueueMissingAction"
                        title={`清理 ${missingResultCount} 条已删分段记录`}
                        disabled={taskCenterAction !== null}
                        onClick={() => void onClearMissingTaskRecords(task)}
                      >
                        {isClearingMissing ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} strokeWidth={1.9} />}
                        <span>{isClearingMissing ? "清理中" : "清理缺失分段"}</span>
                      </button>
                    )}
                    {canDeleteHistory && (
                      <button
                        type="button"
                        className="pathPickButton taskQueueDeleteAction"
                        title="仅删除任务记录，保留成果中心的音频与文件"
                        disabled={taskCenterAction !== null}
                        onClick={() => void onDeleteTaskHistoryRecord(task)}
                      >
                        {isDeletingHistory ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} strokeWidth={1.9} />}
                        <span>{isDeletingHistory ? "删除中" : "删除记录"}</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>

        <footer className="taskCenterDrawerFooter">
          <button type="button" className="secondaryAction settingsAction" disabled={taskCenterAction !== null || taskHistoryClearCandidates.length === 0} onClick={openTaskHistoryClearConfirm}>
            <Trash2 size={15} strokeWidth={1.9} />
            <span>{`清理${taskHistoryClearScopeLabel} ${taskHistoryClearCandidates.length} 项`}</span>
          </button>
          <button type="button" className="secondaryAction settingsAction" disabled={taskCenterAction !== null || retryableManageTaskCount === 0} onClick={() => void onRetryAllManageableTasks()}>
            {taskCenterAction === "retry-all" ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} strokeWidth={1.9} />}
            <span>{retryableManageTaskCount > 0 ? `批量重试 ${retryableManageTaskCount} 项` : "批量重试"}</span>
          </button>
          <span />
          <button type="button" className="secondaryAction settingsAction" onClick={() => { closeTaskCenter(); openAudioLibrary(); }}>
            <Library size={15} strokeWidth={1.9} /><span>成果中心</span>
          </button>
          <button type="button" className="primaryAction settingsAction" onClick={closeTaskCenter}>
            <X size={15} strokeWidth={1.9} /><span>关闭</span>
          </button>
        </footer>
      </aside>
    </div>
  );
}
