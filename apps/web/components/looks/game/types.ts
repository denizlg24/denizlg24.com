export type LinkIcon = "external" | "github" | "notepad";

export interface GameLink {
  label: string;
  url: string;
  icon: LinkIcon;
}

export interface GameProject {
  id: string;
  title: string;
  subtitle: string;
  tags: string[];
  image?: string;
  featured: boolean;
  links: GameLink[];
}

export interface GamePost {
  slug: string;
  title: string;
  excerpt: string;
  date: string;
  timeToRead: number;
  tags: string[];
}

export interface GameTimelineItem {
  id: string;
  title: string;
  subtitle: string;
  dateFrom: string;
  dateTo?: string;
  category: "work" | "education" | "personal";
  logoUrl?: string;
  topics: string[];
  links: GameLink[];
}

export interface GameData {
  projects: GameProject[];
  posts: GamePost[];
  timeline: GameTimelineItem[];
  cvUrl: string;
}

export type PanelKind =
  | { kind: "about" }
  | { kind: "workshop" }
  | { kind: "project"; projectId: string; fresh: boolean }
  | { kind: "library" }
  | { kind: "signpost"; timelineId: string }
  | { kind: "post-office" }
  | { kind: "clock-tower" }
  | { kind: "notice-board" }
  | { kind: "terminal" }
  | { kind: "quests" }
  | { kind: "help" };

export interface DialogueChoice {
  label: string;
  panel?: PanelKind;
}

export interface Dialogue {
  speaker: string;
  lines: string[];
  choices?: DialogueChoice[];
}
