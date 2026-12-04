import { useId } from "react";

/**
 * Hexdrift's tile art: a car drifting through a neon S-bend at dusk, under a
 * hexagonal sun. Drawn at 96 x 72 (scales to any size).
 */
export function HexdriftIcon({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  const u = (n: string) => `${n}-${id}`;
  return (
    <svg className={className} viewBox="0 0 96 72" role="img" aria-label="Hexdrift">
      <defs>
        <linearGradient id={u("sky")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#130a36" />
          <stop offset="0.38" stopColor="#3d1670" />
          <stop offset="0.56" stopColor="#a8287f" />
          <stop offset="0.6" stopColor="#ff5a7a" />
        </linearGradient>
        <linearGradient id={u("sun")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff27a" />
          <stop offset="0.55" stopColor="#ffa24d" />
          <stop offset="1" stopColor="#ff3d8b" />
        </linearGradient>
        <linearGradient id={u("ground")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1c0b3f" />
          <stop offset="1" stopColor="#06031a" />
        </linearGradient>
        <linearGradient id={u("road")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a1658" />
          <stop offset="1" stopColor="#120a2c" />
        </linearGradient>
        <linearGradient id={u("body")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a4f9c" />
          <stop offset="0.5" stopColor="#23265a" />
          <stop offset="1" stopColor="#101230" />
        </linearGradient>
        <linearGradient id={u("rim")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#23e5ff" />
          <stop offset="1" stopColor="#b33dff" />
        </linearGradient>
        <filter id={u("glow")} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.1" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <filter id={u("soft")} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
        {/* The sun's stripes, cut out as it sinks. */}
        <mask id={u("bands")}>
          <rect width="96" height="72" fill="#fff" />
          <rect x="0" y="28.4" width="96" height="1" fill="#000" />
          <rect x="0" y="31.6" width="96" height="1.4" fill="#000" />
          <rect x="0" y="35" width="96" height="1.9" fill="#000" />
          <rect x="0" y="38.6" width="96" height="2.4" fill="#000" />
        </mask>
        <clipPath id={u("tile")}><rect width="96" height="72" rx="12" /></clipPath>
      </defs>
      <g clipPath={`url(#${u("tile")})`}>
        <rect width="96" height="72" fill={`url(#${u("sky")})`} />
        {/* A few stars. */}
        <g fill="#fff" opacity="0.7">
          <circle cx="10" cy="8" r="0.5" /><circle cx="22" cy="15" r="0.4" /><circle cx="80" cy="7" r="0.6" />
          <circle cx="88" cy="18" r="0.4" /><circle cx="66" cy="12" r="0.35" /><circle cx="34" cy="5" r="0.35" />
        </g>
        {/* The hexagonal sun, glowing, sinking behind the hills. */}
        <polygon points="66,30 57,14.4 39,14.4 30,30 39,45.6 57,45.6" fill="#ff5a9a" opacity="0.35" filter={`url(#${u("soft")})`} />
        <polygon points="64,30 56,16.1 40,16.1 32,30 40,43.9 56,43.9" fill={`url(#${u("sun")})`} mask={`url(#${u("bands")})`} />
        {/* Hills along the horizon. */}
        <path d="M0 41 L7 35.5 L13 38 L21 32.5 L29 38.5 L35 36.5 L41 41 Z M58 41 L64 36 L70 38.2 L78 31.5 L86 37 L91 34.5 L96 37 L96 41 Z" fill="#2a0e50" />
        <rect y="41" width="96" height="31" fill={`url(#${u("ground")})`} />
        <rect y="40.6" width="96" height="0.9" fill="#ff6fb0" opacity="0.9" filter={`url(#${u("glow")})`} />
        {/* The grid running away to the horizon. */}
        <g stroke="#b33dff" strokeWidth="0.5" opacity="0.45" fill="none">
          <path d="M0 44.5 H96 M0 49 H96 M0 55.5 H96 M0 64.5 H96" />
          <path d="M48 41 L-30 72 M48 41 L-2 72 M48 41 L98 72 M48 41 L126 72" />
        </g>
        {/* The road: an S-bend out of the sunset toward you, neon edges. */}
        <path d="M45.5 41 C 54 47, 30 52, 14 72 L 82 72 C 70 56, 58 48, 50.5 41 Z" fill={`url(#${u("road")})`} />
        <g fill="none" strokeLinecap="round" filter={`url(#${u("glow")})`}>
          <path d="M45.5 41 C 54 47, 30 52, 14 72" stroke="#23e5ff" strokeWidth="1.3" />
          <path d="M50.5 41 C 58 48, 70 56, 82 72" stroke="#23e5ff" strokeWidth="1.3" />
          <path d="M48 41.5 C 56 47.5, 50 55, 48 72" stroke="#ffd34d" strokeWidth="0.8" strokeDasharray="2.2 2.6" opacity="0.85" />
        </g>
        {/* Tyre smoke and light trails where the car swung through the bend. */}
        <g filter={`url(#${u("soft")})`}>
          <circle cx="36" cy="64" r="5.5" fill="#c9b6ff" opacity="0.28" />
          <circle cx="29" cy="60" r="4.5" fill="#c9b6ff" opacity="0.2" />
          <circle cx="42" cy="68" r="5" fill="#e6dcff" opacity="0.25" />
        </g>
        <g fill="none" strokeLinecap="round" filter={`url(#${u("glow")})`}>
          <path d="M45 61.5 C 38 60, 33 63, 24 72" stroke="#ff2d6f" strokeWidth="1.1" opacity="0.75" />
          <path d="M66 58.5 C 58 59, 52 64, 46 72" stroke="#ff2d6f" strokeWidth="1.1" opacity="0.6" />
        </g>
        {/* The car, from behind, kicked out sideways. */}
        <g transform="translate(56 59) rotate(-12)">
          <ellipse cx="0" cy="6.2" rx="13" ry="1.8" fill="#23e5ff" opacity="0.55" filter={`url(#${u("soft")})`} />
          <rect x="-12.4" y="1" width="4.6" height="5.6" rx="1.2" fill="#05030d" />
          <rect x="7.8" y="1" width="4.6" height="5.6" rx="1.2" fill="#05030d" />
          <path d="M-11.8 4.6 L-11 -0.6 L-6.6 -5.6 L6.6 -5.6 L11 -0.6 L11.8 4.6 Q 0 6.2 -11.8 4.6 Z" fill={`url(#${u("body")})`} />
          <path d="M-6.2 -5.6 L-4.2 -9.6 L4.2 -9.6 L6.2 -5.6 Z" fill="#0b0c24" />
          <path d="M-4 -9.1 L3.9 -9.1 L5.4 -6.1" fill="none" stroke="#7ff3ff" strokeWidth="0.45" opacity="0.8" />
          <path d="M-7.5 -6.2 L7.5 -6.2" stroke="#b33dff" strokeWidth="0.9" strokeLinecap="round" />
          <rect x="-10.2" y="-0.9" width="20.4" height="1.7" rx="0.85" fill="#ff2d6f" filter={`url(#${u("glow")})`} />
          <rect x="-3" y="1.6" width="6" height="1.6" rx="0.4" fill="#e8ecff" opacity="0.85" />
        </g>
        <rect x="0.5" y="0.5" width="95" height="71" rx="11.5" fill="none" stroke={`url(#${u("rim")})`} strokeOpacity="0.55" />
      </g>
    </svg>
  );
}
