import { cn } from "../../util/cn";

interface CardProps extends React.ComponentProps<"div"> {
  children: React.ReactNode;
}

export function Card({ children, className = "", ...props }: CardProps) {
  return (
    <div
      {...props}
      className={cn(
        "space-y-0 rounded-xl border border-solid border-border bg-card p-4",
        className,
      )}
    >
      {children}
    </div>
  );
}
