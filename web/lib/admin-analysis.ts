import type { AdminCommandCenterSnapshot } from "@/components/admin-command-center";

export type AdminRecommendation = {
  key: string;
  priority: "high" | "medium" | "opportunity";
  area: string;
  title: string;
  evidence: string;
  action: string;
  href: string;
};

const conversion = (start: number, end: number) =>
  start > 0 ? Math.min(100, Math.round((end / start) * 100)) : null;

const findAttention = (snapshot: AdminCommandCenterSnapshot, label: string) =>
  snapshot.attention.find((item) => item.label === label)?.value ?? 0;

export const buildAdminRecommendations = (
  snapshot: AdminCommandCenterSnapshot,
): AdminRecommendation[] => {
  const recommendations: AdminRecommendation[] = [];
  // Database adoption snapshots are not conversion or retention cohorts.
  const day7 = snapshot.valueRetention.status === "ready"
    ? snapshot.valueRetention.days.find(day => day.day === 7) : undefined;
  const retentionRate = day7?.rate !== null && day7?.rate !== undefined ? Math.round(day7.rate * 100) : null;
  const failedImports = findAttention(snapshot, "Failed imports, 7d");
  const deployErrors = findAttention(snapshot, "Current deploy errors");
  const reviewQueue = findAttention(snapshot, "Review queue");
  const lowConfidence = findAttention(snapshot, "Low confidence");

  if (deployErrors > 0) {
    recommendations.push({
      key: "reliability-errors",
      priority: "high",
      area: "Reliability",
      title: "Resolve current deployment errors first",
      evidence: `${deployErrors.toLocaleString()} error${deployErrors === 1 ? "" : "s"} recorded for the current deployment in the last 24 hours.`,
      action: "Group the top error signatures, reproduce the highest-volume path, and verify the fix before evaluating behavior changes.",
      href: "/admin/errors",
    });
  }

  if (failedImports > 0) {
    recommendations.push({
      key: "failed-imports",
      priority: "high",
      area: "Import quality",
      title: "Reduce failed imports before driving more upload traffic",
      evidence: `${failedImports.toLocaleString()} import${failedImports === 1 ? "" : "s"} failed during the last 7 days.`,
      action: "Review affected institutions and error codes in Data QA, then add deterministic coverage for the largest failure cluster.",
      href: "/admin/data-qa",
    });
  }

  if (retentionRate !== null && (day7?.eligible ?? 0) >= 30 && retentionRate < 35) {
    recommendations.push({
      key: "retention",
      priority: "medium",
      area: "Retention",
      title: "Strengthen the reason to return after setup",
      evidence: `${retentionRate}% of ${day7?.eligible.toLocaleString()} fully observed customer signups recorded value activity during their exact day-7 window.`,
      action: "Prioritize weekly summaries, recurring-payment follow-up, and review completion for users who already have data.",
      href: "/admin/analytics",
    });
  }

  if (reviewQueue > 0 || lowConfidence > 0) {
    recommendations.push({
      key: "review-trust",
      priority: lowConfidence > 20 ? "medium" : "opportunity",
      area: "Trust",
      title: "Turn uncertain data into a short, clear review task",
      evidence: `${reviewQueue.toLocaleString()} items await review and ${lowConfidence.toLocaleString()} have low-confidence fields.`,
      action: "Rank the queue by impact and confidence, explain the uncertain field, and learn from every confirmed correction.",
      href: "/admin/data-qa",
    });
  }

  const featureOpportunities = snapshot.adoption
    .filter((feature) => feature.status === "live")
    .map((feature) => {
      const steps = feature.steps.filter((step) => step.source === "PostHog");
      const viewers = steps[0]?.count ?? 0;
      const deepest = steps.at(-1)?.count ?? 0;
      return { feature, viewers, rate: conversion(viewers, deepest) ?? 0 };
    })
    .filter((item) => item.viewers >= 3 && item.rate < 40)
    .sort((left, right) => left.rate - right.rate || right.viewers - left.viewers)
    .slice(0, 3);

  featureOpportunities.forEach(({ feature, viewers, rate }) => {
    recommendations.push({
      key: `feature-${feature.key}`,
      priority: "opportunity",
      area: feature.label,
      title: `Investigate ${feature.label} engagement`,
      evidence: `${viewers.toLocaleString()} identified entrants were observed and ${rate}% reached the deepest engagement step so far. Recent entrants may have incomplete seven-day observation.`,
      action: "Confirm event coverage and complete observation before treating this as a design problem. Editing and deeper actions are optional engagement, not activation requirements.",
      href: "/admin#admin-adoption-title",
    });
  });

  if (!recommendations.length) {
    recommendations.push({
      key: "collect-signal",
      priority: "opportunity",
      area: "Measurement",
      title: "Keep collecting usage data before changing the product",
      evidence: "No high-confidence product or reliability gap crosses the current recommendation thresholds.",
      action: "Validate event coverage and wait for a larger cohort before drawing conclusions from small conversion changes.",
      href: "/admin/analytics",
    });
  }

  const order = { high: 0, medium: 1, opportunity: 2 } as const;
  return recommendations.sort((left, right) => order[left.priority] - order[right.priority]);
};
