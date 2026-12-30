import {
  CloudIcon,
  CommandLineIcon,
  ComputerDesktopIcon,
  CubeIcon,
  ServerIcon,
} from "@heroicons/react/24/outline";
import { classifyModelLocation, ModelLocationKind } from "./modelLocation";

const KIND_STYLES: Record<ModelLocationKind, string> = {
  local:
    "border-green-400/40 text-green-300",
  cloud:
    "border-sky-400/40 text-sky-300",
  ssh: "border-yellow-400/60 text-yellow-300",
  remote:
    "border-amber-400/40 text-amber-300",
  unknown: "border-description text-description",
};

const KIND_ICONS: Record<ModelLocationKind, typeof ComputerDesktopIcon> = {
  local: ComputerDesktopIcon,
  cloud: CloudIcon,
  ssh: CommandLineIcon,
  remote: ServerIcon,
  unknown: CubeIcon,
};

export interface ModelLocationBadgeProps {
  provider?: string | null;
  apiBase?: string | null;
  modelTitle?: string;
  origin?: string | null;
  originName?: string | null;
  className?: string;
}

/**
 * Distinct icon + badge for where a model runs (local / cloud / remote),
 * replacing the identical cube every picker row used to show. The tooltip
 * (title + aria-label) carries the endpoint and any tunnel ambiguity.
 */
export function ModelLocationBadge({
  provider,
  apiBase,
  modelTitle,
  origin,
  originName,
  className = "",
}: ModelLocationBadgeProps) {
  const location = classifyModelLocation(
    provider,
    apiBase,
    modelTitle,
    origin,
    originName,
  );
  const Icon = KIND_ICONS[location.kind];
  return (
    <span
      data-testid="model-location-badge"
      data-model-location={location.kind}
      title={location.tooltip}
      className={`inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border border-solid px-1.5 py-px text-[10px] font-medium leading-4 min-[430px]:min-w-20 ${KIND_STYLES[location.kind]} ${className}`}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{location.badgeLabel}</span>
    </span>
  );
}
