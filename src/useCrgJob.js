import { useCallback, useEffect, useState } from "react";
import { buildCrg, embedCrg, fetchCrgStatus, updateCrg } from "./api";

/** CRG build / update / embed job state — shared by Settings and notification center. */
export function useCrgJob() {
  const [crg, setCrg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState("");
  const [actionMsg, setActionMsg] = useState("");

  const refreshCrg = useCallback(async () => {
    try {
      setCrg(await fetchCrgStatus());
    } catch (err) {
      setCrg({ ready: false, error: err.message });
    }
  }, []);

  useEffect(() => {
    fetchCrgStatus()
      .then((st) => {
        setCrg(st);
        if (st?.job?.running) {
          setBusy(true);
          setJob(st.job.op || "build");
          setActionMsg(st.job.message || `${st.job.op} in progress…`);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!busy) return undefined;
    const id = setInterval(() => {
      fetchCrgStatus()
        .then((st) => {
          setCrg(st);
          if (st?.job?.running) {
            setJob(st.job.op || job);
            setActionMsg(
              `${st.job.message || "Working…"} · ${st.nodes ?? 0} nodes · ${st.files ?? 0} files`
            );
          } else {
            setBusy(false);
            setJob("");
            setActionMsg(
              st?.job?.message ||
                (st?.ready
                  ? `Done · ${st.nodes} nodes · ${st.edges} edges · ${st.files} files`
                  : "Job finished")
            );
          }
        })
        .catch(() => {});
    }, 2500);
    return () => clearInterval(id);
  }, [busy, job]);

  async function runBuild() {
    setBusy(true);
    setJob("build");
    setActionMsg("Starting full build…");
    try {
      const result = await buildCrg({ skipFlows: true });
      const startedOk = result.ok === true || result.started === true || result.build?.ok === true;
      if (!startedOk && result.ok === false) {
        setBusy(false);
        setJob("");
        setActionMsg(result.error || "Failed to start build");
        return;
      }
      if (result.job?.running || result.started) {
        setActionMsg(result.job?.message || "Build started…");
        const st = await fetchCrgStatus();
        setCrg(st);
        if (!st?.job?.running) {
          setBusy(false);
          setJob("");
        }
        return;
      }
      setCrg(result.nodes != null ? result : await fetchCrgStatus());
      setActionMsg(
        result.build?.ok === false
          ? result.build?.stderr || result.error || "Build finished with errors"
          : `Ready · ${result.nodes ?? "?"} nodes · ${result.edges ?? "?"} edges · ${result.files ?? "?"} files`
      );
      setBusy(false);
      setJob("");
    } catch (err) {
      setActionMsg(err.message);
      setBusy(false);
      setJob("");
    }
  }

  async function runUpdate() {
    setBusy(true);
    setJob("update");
    setActionMsg("Starting incremental update…");
    const before = crg;
    try {
      const result = await updateCrg({ skipFlows: true });
      const startedOk =
        result.ok === true ||
        result.started === true ||
        result.update?.ok === true ||
        (result.ready === true && result.update && result.update.ok !== false);
      if (!startedOk) {
        setBusy(false);
        setJob("");
        setActionMsg(result.error || result.update?.stderr || "Failed to start update");
        return;
      }
      if (result.job?.running || result.started) {
        setActionMsg(result.job?.message || "Update started…");
        const st = await fetchCrgStatus();
        setCrg(st);
        if (!st?.job?.running) {
          setBusy(false);
          setJob("");
        }
        return;
      }
      const st = result.nodes != null ? result : await fetchCrgStatus();
      setCrg(st);
      const sameCounts =
        before &&
        before.nodes === st.nodes &&
        before.edges === st.edges &&
        before.files === st.files;
      if (result.update?.ok === false) {
        setActionMsg(result.update?.stderr || result.error || "Update finished with errors");
      } else if (sameCounts || result.up_to_date) {
        setActionMsg(`Already up to date · ${st.nodes} nodes · ${st.files} files`);
      } else {
        setActionMsg(`Updated · ${st.nodes} nodes · ${st.edges} edges · ${st.files} files`);
      }
      setBusy(false);
      setJob("");
    } catch (err) {
      setActionMsg(err.message);
      setBusy(false);
      setJob("");
    }
  }

  async function runEmbed() {
    setBusy(true);
    setJob("embed");
    setActionMsg("Starting embeddings (local)…");
    try {
      const result = await embedCrg({ provider: "local" });
      const startedOk = result.ok === true || result.started === true;
      if (!startedOk) {
        setBusy(false);
        setJob("");
        setActionMsg(result.error || "Failed to start embed");
        return;
      }
      setActionMsg(result.job?.message || "Embed started…");
      const st = await fetchCrgStatus();
      setCrg(st);
      if (!st?.job?.running) {
        setBusy(false);
        setJob("");
      }
    } catch (err) {
      setActionMsg(err.message || String(err));
      setBusy(false);
      setJob("");
    }
  }

  return {
    crg,
    busy,
    job,
    actionMsg,
    setActionMsg,
    refreshCrg,
    runBuild,
    runUpdate,
    runEmbed,
  };
}
