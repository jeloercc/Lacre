"use client";

// A3: when a screen moves to a new step (review, published, payment review, a confirmation, the next key
// step), focus moves to that step's heading, so keyboard and screen-reader users land on it. Only after
// the user has interacted with the page: a first page load keeps the browser's normal focus.
import { useEffect, useRef } from "react";

let interacted = false;
if (typeof window !== "undefined") {
  const mark = () => {
    interacted = true;
  };
  window.addEventListener("pointerdown", mark, { capture: true, passive: true });
  window.addEventListener("keydown", mark, { capture: true, passive: true });
}

/** A ref for a heading (or container) with tabIndex={-1}; it is focused when it appears after an interaction. */
export function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (interacted) ref.current?.focus();
  }, []);
  return ref;
}
