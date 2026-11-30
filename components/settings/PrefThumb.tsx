/** Tiny drawings of what a preference option does. Decorative: the option's own label names it. */
export function PrefThumb({ row, option }: { row: string; option: string }) {
  const k = `${row}:${option}`;
  return (
    <span className="st-thumb-wrap" aria-hidden="true">
      <svg className="st-thumb" viewBox="0 0 96 60" focusable="false">
        <rect className="st-thumb-bg" x="0" y="0" width="96" height="60" rx="12" />
        {k === "panel-look:expressive" ? (
          <>
            <rect className="st-thumb-ink" x="10" y="10" width="46" height="12" rx="6" />
            <circle className="st-thumb-accent" cx="76" cy="16" r="8" />
            <rect className="st-thumb-pill" x="10" y="29" width="36" height="7" rx="3.5" />
            <rect className="st-thumb-soft" x="10" y="42" width="76" height="4" rx="2" />
            <rect className="st-thumb-soft" x="10" y="50" width="54" height="4" rx="2" />
          </>
        ) : k === "panel-look:calm" ? (
          <>
            <rect className="st-thumb-soft" x="10" y="11" width="30" height="5" rx="2.5" />
            <rect className="st-thumb-chip" x="68" y="9" width="18" height="9" rx="2" />
            <rect className="st-thumb-ink" x="10" y="26" width="76" height="3" rx="1.5" />
            <rect className="st-thumb-soft" x="10" y="34" width="76" height="3" rx="1.5" />
            <rect className="st-thumb-soft" x="10" y="42" width="60" height="3" rx="1.5" />
            <rect className="st-thumb-soft" x="10" y="50" width="68" height="3" rx="1.5" />
          </>
        ) : k === "panel-groups:headlines" ? (
          <>
            <rect className="st-thumb-ink" x="10" y="9" width="28" height="5" rx="2.5" />
            <rect className="st-thumb-soft" x="10" y="19" width="76" height="3" rx="1.5" />
            <rect className="st-thumb-ink" x="10" y="31" width="34" height="5" rx="2.5" />
            <rect className="st-thumb-soft" x="10" y="41" width="76" height="3" rx="1.5" />
            <rect className="st-thumb-soft" x="10" y="49" width="50" height="3" rx="1.5" />
          </>
        ) : k === "panel-groups:cards" ? (
          <>
            <rect className="st-thumb-card" x="8" y="8" width="80" height="20" rx="7" />
            <rect className="st-thumb-ink" x="14" y="13" width="24" height="4" rx="2" />
            <rect className="st-thumb-soft" x="14" y="21" width="56" height="3" rx="1.5" />
            <rect className="st-thumb-card" x="8" y="32" width="80" height="20" rx="7" />
            <rect className="st-thumb-ink" x="14" y="37" width="28" height="4" rx="2" />
            <rect className="st-thumb-soft" x="14" y="45" width="48" height="3" rx="1.5" />
          </>
        ) : k === "acceptance-display:rows" ? (
          <>
            {[10, 21, 32, 43].map((y) => (
              <g key={y}>
                <rect className="st-thumb-soft" x="10" y={y} width="40" height="5" rx="2.5" />
                <circle className="st-thumb-accent" cx="66" cy={y + 2.5} r="2.5" />
                <circle className="st-thumb-ink" cx="74" cy={y + 2.5} r="2.5" />
                <circle className="st-thumb-soft" cx="82" cy={y + 2.5} r="2.5" />
              </g>
            ))}
          </>
        ) : k === "acceptance-display:cards" ? (
          <>
            <rect className="st-thumb-card" x="8" y="8" width="38" height="44" rx="7" />
            <rect className="st-thumb-card" x="50" y="8" width="38" height="44" rx="7" />
            {[14, 58].map((x) => (
              <g key={x}>
                <rect className="st-thumb-ink" x={x} y="14" width="22" height="4" rx="2" />
                <rect className="st-thumb-accent" x={x} y="24" width="26" height="4" rx="2" />
                <rect className="st-thumb-soft" x={x} y="32" width="26" height="4" rx="2" />
                <rect className="st-thumb-soft" x={x} y="40" width="18" height="4" rx="2" />
              </g>
            ))}
          </>
        ) : (
          <>
            <rect className="st-thumb-ink" x="10" y="14" width="46" height="8" rx="4" />
            <rect className="st-thumb-soft" x="10" y="30" width="76" height="4" rx="2" />
            <rect className="st-thumb-soft" x="10" y="40" width="54" height="4" rx="2" />
          </>
        )}
      </svg>
    </span>
  );
}
