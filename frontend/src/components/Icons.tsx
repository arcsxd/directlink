import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 22, ...p }: P, children: React.ReactNode) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const IconSend = (p: P) => base(p, <><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></>);
export const IconReceive = (p: P) => base(p, <><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></>);
export const IconQr = (p: P) =>
  base(p, <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 17h3v3" /></>);
export const IconFile = (p: P) => base(p, <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>);
export const IconPhoto = (p: P) => base(p, <><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="1.8" /><path d="m21 16-5-5-9 9" /></>);
export const IconPaste = (p: P) => base(p, <><rect x="6" y="4" width="12" height="17" rx="2" /><path d="M9 4V3h6v1" /><path d="M9.5 11h5M9.5 15h5" /></>);
export const IconX = (p: P) => base(p, <><path d="M18 6 6 18M6 6l12 12" /></>);
export const IconCheck = (p: P) => base(p, <path d="m5 12.5 4.5 4.5L19 7.5" />);
export const IconPause = (p: P) => base(p, <><path d="M9 5v14M15 5v14" /></>);
export const IconPlay = (p: P) => base(p, <path d="M7 5v14l12-7z" />);
export const IconHistory = (p: P) => base(p, <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></>);
export const IconSettings = (p: P) =>
  base(p, <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>);
export const IconShare = (p: P) => base(p, <><path d="M12 15V3" /><path d="m7 8 5-5 5 5" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></>);
export const IconDownload = (p: P) => base(p, <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></>);
export const IconEye = (p: P) => base(p, <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>);
export const IconShield = (p: P) => base(p, <><path d="M12 3 4.5 6v6c0 4.5 3.2 7.8 7.5 9 4.3-1.2 7.5-4.5 7.5-9V6z" /><path d="m9 12 2 2 4-4" /></>);
export const IconShieldAlert = (p: P) => base(p, <><path d="M12 3 4.5 6v6c0 4.5 3.2 7.8 7.5 9 4.3-1.2 7.5-4.5 7.5-9V6z" /><path d="M12 8v4M12 16h.01" /></>);
export const IconWifi = (p: P) => base(p, <><path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M2 9a15 15 0 0 1 20 0" /><path d="M12 19.5h.01" /></>);
export const IconGlobe = (p: P) => base(p, <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>);
export const IconRelay = (p: P) => base(p, <><circle cx="5" cy="12" r="2" /><circle cx="19" cy="12" r="2" /><circle cx="12" cy="5" r="2" /><path d="m6.5 10.5 4-4M13.5 6.5l4 4" /></>);
export const IconBack = (p: P) => base(p, <path d="m15 18-6-6 6-6" />);
export const IconCopy = (p: P) => base(p, <><rect x="8" y="8" width="13" height="13" rx="2.5" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></>);
export const IconTrash = (p: P) => base(p, <><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></>);
export const IconLink = (p: P) => base(p, <><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1" /><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" /></>);
export const IconText = (p: P) => base(p, <><path d="M4 6h16M4 12h16M4 18h10" /></>);
export const IconCamera = (p: P) => base(p, <><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" /><circle cx="12" cy="13.5" r="3.5" /></>);
export const IconAlert = (p: P) => base(p, <><path d="M12 3 2 20h20z" /><path d="M12 10v4M12 17h.01" /></>);
export const IconPlus = (p: P) => base(p, <path d="M12 5v14M5 12h14" />);
export const IconKeypad = (p: P) =>
  base(p, <><circle cx="6" cy="5" r="1" /><circle cx="12" cy="5" r="1" /><circle cx="18" cy="5" r="1" /><circle cx="6" cy="11" r="1" /><circle cx="12" cy="11" r="1" /><circle cx="18" cy="11" r="1" /><circle cx="6" cy="17" r="1" /><circle cx="12" cy="17" r="1" /><circle cx="18" cy="17" r="1" /></>);
export const IconPower = (p: P) => base(p, <><path d="M12 3v8" /><path d="M6.3 7.3a8 8 0 1 0 11.4 0" /></>);
export const IconImageSave = (p: P) => base(p, <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M12 8v7M9 12l3 3 3-3" /></>);

export const IconCategory = ({ category, ...p }: P & { category: string }) => {
  switch (category) {
    case 'image':
      return <IconPhoto {...p} />;
    case 'video':
      return base(p, <><rect x="3" y="5" width="14" height="14" rx="2.5" /><path d="m17 10 4-2.5v9L17 14" /></>);
    case 'audio':
      return base(p, <><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></>);
    case 'archive':
      return base(p, <><rect x="4" y="3" width="16" height="18" rx="2.5" /><path d="M12 3v2M12 7v2M12 11v2M10.5 15h3v3h-3z" /></>);
    case 'code':
      return base(p, <><path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" /></>);
    case 'text':
      return <IconText {...p} />;
    default:
      return <IconFile {...p} />;
  }
};
