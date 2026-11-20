import { shareUrl } from "./navigation.ts";

export const fileCategories = {
  audio: "Audio", video: "Video", image: "Images", document: "Documents",
  archive: "Archives", application: "Applications", other: "Other",
};
export type FileCategory = keyof typeof fileCategories;
export const fileCategoryKeys = Object.keys(fileCategories) as FileCategory[];

export type BoardView = "home" | "categories" | "browse" | "recent";
export interface BoardLocation {
  view: BoardView;
  query: string;
  categories: FileCategory[];
}

export function readBoardLocation(params: URLSearchParams): BoardLocation {
  const view = params.get("view");
  const categories = (params.get("cat") ?? "").split(",")
    .filter((category): category is FileCategory => Object.hasOwn(fileCategories, category));
  return {
    view: view === "categories" || view === "browse" || view === "recent" ? view : "home",
    query: params.get("q") ?? "",
    categories: [...new Set(categories)],
  };
}

export function boardUrl({ view, query, categories }: BoardLocation) {
  const url = view === "home" ? shareUrl() : shareUrl("view", view);
  if (query) url.searchParams.set("q", query);
  if (categories.length) url.searchParams.set("cat", categories.join(","));
  return url;
}
