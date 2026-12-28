"use client";

import { Dialog } from "@/components/dialog";
import { FolderIcon } from "@/components/icons";
import { isInside } from "@/lib/project/folders";
import { baseName, folderOf } from "@/lib/project/paths";

export interface Moving {
  kind: "file" | "folder";
  /** The file's id, or the folder's path. */
  id: string;
  path: string;
}

/** Moving without dragging: by keyboard, or on a phone. */
export function MoveTo({
  moving,
  folders,
  onClose,
  onMove,
}: {
  moving: Moving | null;
  folders: string[];
  onClose: () => void;
  onMove: (moving: Moving, folder: string) => void;
}) {
  return (
    <Dialog
      open={moving !== null}
      onClose={onClose}
      title={moving ? `Move ${baseName(moving.path)}` : ""}
      size="small"
    >
      {moving && (
        <ul className="move-to">
          {["", ...folders].map((folder) => {
            const own =
              moving.kind === "folder" &&
              (folder === moving.path || isInside(folder, moving.path));
            const depth = folder ? folder.split("/").length : 0;
            return (
              <li key={folder}>
                <button
                  type="button"
                  disabled={own || folder === folderOf(moving.path)}
                  style={{ paddingLeft: 12 + depth * 18 }}
                  onClick={() => {
                    onClose();
                    onMove(moving, folder);
                  }}
                >
                  <FolderIcon />
                  {folder ? baseName(folder) : "Top of the project"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
