const RD = (window as unknown as { ReactDOM: { createRoot: (el: Element) => { render: (n: unknown) => void } } }).ReactDOM;
export const createRoot = RD.createRoot;
