import { ChatBubbleLeftIcon } from "@heroicons/react/24/outline";
import { SlashCommandDescWithSource } from "@akho/contracts";

interface ConversationStarterCardProps {
  command: SlashCommandDescWithSource;
  onClick: (command: SlashCommandDescWithSource) => void;
}

export function ConversationStarterCard({
  command,
  onClick,
}: ConversationStarterCardProps) {
  return (
    <div
      className="mb-3 min-h-16 w-full rounded-[10px] border border-solid border-border bg-card hover:cursor-pointer hover:brightness-110"
      onClick={() => onClick(command)}
    >
      <div className="flex px-4 py-3">
        <div className="mr-3 flex-shrink-0 self-start pt-0.5">
          <ChatBubbleLeftIcon className="h-5 w-5 text-faint" />
        </div>
        <div className="flex flex-1 flex-col justify-center">
          <div className="text-[13px] font-semibold text-foreground">
            {command.name}
          </div>
          {command.description && (
            <div className="text-xs text-description-muted">
              {command.description}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
