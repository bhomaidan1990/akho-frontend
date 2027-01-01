import { ComputerDesktopIcon } from "@heroicons/react/24/outline";

export interface AssistantIconProps {
  size?: string;
}

export function AssistantIcon({ size = "h-4 w-4" }: AssistantIconProps) {
  return (
    <ComputerDesktopIcon className={`text-foreground ${size} flex-shrink-0`} />
  );
}
