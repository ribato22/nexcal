export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" focusable="false">
      <rect width="40" height="40" rx="10" fill="currentColor" />
      <g fill="var(--nc-mark-paper, #f0f4d8)">
        <path d="M8 12.5c3.8-.4 7.2.3 10.5 2.8v15.1c-3.3-2.5-6.7-3.2-10.5-2.8z" />
        <path d="M20.8 13.2C24.4 9.7 28 8 32 7.3v16c-4 .7-7.6 2.4-11.2 5.9z" />
      </g>
    </svg>
  );
}
