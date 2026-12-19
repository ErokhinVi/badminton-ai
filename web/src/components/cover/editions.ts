// The alternatives are standalone pages. They never write the visitor's
// preferences or put another control on the cover.
export const editions = {
  club:   { title: "Подача",  background: "#eef0e6", href: "/" },
  forest: { title: "Вечерняя игра", background: "#102e20", href: "/concepts/forest/" },
  grass:  { title: "На корте", background: "#236e39", href: "/concepts/grass/" },
  blue:   { title: "Сетка",   background: "#173dbe", href: "/concepts/blue/" },
} as const

export type Edition = keyof typeof editions
export type Composition = "light" | "shadow"
export type Studio = Exclude<Edition, "blue">
export const studios: Studio[] = ["club", "forest", "grass"]
export const coverStill = (edition: Edition, reduced: boolean) =>
  edition === "blue" ? (reduced ? "still" : "start") : edition
