export const STAGES = ["vision", "users", "features", "stack", "design", "review", "signed_off"] as const;
export type Stage = (typeof STAGES)[number];

export type Section = "vision" | "users" | "features" | "stack" | "design" | "decisions";
export type Status = "captured" | "proposed" | "accepted" | "rejected" | "parked" | "superseded";

export type Priority = "mvp" | "later";

export interface Review {
  verdict: "solid" | "concerns";
  concerns: string[];
  conflictsWith: string[];
}

export interface Item {
  id: string;
  section: Section;
  title: string;
  detail: string;
  origin: "user" | "claude";
  status: Status;
  priority?: Priority;
  quote?: string;
  review?: Review;
  supersededBy?: string;
  createdAt: string;
}

export interface Plan {
  version: 1;
  projectName: string;
  stage: Stage;
  items: Item[];
  signOffs: { at: string; acceptedIds: string[] }[];
}
