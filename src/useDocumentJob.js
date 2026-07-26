import { useCallback, useEffect, useState } from "react";
import { fetchDocumentNotesStatus, startDocumentNotes } from "./api";
import { loadLlmSettings } from "./llmSettings";

/** Bulk LLM document-notes job — progress for NotificationBell. */
export function useDocumentJob() {
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState(null);
  const [actionMsg, setActionMsg] = useState("");

  const refresh = useCallback(async () => {
    try {
      const st = await fetchDocumentNotesStatus();
      setJob(st);
      if (st?.running) {
        setBusy(true);
        setActionMsg(st.message || `Documenting ${st.current_path || "…"}`);
      }
      return st;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!busy) return undefined;
    const id = setInterval(() => {
      fetchDocumentNotesStatus()
        .then((st) => {
          setJob(st);
          if (st?.running) {
            const pct =
              st.total > 0 ? `${st.done}/${st.total}` : `${st.done}`;
            setActionMsg(
              `${st.message || "Working…"} · ${pct}${st.current_path ? ` · ${st.current_path}` : ""}`
            );
          } else {
            setBusy(false);
            setActionMsg(st?.message || (st?.ok === false ? st.error || "Failed" : "Done"));
          }
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(id);
  }, [busy]);

  const runDocument = useCallback(async ({ mode = "missing", paths = null, directory = null } = {}) => {
    setBusy(true);
    setActionMsg(mode === "update" ? "Starting update job…" : "Starting document job…");
    try {
      const llm = loadLlmSettings();
      const result = await startDocumentNotes({ mode, paths, directory, llm });
      if (result.ok === false) {
        setBusy(false);
        setActionMsg(result.error || "Failed to start");
        return result;
      }
      setJob(result.job || null);
      setActionMsg(result.job?.message || (mode === "update" ? "Updating…" : "Documenting…"));
      if (!result.job?.running) {
        setBusy(false);
      }
      return result;
    } catch (err) {
      setBusy(false);
      setActionMsg(err.message || String(err));
      throw err;
    }
  }, []);

  return { busy, job, actionMsg, refresh, runDocument };
}
