import { Component, type ErrorInfo, type ReactNode } from "react";

type ErrorBoundaryProps = {
  children: ReactNode;
  scopeLabel?: string;
  resetKey?: string | number;
  onReset?: () => void;
};

type ErrorBoundaryState = {
  hasError: boolean;
  errorMessage: string;
  errorStack: string;
};

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: "",
    errorStack: ""
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "界面渲染出现未预期异常。",
      errorStack: error?.stack || ""
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[ErrorBoundary:${this.props.scopeLabel || "app"}]`, error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: "", errorStack: "" });
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false, errorMessage: "", errorStack: "" });
    this.props.onReset?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const label = this.props.scopeLabel || "当前模块";
    return (
      <div
        role="alert"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          minHeight: "280px",
          height: "100%",
          padding: "28px 24px",
          textAlign: "center",
          color: "var(--text, #1b2430)",
          background: "var(--surface, transparent)"
        }}
      >
        <div
          style={{
            maxWidth: "520px",
            width: "100%",
            padding: "24px 22px",
            borderRadius: "16px",
            border: "1px solid var(--border, rgba(128, 148, 174, 0.28))",
            background: "var(--panel, rgba(255, 255, 255, 0.88))",
            boxShadow: "0 12px 32px rgba(15, 23, 42, 0.12)"
          }}
        >
          <strong style={{ display: "block", fontSize: "16px", marginBottom: "8px" }}>
            {label} 遇到界面异常
          </strong>
          <p style={{ margin: "0 0 16px", fontSize: "13px", opacity: 0.82, lineHeight: 1.55 }}>
            {this.state.errorMessage}
          </p>
          <div style={{ display: "flex", gap: "10px", justifyContent: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={this.handleRetry}
              style={{
                padding: "8px 16px",
                borderRadius: "10px",
                border: "none",
                background: "var(--accent, #3d82d6)",
                color: "#fff",
                fontWeight: 600,
                cursor: "pointer"
              }}
            >
              重新加载此模块
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                padding: "8px 16px",
                borderRadius: "10px",
                border: "1px solid var(--border, rgba(128, 148, 174, 0.35))",
                background: "transparent",
                color: "inherit",
                cursor: "pointer"
              }}
            >
              刷新整个界面
            </button>
          </div>
          {this.state.errorStack ? (
            <details style={{ marginTop: "14px", textAlign: "left", fontSize: "11px", opacity: 0.72 }}>
              <summary style={{ cursor: "pointer" }}>查看诊断堆栈</summary>
              <pre
                style={{
                  marginTop: "8px",
                  padding: "10px",
                  borderRadius: "8px",
                  overflow: "auto",
                  maxHeight: "180px",
                  background: "rgba(15, 23, 42, 0.08)",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word"
                }}
              >
                {this.state.errorStack}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
    );
  }
}
