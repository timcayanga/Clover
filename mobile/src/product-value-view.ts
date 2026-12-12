import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useIsFocused } from "expo-router";
import { telemetry } from "../../shared/analytics";
import { afterProductValuePaint, createProductValueVisit, REPORT_VALUE_PROPERTIES } from "../../shared/product-value-view";

/** New package required on iOS/Android; cached personal data can qualify offline. */
export function useReportValueView(scope: string, hasData: boolean) {
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const visit = useRef<ReturnType<typeof createProductValueVisit> | null>(null);
  if (!visit.current) visit.current = createProductValueVisit(
    callback => afterProductValuePaint(requestAnimationFrame, cancelAnimationFrame, callback),
    () => telemetry("product_value_viewed", REPORT_VALUE_PROPERTIES),
  );
  useEffect(() => {
    const listener = AppState.addEventListener("change", state => setForeground(state === "active"));
    return () => listener.remove();
  }, []);
  useEffect(() => {
    const current = visit.current!;
    current.update({ scope, hasData, focused, foreground });
    return () => current.cancel();
  }, [scope, hasData, focused, foreground]);
}
