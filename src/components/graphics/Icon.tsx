import React from "react";
import { ConfigLoader } from "../../configs/ConfigLoader";
const config = new ConfigLoader().Load();

/**
 * The Mzinga mark (the logo's two arcs around `</>`), at the start of the
 * breadcrumbs. Drawn inline so it takes the theme's colours.
 * `MZINGA_PUBLIC_CUSTOM_ICON_SRC` replaces it with an image.
 */
const Icon: React.FC = () => {
  const src = config.CustomComponents.Graphics.Icon.src;
  if (src) {
    return (
      <img className="mzinga-icon" width="32" height="32" src={src} alt="" />
    );
  }
  return (
    <svg
      className="mzinga-icon"
      viewBox="0 0 64 64"
      width="32"
      height="32"
      role="img"
      aria-label="Mzinga.io"
    >
      <path
        className="mzinga-icon__arcs"
        d="M 25.71 6.77 A 26 26 0 0 1 57.23 25.71 M 6.77 38.29 A 26 26 0 0 0 38.29 57.23"
      />
      <path
        className="mzinga-icon__code"
        d="M 22 27 L 13 32 L 22 37 M 28.5 43 L 35.5 21 M 42 27 L 51 32 L 42 37"
      />
    </svg>
  );
};

export default Icon;
