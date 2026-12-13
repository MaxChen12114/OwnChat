/**
 * The bot avatar's static SVG: one original blob body with two eye holes punched out by a mask.
 *
 * This geometry is drawn for OwnChat; it is not derived from any third-party character engine.
 * The body breathes/squashes through a `<g>` transform owned by product.ts, and the eyes are the
 * masked holes — they move by updating the two ellipses' cx/cy and blink by shrinking ry. The
 * mask is what lets the chat background show through, so the avatar reads correctly on every
 * theme without a second fill colour.
 * @module services/ui/bot-avatar/markup
 */

/** The avatar's coordinate space; CSS sizes it to the avatar box (32 desktop / 30 phone). */
export const BA_VIEWBOX = "0 0 32 32";

/** Eye centres in the viewBox; product.ts adds the gaze offset to these. */
export const BA_EYE_LEFT = { x: 11.85, y: 15.1 };
export const BA_EYE_RIGHT = { x: 20.15, y: 15.1 };
export const BA_EYE_RX = 2.05;
export const BA_EYE_RY = 2.6;

/**
 * Build the inline SVG for one avatar instance.
 * @param maskId - document-unique mask id (two avatars must not share a mask).
 */
export function botAvatarSvg(maskId: string): string {
  return '<svg viewBox="' + BA_VIEWBOX + '" fill="none" aria-hidden="true" focusable="false">'
    + '<defs><mask id="' + maskId + '" maskUnits="userSpaceOnUse" x="0" y="0" width="32" height="32">'
    + '<rect x="0" y="0" width="32" height="32" fill="#fff"/>'
    + '<ellipse class="ba-eye" cx="' + BA_EYE_LEFT.x + '" cy="' + BA_EYE_LEFT.y
    + '" rx="' + BA_EYE_RX + '" ry="' + BA_EYE_RY + '" fill="#000"/>'
    + '<ellipse class="ba-eye" cx="' + BA_EYE_RIGHT.x + '" cy="' + BA_EYE_RIGHT.y
    + '" rx="' + BA_EYE_RX + '" ry="' + BA_EYE_RY + '" fill="#000"/>'
    // Two original eyebrow arcs, also mask holes. They stay invisible for the open face and
    // fade/raise for squint + surprise; no third-party geometry is involved.
    + '<path class="ba-brow" data-ba-brow="0" d="M8.7 10.9c1.9-1.1 4.1-1.1 6 0" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round" opacity="0"/>'
    + '<path class="ba-brow" data-ba-brow="1" d="M17.3 10.9c1.9-1.1 4.1-1.1 6 0" fill="none" stroke="#000" stroke-width="0.9" stroke-linecap="round" opacity="0"/>'
    + '</mask></defs>'
    + '<g class="ba-g" data-ba-root="1">'
    + '<path d="M16 3.2c4.8 0 8.9 2.9 10.6 7.1 1.4 3.5 1.1 7.6-.7 10.8'
    + '-2 3.6-5.6 5.9-9.9 5.9-5 0-9.3-3.1-10.9-7.5-1.2-3.4-.6-7.3 1.4-10.2'
    + 'C8.4 5.9 11.9 3.2 16 3.2Z" fill="currentColor" mask="url(#' + maskId + ')"/>'
    + '</g></svg>';
}
