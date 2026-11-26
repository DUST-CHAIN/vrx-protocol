// Decoupled launcher signal for the holder's "My VRX passport" view (the passport→Settings move).
//
// WHY AN EVENT: the ⚙ SettingsMenu lives in the GLOBAL <Nav>, while the passport panel (VrxPassportPanel — the card
// + the sign-to-reveal deal pack) is hosted by a route page (/buyer today). The passport card is iframe-sized, too
// big for the 260px Settings dropdown — so the dropdown must only LAUNCH a full-width view, never host it. Rather
// than lift state across unrelated components, the launcher dispatches a window CustomEvent and the page listens —
// the SAME loosely-coupled pattern SettingsMenu already uses for the buyer profile (OPEN_BUYER_PROFILE_EVENT) and the
// operator secret. No shared store, no prop-drilling across routes.
//
// This moves the passport OUT of the /buyer "My purchases" region (where it read as "under my properties") into a
// deliberate "my identity" launcher under ⚙ Settings, matching the buyer "My profile & verification →" precedent.

export const OPEN_PASSPORT_EVENT = "vrx-open-passport";

/** Fire the launcher (from the ⚙ Settings popup). No-op during SSR. */
export function openPassport(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_PASSPORT_EVENT, {}));
}
