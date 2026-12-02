import { createElement } from "react";
import { renderToString } from "react-dom/server";

/** Runs a hook once, without a DOM, and returns what it returned; state set later is ignored. */
export function runHook<T>(useHook: () => T, wrap: React.FC<React.PropsWithChildren> | null = null): T {
  let result: T | undefined;
  const Probe = () => {
    result = useHook();
    return null;
  };
  renderToString(wrap ? createElement(wrap, null, createElement(Probe)) : createElement(Probe));
  return result as T;
}
