import { Fragment } from "react"

// Wrap filenames and long addresses at natural separators without
// inserting characters into the accessible name or copied text.
export function Breakable({ text }: { text: string }) {
  return text.split(/(?<=[_@])/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ))
}
