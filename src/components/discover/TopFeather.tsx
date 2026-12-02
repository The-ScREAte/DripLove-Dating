import React from 'react';

/** DripCheck's top feathering: darkest right under the header border, fading to nothing over many small stops (no
 *  banding, no flat dark band). Shared so every full-screen profile view (DripCheck, Profile preview, Circle, Liked Me)
 *  has exactly the same top edge. */
export const TOP_FEATHER_GRADIENT =
  'linear-gradient(to bottom, rgba(0,0,0,0.960) 0.0%, rgba(0,0,0,0.930) 2.5%, rgba(0,0,0,0.900) 5.0%, rgba(0,0,0,0.871) 7.5%, rgba(0,0,0,0.842) 10.0%, rgba(0,0,0,0.812) 12.5%, rgba(0,0,0,0.784) 15.0%, rgba(0,0,0,0.755) 17.5%, rgba(0,0,0,0.726) 20.0%, rgba(0,0,0,0.698) 22.5%, rgba(0,0,0,0.670) 25.0%, rgba(0,0,0,0.642) 27.5%, rgba(0,0,0,0.615) 30.0%, rgba(0,0,0,0.587) 32.5%, rgba(0,0,0,0.560) 35.0%, rgba(0,0,0,0.533) 37.5%, rgba(0,0,0,0.507) 40.0%, rgba(0,0,0,0.481) 42.5%, rgba(0,0,0,0.455) 45.0%, rgba(0,0,0,0.429) 47.5%, rgba(0,0,0,0.404) 50.0%, rgba(0,0,0,0.379) 52.5%, rgba(0,0,0,0.354) 55.0%, rgba(0,0,0,0.329) 57.5%, rgba(0,0,0,0.305) 60.0%, rgba(0,0,0,0.282) 62.5%, rgba(0,0,0,0.258) 65.0%, rgba(0,0,0,0.236) 67.5%, rgba(0,0,0,0.213) 70.0%, rgba(0,0,0,0.191) 72.5%, rgba(0,0,0,0.170) 75.0%, rgba(0,0,0,0.149) 77.5%, rgba(0,0,0,0.128) 80.0%, rgba(0,0,0,0.109) 82.5%, rgba(0,0,0,0.090) 85.0%, rgba(0,0,0,0.071) 87.5%, rgba(0,0,0,0.054) 90.0%, rgba(0,0,0,0.038) 92.5%, rgba(0,0,0,0.023) 95.0%, rgba(0,0,0,0.010) 97.5%, rgba(0,0,0,0.000) 100.0%)';

/** The feathering as a layer over the top of a photo: under the back button / slide dots, above the photo. */
const TopFeather: React.FC<{ height?: number }> = ({ height = 106 }) => (
  <div
    aria-hidden="true"
    className="pointer-events-none absolute inset-x-0 top-0 z-[5]"
    style={{ height, background: TOP_FEATHER_GRADIENT }}
  />
);

export default React.memo(TopFeather);
