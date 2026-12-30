import { ToolTip } from "../gui/Tooltip";

interface TabButtonProps {
  label: string;
  icon: React.ReactNode;
  isActive: boolean;
  onClick: () => void;
  tabId?: string;
}

export function TabButton({
  label,
  icon,
  isActive,
  onClick,
  tabId,
}: TabButtonProps) {
  return (
    <ToolTip content={label} place="right" className="text-xs md:!hidden">
      <div
        className={`relative flex h-8 cursor-pointer items-center justify-center gap-2 rounded-lg px-2 hover:bg-raised md:justify-start ${
          isActive ? "bg-raised text-foreground" : "text-description"
        }`}
        onClick={onClick}
        data-testid={tabId ? `tab-${tabId}` : undefined}
      >
        {icon}
        {isActive && (
          <span className="absolute left-0 top-1 h-6 w-[3px] rounded-sm bg-primary" />
        )}
        <span className="hidden md:inline">{label}</span>
      </div>
    </ToolTip>
  );
}
