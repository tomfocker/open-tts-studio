import { useCallback, useEffect, useState } from "react";
import { BookOpen, CheckCircle2, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";

import {
  createLexiconRule,
  deleteLexiconRule,
  fetchLexiconRules,
  previewLexicon,
  updateLexiconRule
} from "../api";
import type { LexiconPreviewResponse, LexiconRule } from "../types";

const ENGINE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "all", label: "全部引擎" },
  { id: "indextts2", label: "IndexTTS2" },
  { id: "voxcpm2", label: "VoxCPM2" },
  { id: "breeze_tts2", label: "Breeze TTS 2" },
  { id: "doubao-web", label: "豆包云端" }
];

export function PronunciationLexiconPanel() {
  const [rules, setRules] = useState<LexiconRule[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New rule form
  const [pattern, setPattern] = useState("");
  const [replacement, setReplacement] = useState("");
  const [isRegex, setIsRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [engineScope, setEngineScope] = useState("all");
  const [note, setNote] = useState("");

  // Live preview
  const [previewInput, setPreviewInput] = useState("");
  const [previewEngine, setPreviewEngine] = useState("all");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewResult, setPreviewResult] = useState<LexiconPreviewResponse | null>(null);

  const loadRules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRules(await fetchLexiconRules());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取发音词典失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const handleAddRule = async () => {
    if (!pattern.trim()) {
      setError("请填写待替换词条或正则表达式。");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createLexiconRule({
        pattern: pattern.trim(),
        replacement: replacement.trim(),
        is_regex: isRegex,
        case_sensitive: caseSensitive,
        enabled: true,
        engines: [engineScope],
        note: note.trim()
      });
      setRules((cur) => [created, ...cur]);
      setPattern("");
      setReplacement("");
      setNote("");
      setNotice(`已添加词条规则「${created.pattern} → ${created.replacement}」，单句与批量合成将自动生效。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "添加规则失败");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRule = async (rule: LexiconRule) => {
    setError(null);
    try {
      const updated = await updateLexiconRule(rule.id, { enabled: !rule.enabled });
      setRules((cur) => cur.map((item) => (item.id === rule.id ? updated : item)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新规则状态失败");
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    setError(null);
    try {
      await deleteLexiconRule(ruleId);
      setRules((cur) => cur.filter((item) => item.id !== ruleId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除规则失败");
    }
  };

  const handlePreview = async () => {
    if (!previewInput.trim()) return;
    setPreviewBusy(true);
    setError(null);
    try {
      setPreviewResult(await previewLexicon({ text: previewInput, engine: previewEngine }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "词典预览失败");
    } finally {
      setPreviewBusy(false);
    }
  };

  return (
    <div id="settings-lexicon" className="settingsGroup">
      <div className="settingsGroupTitle">
        <BookOpen size={16} strokeWidth={1.9} />
        <span>发音词典 / 多音字纠偏</span>
        <small style={{ marginLeft: "auto", opacity: 0.72 }}>共 {rules.length} 条 · 合成前自动预处理</small>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) 130px auto", gap: "8px", alignItems: "center" }}>
        <input
          type="text"
          value={pattern}
          onChange={(event) => setPattern(event.target.value)}
          placeholder="原词或正则（如：重(chong) / OpenTTS）"
          aria-label="发音词典匹配词条"
        />
        <input
          type="text"
          value={replacement}
          onChange={(event) => setReplacement(event.target.value)}
          placeholder="替换读音（如：虫 / 欧朋语音）"
          aria-label="发音词典替换读音"
        />
        <select value={engineScope} onChange={(event) => setEngineScope(event.target.value)} aria-label="适用引擎">
          {ENGINE_OPTIONS.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
        </select>
        <button type="button" className="pathPickButton" disabled={saving || !pattern.trim()} onClick={() => void handleAddRule()}>
          {saving ? <Loader2 className="spin" size={14} /> : <Plus size={14} />}
          <span>添加</span>
        </button>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "center", fontSize: "12px" }}>
        <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
          <input type="checkbox" checked={isRegex} onChange={(event) => setIsRegex(event.target.checked)} />
          <span>正则匹配</span>
        </label>
        <label style={{ display: "inline-flex", alignItems: "center", gap: "5px", cursor: "pointer" }}>
          <input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} />
          <span>区分大小写</span>
        </label>
        <input
          type="text"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="备注（可选，如：人名/多音字说明）"
          style={{ flex: 1, minWidth: "160px", height: "28px", fontSize: "12px" }}
        />
      </div>

      {error && <div className="settingsFeedback error" role="alert"><span>{error}</span></div>}
      {notice && <div className="settingsFeedback" role="status"><CheckCircle2 size={14} /><span>{notice}</span></div>}

      <div style={{ display: "flex", flexDirection: "column", gap: "6px", maxHeight: "190px", overflowY: "auto" }}>
        {loading && !rules.length ? (
          <small style={{ opacity: 0.7 }}>正在加载发音词典…</small>
        ) : !rules.length ? (
          <small style={{ opacity: 0.72 }}>暂无自定义词条。可添加常见多音字、英文专有名词或版本号读法，全局自动生效。</small>
        ) : (
          rules.map((rule) => (
            <div
              key={rule.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "6px 10px",
                borderRadius: "8px",
                border: "1px solid var(--line)",
                background: "var(--surface-control)",
                opacity: rule.enabled ? 1 : 0.55,
                fontSize: "12.5px"
              }}
            >
              <input
                type="checkbox"
                checked={rule.enabled}
                onChange={() => void handleToggleRule(rule)}
                aria-label={`启用规则 ${rule.pattern}`}
              />
              <code style={{ fontWeight: 700 }}>{rule.pattern}</code>
              <span style={{ opacity: 0.6 }}>→</span>
              <strong>{rule.replacement || "（删除）"}</strong>
              {rule.is_regex && <small style={{ padding: "1px 5px", borderRadius: "4px", border: "1px solid var(--line)", fontSize: "10.5px" }}>正则</small>}
              <small style={{ opacity: 0.7 }}>
                {(rule.engines || ["all"]).map((id) => ENGINE_OPTIONS.find((e) => e.id === id)?.label || id).join("/")}
              </small>
              {rule.note && <small style={{ opacity: 0.65, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{rule.note}</small>}
              <button
                type="button"
                className="pathPickButton"
                style={{ marginLeft: "auto", padding: "3px 6px" }}
                title="删除词条"
                onClick={() => void handleDeleteRule(rule.id)}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))
        )}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "6px", paddingTop: "8px", borderTop: "1px solid var(--line)" }}>
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          <input
            type="text"
            value={previewInput}
            onChange={(event) => setPreviewInput(event.target.value)}
            placeholder="输入一句测试文本，实时查看词典替换后的实际送音文本…"
            style={{ flex: 1 }}
          />
          <select value={previewEngine} onChange={(event) => setPreviewEngine(event.target.value)} style={{ width: "120px" }}>
            {ENGINE_OPTIONS.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
          </select>
          <button type="button" className="pathPickButton" disabled={previewBusy || !previewInput.trim()} onClick={() => void handlePreview()}>
            {previewBusy ? <Loader2 className="spin" size={14} /> : <Sparkles size={14} />}
            <span>测试预览</span>
          </button>
        </div>
        {previewResult && (
          <div style={{ padding: "8px 10px", borderRadius: "8px", background: "var(--surface-well)", border: "1px solid var(--line)", fontSize: "12.5px" }}>
            <div style={{ opacity: 0.72, marginBottom: "4px" }}>
              命中 {previewResult.applied_rules.length} 条规则：
              {previewResult.applied_rules.length === 0
                ? "无替换"
                : previewResult.applied_rules.map((m) => `「${m.pattern}→${m.replacement}」×${m.count}`).join("、")}
            </div>
            <strong>{previewResult.transformed}</strong>
          </div>
        )}
      </div>
    </div>
  );
}
