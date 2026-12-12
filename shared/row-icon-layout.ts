// The category artwork occupies 80% of its canvas and sits 5% above center.
export function rowBrandArtwork(slotSize: number) {
  return {
    size: slotSize * 4 / 5,
    translateY: -slotSize / 20,
  };
}
