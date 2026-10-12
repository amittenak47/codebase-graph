import { useEffect, useRef } from "react";
import { chatCompletion, runStartupDigest, saveDigestSummary } from "./api";
import { loadLlmSettings, providerNeedsApiKey } from "./llmSettings";

const NOTIFY_ID = "startup-digest";

const SUMMARY_PROMPT =
  "You write short engineering update reports. Given the raw change list below, write 3-8 plain " +
  "bullet points covering what changed since the last launch: notable commits, PR/issue movement, " +
  "and what the Cursor threads were about. Call out anything that needs attention (failing work, " +
  "new comments awaiting a reply, reopened issues). No preamble, no headings.";

function llmReady(llm) {
  if (!llm?.model || !llm?.baseUrl) return false;
  return !providerNeedsApiKey(llm.provider) || Boolean(llm.apiKey);
}

function countsLine(counts = {}) {
  const parts = [];
  if (counts.commits) parts.push(`${counts.commits} commit${counts.commits === 1 ? "" : "s"}`);
  if (counts.github) parts.push(`${counts.github} PR/issue update${counts.github === 1 ? "" : "s"}`);
  if (counts.chats) parts.push(`${counts.chats} Cursor thread${counts.chats === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/**
 * Once per app load (after the graph is ready): sync GitHub + Cursor chats on the server,
 * then optionally ask the chat model to summarize the cumulative-update report.
 */
export function useStartupDigest({ ready, upsertNotification, onNotes, onChatsRefreshed }) {
  const startedRef = useRef(false);

  useEffect(() => {
    if (!ready || startedRef.current) return;
    startedRef.current = true;

    (async () => {
      upsertNotification({
        id: NOTIFY_ID,
        kind: "progress",
        title: "Startup sync",
        message: "Pulling GitHub PRs, issues, and Cursor threads…",
        progress: true,
      });
      let res;
      try {
        res = await runStartupDigest();
      } catch (err) {
        upsertNotification({
          id: NOTIFY_ID,
          kind: "error",
          title: "Startup sync",
          message: err.message || String(err),
          progress: false,
        });
        return;
      }

      if (res.skipped) {
        const why =
          res.skipped === "recent"
            ? "Synced recently — skipped."
            : res.skipped === "disabled"
              ? "Disabled in Settings → Knowledge."
              : "Already running.";
        upsertNotification({ id: NOTIFY_ID, kind: "info", title: "Startup sync", message: why, progress: false });
        return;
      }

      if (res.notes) onNotes(res.notes);
      await onChatsRefreshed?.().catch(() => {});

      const warn = res.errors?.length ? ` · ${res.errors.length} warning(s)` : "";
      if (res.baseline) {
        upsertNotification({
          id: NOTIFY_ID,
          kind: "success",
          title: "Startup sync",
          message: `Baseline recorded — the next launch will report changes${warn}.`,
          progress: false,
        });
        return;
      }
      if (!res.reportKey) {
        upsertNotification({
          id: NOTIFY_ID,
          kind: "success",
          title: "Startup sync",
          message: `No changes since last launch${warn}.`,
          progress: false,
        });
        return;
      }

      let summaryNote = "";
      const llm = loadLlmSettings();
      if (res.llmSummary && llmReady(llm)) {
        upsertNotification({
          id: NOTIFY_ID,
          kind: "progress",
          title: "Update report",
          message: "Summarizing changes…",
          progress: true,
        });
        try {
          const out = await chatCompletion({
            provider: llm.provider,
            baseUrl: llm.baseUrl,
            apiKey: llm.apiKey,
            model: llm.model,
            reasoningEffort: llm.reasoningEffort,
            messages: [
              { role: "system", content: SUMMARY_PROMPT },
              { role: "user", content: res.reportMarkdown || "" },
            ],
          });
          if (out?.content) {
            const saved = await saveDigestSummary(res.reportKey, out.content);
            if (saved.notes) onNotes(saved.notes);
          }
        } catch (err) {
          summaryNote = ` · summary failed: ${err.message || err}`;
        }
      }

      const hook = res.webhook;
      const hookNote = hook ? (hook.ok ? " · sent to webhook" : ` · webhook failed: ${hook.error || hook.status}`) : "";
      upsertNotification({
        id: NOTIFY_ID,
        kind: hook && !hook.ok ? "error" : "success",
        title: "Update report",
        message: `${countsLine(res.counts)} — see Inspector → GitHub → Reports${hookNote}${summaryNote}${warn}`,
        progress: false,
      });
    })();
  }, [ready, upsertNotification, onNotes, onChatsRefreshed]);
}
