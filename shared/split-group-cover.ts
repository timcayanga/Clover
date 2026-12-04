// A group's opaque ID gives it the same cover after refresh and on other devices.
export function groupCoverIndex(id: string) {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0) % 8;
}
export function groupCoverUrl(id: string) {
  return geometricCover(groupCoverIndex(id));
}

export const coverNames = ["Circles", "Peaks", "Arches", "Stripes", "Orbits", "Triangles", "Half Moons", "Diagonals"];
export const geometricCover = (index: number) => `/assets/split-group-covers/shape-${index}.jpg`;
export function resolvedGroupCover(id: string, stored?: string | null) {
  const url = stored?.trim();
  if (!url || /^(?:https:\/\/(?:staging\.)?clover\.ph)?\/assets\/(?:profiles\/avatar_\d+\.png|split-group-covers\/cover-\d+\.jpg)$/i.test(url))
    return geometricCover(groupCoverIndex(id));
  return url;
}

// Distribute bundled artwork across the directory before repeating a design.
// Filtering the list must not change a group's cover.
export function directoryCovers<T extends {id:string;avatarUrl?:string|null}>(groups:T[]):T[] {
  const counts = coverNames.map(() => 0);
  const assigned = new Map<string,string>();
  for (const group of [...groups].sort((a,b)=>a.id.localeCompare(b.id))) {
    const cover = resolvedGroupCover(group.id, group.avatarUrl);
    const stock = cover.match(/\/split-group-covers\/shape-([0-7])\.jpg$/);
    if (!stock) continue;
    const preferred = Number(stock[1]);
    const minimum = Math.min(...counts);
    let index = preferred;
    while (counts[index] > minimum) index = (index + 1) % counts.length;
    counts[index]++;
    assigned.set(group.id, geometricCover(index));
  }
  return groups.map(group => assigned.has(group.id) ? {...group, avatarUrl:assigned.get(group.id)} : group);
}
