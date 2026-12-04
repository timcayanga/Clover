# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v58.0.0/ before writing any code.

## Split Bills layout

Keep the transaction row consistent from the first local result through sync, review, retry and save. Use `BillRows` and `SplitBillRow` in Bills, Groups, People and group member lists. Keep adjacent rows flush. Put editing controls and sync diagnostics in Bill Details. Keep the warning beside the avatars and show the action next to it.

Run `npm run check:split-rows` when changing receipt intake, list rendering or shared row styles. The reference captures the build 77 row structure and style properties. Review intentional visual changes against the approved design before updating it. Never regenerate it just to clear a failure.

For visual QA, compare the same bill before and after sync at narrow and standard phone widths. Check long names, multiple avatars, missing amounts, review warnings and adjacent rows. Verify that tapping opens Bill Details and background sync leaves the list usable. Record what was actually checked. The automated component test uses stand-ins for native views and cannot verify native pixels, gestures or font rendering.
