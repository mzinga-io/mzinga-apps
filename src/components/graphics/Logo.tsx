import React from "react";
import { ConfigLoader } from "../../configs/ConfigLoader";
import { LOGO_GLYPHS, LOGO_RING, LOGO_VIEWBOX } from "./MzingaLogoPaths";
const config = new ConfigLoader().Load();

/**
 * The Mzinga logo on the login pages. It is drawn inline so it takes the
 * theme's colours (dark on the light theme, light on the dark one).
 * `MZINGA_PUBLIC_CUSTOM_LOGO_SRC` replaces it with an image.
 */
const Logo: React.FC = () => {
  const src = config.CustomComponents.Graphics.Logo.src;
  if (src) {
    return <img className="mzinga-logo" width="180" src={src} alt="" />;
  }
  return (
    <svg
      className="mzinga-logo"
      viewBox={LOGO_VIEWBOX}
      width="220"
      role="img"
      aria-label="Mzinga.io, your data API, by Newesis"
    >
      <path className="mzinga-logo__muted" d={LOGO_RING} fillRule="evenodd" />
      {LOGO_GLYPHS.map((glyph, i) => (
        <path
          key={i}
          className={glyph.muted ? "mzinga-logo__muted" : "mzinga-logo__text"}
          transform={`translate(${glyph.x} ${glyph.y})`}
          d={glyph.d}
        />
      ))}
    </svg>
  );
};

export default Logo;
