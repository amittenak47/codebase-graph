import { modelGroupsForProvider, modelsForProvider } from "../llmSettings";

/**
 * Model select with provider presets (optgroups) + optional custom value.
 * Controlled via `value` / `onChange(model)`.
 */
export default function ModelPicker({
  provider = "openai",
  value = "",
  onChange,
  id,
  className = "",
  allowCustom = true,
  compact = false,
  label = "Model",
}) {
  const groups = modelGroupsForProvider(provider);
  const presets = modelsForProvider(provider);
  const known = presets.includes(value);
  const selectValue = known ? value : allowCustom ? "__custom__" : presets[0] || "";

  return (
    <div className={`model-picker${compact ? " is-compact" : ""}${className ? ` ${className}` : ""}`}>
      <label className={compact ? "model-picker-compact" : "field"}>
        {!compact ? <span>{label}</span> : null}
        <select
          id={id}
          className="cg-select"
          value={selectValue}
          onChange={(e) => {
            const next = e.target.value;
            if (next === "__custom__") {
              onChange?.(value && !presets.includes(value) ? value : "");
              return;
            }
            onChange?.(next);
          }}
          aria-label={label}
        >
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </optgroup>
          ))}
          {allowCustom ? (
            <option value="__custom__">Custom…</option>
          ) : null}
        </select>
      </label>
      {allowCustom && selectValue === "__custom__" ? (
        <label className={compact ? "model-picker-custom" : "field"}>
          {!compact ? <span>Custom model id</span> : null}
          <input
            type="text"
            value={value}
            onChange={(e) => onChange?.(e.target.value)}
            placeholder="model id"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      ) : null}
    </div>
  );
}
