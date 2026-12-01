import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = (size = 18): SVGProps<SVGSVGElement> => ({
  width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
  strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round",
});
const mk = (d: React.ReactNode) => ({ size, ...p }: P) => <svg {...base(size)} {...p} aria-hidden="true">{d}</svg>;

export const IPortfolio = mk(<><rect x="3" y="7" width="18" height="13" rx="2.5" /><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7M3 12.5h18" /></>);
export const IMarkets = mk(<><path d="M5 20V11M10 20V6M15 20v-8M20 20V4" /></>);
export const IFlow = mk(<><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5" /></>);
export const IAgents = mk(<><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" /></>);
export const IAccount = mk(<><circle cx="12" cy="8.5" r="3.8" /><path d="M4.5 20.5c1.2-3.6 4-5.4 7.5-5.4s6.3 1.8 7.5 5.4" /></>);
export const IEye = mk(<><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></>);
export const IEyeOff = mk(<><path d="M3 3l18 18M10.6 6c.5-.1.9-.1 1.4-.1 6 0 9.5 6.1 9.5 6.1a17 17 0 0 1-2.6 3.4M6.2 7.3C3.9 9 2.5 12 2.5 12S6 18.5 12 18.5c1.6 0 3-.5 4.2-1.1" /><path d="M9.9 9.9a2.8 2.8 0 0 0 4 4" /></>);
export const IPlus = mk(<path d="M12 5v14M5 12h14" />);
export const ISearch = mk(<><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></>);
export const IFilter = mk(<path d="M4 7h16M7 12h10M10 17h4" />);
export const IDown = mk(<path d="M12 4v16m0 0-6-6m6 6 6-6" />);
export const IUp = mk(<path d="M12 20V4m0 0-6 6m6-6 6 6" />);
export const ITransfer = mk(<path d="M4 8h14m0 0-4-4m4 4-4 4M20 16H6m0 0 4-4m-4 4 4 4" />);
export const IChevron = mk(<path d="m9 6 6 6-6 6" />);
export const IChevronDown = mk(<path d="m6 9 6 6 6-6" />);
export const IBack = mk(<path d="m15 6-6 6 6 6" />);
export const IClose = mk(<path d="M6 6l12 12M18 6 6 18" />);
export const IFaceId = mk(<><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" /><path d="M9 9.5v1M15 9.5v1M12 9.5v3.5h-1M9.5 16c1.5 1.2 3.5 1.2 5 0" /></>);
export const IFingerprint = mk(<><path d="M12 11v3a8 8 0 0 1-1.5 4.7M8.5 21a11 11 0 0 0 1.4-2" /><path d="M8 11a4 4 0 0 1 8 0v1.5a13 13 0 0 1-1 5" /><path d="M5 15.5a11 11 0 0 0 .3-3.5 6.7 6.7 0 0 1 12.2-3.8M19 13.5c0 1.2-.1 2.5-.4 3.7M3.5 8.5A9.5 9.5 0 0 1 12 3a9.5 9.5 0 0 1 4.5 1.1" /></>);
export const ILock = mk(<><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></>);
export const IKey = mk(<><circle cx="8" cy="15" r="4" /><path d="m11 12 8.5-8.5M16.5 6.5 19 9M14.5 8.5 16 10" /></>);
export const IShield = mk(<><path d="M12 3 5 6v5.5c0 4.4 3 8 7 9.5 4-1.5 7-5.1 7-9.5V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></>);
export const IClock = mk(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>);
export const IHistory = mk(<><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5" /><path d="M3.5 4v4.5H8M12 8v4l3 2" /></>);
export const IDoc = mk(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></>);
export const IBell = mk(<><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></>);
export const ITrash = mk(<><path d="M4.5 7h15M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4.5h6V7" /></>);
export const IDevice = mk(<><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M11 18.5h2" /></>);
export const ILaptop = mk(<><rect x="4.5" y="5" width="15" height="10.5" rx="1.5" /><path d="M2.5 19h19" /></>);
export const ILogout = mk(<><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" /></>);
export const ICurrency = mk(<><circle cx="12" cy="12" r="8.5" /><path d="M15 8.8A3.5 3.5 0 0 0 9.5 10a3.5 3.5 0 0 0 0 4 3.5 3.5 0 0 0 5.5 1.2M8 11h5M8 13h5" /></>);
export const IStar = mk(<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9 6.8 19.6l1-5.8-4.3-4.1 5.9-.8L12 3.5Z" />);
export const IRefresh = mk(<><path d="M20 11a8 8 0 0 0-14.3-4.3L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4.3L20 15M20 20v-5h-5" /></>);
export const IPause = mk(<path d="M9 5v14M15 5v14" />);
export const IPlay = mk(<path d="M7 4.5v15l12-7.5-12-7.5Z" />);
export const ISend = mk(<path d="M12 19V5m0 0-6 6m6-6 6 6" />);
export const IChart = mk(<><path d="M3 20h18" /><path d="M5 16l4-5 3 3 5-7 2 2" /><circle cx="9" cy="11" r="1" /><circle cx="17" cy="7" r="1" /></>);
export const ITarget = mk(<><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" /></>);
export const IGrid = mk(<><circle cx="6" cy="6" r="1.3" /><circle cx="12" cy="6" r="1.3" /><circle cx="18" cy="6" r="1.3" /><circle cx="6" cy="12" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="18" cy="12" r="1.3" /><circle cx="6" cy="18" r="1.3" /><circle cx="12" cy="18" r="1.3" /><circle cx="18" cy="18" r="1.3" /></>);
export const INews = mk(<><rect x="3.5" y="4.5" width="14" height="15" rx="2" /><path d="M17.5 8.5h2a1 1 0 0 1 1 1V17a2.5 2.5 0 0 1-5 0" /><path d="M7 8.5h7M7 12h7M7 15.5h4" /></>);
export const IExternal = mk(<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />);
export const IEdit = mk(<><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" /><path d="m13.5 6.5 4 4" /></>);
export const IWallet = mk(<><rect x="3" y="6" width="18" height="14" rx="2.5" /><path d="M3 10h18M16 15h2M6 6l9-3 2 3" /></>);
export const IPulse = mk(<path d="M3 12h4l2.5-6 4 12 2.5-6H21" />);
export const IFlag = mk(<><path d="M5 21V4" /><path d="M5 4.5h11l-2 3.75 2 3.75H5" /></>);
