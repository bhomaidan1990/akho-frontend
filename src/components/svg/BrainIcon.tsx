import { useId } from "react";

export function BrainIcon({
  className,
  ...props
}: React.SVGProps<SVGSVGElement>) {
  const id = useId().replace(/:/g, "");
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke={`url(#brain-stroke-${id})`}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.7"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <defs>
        <linearGradient
          id={`brain-stroke-${id}`}
          x1="0"
          y1="0"
          x2="24"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#c39bff" />
          <stop offset=".45" stopColor="#f472b6" />
          <stop offset="1" stopColor="#22d3ee" />
        </linearGradient>
        <linearGradient
          id={`brain-fill-${id}`}
          x1="0"
          y1="0"
          x2="24"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#7a4fd6" stopOpacity=".55" />
          <stop offset=".5" stopColor="#ec4899" stopOpacity=".35" />
          <stop offset="1" stopColor="#0891b2" stopOpacity=".45" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#brain-fill-${id})`}
        d="M9.5 3A3 3 0 0 0 6.6 5.3 3.2 3.2 0 0 0 4 8.5a3.2 3.2 0 0 0 .7 2A3.3 3.3 0 0 0 4 12.5 3.3 3.3 0 0 0 6 15.6 3.4 3.4 0 0 0 9.5 21h.5V3z"
      />
      <path
        fill={`url(#brain-fill-${id})`}
        d="M14.5 3a3 3 0 0 1 2.9 2.3A3.2 3.2 0 0 1 20 8.5a3.2 3.2 0 0 1-.7 2 3.3 3.3 0 0 1 .7 2 3.3 3.3 0 0 1-2 3.1A3.4 3.4 0 0 1 14.5 21H14V3z"
      />
      <path d="M7 8.5c1.2.4 1.8 1.2 1.8 2.5M17 8.5c-1.2.4-1.8 1.2-1.8 2.5M7.5 15.5c1-.3 1.7-.9 2-1.8M16.5 15.5c-1-.3-1.7-.9-2-1.8" />
    </svg>
  );
}
