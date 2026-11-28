"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useUser } from "@clerk/nextjs";
import { greetingName } from "../../shared/home-return";

const greeted = new Set<string>();

export function MobileReturnGreeting({ waitForHome }: { waitForHome: boolean }) {
  const { user, isLoaded } = useUser();
  const userId = user?.id;
  const [phase, setPhase] = useState<"hidden" | "entering" | "leaving">("hidden");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const observer = useRef<MutationObserver | null>(null);
  const waiting = useRef(waitForHome);
  waiting.current = waitForHome;
  const dismiss = useCallback(() => {
    if (waiting.current && !document.querySelector("[data-home-balance-settled]")) {
      if (!observer.current) {
        observer.current = new MutationObserver(() => {
          if (document.querySelector("[data-home-balance-settled]")) dismiss();
        });
        observer.current.observe(document.body, {childList:true, subtree:true});
      }
      return;
    }
    observer.current?.disconnect();
    observer.current = null;
    clearTimeout(timer.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPhase("hidden");
      return;
    }
    setPhase("leaving");
    timer.current = setTimeout(() => setPhase("hidden"), 330);
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    setPhase("hidden");
    if (!userId) { greeted.clear(); return; }
    if (!window.matchMedia("(max-width: 767px)").matches) return;
    const stopObserving = () => { observer.current?.disconnect(); observer.current = null; };
    const show = () => {
      clearTimeout(timer.current);
      setPhase("entering");
      timer.current = setTimeout(dismiss, 1600);
    };
    if (!greeted.has(userId)) {
      greeted.add(userId);
      show();
    }
    const change = () => {
      if (document.visibilityState === "hidden" && (!waiting.current || document.querySelector("[data-home-balance-settled]"))) {
        stopObserving();
        clearTimeout(timer.current);
        setPhase("hidden");
      }
    };
    document.addEventListener("visibilitychange", change);
    return () => {
      clearTimeout(timer.current);
      stopObserving();
      document.removeEventListener("visibilitychange", change);
    };
  }, [dismiss, isLoaded, userId]);

  useEffect(() => { if (!waitForHome && observer.current) dismiss(); }, [waitForHome, dismiss]);

  if (!user || phase === "hidden") return null;
  const greeting = greetingName(user.firstName);
  return createPortal(
    <button type="button" className="mobile-return-greeting" data-phase={phase}
      aria-label={`${greeting} Continue to Clover`} onClick={dismiss}>
      {greeting}
    </button>,
    document.body,
  );
}
