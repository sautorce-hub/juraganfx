import React from 'react';

export function JfxLogo({ size = 36 }: { size?: number }) {
  const [imgError, setImgError] = React.useState(false);

  if (imgError) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-label="Juragan FX JFX Monogram"
        className="shrink-0"
      >
        <rect width="48" height="48" rx="12" fill="#07090C" stroke="#E5B95C" strokeWidth="1.5" />
        <path
          d="M14 14V27C14 31.4183 10.866 34 7.5 34"
          stroke="#E5B95C"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        <path
          d="M21 14H31M21 14V34M21 23.5H28.5"
          stroke="#F8FAFC"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M32 14L40 34M40 14L32 34"
          stroke="#E5B95C"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <div
      style={{ width: size, height: size }}
      className="relative shrink-0 overflow-hidden rounded-xl bg-[#07090C] border border-[#E5B95C]/45 shadow-[0_4px_14px_-4px_rgba(229,185,92,0.35)]"
    >
      <img
        src="/assets/aistudio/1795912618568_68806534.jpg"
        alt="Juragan FX Logo"
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className="w-full h-full object-cover select-none"
        style={{
          transform: 'scale(1.65)',
          transformOrigin: '50% 32%',
        }}
      />
    </div>
  );
}

export function BrokerLogo({ code, className = 'h-8' }: { code: string; className?: string }) {
  if (code === 'exness') {
    return (
      <div className={`inline-flex items-center gap-2 ${className}`}>
        <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="#FFDE02" />
          <path d="M9 11H23L17.5 16L23 21H9L14.5 16L9 11Z" fill="#111827" />
        </svg>
        <span className="font-bold tracking-tight text-[#F8FAFC] text-base">exness</span>
      </div>
    );
  }
  if (code === 'hfm') {
    return (
      <div className={`inline-flex items-center gap-2 ${className}`}>
        <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="#DC2626" />
          <path d="M8 9V23M8 16H16M16 9V23M20 9H25M20 9V23M20 15.5H24" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
        <span className="font-bold tracking-tight text-[#F8FAFC] text-base">HFM</span>
      </div>
    );
  }
  return (
    <div className={`inline-flex items-center gap-2 ${className}`}>
      <div className="w-7 h-7 rounded-lg bg-[#D4AF37]/20 border border-[#D4AF37]/40 flex items-center justify-center text-xs font-bold text-[#D4AF37]">
        {code.slice(0, 2).toUpperCase()}
      </div>
      <span className="font-semibold text-[#F8FAFC]">{code.toUpperCase()}</span>
    </div>
  );
}

const PAYMENT_PALETTE: Record<string, { bg: string; fg: string; label: string }> = {
  bca: { bg: '#005FAF', fg: '#FFFFFF', label: 'BCA' },
  bri: { bg: '#00529C', fg: '#FFFFFF', label: 'BRI' },
  bni: { bg: '#F15A22', fg: '#FFFFFF', label: 'BNI' },
  mandiri: { bg: '#003D79', fg: '#FFB700', label: 'MDR' },
  cimb: { bg: '#790008', fg: '#FFFFFF', label: 'CIMB' },
  bsi: { bg: '#00A39D', fg: '#FFFFFF', label: 'BSI' },
  dana: { bg: '#118EEA', fg: '#FFFFFF', label: 'DANA' },
  ovo: { bg: '#4C3494', fg: '#FFFFFF', label: 'OVO' },
  gopay: { bg: '#00AED6', fg: '#FFFFFF', label: 'GoPay' },
  shopeepay: { bg: '#EE4D2D', fg: '#FFFFFF', label: 'SPay' },
  linkaja: { bg: '#E82127', fg: '#FFFFFF', label: 'Link' },
  paypal: { bg: '#003087', fg: '#009CDE', label: 'PayPal' },
  usdt_trc20: { bg: '#26A17B', fg: '#FFFFFF', label: 'TRC20' },
  usdt_bep20: { bg: '#F0B90B', fg: '#111827', label: 'BEP20' },
};

export function PaymentMethodLogo({ code }: { code: string }) {
  const style = PAYMENT_PALETTE[code] || { bg: '#1E293B', fg: '#D4AF37', label: code.slice(0, 4).toUpperCase() };
  return (
    <div
      className="w-10 h-7 rounded-md flex items-center justify-center text-[10px] font-bold tracking-tight shrink-0 border border-white/10"
      style={{ backgroundColor: style.bg, color: style.fg }}
    >
      {style.label}
    </div>
  );
}
