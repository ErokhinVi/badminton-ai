// В артефакте React берется из CDN (UMD-сборка кладет его в window.React).
const R = (window as unknown as { React: typeof import("react") }).React;
export default R;
export const { Fragment, Suspense, createContext, createElement, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } = R;
