// Underline Link by Balick, adapted to the shared anchor transition in Поток.
// https://21st.dev/@balick/components/underline-link
import type { ComponentProps } from "react"
import { cn } from "@/lib/utils"

const underlineLinkClassName =
  "bg-[linear-gradient(currentColor,currentColor)] bg-[length:0%_1px] bg-[position:100%_100%] bg-no-repeat box-decoration-clone pb-px transition-[background-size]! duration-300! ease-out! hover:bg-[length:100%_1px] hover:bg-[position:0%_100%] focus-visible:bg-[length:100%_1px] focus-visible:bg-[position:0%_100%] motion-reduce:transition-none!"

export function UnderlineLink({ className, ...props }: ComponentProps<"a">) {
  return <a className={cn(underlineLinkClassName, className)} {...props} />
}
