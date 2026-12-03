// Native OpenUI Lang renderer for agent replies.
// Maps parsed OpenUI nodes directly onto Beep's React kit and CSS skin tokens
// so generated interfaces match the active Appearance skin without an iframe.
import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import parse, { Element, Text, type DOMNode } from "html-react-parser";
import { Button, CopyButton, NO_AUTO, Picker, Spinner, Switch } from "./kit.tsx";
import {
  formatOpenUiForm,
  parseOpenUi,
  type OpenUiBar,
  type OpenUiButtonNode,
  type OpenUiFieldNode,
  type OpenUiNode,
  type OpenUiTone,
} from "./openui-state.ts";

export type OpenUiActionHandler = (text: string) => Promise<string> | string | void;

const OpenUiActionsContext = createContext<OpenUiActionHandler | null>(null);

/// Provides the active session's prompt sender so buttons and forms inside
/// OpenUI blocks send structured follow-up turns directly to the agent.
export function OpenUiActionsProvider({ onAction, children }: { onAction: OpenUiActionHandler | null; children: ReactNode }) {
  return <OpenUiActionsContext.Provider value={onAction}>{children}</OpenUiActionsContext.Provider>;
}

function domText(node: DOMNode): string {
  if (node instanceof Text) return node.data;
  if (node instanceof Element) return node.children.map(child => domText(child as DOMNode)).join("");
  return "";
}

function openUiCode(node: DOMNode): { source: string; streaming: boolean } | null {
  if (!(node instanceof Element) || node.name !== "pre") return null;

  for (const child of node.children) {
    if (!(child instanceof Element) || child.name !== "code") continue;
    const classes = (child.attribs.class ?? "").split(/\s+/);
    const streaming = classes.includes("language-openui-streaming");
    if (streaming || classes.includes("language-openui")) {
      return { source: domText(child), streaming };
    }
  }

  return null;
}

/// Whether sanitized Markdown HTML contains live OpenUI blocks or Mermaid diagrams
/// that require React reconciliation instead of direct innerHTML rendering.
export function needsRichHtml(html: string): boolean {
  return html.includes("language-openui") || html.includes("language-mermaid");
}

/// Sanitized Markdown HTML as React elements, replacing fenced `openui` blocks
/// with live Beep components while preserving stable positional keys for streaming.
export function useRichHtml(html: string) {
  return useMemo(() => {
    const nodes = parse(html, {
      replace(domNode) {
        const block = openUiCode(domNode);
        if (block) return <OpenUiBlock source={block.source} streaming={block.streaming} />;
        return undefined;
      },
    });
    return (Array.isArray(nodes) ? nodes : [nodes]).map((node, i) => isValidElement(node) ? cloneElement(node, { key: i }) : node);
  }, [html]);
}

function toneClass(tone: OpenUiTone): string {
  return tone === "neutral" ? "" : ` tone-${tone}`;
}

export function OpenUiBlock({ source, streaming = false }: { source: string; streaming?: boolean }) {
  const onAction = useContext(OpenUiActionsContext);
  const parsed = useMemo(() => parseOpenUi(source), [source]);
  const [showSource, setShowSource] = useState(false);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const canAct = !streaming && onAction !== null && !sending;

  const triggerAction = async (text: string) => {
    if (!onAction || streaming || sending) return;
    setSending(true);
    setStatus(null);
    try {
      const error = await onAction(text);
      if (typeof error === "string" && error) {
        setStatus({ kind: "err", text: error });
      } else {
        setStatus({ kind: "ok", text: "Sent to session" });
      }
    } catch (err) {
      setStatus({ kind: "err", text: err instanceof Error ? err.message : "Could not send action" });
    } finally {
      setSending(false);
    }
  };

  // Fall back to a plain code block when a finished block has no valid root.
  if (!parsed.root && !streaming) {
    return <pre className="dcode"><code className="language-openui">{source}</code></pre>;
  }

  return (
    <div className="oui-block" data-openui={streaming ? "streaming" : "ready"}>
      <div className="oui-chrome">
        {streaming && (
          <span className="oui-label">
            <Spinner dot />
            Streaming UI
          </span>
        )}
        <div className="oui-tools" data-active={status !== null || showSource ? "true" : undefined}>
          {status && <span className={`oui-status ${status.kind}`}>{status.text}</span>}
          <Button look="quiet" small onClick={() => setShowSource(open => !open)}>
            {showSource ? "View UI" : "Source"}
          </Button>
          <CopyButton text={source} look="quiet" small icon />
        </div>
      </div>

      {showSource ? (
        <pre className="oui-source"><code>{source}</code></pre>
      ) : parsed.root ? (
        <div className="oui-body">
          <OpenUiNodeView
            node={parsed.root}
            canAct={canAct}
            actionHint={streaming ? "Wait for reply to finish" : onAction === null ? "Open this session to run actions" : undefined}
            onTrigger={text => { void triggerAction(text); }}
          />
        </div>
      ) : (
        <div className="oui-loading"><Spinner dot /> Building interface…</div>
      )}
    </div>
  );
}

interface NodeProps {
  node: OpenUiNode;
  canAct: boolean;
  actionHint?: string;
  onTrigger(text: string): void;
}

function OpenUiNodeView({ node, canAct, actionHint, onTrigger }: NodeProps) {
  switch (node.kind) {
    case "stack":
      return (
        <div className={`oui-stack dir-${node.direction} gap-${node.gap}`}>
          {node.children.map((child, idx) => (
            <OpenUiNodeView key={idx} node={child} canAct={canAct} actionHint={actionHint} onTrigger={onTrigger} />
          ))}
        </div>
      );
    case "grid": {
      const style: CSSProperties | undefined = node.columns
        ? { gridTemplateColumns: `repeat(${node.columns}, minmax(0, 1fr))` }
        : undefined;
      return (
        <div className="oui-grid" style={style}>
          {node.children.map((child, idx) => (
            <OpenUiNodeView key={idx} node={child} canAct={canAct} actionHint={actionHint} onTrigger={onTrigger} />
          ))}
        </div>
      );
    }
    case "card":
      return (
        <div className="oui-card">
          {node.children.map((child, idx) => (
            <OpenUiNodeView key={idx} node={child} canAct={canAct} actionHint={actionHint} onTrigger={onTrigger} />
          ))}
        </div>
      );
    case "divider":
      return <hr className="oui-divider" />;
    case "heading":
      return (
        <div className="oui-heading">
          <b className="oui-heading-title">{node.title}</b>
          {node.subtitle && <span className="oui-heading-sub">{node.subtitle}</span>}
        </div>
      );
    case "text":
      return <p className={`oui-text${toneClass(node.tone)}`}>{node.text}</p>;
    case "badge":
      return <span className={`oui-badge${toneClass(node.tone)}`}>{node.text}</span>;
    case "callout":
      return (
        <div className={`oui-callout${toneClass(node.tone)}`}>
          {node.title && <b className="oui-callout-title">{node.title}</b>}
          <span>{node.text}</span>
        </div>
      );
    case "stat":
      return (
        <div className="oui-stat">
          <span className="oui-stat-label">{node.label}</span>
          <span className="oui-stat-value">{node.value}</span>
          {node.detail && <span className={`oui-stat-detail${toneClass(node.tone)}`}>{node.detail}</span>}
        </div>
      );
    case "list":
      return (
        <div className="oui-list">
          {node.items.map((item, idx) => (
            <OpenUiNodeView key={idx} node={item} canAct={canAct} actionHint={actionHint} onTrigger={onTrigger} />
          ))}
        </div>
      );
    case "row":
      return (
        <div className="oui-row">
          <div className="oui-row-main">
            <span className="oui-row-title">{node.title}</span>
            {node.subtitle && <span className="oui-row-sub">{node.subtitle}</span>}
          </div>
          {node.badge && <span className={`oui-badge${toneClass(node.tone)}`}>{node.badge}</span>}
        </div>
      );
    case "kv":
      return (
        <div className="oui-kv">
          <span className="oui-kv-label">{node.label}</span>
          <span className={`oui-kv-val${toneClass(node.tone)}`}>{node.value}</span>
        </div>
      );
    case "table":
      return (
        <div className="oui-table-wrap">
          <table className="oui-table">
            {node.columns.length > 0 && (
              <thead>
                <tr>
                  {node.columns.map((col, idx) => <th key={idx}>{col}</th>)}
                </tr>
              </thead>
            )}
            <tbody>
              {node.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => <td key={cIdx}>{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "barchart":
      return <OpenUiBarChart title={node.title} bars={node.bars} />;
    case "actions":
      return (
        <div className="oui-actions">
          {node.buttons.map((button, idx) => (
            <OpenUiButton key={idx} button={button} canAct={canAct} actionHint={actionHint} onTrigger={onTrigger} />
          ))}
        </div>
      );
    case "button":
      return <OpenUiButton button={node} canAct={canAct} actionHint={actionHint} onTrigger={onTrigger} />;
    case "form":
      return <OpenUiForm name={node.name} fields={node.fields} submitLabel={node.submitLabel} canAct={canAct} actionHint={actionHint} onTrigger={onTrigger} />;
    case "input":
    case "textarea":
    case "select":
    case "toggle":
      return <OpenUiForm name={node.name} fields={[node]} submitLabel="Send" canAct={canAct} actionHint={actionHint} onTrigger={onTrigger} />;
  }
}

function OpenUiButton({ button, canAct, actionHint, onTrigger }: { button: OpenUiButtonNode; canAct: boolean; actionHint?: string; onTrigger(text: string): void }) {
  const look = button.variant === "danger" ? "secondary" : button.variant;
  return (
    <Button
      look={look}
      danger={button.variant === "danger"}
      small
      disabled={!canAct}
      title={!canAct ? actionHint : button.prompt !== button.label ? button.prompt : undefined}
      onClick={() => onTrigger(button.prompt)}
    >
      {button.label}
    </Button>
  );
}

function OpenUiBarChart({ title, bars }: { title: string; bars: readonly OpenUiBar[] }) {
  const hasCompare = bars.some(bar => bar.previous !== null);
  const max = Math.max(1, ...bars.flatMap(bar => bar.previous !== null ? [Math.abs(bar.value), Math.abs(bar.previous)] : [Math.abs(bar.value)]));

  return (
    <div className="oui-chart">
      <div className="oui-chart-head">
        <span>{title}</span>
        {hasCompare && <span className="oui-chart-legend">dim = before · bar = after</span>}
      </div>
      <div className="oui-chart-bars">
        {bars.map((bar, idx) => {
          const currRatio = Math.max(0, Math.min(1, Math.abs(bar.value) / max));
          const prevRatio = bar.previous !== null ? Math.max(0, Math.min(1, Math.abs(bar.previous) / max)) : null;
          return (
            <div className="oui-bar-row" key={idx}>
              <span className="oui-bar-label" title={bar.label}>{bar.label}</span>
              <div className="oui-bar-track">
                {prevRatio !== null && <span className="oui-bar-prev" style={{ transform: `scaleX(${prevRatio})` }} />}
                <span className={`oui-bar-curr${toneClass(bar.tone)}`} style={{ transform: `scaleX(${currRatio})` }} />
              </div>
              <span className="oui-bar-num">
                {bar.previous !== null ? `${bar.previous} -> ${bar.value}` : String(bar.value)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function initialFormValues(fields: readonly OpenUiFieldNode[]): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const field of fields) {
    values[field.name] = field.defaultValue;
  }
  return values;
}

function OpenUiForm({
  name,
  fields,
  submitLabel,
  canAct,
  actionHint,
  onTrigger,
}: {
  name: string;
  fields: readonly OpenUiFieldNode[];
  submitLabel: string;
  canAct: boolean;
  actionHint?: string;
  onTrigger(text: string): void;
}) {
  const [values, setValues] = useState<Record<string, string | boolean>>(() => initialFormValues(fields));

  // Fill in defaults for fields that arrive later while streaming without overwriting user edits.
  const currentValue = (field: OpenUiFieldNode): string | boolean =>
    Object.prototype.hasOwnProperty.call(values, field.name) ? values[field.name] : field.defaultValue;

  const setField = (key: string, next: string | boolean) => {
    setValues(prev => ({ ...prev, [key]: next }));
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canAct) return;
    const payload: Record<string, string | boolean> = {};
    for (const field of fields) payload[field.name] = currentValue(field);
    onTrigger(formatOpenUiForm(name, payload));
  };

  return (
    <form className="oui-form" onSubmit={handleSubmit}>
      {fields.map((field, idx) => {
        const val = currentValue(field);
        switch (field.kind) {
          case "input":
            return (
              <label className="oui-field" key={`${field.name}:${idx}`}>
                <span className="oui-field-label">{field.label}</span>
                <input
                  className="oui-input"
                  type="text"
                  name={field.name}
                  value={typeof val === "string" ? val : ""}
                  placeholder={field.placeholder}
                  required={field.required}
                  disabled={!canAct}
                  {...NO_AUTO}
                  onChange={e => setField(field.name, e.currentTarget.value)}
                />
              </label>
            );
          case "textarea":
            return (
              <label className="oui-field" key={`${field.name}:${idx}`}>
                <span className="oui-field-label">{field.label}</span>
                <textarea
                  className="oui-textarea"
                  name={field.name}
                  rows={field.rows}
                  value={typeof val === "string" ? val : ""}
                  placeholder={field.placeholder}
                  required={field.required}
                  disabled={!canAct}
                  {...NO_AUTO}
                  onChange={e => setField(field.name, e.currentTarget.value)}
                />
              </label>
            );
          case "select": {
            const options = field.options.map(option => ({ id: option, label: option }));
            return (
              <div className="oui-field" key={`${field.name}:${idx}`}>
                <span className="oui-field-label">{field.label}</span>
                <Picker
                  field
                  label={field.label}
                  options={options}
                  value={typeof val === "string" ? val : field.defaultValue}
                  disabled={!canAct}
                  onChange={next => setField(field.name, next)}
                />
              </div>
            );
          }
          case "toggle": {
            const checked = typeof val === "boolean" ? val : field.defaultValue;
            return (
              <div className="oui-toggle-row" key={`${field.name}:${idx}`}>
                <div className="oui-toggle-text">
                  <span className="oui-toggle-label">{field.label}</span>
                  {field.description && <span className="oui-toggle-desc">{field.description}</span>}
                </div>
                <Switch
                  on={checked}
                  label={field.label}
                  disabled={!canAct}
                  flip={() => setField(field.name, !checked)}
                />
              </div>
            );
          }
        }
      })}
      <div className="oui-actions">
        <Button look="primary" small type="submit" disabled={!canAct} title={!canAct ? actionHint : undefined}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
