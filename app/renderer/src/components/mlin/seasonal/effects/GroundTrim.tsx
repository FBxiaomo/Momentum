import type { GroundTrimKind } from "../types";

/** 贴合输入框上沿的局部地面装饰条（高度 2–5px，绝不盖住边框焦点环或圆角）。 */
export function GroundTrim({ kind, width }: { kind: GroundTrimKind; width: number }): JSX.Element | null {
  if (kind === "none" || width < 48) return null;
  const w = Math.max(48, Math.min(260, Math.round(width)));
  switch (kind) {
    case "snow-light":
      return (
        <svg className="sm-ground" width={w} height="6" viewBox={`0 0 ${w} 6`} aria-hidden="true" focusable="false">
          <path
            d={`M2 5 Q${w * 0.16} 1.5 ${w * 0.32} 4 T${w * 0.65} 3.5 T${w - 2} 5 Z`}
            fill="#faf8f2"
            stroke="#c8dce6"
            strokeWidth="0.9"
          />
        </svg>
      );
    case "snow-thick":
      return (
        <svg className="sm-ground" width={w} height="7" viewBox={`0 0 ${w} 7`} aria-hidden="true" focusable="false">
          <path
            d={`M2 6 Q${w * 0.14} 0.8 ${w * 0.3} 3.8 T${w * 0.62} 2.6 T${w - 2} 6 Z`}
            fill="#faf8f2"
            stroke="#b8d0de"
            strokeWidth="1"
          />
        </svg>
      );
    case "grass":
    case "moss":
    case "reed":
      return (
        <svg className="sm-ground" width={w} height="6" viewBox={`0 0 ${w} 6`} aria-hidden="true" focusable="false">
          <path
            d={`M4 5 Q${w * 0.12} 1 ${w * 0.22} 5 M${w * 0.3} 5 Q${w * 0.42} 1.2 ${w * 0.54} 5 M${w * 0.72} 5 Q${w * 0.84} 1 ${w - 4} 5`}
            fill="none"
            stroke={kind === "reed" ? "#a6906a" : "#6fa36a"}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    case "leaves":
    case "petals":
      return (
        <svg className="sm-ground" width={w} height="6" viewBox={`0 0 ${w} 6`} aria-hidden="true" focusable="false">
          {[0.12, 0.28, 0.64, 0.79, 0.9].map((ratio, i) => (
            <ellipse
              key={i}
              cx={w * ratio}
              cy={3.6 + (i % 2) * 0.8}
              rx="4.2"
              ry="1.8"
              fill={kind === "petals" ? (i % 2 === 0 ? "#e8a5ad" : "#f7e0e2") : i % 2 === 0 ? "#d98b4e" : "#c85a53"}
              opacity="0.88"
            />
          ))}
        </svg>
      );
    case "wheat":
      return (
        <svg className="sm-ground" width={w} height="6" viewBox={`0 0 ${w} 6`} aria-hidden="true" focusable="false">
          <path
            d={`M6 5 Q${w * 0.2} 1.5 ${w * 0.35} 5 M${w * 0.65} 5 Q${w * 0.82} 1.5 ${w - 6} 5`}
            fill="none"
            stroke="#e0b857"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );
    case "frost":
    case "water":
      return (
        <svg className="sm-ground" width={w} height="5" viewBox={`0 0 ${w} 5`} aria-hidden="true" focusable="false">
          <line x1="8" y1="3.5" x2={w - 8} y2="3.5" stroke={kind === "frost" ? "#cbe0eb" : "#8ec0dc"} strokeWidth="1.8" strokeLinecap="round" opacity="0.85" />
        </svg>
      );
    case "garland":
      return (
        <svg className="sm-ground" width={w} height="6" viewBox={`0 0 ${w} 6`} aria-hidden="true" focusable="false">
          <line x1="10" y1="3" x2={w - 10} y2="3" stroke="#d9b25a" strokeWidth="1" opacity="0.7" />
          {[0.14, 0.28, 0.72, 0.86].map((ratio, i) => (
            <circle key={i} cx={w * ratio} cy="3" r="1.9" fill={i % 2 === 0 ? "#c85a53" : "#efc05f"} />
          ))}
        </svg>
      );
    default:
      return null;
  }
}
