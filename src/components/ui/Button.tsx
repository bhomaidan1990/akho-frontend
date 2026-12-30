import * as React from "react";
import { cn } from "../../util/cn";

type ButtonVariant =
  | "ghost"
  | "primary"
  | "secondary"
  | "destructive"
  | "outline"
  | "icon";
type ButtonSize = "sm" | "lg";

type ButtonProps = React.ComponentProps<"button"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
};

const buttonVariants = {
  primary:
    "border-none text-primary-foreground bg-primary hover:enabled:brightness-125",
  secondary:
    "border border-solid border-border text-foreground bg-raised hover:enabled:brightness-125",
  destructive:
    "border-none text-white bg-error hover:enabled:brightness-110",
  outline:
    "border border-solid border-input-border text-foreground bg-transparent hover:enabled:bg-list-hover",
  ghost:
    "border-none text-foreground bg-inherit hover:enabled:brightness-125 hover:enabled:bg-input",
  icon: "border border-solid border-description text-description bg-transparent hover:enabled:text-foreground hover:enabled:bg-input hover:enabled:border-description rounded-full p-0 flex items-center justify-center",
};

const buttonSizes = {
  sm: "h-9 px-3 text-xs",
  lg: "h-9 px-4 text-sm",
};

const iconButtonSizes = {
  sm: "h-4 w-4",
  lg: "h-5 w-5",
};

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = "primary", size = "lg", className, ...props }, ref) => {
    const isIcon = variant === "icon";
    return (
      <button
        ref={ref}
        className={cn(
          "cursor-pointer transition-all duration-200",
          "hover:enabled:cursor-pointer",
          "disabled:cursor-not-allowed disabled:bg-disabled disabled:text-text-soft",
          buttonVariants[variant],
          isIcon
            ? iconButtonSizes[size]
            : `my-1 rounded-lg font-semibold ${buttonSizes[size]}`,
          className,
        )}
        {...props}
      />
    );
  },
);

Button.displayName = "Button";

export { Button };
