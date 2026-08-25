import { useState } from "react";
import AiChatPanel from "./AiChatPanel";
import NotesPanel from "./NotesPanel";

/**
 * Singleton workspace pane: Ask | Notes as internal tabs.
 */
export default function AssistantPane({
  active,
  spanRow,
  subTab = "ask",
  onSubTabChange,
  onActivate,
  onClose,
  onToggleSpanRow,
  contextPath = "",
  contextKind = "file",
  displayName = "",
  fileContent = "",
  notes,
  onNotesChange,
  chats,
  onChatsChange,
  onRefreshChats,
  pendingAiPin,
  onPendingPinConsumed,
  rootPath = "",
  rootName = "",
  gitRef = null,
  focusPath = "",
  openFilePaths = [],
  tree = null,
}) {
  const [localTab, setLocalTab] = useState(subTab === "notes" ? "notes" : "ask");
  const tab = onSubTabChange ? subTab : localTab;
  const setTab = (next) => {
    if (onSubTabChange) onSubTabChange(next);
    else setLocalTab(next);
  };

  return (
    <div
      className={`file-pane assistant-pane${active ? " is-active" : ""}`}
      onMouseDown={onActivate}
      role="region"
      aria-label="Ask and Notes"
    >
      <div className="file-pane-titlebar">
        <button type="button" className="file-pane-title" onClick={onActivate}>
          <span className="file-pane-name">Ask & Notes</span>
          <span className="file-pane-path">
            {contextPath || displayName || "Workspace context"}
          </span>
        </button>
        <div className="file-pane-actions">
          <button
            type="button"
            className={`text-btn${spanRow ? " accent" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSpanRow?.();
            }}
            title={spanRow ? "Restore split row" : "Take over entire row"}
          >
            {spanRow ? "Restore row" : "Full row"}
          </button>
          <button
            type="button"
            className="text-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose?.();
            }}
            title="Close Ask & Notes"
          >
            ×
          </button>
        </div>
      </div>

      <div className="assistant-pane-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "ask"}
          className={`ide-tab${tab === "ask" ? " is-active" : ""}`}
          onClick={() => setTab("ask")}
        >
          Ask
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "notes"}
          className={`ide-tab${tab === "notes" ? " is-active" : ""}`}
          onClick={() => setTab("notes")}
        >
          Notes
        </button>
      </div>

      <div className="file-pane-editor assistant-pane-body">
        {tab === "ask" ? (
          <AiChatPanel
            path={contextPath || ""}
            fileContent={contextKind === "file" ? fileContent : ""}
            chats={chats}
            onChatsChange={onChatsChange}
            onRefreshChats={onRefreshChats}
            pendingPin={pendingAiPin}
            onPendingPinConsumed={onPendingPinConsumed}
            rootPath={rootPath}
            rootName={rootName}
            gitRef={gitRef}
            focusPath={focusPath}
            selectedKind={contextKind}
            openFilePaths={openFilePaths}
          />
        ) : (
          <NotesPanel
            path={contextPath || ""}
            kind={contextKind}
            displayName={displayName}
            notes={notes}
            onNotesChange={onNotesChange}
            gitRef={gitRef}
            tree={tree}
          />
        )}
      </div>
    </div>
  );
}
