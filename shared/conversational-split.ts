import {
  splitItemTotals,
  receiptDiscountItems,
  receiptAdjustmentItems,
  type SplitItem,
  type SplitPerson,
} from "./split-bill-experience";

const fail = (message: string): never => {
  throw new Error(message);
};
const key = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const cash = (n: number) => (n / 100).toFixed(2);
function cents(s: string) {
  if (!/^-?\d{1,10}(?:\.\d{1,2})?$/.test(s))
    return fail("Check the amount on each line.");
  return Math.round(Number(s) * 100);
}
const minorTotals = (people: SplitPerson[], items: SplitItem[]) =>
  Object.fromEntries(
    Object.entries(splitItemTotals(people, items)).map(([id, value]) => [
      id,
      Math.round(value * 100),
    ]),
  );
export const splitPrompt = (s: string) =>
  s
    .trim()
    .replace(
      /^(?:please )?(?:split|divide|share) (?:this |the |a |our )?(?:bill|receipt|check|expense)[.!:]? *(?:\n|$)/i,
      "",
    );
export const asksForSplit = (s: string) =>
  !/^\s*(?:how|what|where|why|does|is|did)\b/i.test(s) &&
  /\b(?:split|divide)\s+(?:(?:this|the|a|our)\s+)?(?:receipt|bill|check|expense|between|among)|\beverything else (?:split|shared|equally)/i.test(
    s,
  );
export function guidedItems(
  p: Parameters<typeof receiptDiscountItems>[1] & {
    items: readonly {
      description: string;
      amount: string | null;
      quantity?: number | null;
    }[];
  },
) {
  const rows = p.items.map((i) => ({
    description:
      i.quantity && i.quantity > 1 && !/^\d+(?:\s|[x×])/i.test(i.description)
        ? i.quantity + " × " + i.description
        : i.description,
    amount: i.amount ?? "",
  }));
  if (rows.some((i) => !i.amount)) return rows;
  const credits = receiptDiscountItems(rows, p);
  return [
    ...rows,
    ...(credits.length ? credits : receiptAdjustmentItems(rows, p)),
  ];
}
/** Validate every line in minor units. The UI and API use this same boundary. */
export function checkedSplit(
  people: SplitPerson[],
  items: SplitItem[],
  total: string,
) {
  const ids = new Set(people.map((p) => p.id));
  if (people.some((p) => !p.id.trim())) fail("Check each person on this bill.");
  if (
    ids.size !== people.length ||
    !people.length ||
    people.some((p) => !p.name.trim()) ||
    new Set(people.map((p) => key(p.name))).size !== people.length
  )
    fail("Give each person a distinct name.");
  const due = cents(total);
  if (items.some((i) => !i.amount || Number(i.amount) === 0))
    fail("Check each item price.");
  if (
    due <= 0 ||
    !items.length ||
    items.reduce((n, i) => n + cents(i.amount), 0) !== due
  )
    fail("Match the items, fees and discounts to the printed total first.");
  const result = items.map((i) => {
    const targets = new Set(i.participantIds),
      n = cents(i.amount),
      method = i.splitMethod ?? "equal";
    if (!["equal", "percentage", "exact", "shares"].includes(method))
      fail("Choose a supported split method.");
    if (
      !i.description.trim() ||
      !targets.size ||
      targets.size !== i.participantIds.length ||
      [...targets].some((id) => !ids.has(id))
    )
      fail("Choose people for each item.");
    if (n < 0 && (method !== "equal" || n % targets.size))
      fail(
        "Assign this discount to one person or a group that can share it evenly.",
      );
    if (method !== "equal") {
      const a = i.allocations ?? [];
      if (
        a.length !== targets.size ||
        new Set(a.map((v) => v.participantId)).size !== targets.size ||
        a.some((v) => !targets.has(v.participantId) || cents(v.value) < 0)
      )
        fail("Check each allocation for " + i.description + ".");
      const sum = a.reduce((s, v) => s + cents(v.value), 0);
      if (
        method === "exact"
          ? sum !== n
          : method === "percentage"
            ? sum !== 10000
            : sum <= 0
      )
        fail("The shares for " + i.description + " do not add up.");
    }
    const amounts = minorTotals(people, [i]);
    if (Object.values(amounts).reduce((a, b) => a + b, 0) !== n)
      fail("Check the split for " + i.description + ".");
    // Persist the same residual cents shown in the editor, even on older servers.
    if (n > 0 && (method !== "equal" || n % targets.size))
      return {
        ...i,
        splitMethod: "exact" as const,
        allocations: i.participantIds.map((participantId) => ({
          participantId,
          value: cash(amounts[participantId]),
        })),
      };
    return { ...i, allocations: [] };
  });
  const totals = minorTotals(people, result);
  if (Object.values(totals).some((n) => n < 0))
    fail("A discount exceeds someone's share. Check who receives it.");
  return { items: result, totals };
}

/** Resolve only explicit assignments. Preserve physical lines and consume each unit once. */
export function explainSplit(
  text: string,
  existing: SplitPerson[],
  items: SplitItem[],
  total: string,
  allowNew = false,
  selfId?: string,
) {
  if (text.length > 4000 || items.length > 300)
    fail("Shorten the instructions or split the bill manually.");
  const lines = splitPrompt(
    text
      .trim()
      .replace(/^can you /i, "")
      .replace(
        /^(?:can you |please )?(?:split|divide|share) (?:(?:this|the|our|a) )?(?:bill|receipt|check|expense) (equally|evenly)$/i,
        "$1",
      ),
  )
    .split(/[\n;]+|[.!?]+(?:\s+|$)/)
    .map((s) =>
      s
        .trim()
        .replace(/^[-•]\s+/, "")
        .replace(/[,.:]+$/, ""),
    )
    .filter(Boolean);
  const people = existing.slice();
  let everyone = people.map((p) => p.id),
    rest = false;
  const header =
    /^(?:please\s+)?(?:split|divide|share)(?:\s+(?:this|the|our|a))?(?:\s+(?:bill|receipt|check|expense))?\s+(?:equally\s+)?(?:between|among|with|for)\s+(.+)$/i.exec(
      lines[0] || "",
    );
  function readNames(s: string, add = false) {
    const tokens = s
      .replace(/\b(?:and|equally|evenly|please)\b/gi, " ")
      .split(/[\s,&+]+/)
      .filter(Boolean);
    const result: string[] = [];
    while (tokens.length) {
      let matches: SplitPerson[] = [],
        len = 1;
      for (let k = Math.min(8, tokens.length); k > 0; k--) {
        const phrase = key(tokens.slice(0, k).join(" "));
        matches = people.filter((p) => key(p.name) === phrase);
        if (matches.length) {
          len = k;
          break;
        }
      }
      const word = tokens[0];
      if (/^(me|myself|i)$/i.test(word) && selfId) {
        matches = people.filter((p) => p.id === selfId);
        len = 1;
      }
      if (!matches.length && /^(me|myself|i)$/i.test(word))
        fail("Use your name as shown on the bill.");
      if (len === 1 && !/^(me|myself|i)$/i.test(word)) {
        const first = people.filter(
          (p) => key(p.name.split(/\s/)[0]) === key(word),
        );
        if (first.length) matches = first;
      }

      if (
        !matches.length &&
        add &&
        /^[\p{L}][\p{L}'’-]{0,48}$/u.test(word) &&
        !/^(except|but|only|others|everyone|all|paid|owes|split|the|rest|for|to|equally|evenly|excluding|including|charge|discount|shared|each|remaining|everything|else|plus|minus|without|with)$/i.test(
          word,
        )
      ) {
        const name = word[0].toUpperCase() + word.slice(1);
        const person = { id: name, name };
        people.push(person);
        matches = [person];
      }
      if (matches.length !== 1)
        fail(
          "Check the name “" +
            word +
            "”. Add people first or use their full names.",
        );
      if (result.includes(matches[0].id))
        fail("A name appears twice. Use distinct names.");
      result.push(matches[0].id);
      tokens.splice(0, len);
    }
    if (!result.length) fail("Who should share this item?");
    return result;
  }
  if (header) {
    lines.shift();
    everyone = readNames(header[1], allowNew);
    if (/\bwith\b/i.test(header[0]) && selfId && !everyone.includes(selfId))
      everyone.unshift(selfId);
  }
  if (everyone.length < 2)
    fail(
      "Add the people first or start with “Split the bill between me, Alex and Kai”.",
    );
  if (people.length > 30) fail("Use a smaller group.");
  const groups = new Map<string, number[]>(),
    qty: number[] = [];
  items.forEach((item, i) => {
    const m = /^(\d{1,3})\s*(?:[x×]\s*|\s+)(.+)$/i.exec(item.description);
    const k = key(m?.[2] ?? item.description);
    if (m && Number(m[1]) === 0) fail("Check the printed quantity.");
    qty.push(Number(m?.[1] || 1));
    groups.set(k, [...(groups.get(k) ?? []), i]);
  });
  const rules = new Map<string, { count: number; ids: string[] }[]>();
  for (let line of lines) {
    if (
      /^(?:(?:split|share|divide) )?(?:everything else|the rest|rest|all other items|remaining items|everything|all items)(?: (?:split|shared|divided))?(?: equally| evenly)?(?: (?:among|between) (?:everyone|all))?$/i.test(
        line,
      ) ||
      /^(?:equally|evenly|split equally)$/i.test(line)
    ) {
      rest = true;
      continue;
    }
    // Accept both “Tea for Alex” and “Alex and Kai shared the tea”.
    const reversed =
      /^(.+?)\s+(?:had|ordered|shared|gets?|got)\s+(?:the\s+)?(.+)$/i.exec(
        line,
      );
    if (reversed) line = reversed[2] + " for " + reversed[1];
    line = line
      .replace(/^(?:the |other |remaining |split |share |assign |give )+/i, "")
      .replace(/\s*(?:→|->|:)\s*/, " for ");
    const count = /^(\d{1,3}|one|two|three)\s+(?:of (?:the )?)?/i.exec(line);
    if (count) line = line.slice(count[0].length);
    const words = line.split(/\s+/);
    let match = "",
      at = 0;
    for (let k = words.length - 1; k > 0; k--) {
      const label = key(words.slice(0, k).join(" "));
      let candidates = [...groups.keys()].filter((x) => x === label);
      if (!candidates.length && /^(discount|discounts)$/.test(label))
        candidates = [...groups.keys()].filter((x) =>
          groups.get(x)!.every((i) => cents(items[i].amount) < 0),
        );
      if (!candidates.length && label.length >= 4)
        candidates = [...groups.keys()].filter((x) => x.startsWith(label));
      if (candidates.length > 1)
        fail("More than one item matches “" + label + "”. Use its full name.");
      if (candidates.length) {
        match = candidates[0];
        at = k;
        break;
      }
    }
    if (!match)
      fail(
        "I couldn’t match “" +
          line +
          "”. Use one item per line, followed by the names.",
      );
    const names = words
      .slice(at)
      .join(" ")
      .replace(
        /^(?:(?:belongs? to|goes? to|applies to|split|shared|equally|evenly|between|among|is|for|to|with|by|:)\s+)+/i,
        "",
      );
    const ids = /^(everyone|all)$/i.test(names) ? everyone : readNames(names);
    if (ids.some((id) => !everyone.includes(id)))
      fail("Include everyone named in the split list.");
    const indexes = groups.get(match)!;
    const units = indexes.reduce((s, i) => s + qty[i], 0);
    const n = count
      ? Number(
          ({ one: 1, two: 2, three: 3 } as Record<string, number>)[
            count[1].toLowerCase()
          ] ?? count[1],
        )
      : units;
    if (!n || n > units)
      fail(
        "Check the printed quantity for " +
          items[indexes[0]].description +
          ". For three units, label it “3 × Item”.",
      );
    rules.set(match, [...(rules.get(match) ?? []), { count: n, ids }]);
  }
  if (!rules.size && !rest && !header) fail("Describe how to share the items.");
  const output = items.slice();
  for (const [label, indexes] of groups) {
    const plans = rules.get(label) ?? [],
      units = indexes.reduce((s, i) => s + qty[i], 0),
      used = plans.reduce((s, r) => s + r.count, 0);
    if (
      used > 0 &&
      plans.length > 1 &&
      indexes.some((i) => cents(items[i].amount) % qty[i] !== 0)
    )
      fail("Separate differently priced units before assigning them.");
    if (!units || used > units)
      fail("Too many assignments for " + items[indexes[0]].description + ".");
    if (used < units && !rest && rules.size)
      fail(
        "Who shares " +
          items[indexes[0]].description +
          "? You can say “Everything else split equally”.",
      );
    if (used < units) plans.push({ count: units - used, ids: everyone });
    if (
      plans.length > 1 &&
      indexes.length > 1 &&
      indexes.some(
        (i) =>
          cents(items[i].amount) * qty[indexes[0]] !==
          cents(items[indexes[0]].amount) * qty[i],
      )
    )
      fail("Give differently priced items distinct names first.");
    const queue = plans.map((r) => ({ ...r }));
    for (const i of indexes) {
      const item = items[i],
        amount = cents(item.amount);
      let remaining = qty[i],
        allocated = 0;
      const shares = new Map<string, number>();
      while (remaining) {
        const rule = queue[0],
          take = Math.min(remaining, rule.count);
        remaining -= take;
        rule.count -= take;
        const next = Math.round((amount * (qty[i] - remaining)) / qty[i]),
          part = next - allocated;
        allocated = next;
        rule.ids.forEach((id, j) =>
          shares.set(
            id,
            (shares.get(id) ?? 0) +
              Math.floor(part / rule.ids.length) +
              (j < part - Math.floor(part / rule.ids.length) * rule.ids.length
                ? 1
                : 0),
          ),
        );
        if (!rule.count) queue.shift();
      }
      const participantIds = [...shares.keys()];
      const even = minorTotals(people, [
        { ...item, participantIds, splitMethod: "equal" },
      ]);
      const exact = participantIds.some((id) => even[id] !== shares.get(id));
      if (exact && amount <= 0) fail("Assign the discount to one person.");
      output[i] = {
        ...item,
        participantIds,
        splitMethod: exact ? "exact" : "equal",
        allocations: exact
          ? participantIds.map((participantId) => ({
              participantId,
              value: cash(shares.get(participantId)!),
            }))
          : [],
      };
    }
  }
  return { people, ...checkedSplit(people, output, total) };
}

export function previewInstructions(
  text: string,
  people: SplitPerson[],
  items: SplitItem[],
  total: string,
  selfName?: string,
) {
  try {
    const matches = people.filter(
      (p) => selfName && key(p.name) === key(selfName),
    );
    const self = matches.length === 1 ? matches[0].id : undefined;
    return {
      plan: explainSplit(text, people, items, total, false, self),
      error: "",
    };
  } catch (error) {
    return { plan: null, error: (error as Error).message };
  }
}
