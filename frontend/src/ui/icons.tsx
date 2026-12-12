import { type ReactNode, useId } from "react";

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
 * The CAOPTION mark: a hexagon cut in two at the strike. Above it Higher, in
 * green; below it Lower, in red; a chevron for each way a price can go. With
 * `tile` the hexagon is filled, for a place whose background is not ours.
 */
export const Logo = ({ size = 28, tile = false }: { size?: number; tile?: boolean }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 32 32"
    fill="none"
    strokeWidth="2.600"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{ flex: "none", display: "block" }}
  >
    {tile ? <path d="M16 2.400 27.800 9.200v13.600L16 29.600 4.200 22.800V9.200z" fill="#1A1F2E" /> : null}
    <path d="M4.200 14.600V9.200L16 2.400l11.800 6.800v5.400" stroke="#3BD16F" />
    <path d="M4.200 17.400v5.400L16 29.600l11.800-6.800v-5.400" stroke="#FF6B5B" />
    <path d="M10.800 13.800 16 9l5.200 4.800M10.800 18.200 16 23l5.200-4.800" stroke="#FFFFFF" />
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

export const IconTrophy = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 4h8v5a4 4 0 0 1-8 0V4zM8 6H5v1.500A3 3 0 0 0 8 10.500M16 6h3v1.500a3 3 0 0 1-3 3M12 13v3.500M8.500 20h7M9.500 20c0-2 1-3.500 2.500-3.500s2.500 1.500 2.500 3.500" />
  </Icon>
);

export const Spinner = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" className="spin" aria-hidden="true" style={{ flex: "none", display: "block" }}>
    <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
    <path d="M12 3a9 9 0 0 1 9 9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
  </svg>
);

// The marks of the four markets, from the cryptocurrency-icons set (CC0 1.0),
// kept here as path data: nothing is fetched from anywhere. tUSD is this
// project's own test token and gets a badge drawn here.
const ADA_PATH =
  "M15.725 6.06c.479-.247 1.064.324.81.795-.149.384-.71.486-.996.193-.303-.28-.204-.836.186-.989zm-5.155.546c.291-.118.66.144.63.457.03.338-.39.588-.687.427-.393-.15-.348-.778.057-.884zm10.558.893c-.455-.054-.527-.758-.09-.9.34-.162.652.143.702.46-.072.27-.302.518-.612.44zm-9.385 1.265c.487-.303 1.181.148 1.106.705-.025.561-.783.887-1.211.507-.414-.298-.351-.982.105-1.212zm7.43.322c.217-.55 1.097-.568 1.344-.032.245.417-.056.934-.491 1.076-.577.106-1.124-.508-.853-1.044zm-4.069 1.013c-.005-.474.433-.826.89-.859.304.06.634.187.764.488.243.416.027.987-.41 1.178-.2.11-.438.069-.656.056-.333-.16-.614-.477-.588-.863zm-7.666.69c.445-.27 1.045.22.876.696-.092.411-.654.578-.975.316-.343-.246-.289-.837.1-1.013zm16.462-.002c.377-.288 1 .043.954.511.026.427-.513.75-.887.53-.412-.183-.455-.807-.067-1.04zm-6.64.851c.622-.22 1.362.043 1.716.59.468.667.22 1.683-.507 2.066-.752.453-1.851.07-2.13-.758-.315-.74.145-1.666.92-1.898zm-3.653.073c.69-.32 1.619-.052 1.952.642.392.676.089 1.617-.612 1.966-.702.393-1.693.095-2.032-.63-.381-.702-.043-1.655.692-1.978zM9.95 12.94c.053-.437.472-.722.895-.752a.98.98 0 01.87.857c-.03.45-.383.888-.867.886-.533.045-1-.477-.898-.991zm10.802-.656c.547-.313 1.306.142 1.282.76.037.655-.803 1.116-1.347.732-.566-.32-.522-1.22.065-1.492zm-8.63 2.307c.638-.173 1.37.123 1.683.701.343.582.203 1.39-.33 1.818-.685.626-1.946.374-2.31-.48-.419-.783.09-1.833.956-2.04zm6.927-.003c.621-.175 1.351.06 1.685.617.442.637.231 1.588-.426 1.998-.69.477-1.756.227-2.136-.519-.46-.771.003-1.861.877-2.096zm-11.04.726c.552-.205 1.164.394.94.933-.136.49-.839.672-1.202.31-.425-.34-.268-1.095.262-1.243zm14.969.782a.836.836 0 01.788-.874c.378.06.746.36.716.765.035.535-.62.898-1.084.647-.217-.109-.328-.328-.42-.538zM5.294 15.58c.332-.143.743.14.667.503-.018.411-.635.57-.861.226-.2-.239-.08-.606.194-.73zm20.949-.009c.234-.163.61-.046.702.223.157.294-.131.696-.467.647-.472.042-.624-.665-.235-.87zm-12.317 1.973c.874-.223 1.814.494 1.82 1.38.056.895-.87 1.688-1.764 1.482-.692-.11-1.235-.766-1.212-1.453-.002-.658.502-1.27 1.156-1.409zm3.462-.001c.887-.244 1.855.486 1.841 1.392.047.878-.85 1.645-1.726 1.47-.825-.104-1.433-.995-1.203-1.783.116-.524.562-.95 1.088-1.08zm-6.676.545c.614-.103 1.19.57.941 1.144-.182.612-1.086.777-1.486.278-.468-.48-.118-1.356.545-1.422zm10.154.027c.548-.226 1.22.24 1.178.825.022.643-.808 1.087-1.343.711-.607-.337-.496-1.33.165-1.536zm2.838 2.8c-.214-.393.175-.914.62-.841.22-.004.375.167.516.311.029.233.078.511-.119.69-.267.333-.872.238-1.017-.16zm-16.268-.732c.415-.271 1.012.134.918.61-.05.423-.59.664-.945.424-.382-.217-.368-.836.027-1.034zm8.193.883c.543-.235 1.235.23 1.183.818.04.65-.815 1.1-1.346.71-.59-.335-.491-1.321.163-1.528zm-3.794.871c.462-.239 1.082.174 1.04.684.014.418-.4.774-.82.712-.347-.007-.573-.314-.685-.605.006-.317.139-.67.465-.79zm7.686.008c.476-.29 1.152.126 1.107.67.012.57-.752.934-1.195.56-.428-.293-.376-.997.088-1.23zm1.337 3.25c-.212-.314.037-.693.38-.765.277.055.57.26.511.574-.04.427-.674.557-.891.192zm-10.611-.273c.084-.25.288-.497.587-.432.435.03.564.676.183.875-.342.227-.74-.084-.77-.443zm5.12.287c.083-.37.568-.549.888-.353.212.09.274.322.328.52a8.822 8.822 0 00-.08.31c-.131.152-.3.305-.518.3-.405.047-.771-.404-.619-.777z";
const BTC_PATH =
  "M23.189 14.02c.314-2.096-1.283-3.223-3.465-3.975l.708-2.84-1.728-.43-.69 2.765c-.454-.114-.92-.22-1.385-.326l.695-2.783L15.596 6l-.708 2.839c-.376-.086-.746-.17-1.104-.26l.002-.009-2.384-.595-.46 1.846s1.283.294 1.256.312c.7.175.826.638.805 1.006l-.806 3.235c.048.012.11.03.18.057l-.183-.045-1.13 4.532c-.086.212-.303.531-.793.41.018.025-1.256-.313-1.256-.313l-.858 1.978 2.25.561c.418.105.828.215 1.231.318l-.715 2.872 1.727.43.708-2.84c.472.127.93.245 1.378.357l-.706 2.828 1.728.43.715-2.866c2.948.558 5.164.333 6.097-2.333.752-2.146-.037-3.385-1.588-4.192 1.13-.26 1.98-1.003 2.207-2.538zm-3.95 5.538c-.533 2.147-4.148.986-5.32.695l.95-3.805c1.172.293 4.929.872 4.37 3.11zm.535-5.569c-.487 1.953-3.495.96-4.47.717l.86-3.45c.975.243 4.118.696 3.61 2.733z";
const SOL_PATH =
  "M9.925 19.687a.59.59 0 01.415-.17h14.366a.29.29 0 01.207.497l-2.838 2.815a.59.59 0 01-.415.171H7.294a.291.291 0 01-.207-.498l2.838-2.815zm0-10.517A.59.59 0 0110.34 9h14.366c.261 0 .392.314.207.498l-2.838 2.815a.59.59 0 01-.415.17H7.294a.291.291 0 01-.207-.497L9.925 9.17zm12.15 5.225a.59.59 0 00-.415-.17H7.294a.291.291 0 00-.207.498l2.838 2.815c.11.109.26.17.415.17h14.366a.291.291 0 00.207-.498l-2.838-2.815z";

function CoinArt({ symbol, gradient }: { symbol: string; gradient: string }): ReactNode {
  switch (symbol) {
    case "BTC":
      return (
        <>
          <circle cx="16" cy="16" r="16" fill="#F7931A" />
          <path fill="#FFF" d={BTC_PATH} />
        </>
      );
    case "ETH":
      return (
        <>
          <circle cx="16" cy="16" r="16" fill="#627EEA" />
          <g fill="#FFF">
            <path fillOpacity=".602" d="M16.498 4v8.87l7.497 3.35z" />
            <path d="M16.498 4L9 16.22l7.498-3.35z" />
            <path fillOpacity=".602" d="M16.498 21.968v6.027L24 17.616z" />
            <path d="M16.498 27.995v-6.028L9 17.616z" />
            <path fillOpacity=".2" d="M16.498 20.573l7.497-4.353-7.497-3.348z" />
            <path fillOpacity=".602" d="M9 16.22l7.498 4.353v-7.701z" />
          </g>
        </>
      );
    case "ADA":
      return (
        <>
          <circle cx="16" cy="16" r="16" fill="#0033AD" />
          <path fill="#FFF" d={ADA_PATH} />
        </>
      );
    case "SOL":
      return (
        <>
          <defs>
            <linearGradient id={gradient} x1="26" y1="7" x2="6" y2="25" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#14F195" />
              <stop offset="1" stopColor="#9945FF" />
            </linearGradient>
          </defs>
          <circle cx="16" cy="16" r="16" fill="#0B0F1A" />
          <path fill={`url(#${gradient})`} d={SOL_PATH} />
        </>
      );
    case "TUSD":
      return (
        <>
          <circle cx="16" cy="16" r="16" fill="#1F8A5B" />
          <circle cx="16" cy="16" r="12.200" fill="none" stroke="#57C792" strokeWidth="1.600" />
          <path
            d="M19.600 12.400c-.600-1.100-1.900-1.800-3.600-1.800-2.200 0-3.700 1.100-3.700 2.700 0 3.600 7.500 1.700 7.500 5.400 0 1.600-1.500 2.700-3.800 2.700-1.900 0-3.300-.800-3.900-2M16 8.600v14.800"
            fill="none"
            stroke="#FFF"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </>
      );
    default:
      return (
        <>
          <circle cx="16" cy="16" r="16" fill="#3A4152" />
          <text x="16" y="21.500" textAnchor="middle" fontSize="15" fontWeight="700" fill="#FFF">
            {symbol.slice(0, 1)}
          </text>
        </>
      );
  }
}

/** The logo of a market's coin ("BTC/USD" → Bitcoin), as a round badge. */
export function Coin({ symbol, size = 24 }: { symbol: string; size?: number }) {
  const key = symbol.split("/")[0]?.toUpperCase() ?? "";
  const gradient = useId();
  return (
    <svg
      aria-hidden="true"
      className="coin"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      style={{ flex: "none", display: "block" }}
    >
      <CoinArt symbol={key} gradient={gradient} />
    </svg>
  );
}
