/** Format git.branch@sha7 badge text from a note/thread git payload. */
export function formatGitBadge(git) {
  if (!git || typeof git !== "object") return "";
  const branch = String(git.branch || "").trim();
  const short = String(git.commit || "").trim().slice(0, 7);
  if (branch && short) return `${branch}@${short}`;
  if (branch) return branch;
  if (short) return short;
  return "";
}

/** Whether an item matches the current checkout (or is unscoped). */
export function matchesCurrentGit(git, current) {
  if (!git || typeof git !== "object") return true; // unscoped → always show
  if (!current?.commit && !current?.branch) return true;
  const gCommit = String(git.commit || "");
  const cCommit = String(current.commit || "");
  if (gCommit && cCommit) {
    return gCommit === cCommit || gCommit.startsWith(cCommit.slice(0, 7)) || cCommit.startsWith(gCommit.slice(0, 7));
  }
  const gBranch = String(git.branch || "");
  const cBranch = String(current.branch || "");
  if (gBranch && cBranch) return gBranch === cBranch;
  return true;
}

export function isOtherBranchGit(git, current) {
  if (!git || typeof git !== "object") return false;
  if (!git.branch && !git.commit) return false;
  return !matchesCurrentGit(git, current);
}
