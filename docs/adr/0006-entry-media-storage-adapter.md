# 0006. S3-Portable Entry Media Storage and Serving

**Status:** accepted
**Source:** SignPuddle grill Q5 + Nexus guardrails

## Decision

Store entry media bytes (`png`, `gif`, `jpg`/`jpeg`, `mp4`) on local disk outside the app tree behind a storage adapter interface (so S3 or S3-compatible storage can plug in without changing domain logic), with metadata and authorization policy in PostgreSQL. Enforce MIME sniffing and upload size caps (10 MB images, 50 MB video, staying well inside Cloudflare Free's 100 MB ceiling). Serve public collection media statically via nginx; stream private collection media strictly through authorized app endpoints.
