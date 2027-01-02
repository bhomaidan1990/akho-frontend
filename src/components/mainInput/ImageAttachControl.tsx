import { EyeSlashIcon, PhotoIcon } from "@heroicons/react/24/outline";
import { useRef } from "react";
import { ToolTip } from "../gui/Tooltip";

interface ImageAttachControlProps {
  supportsImages: boolean;
  notice: string | null;
  onImageFilesSelected?: (files: File[]) => void;
}

export function ImageAttachControl(props: ImageAttachControlProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const label = props.supportsImages
    ? "Attach Image"
    : `Attach Image disabled. ${props.notice ?? "This model cannot see images."}`;
  return (
    <>
      <input
        id="attach-image-file"
        name="attach-image-file"
        autoComplete="off"
        type="file"
        multiple
        ref={fileInputRef}
        style={{ display: "none" }}
        accept="image/*"
        disabled={!props.supportsImages}
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          props.onImageFilesSelected?.(Array.from(e.target?.files ?? []));
          if (fileInputRef.current) {
            fileInputRef.current.value = "";
          }
        }}
      />
      <button
        type="button"
        data-testid="attach-image-button"
        aria-label={label}
        aria-disabled={!props.supportsImages}
        title={props.supportsImages ? "Attach Image" : label}
        className={
          props.supportsImages
            ? "cursor-pointer border-0 bg-transparent p-1 text-description hover:brightness-125"
            : "cursor-not-allowed border-0 bg-transparent p-1 text-description opacity-40"
        }
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (props.supportsImages) {
            fileInputRef.current?.click();
          }
        }}
      >
        <PhotoIcon className="h-3 w-3" aria-hidden="true" />
      </button>
    </>
  );
}

export function VisionSupportNotice({
  notice,
  disabled = false,
}: {
  notice: string;
  disabled?: boolean;
}) {
  const label = `${disabled ? "Vision disabled" : "Vision limited"}. ${notice}`;
  return (
    <ToolTip place="top" content={label}>
      <span
        data-testid="vision-support-hint"
        role="img"
        tabIndex={0}
        aria-label={label}
        aria-disabled={disabled}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-warning focus:outline-none focus:ring-2 focus:ring-accent"
      >
        <EyeSlashIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
      </span>
    </ToolTip>
  );
}
