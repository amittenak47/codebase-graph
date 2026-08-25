/**
 * Off / Low / Medium / High for llama.cpp Qwen3, o-series, etc.
 */
export default function ReasoningEffortSelect({
  value = "off",
  onChange,
  id,
  compact = false,
  disabled = false,
  label = "Reasoning effort",
  title,
  labelNode = null,
}) {
  const v = value || "off";
  return (
    <label className={compact ? "ai-composer-effort" : "field"}>
      {labelNode || <span>{label}</span>}
      <select
        id={id}
        className="cg-select"
        value={v}
        disabled={disabled}
        title={title}
        aria-label={typeof label === "string" ? label : "Reasoning effort"}
        onChange={(e) => onChange?.(e.target.value)}
      >
        <option value="off">Off</option>
        <option value="low">Low</option>
        <option value="medium">Medium</option>
        <option value="high">High</option>
      </select>
    </label>
  );
}
