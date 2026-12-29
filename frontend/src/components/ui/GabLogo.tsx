export interface GabLogoProps {
  className?: string;
}

/**
 * GAB brand mark SSOT (two-polygon geometric logo, `viewBox="0 0 64 64"`).
 * Mirrors `gab/web/assets/logo.svg` geometry; color follows `currentColor`.
 */
export function GabLogo({ className }: GabLogoProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <polygon
        points="32.00,8.01 42.87,26.84 14.60,38.15"
        fill="currentColor"
      />
      <polygon
        points="10.08,45.99 45.70,31.74 59.00,54.78 5.00,54.78"
        fill="currentColor"
      />
    </svg>
  );
}

export default GabLogo;
