import R from "./react";

type Props = Record<string, unknown> | null;
// Автоматический JSX-рантайм поверх createElement: children уже лежат в props.
export function jsx(type: unknown, props: Props, key?: unknown) {
  return (R.createElement as (t: unknown, p: Props) => unknown)(type, key === undefined ? props : { ...props, key });
}
export const jsxs = jsx;
export const Fragment = R.Fragment;
