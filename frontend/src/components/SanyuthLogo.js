import React from 'react';

// Official Sanyuth logo (frontend/public/sanyuth-logo.jpg, 1024x1024, light #F7F7F7 background).
export const SANYUTH_LOGO_SRC = `${process.env.PUBLIC_URL}/sanyuth-logo.jpg`;
export const SANYUTH_LOGO_ICON_SRC = `${process.env.PUBLIC_URL}/sanyuth-logo-512.png`;

// The logo has its own light background, so it is shown as a softly rounded square tile.
// Keep the corner radius small (about 15% of the size or less) so it never touches the mark.
// decorative: the logo sits next to the visible "Sanyuth" name, so screen readers skip it.
export const SanyuthLogo = ({ className = 'w-10 h-10 rounded-md', decorative = true }) => (
  <img
    src={SANYUTH_LOGO_SRC}
    alt={decorative ? '' : 'Sanyuth'}
    aria-hidden={decorative ? 'true' : undefined}
    width={1024}
    height={1024}
    draggable={false}
    className={`flex-shrink-0 aspect-square object-contain select-none ${className}`}
  />
);
