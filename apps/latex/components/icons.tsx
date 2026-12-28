import type { SVGProps } from "react";

function Icon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 20 20"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    />
  );
}

export const BackIcon = () => (
  <Icon>
    <path d="M12 4 6 10l6 6" />
  </Icon>
);
export const CloseIcon = () => (
  <Icon>
    <path d="m5 5 10 10M15 5 5 15" />
  </Icon>
);
export const MoreIcon = () => (
  <Icon strokeWidth="2.6">
    <path d="M4.5 10h.01M10 10h.01M15.5 10h.01" />
  </Icon>
);
export const PlusIcon = () => (
  <Icon>
    <path d="M10 4v12M4 10h12" />
  </Icon>
);
export const MinusIcon = () => (
  <Icon>
    <path d="M4 10h12" />
  </Icon>
);
export const SearchIcon = () => (
  <Icon>
    <circle cx="8.8" cy="8.8" r="4.8" />
    <path d="m12.5 12.5 4 4" />
  </Icon>
);
export const CheckIcon = () => (
  <Icon strokeWidth="2">
    <path d="m4 10.5 4 4 8-9" />
  </Icon>
);
export const CopyIcon = () => (
  <Icon>
    <path d="M7 7h9v9H7zM4 13V4h9" />
  </Icon>
);
export const OutIcon = () => (
  <Icon>
    <path d="M8 5H4.500v10.500H15V12M11 4h5v5M16 4l-7 7" />
  </Icon>
);
export const UploadIcon = () => (
  <Icon>
    <path d="M10 13V4M6.500 7.500 10 4l3.500 3.500M4 13v3h12v-3" />
  </Icon>
);
export const DownloadIcon = () => (
  <Icon>
    <path d="M10 4v9M6.500 9.500 10 13l3.500-3.500M4 13v3h12v-3" />
  </Icon>
);
export const TextIcon = () => (
  <Icon>
    <path d="M5 3h7l3 3v11H5zM8 9h4M8 12.500h4" />
  </Icon>
);
export const ImageIcon = () => (
  <Icon>
    <path d="M4 4h12v12H4zM4 13l3.500-3.500 3 3 2-2L16 14M12.500 7.500h.01" />
  </Icon>
);
export const FolderIcon = () => (
  <Icon>
    <path d="M3 5h5l2 2h7v9H3z" />
  </Icon>
);
export const NewFolderIcon = () => (
  <Icon>
    <path d="M10 16H3V5h5l2 2h7v3M14.500 12v5M12 14.500h5" />
  </Icon>
);
export const ChevronIcon = ({ open }: { open: boolean }) => (
  <Icon>
    <path
      d={
        open ? "m5.500 8 4.500 4.500L14.500 8" : "m8 5.500 4.500 4.500L8 14.500"
      }
    />
  </Icon>
);
export const SendIcon = () => (
  <Icon strokeWidth="2">
    <path d="M10 16V4M5 9l5-5 5 5" />
  </Icon>
);
export const StopIcon = () => (
  <Icon>
    <path d="M6 6h8v8H6z" fill="currentColor" />
  </Icon>
);
export const SettingsIcon = () => (
  <Icon>
    <path d="M3 6h6M13 6h4M3 14h4M11 14h6" />
    <circle cx="11" cy="6" r="2" />
    <circle cx="9" cy="14" r="2" />
  </Icon>
);
export const SortIcon = ({
  direction,
}: {
  direction: "up" | "down" | null;
}) => (
  <Icon width="14" height="14" strokeWidth="2.2" opacity={direction ? 1 : 0}>
    <path d={direction === "up" ? "m4 12 6-6 6 6" : "m4 8 6 6 6-6"} />
  </Icon>
);
