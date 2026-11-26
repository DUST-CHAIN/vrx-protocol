# private-media â€” gated (non-public) media, served ONLY through gated API routes

Media here is NOT served statically from `/public` â€” it is read by authorization-gated API routes
(`/api/floorplan`) that enforce `requireCaller` + an entitlement check (opened-to-buyer / owning-developer),
so sensitive assets (floor plans â€” exact unit layouts) can't leak to a random URL.

**"plans are not for anyone â€” only what is marked as marketing materials is for anyone."**
Marketing (renderings) stays public static under `/public`; plans live here, gated.

On the box, the heavy contents (`floorplans/â€¦`) are hardlinked in at deploy from the persistent media dir
`/opt/vrx-portal/media/floorplans` (the same media-split that keeps them out of the code tarball). This dir is
committed with only this README so the Docker build context always has it (a plain local build has no plans,
which is fine â€” the route just 404s locally).
