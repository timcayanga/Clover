"use client";

import { useEffect, useRef } from "react";
import { capturePostHogClientEvent } from "./posthog-analytics";
import { afterProductValuePaint, createProductValueVisit, REPORT_VALUE_PROPERTIES } from "../../shared/product-value-view";

/** No UI: report contents and Profile identifiers never enter the payload. */
export function useReportValueView(scope: string, hasData: boolean) {
  const visit = useRef<ReturnType<typeof createProductValueVisit> | null>(null);
  if (!visit.current) visit.current = createProductValueVisit(
    callback => afterProductValuePaint(window.requestAnimationFrame.bind(window), window.cancelAnimationFrame.bind(window), callback),
    () => capturePostHogClientEvent("product_value_viewed", REPORT_VALUE_PROPERTIES),
  );
  useEffect(() => {
    const current = visit.current!;
    const update = () => current.update({ scope, hasData, focused: document.hasFocus(), foreground: document.visibilityState === "visible" });
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      current.cancel();
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, [scope, hasData]);
}
