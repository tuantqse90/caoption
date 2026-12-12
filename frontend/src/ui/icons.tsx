import type { ReactNode } from "react";

type IconProps = { size?: number; stroke?: number };

function Icon({ size = 22, stroke = 1.6, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flex: "none", display: "block" }}
    >
      {children}
    </svg>
  );
}

/**
 * The CAOPTION mark: a badge split into the two sides of every trade, Higher
 * on green above, Lower on red below.
 */
export const Logo = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden="true" style={{ flex: "none", display: "block" }}>
    <path d="M8 0h14a8 8 0 0 1 8 8v7H0V8a8 8 0 0 1 8-8z" fill="#00852A" />
    <path d="M0 15h30v7a8 8 0 0 1-8 8H8a8 8 0 0 1-8-8z" fill="#C13B2B" />
    <path d="M15 4.6l6.4 6.9H8.6z" fill="#FFFFFF" stroke="#FFFFFF" strokeWidth="1.4" strokeLinejoin="round" />
    <path d="M15 25.4l6.4-6.9H8.6z" fill="#FFFFFF" stroke="#FFFFFF" strokeWidth="1.4" strokeLinejoin="round" />
  </svg>
);

/** The name next to the mark. */
export const Wordmark = () => (
  <span className="wordmark">
    <b>CA</b>OPTION
  </span>
);

export const IconChart = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 19h16M7 15V9M12 15V5M17 15v-4" />
  </Icon>
);
export const IconHistory = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 12a8 8 0 1 0 2.6-5.9M4 5v4h4M12 8v4l3 2" />
  </Icon>
);
export const IconVault = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4" y="5" width="16" height="14" rx="2" />
    <circle cx="12" cy="12" r="3" />
    <path d="M12 9V7.5M12 16.5V15M7 19v1.5M17 19v1.5" />
  </Icon>
);
export const IconWallet = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 8a2 2 0 0 1 2-2h11v3M4 8v9a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1V10a1 1 0 0 0-1-1H6a2 2 0 0 1-2-1z" />
    <path d="M16 14h.5" />
  </Icon>
);
export const IconUser = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="9" r="3.5" />
    <path d="M5.5 19.5c1-3.2 3.4-4.8 6.5-4.8s5.500 1.600 6.500 4.800" />
  </Icon>
);
export const IconPortfolio = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4" y="8" width="16" height="11" rx="2" />
    <path d="M9 8V6.500a1.500 1.500 0 0 1 1.500-1.500h3A1.500 1.500 0 0 1 15 6.500V8M4 13h16" />
  </Icon>
);
export const IconUp = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 16l5-5 4 3 7-7M15 7h5v5" />
  </Icon>
);
export const IconDown = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 8l5 5 4-3 7 7M15 17h5v-5" />
  </Icon>
);
export const IconArrowUp = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </Icon>
);
export const IconArrowDown = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 5v14M6 13l6 6 6-6" />
  </Icon>
);
export const IconPlus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 6v12M6 12h12" />
  </Icon>
);
export const IconMinus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 12h12" />
  </Icon>
);
export const IconClose = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);
export const IconBolt = (p: IconProps) => (
  <Icon {...p}>
    <path d="M13 3L5 13.500h6L10 21l8-10.500h-6L13 3z" />
  </Icon>
);
export const IconClock = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="13" r="7" />
    <path d="M12 9.500V13l2.500 1.500M10 3h4" />
  </Icon>
);
export const IconCheck = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 12.500l4.500 4.500L19 7.500" />
  </Icon>
);
export const IconCopy = (p: IconProps) => (
  <Icon {...p}>
    <rect x="8" y="8" width="11" height="11" rx="2" />
    <path d="M5 15V6a1 1 0 0 1 1-1h9" />
  </Icon>
);
export const IconMenu = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </Icon>
);
export const IconChevron = (p: IconProps) => (
  <Icon {...p}>
    <path d="M7 10l5 5 5-5" />
  </Icon>
);
export const IconCoins = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8" />
    <path d="M14.500 9.500c-.500-.800-1.400-1.200-2.500-1.200-1.500 0-2.500.700-2.500 1.800 0 2.600 5.200 1.200 5.200 3.900 0 1.100-1.100 1.800-2.700 1.800-1.200 0-2.200-.500-2.700-1.300M12 6.800v1.500M12 15.800v1.400" />
  </Icon>
);
export const IconLine = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 15l4-4 3 3 4-6 5 5" />
  </Icon>
);
/** Back to now: an arrow up against a bar. */
export const IconToEnd = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 12h10M11 7l5 5-5 5M19 6v12" />
  </Icon>
);
/** Indicators: a line weaving through a baseline. */
export const IconIndicators = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 12h18" strokeDasharray="2 3" />
    <path d="M3 15c3 0 3-8 6-8s3 10 6 10 3-7 6-7" />
  </Icon>
);
/** Drawing tools: a pencil. */
export const IconPencil = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 19l1-4L16 5l3 3L9 18l-4 1zM14 7l3 3" />
  </Icon>
);
/** A trend line between two points. */
export const IconTrend = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.5 16.5l11-9" />
    <circle cx="5" cy="18" r="2" />
    <circle cx="19" cy="6" r="2" />
  </Icon>
);
/** A price level: a line straight across. */
export const IconLevel = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 12h4M10 12h4M17 12h4" />
    <circle cx="12" cy="12" r="2" />
  </Icon>
);
export const IconTrash = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5" />
  </Icon>
);
export const IconCandles = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 4v3M8 15v5M16 4v6M16 17v3" />
    <rect x="6" y="7" width="4" height="8" rx="1" />
    <rect x="14" y="10" width="4" height="7" rx="1" />
  </Icon>
);
export const IconShield = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3.500l7 2.500v5.500c0 4.300-2.900 7.700-7 9-4.100-1.300-7-4.700-7-9V6l7-2.500z" />
  </Icon>
);
export const IconExternal = (p: IconProps) => (
  <Icon {...p}>
    <path d="M14 5h5v5M19 5l-8 8M17 13.500V18a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4.500" />
  </Icon>
);
export const IconDrop = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3.500s6 6.300 6 10.500a6 6 0 0 1-12 0c0-4.200 6-10.500 6-10.500z" />
  </Icon>
);

export const Spinner = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" className="spin" aria-hidden="true" style={{ flex: "none", display: "block" }}>
    <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
    <path d="M12 3a9 9 0 0 1 9 9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
  </svg>
);

const COIN_STYLE: Record<string, { bg: string; ring: string; label: string }> = {
  BTC: { bg: "#F7931A", ring: "#FBB960", label: "₿" },
  ETH: { bg: "#627EEA", ring: "#8FA4F3", label: "Ξ" },
  SOL: { bg: "#7A3FE0", ring: "#19D9A4", label: "S" },
  ADA: { bg: "#0033AD", ring: "#3F6FD8", label: "₳" },
  TUSD: { bg: "#1F8A5B", ring: "#57C792", label: "$" },
};

/** A coin badge drawn here: no image is fetched from anywhere. */
export function Coin({ symbol, size = 24 }: { symbol: string; size?: number }) {
  const key = symbol.split("/")[0]?.toUpperCase() ?? "";
  const style = COIN_STYLE[key] ?? { bg: "#3A4152", ring: "#6B7285", label: key.slice(0, 1) };
  return (
    <span
      aria-hidden="true"
      className="coin"
      style={{
        width: size,
        height: size,
        background: style.bg,
        boxShadow: `inset 0 0 0 ${Math.max(2, Math.round(size / 9))}px ${style.ring}`,
        fontSize: Math.round(size * 0.5),
      }}
    >
      {style.label}
    </span>
  );
}
